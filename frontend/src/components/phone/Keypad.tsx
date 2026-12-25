"use client";
import { cx } from "@/components/ui";

const KEYS = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"], ["*", ""], ["0", "+"], ["#", ""]] as const;

export function Keypad({ onKey, className }: { onKey: (key: string) => void; className?: string }) {
  return (
    <div className={cx("grid grid-cols-3 gap-2", className)}>
      {KEYS.map(([k, letters]) => (
        <button key={k} type="button" aria-label={k} onClick={() => onKey(k)} className="flex h-12 flex-col items-center justify-center rounded-lg bg-slate-100 text-slate-900 hover:bg-slate-200 active:bg-slate-300">
          <span className="text-lg font-semibold leading-none">{k}</span>
          {letters && <span className="mt-0.5 text-[10px] leading-none text-slate-500">{letters}</span>}
        </button>
      ))}
    </div>
  );
}
