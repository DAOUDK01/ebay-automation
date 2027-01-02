/** Gemini takes over when Claude's account is out of credits - against fake Anthropic and Google servers, through the real SDKs. */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { EXTRACT_SCHEMA } from "../src/leads/extract";
import { askJson, suggestImprovements } from "../src/lib/claude";
import { workModel } from "../src/lib/models";
import { assist } from "../src/modules/messages/assist";
import { draftReply } from "../src/modules/messages/draft";

type Reply = { status?: number; body: any };
let claude: (body: any) => Reply;
let gemini: (body: any) => Reply;
let asked: { claude: any[]; gemini: any[] };

const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const who = req.url!.includes("/interactions") ? "gemini" : "claude";
  const body = JSON.parse(raw);
  asked[who].push(body);
  const r = (who === "gemini" ? gemini : claude)(body);
  res.writeHead(r.status ?? 200, { "content-type": "application/json", "x-should-retry": "false" }).end(JSON.stringify(r.body));
});
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, { ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "test", GOOGLE_GEMINI_BASE_URL: base });
});
after(() => server.close());

const err = (status: number, type: string, message: string, details?: any): Reply => ({ status, body: { type: "error", error: { type, message, ...(details ? { details } : {}) } } });
const EMPTY = err(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.");
const usage = { total_input_tokens: 1_000_000, total_cached_tokens: 0, total_output_tokens: 60_000, total_thought_tokens: 40_000, total_tokens: 1_100_000 };
const says = (text: string, more: any = {}): Reply => ({ body: { id: "i", status: "completed", steps: [{ type: "model_output", content: [{ type: "text", text }] }], usage, ...more } });
const claudeSays = (text: string, more: any = {}): Reply => ({
  body: { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1_000_000, output_tokens: 100_000 }, ...more },
});
const usd = (n: number) => Number(n.toFixed(6));
const COST = 0.55; // 1M in at $0.30 + 100k out (thinking included) at $2.50/M

const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false };
const haiku = workModel("claude-haiku-5-5");
const ask = (model = haiku, s: any = schema) => askJson<{ a: string }>({ system: "Be brief", payload: { q: 1 }, schema: s, effort: "low", maxTokens: 2000, ...model });
const chat: any = { storeName: "S", sellerId: "s", buyer: "bob", thread: [], listing: null, order: null, returns: [] };

beforeEach(() => {
  asked = { claude: [], gemini: [] };
  process.env.GEMINI_API_KEY = "test";
  delete process.env.GEMINI_MODEL;
  claude = () => EMPTY;
  gemini = () => says('{"a":"gemini"}');
});

test("out of credits: Gemini answers in the same schema, at its own price; Claude is used again after a top-up", async () => {
  const r = await ask();
  assert.deepEqual(r.data, { a: "gemini" });
  assert.equal(usd(r.costUsd), COST);
  const q = asked.gemini[0];
  assert.deepEqual([q.model, q.system_instruction, q.input, q.store, q.generation_config.thinking_level], ["gemini-3.5-flash-lite", "Be brief", '{"q":1}', false, "low"]);
  assert.deepEqual(q.response_format, { type: "text", mime_type: "application/json", schema });
  claude = () => claudeSays('{"a":"claude"}');
  assert.deepEqual((await ask()).data, { a: "claude" });
  assert.equal(asked.gemini.length, 1);
});

test("a spend limit and a billing error switch too; other errors, and no Gemini key, don't", async () => {
  for (const e of [err(429, "rate_limit_error", "limit", { error_code: "enforced_spend_limit_reached" }), err(402, "billing_error", "pay")]) {
    claude = () => e;
    assert.deepEqual((await ask()).data, { a: "gemini" });
  }
  asked.gemini = [];
  for (const e of [err(400, "invalid_request_error", "bad schema"), err(401, "authentication_error", "bad key"), err(429, "rate_limit_error", "slow down")]) {
    claude = () => e;
    await assert.rejects(ask());
  }
  claude = () => EMPTY;
  delete process.env.GEMINI_API_KEY;
  await assert.rejects(ask(), /credit balance is too low/);
  assert.equal(asked.gemini.length, 0);
});

test("Gemini fails too: both are named, and what it cost is still counted", async () => {
  gemini = () => ({ status: 402, body: { error: { code: "payment_required", message: "Prepay balance depleted" } } });
  await assert.rejects(ask(), /Claude is out of credits, and Gemini failed too: .*Prepay balance depleted/);
  gemini = () => says("{", { status: "incomplete" });
  await assert.rejects(ask(), (e: any) => /cut off/.test(e.message) && usd(e.costUsd) === COST);
  gemini = () => says("", { steps: [] });
  await assert.rejects(ask(), /gave no answer/);
});

