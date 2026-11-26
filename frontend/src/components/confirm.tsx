"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "./ui";

/**
 * In-app replacement for window.confirm() / prompt():
 *   if (!(await confirmDialog("Push 3 changes to eBay now?", { confirmLabel: "Push to eBay" }))) return;
 * Native pop-ups are blocked in embedded and some mobile browsers, where they silently answer "no" and the
 * button seems to do nothing. The text before the first blank line is the question; the rest is detail.
 */
export interface ConfirmOptions {
  /** the confirm button's label (default "OK") */
  confirmLabel?: string;
  /** red confirm button, and Enter cancels (refunds, ending listings, deleting data...) */
  danger?: boolean;
  /** the confirm button stays disabled until this word is typed (any case) */
  requireText?: string;
}

type Ask = { id: number; message: string; opts: ConfirmOptions; resolve: (ok: boolean) => void };

let hosts = 0;
let nextId = 0;

export function confirmDialog(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  // no host mounted (it lives in the root layout, so this shouldn't happen): fall back to the browser's own
  if (!hosts) {
    if (opts.requireText) return Promise.resolve(window.prompt(message)?.trim().toUpperCase() === opts.requireText.toUpperCase());
    return Promise.resolve(window.confirm(message));
  }
  return new Promise((resolve) => {
    window.dispatchEvent(new CustomEvent("app-confirm", { detail: { id: ++nextId, message, opts, resolve } }));
  });
}

/** Mounted once in the root layout; shows one question at a time. */
export function ConfirmHost() {
  const [queue, setQueue] = useState<Ask[]>([]);
  useEffect(() => {
    hosts++;
    const on = (e: Event) => {
      const ask = (e as CustomEvent<Ask>).detail;
      setQueue((q) => [...q, ask]);
    };
    window.addEventListener("app-confirm", on);
    return () => {
      hosts--;
      window.removeEventListener("app-confirm", on);
    };
  }, []);
  const ask = queue[0];
  if (!ask) return null;
  return (
    <ConfirmBox
      key={ask.id}
      ask={ask}
      onAnswer={(ok) => {
        ask.resolve(ok);
        // a double click answers once: only drop this question, never the next one
        setQueue((q) => (q[0]?.id === ask.id ? q.slice(1) : q));
      }}
    />
  );
}

function ConfirmBox({ ask, onAnswer }: { ask: Ask; onAnswer: (ok: boolean) => void }) {
  const { message, opts } = ask;
  const [typed, setTyped] = useState("");
  const [question, ...detail] = message.split(/\n\s*\n/);
  const ready = !opts.requireText || typed.trim().toUpperCase() === opts.requireText.toUpperCase();

  // Escape cancels this question only - not the dialog it was asked from (those also close on Escape)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      e.preventDefault();
      onAnswer(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onAnswer]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready) onAnswer(true);
  }

  const titleId = `confirm-${ask.id}`;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onAnswer(false)}
    >
      <form role="alertdialog" aria-modal="true" aria-labelledby={titleId} onSubmit={submit} className="w-full max-w-md rounded-xl bg-white shadow-xl">
        <div className="max-h-[70vh] space-y-2 overflow-y-auto p-5 text-sm">
          <p id={titleId} className="whitespace-pre-line font-medium text-slate-900">
            {question}
          </p>
          {detail.length > 0 && <p className="whitespace-pre-line text-slate-600">{detail.join("\n\n")}</p>}
          {opts.requireText && (
            <input
              className="input"
              autoFocus
              aria-label={`Type ${opts.requireText} to confirm`}
              placeholder={opts.requireText}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          )}
        </div>
        <footer className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <Button type="button" variant="secondary" autoFocus={!opts.requireText && opts.danger} onClick={() => onAnswer(false)}>
            Cancel
          </Button>
          <Button type="submit" variant={opts.danger ? "danger" : "primary"} disabled={!ready} autoFocus={!opts.requireText && !opts.danger}>
            {opts.confirmLabel ?? "OK"}
          </Button>
        </footer>
      </form>
    </div>
  );
}
