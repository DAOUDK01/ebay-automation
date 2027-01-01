"use client";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Spinner, cx } from "@/components/ui";
import { api } from "@/lib/api";

interface Turn {
  from: "team" | "assistant";
  text: string;
}
const QUICK = [
  { label: "Summarize", ask: "Summarize this conversation: what does the buyer want, and what is still open?" },
  { label: "Does it fit?", ask: "Does this part fit the buyer's vehicle?" },
  { label: "Do we have this part?", ask: "Do we have the part this buyer needs, in any of our stores or at a vendor?" },
];
/** the server takes this many earlier turns */
const KEEP = 12;

/** Questions about the open conversation. Only the team sees the answers; nothing goes to the buyer. */
export function Assistant({ storeId, threadId, onUse }: { storeId: string; threadId: string; /** write a reply to the buyer with what was found */ onUse: (answer: string) => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [asking, setAsking] = useState("");
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (turns.length || asking) end.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length, asking]);

  async function ask(question: string) {
    if (asking) return;
    setAsking(question);
    setError("");
    try {
      const r = await api<{ text: string }>(`/stores/${storeId}/messages/threads/${threadId}/assist`, { body: { question, history: turns.slice(-KEEP) } });
      setTurns((t) => [...t, { from: "team", text: question }, { from: "assistant", text: r.text }]);
      setText("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setAsking("");
    }
  }

  const bubble = (t: Turn, i: number) => (
    <div key={i} className={cx("text-sm", t.from === "team" ? "font-medium text-slate-900" : "text-slate-700")}>
      <p className="whitespace-pre-wrap break-words">{t.text}</p>
      {t.from === "assistant" && (
        <button type="button" onClick={() => onUse(t.text)} className="mt-1 text-xs font-medium text-brand-700 hover:underline">
          Draft a reply from this
        </button>
      )}
    </div>
  );

  return (
    <section aria-label="AI assistant" className="rounded-b-xl border-t border-slate-200 bg-slate-50 px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-1 flex items-center gap-1.5 text-sm font-semibold text-slate-900">
          <Sparkles className="h-4 w-4 text-brand-600" /> AI assistant
        </h3>
        {QUICK.map((q) => (
          <Button key={q.label} size="sm" variant="secondary" disabled={!!asking} onClick={() => ask(q.ask)}>
            {q.label}
          </Button>
        ))}
      </div>
      {(turns.length > 0 || asking) && (
        <div className="mt-3 max-h-80 space-y-3 overflow-y-auto rounded-lg border border-slate-200 bg-white p-4" aria-live="polite">
          {turns.map(bubble)}
          {asking && (
            <div className="space-y-2 text-sm">
              <p className="font-medium text-slate-900">{asking}</p>
              <p className="flex items-center gap-2 text-slate-500">
                <Spinner className="h-4 w-4" /> Reading the chat and checking our stock…
              </p>
            </div>
          )}
          <div ref={end} />
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length > 1) void ask(text.trim());
        }}
      >
        <input className="input" aria-label="Ask the assistant" placeholder="Ask about this chat, a part or a car…" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" variant="secondary" loading={!!asking} disabled={text.trim().length < 2}>
          Ask
        </Button>
      </form>
      <p className="mt-2 text-xs text-slate-500">Only your team sees this. It checks all connected stores and vendors.</p>
    </section>
  );
}