test("cached input is cheaper, and a model without a known price counts as the dearest", async () => {
  gemini = () => says('{"a":"x"}', { usage: { total_input_tokens: 1_000_000, total_cached_tokens: 1_000_000, total_output_tokens: 0 } });
  assert.equal(usd((await ask()).costUsd), 0.03);
  process.env.GEMINI_MODEL = "gemini-new";
  gemini = () => says('{"a":"x"}');
  assert.equal(usd((await ask()).costUsd), 6); // $4 + 100k at $20/M
  assert.equal(asked.gemini.at(-1).model, "gemini-new");
});

test("an enum with an empty value goes to Gemini as text, to Claude as it is", async () => {
  await ask(haiku, EXTRACT_SCHEMA);
  assert.deepEqual(asked.gemini[0].response_format.schema.properties.condition, { type: "string", description: "One of: new, used; or empty" });
  assert.deepEqual(asked.gemini[0].response_format.schema.required, EXTRACT_SCHEMA.required);
  assert.deepEqual(asked.claude[0].output_config.format.schema, EXTRACT_SCHEMA);
});

test("Claude models: each at its own price, Haiku without the fallbacks it doesn't know", async () => {
  claude = () => claudeSays('{"a":"c"}');
  for (const [id, cost, fallbacks] of [["claude-haiku-5-5", 0.15, undefined], ["claude-sonnet-5-6", 3, "default"], ["claude-opus-5-5", 6, "default"]] as const) {
    assert.equal(usd((await ask(workModel(id))).costUsd), cost);
    const q = asked.claude.at(-1);
    assert.deepEqual([q.model, q.fallbacks, q.max_tokens], [id, fallbacks, 8000]);
    await assist({ chat, history: [], question: "Hi?", userId: "u" }, workModel(id));
    assert.deepEqual([asked.claude.at(-1).model, asked.claude.at(-1).fallbacks], [id, fallbacks]);
  }
  assert.equal(workModel("something-else").model, "claude-sonnet-5-6");
  claude = () => claudeSays("{", { stop_reason: "schema_enforcement_failed" });
  await assert.rejects(ask(workModel("claude-sonnet-5-6")), (e: any) => /right format/.test(e.message) && usd(e.costUsd) === 3);
});

test("listing optimizer and reply drafts switch as well", async () => {
  gemini = () => says('{"title":"T"}');
  const item: any = { itemId: "1", title: "Lamp", itemSpecifics: {} };
  const s = await suggestImprovements(item, [], [], { ...haiku, effort: "medium" });
  assert.deepEqual([s.suggestion.title, s.inputTokens, s.outputTokens], ["T", 1_000_000, 100_000]);
  gemini = () => says("Hi bob");
  const d = await draftReply(chat, haiku);
  assert.deepEqual([d.text, usd(d.costUsd)], ["Hi bob", COST]);
  assert.equal(asked.gemini.at(-1).response_format, undefined);
});

test("assistant: Gemini starts over when Claude runs out halfway, uses the tools, and both are counted", async () => {
  claude = () =>
    asked.claude.length === 1
      ? claudeSays("", { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "search_stock", input: { query: "" } }] })
      : EMPTY;
  const turn = [
    { type: "thought", signature: "secret" },
    { type: "function_call", id: "c1", name: "search_stock", arguments: { query: "" } },
    { type: "function_call", id: "c2", name: "nothing", arguments: {} },
  ];
  gemini = () => (asked.gemini.length === 1 ? says("", { status: "requires_action", steps: turn }) : says("We have none."));
  const input = { chat, history: [{ from: "team" as const, text: "Hi" }, { from: "assistant" as const, text: "Hello" }], question: "Do we have it?", userId: "u" };
  const r = await assist(input, haiku);
  assert.equal(r.text, "We have none.");
  assert.equal(usd(r.costUsd), usd(0.15 + 2 * COST));
  const [one, two] = asked.gemini;
  assert.deepEqual(one.input.map((m: any) => m.type), ["user_input", "user_input", "model_output", "user_input"]);
  assert.equal(one.tools[0].name, "search_stock");
  assert.deepEqual(two.input.slice(4, 7), turn, "Gemini's turn goes back unchanged");
  assert.deepEqual(two.input.slice(7).map((o: any) => [o.type, o.call_id, o.is_error]), [["function_result", "c1", true], ["function_result", "c2", true]]);

  // never stops searching: the last round allows no tools, and it still ends
  asked = { claude: [], gemini: [] };
  claude = () => EMPTY;
  gemini = (b) => (b.generation_config.tool_choice === "none" ? says("Nothing found.") : says("", { status: "requires_action", steps: turn }));
  assert.equal((await assist(input, haiku)).text, "Nothing found.");
  assert.equal(asked.gemini.length, 6);
});
