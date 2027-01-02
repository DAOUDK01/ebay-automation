/**
 * Gemini (Google) as the backup for Claude: when the Anthropic account is out of credits or over its spend limit, the
 * same request goes to Gemini instead. Claude is asked first every time, so it takes over again once it is topped up.
 * Off until GEMINI_API_KEY is set. The Hub's own monthly budgets count this spend too.
 */
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI, type Interactions } from "@google/genai";
import { logger } from "./logger";

/** USD per million tokens: input, cached input, output (aistudio.google.com/docs/pricing, 2027-01-02) */
const PRICES: Record<string, [number, number, number]> = {
  "gemini-3.5-flash-lite": [0.3, 0.03, 2.5],
  "gemini-3.8-flash": [1.5, 0.15, 7.5],
  "gemini-4-neon": [3, 0.15, 15],
  "gemini-4-carbon": [4, 0.2, 20],
};
const geminiModel = () => process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
/** covers Gemini's thinking as well as its answer */
const MAX_OUTPUT_TOKENS = 25_000;

export interface Spent {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  /** the Gemini model that answered (not set = the Claude model that was asked for) */
  model?: string;
}
type Effort = "low" | "medium" | "high";

let client: GoogleGenAI | null = null;
const ask = (params: Omit<Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming, "model" | "store">) =>
  (client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })).interactions.create(
    { ...params, model: geminiModel(), store: false },
    { timeout: 3 * 60_000, maxRetries: 2 },
  );

/** The Anthropic account can't pay for the request (not: busy, a wrong key, or a refusal). */
export function outOfCredits(e: unknown): boolean {
  if (!(e instanceof Anthropic.APIError)) return false;
  if (e.status === 402 || e.type === "billing_error" || e.errorCode === "enforced_spend_limit_reached") return true;
  // an empty balance comes as a plain 400 without a code of its own: only the text tells
  return e.status === 400 && /credit balance/i.test(e.message);
}

/** Ask Claude; if its account is out of credits and Gemini is set up, ask Gemini. */
export async function withGeminiBackup<T>(claude: () => Promise<T>, gemini: () => Promise<T>): Promise<T> {
  try {
    return await claude();
  } catch (e) {
    if (!process.env.GEMINI_API_KEY || !outOfCredits(e)) throw e;
    logger.warn(`Claude is out of credits: asking ${geminiModel()} instead`);
    try {
      return await gemini();
    } catch (g: any) {
      const spent = { costUsd: g?.costUsd, inputTokens: g?.inputTokens, outputTokens: g?.outputTokens, model: geminiModel() };
      throw Object.assign(new Error(`Claude is out of credits, and Gemini failed too: ${g?.message ?? g}`), spent);
    }
  }
}

function costOf(u: Interactions.Usage | undefined): Spent {
  const [inp, cachedPrice, out] = PRICES[geminiModel()] ?? PRICES["gemini-4-carbon"]; // unknown model: rather too much than too little
  const input = u?.total_input_tokens ?? 0;
  const cached = u?.total_cached_tokens ?? 0;
  const output = (u?.total_output_tokens ?? 0) + (u?.total_thought_tokens ?? 0); // thinking is paid as output
  return { costUsd: ((input - cached) * inp + cached * cachedPrice + output * out) / 1e6, inputTokens: input, outputTokens: output, model: geminiModel() };
}

/** The answer's text; throws (with what it cost) when Gemini didn't finish or gave none. */
function textOf(resp: { status: string; output_text?: string }, spent: Spent): string {
  const text = resp.output_text?.trim();
  if (resp.status === "completed" && text) return text;
  const why = resp.status === "incomplete" ? "Gemini's answer was cut off" : resp.status === "completed" ? "Gemini gave no answer" : `Gemini didn't finish its answer (${resp.status})`;
  throw Object.assign(new Error(why), spent);
}

/** Gemini's docs don't say that "" may be one of an enum's values: such a field is sent as free text (the callers check it). */
function plainEnums(schema: any): any {
  if (Array.isArray(schema)) return schema.map(plainEnums);
  if (!schema || typeof schema !== "object") return schema;
  const { enum: values, ...rest } = schema;
  const out = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, plainEnums(v)]));
  if (!Array.isArray(values)) return values === undefined ? out : { ...out, enum: plainEnums(values) };
  return values.includes("") ? { ...out, description: `One of: ${values.filter(Boolean).join(", ")}; or empty` } : { ...out, enum: values };
}

/** One question, one answer: plain text, or JSON in the given schema. */
export async function geminiAnswer(o: { system: string; payload: unknown; schema?: Record<string, unknown>; effort: Effort }): Promise<Spent & { text: string }> {
  const resp = await ask({
    system_instruction: o.system,
    input: JSON.stringify(o.payload),
    generation_config: { thinking_level: o.effort, max_output_tokens: MAX_OUTPUT_TOKENS },
    ...(o.schema ? { response_format: { type: "text" as const, mime_type: "application/json", schema: plainEnums(o.schema) } } : {}),
  });
  const spent = costOf(resp.usage);
  return { text: textOf(resp, spent), ...spent };
}

/** The same with tools Gemini may call, for at most `maxRounds` rounds. */
export async function geminiWithTools(o: {
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
  runTool: (name: string, input: unknown) => Promise<{ content: string; is_error?: boolean }>;
  maxRounds: number;
  effort: Effort;
}): Promise<Spent & { text: string }> {
  const steps: Interactions.Step[] = o.messages.map((m) => ({
    type: m.role === "user" ? ("user_input" as const) : ("model_output" as const),
    content: [{ type: "text" as const, text: m.content }],
  }));
  const sum: Spent = { costUsd: 0, inputTokens: 0, outputTokens: 0, model: geminiModel() };
  try {
    for (let round = 0; ; round++) {
      const resp = await ask({
        system_instruction: o.system,
        input: steps,
        tools: o.tools.map((t) => ({ type: "function" as const, name: t.name, description: t.description, parameters: t.input_schema })),
        generation_config: { thinking_level: o.effort, max_output_tokens: MAX_OUTPUT_TOKENS, tool_choice: round < o.maxRounds ? "auto" : "none" },
      });
      const spent = costOf(resp.usage);
      for (const k of ["costUsd", "inputTokens", "outputTokens"] as const) sum[k] += spent[k];
      const made = (resp.steps ?? []).filter((s) => s.type !== "user_input");
      const calls = made.flatMap((s) => (s.type === "function_call" ? [s] : []));
      if (!calls.length || round >= o.maxRounds || !["completed", "requires_action"].includes(resp.status)) return { text: textOf(resp, sum), ...sum };
      steps.push(...made); // as they came, with the signatures of its thinking
      steps.push(
        ...(await Promise.all(
          calls.map(async (c) => {
            const r = await o.runTool(c.name, c.arguments);
            return { type: "function_result" as const, call_id: c.id, name: c.name, result: r.content, ...(r.is_error ? { is_error: true } : {}) };
          }),
        )),
      );
    }
  } catch (e: any) {
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), sum); // what was spent still counts
  }
}
