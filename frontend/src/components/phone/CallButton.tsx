"use client";
import { Phone } from "lucide-react";
import { Button, cx } from "@/components/ui";
import { usePhone } from "./PhoneProvider";

/** Calls a number: on the line when the agent has one, else on their own phone. */
export function CallButton({ number, name, label, className }: { number: string; name: string; /** words on the button; without: an icon only */ label?: string; className?: string }) {
  const { call, live } = usePhone();
  if (!number) return null;
  return (
    <Button
      type="button"
      size={label ? "md" : "sm"}
      variant="secondary"
      disabled={!!live && live.state !== "ended"}
      aria-label={`Call ${name}`}
      title={`Call ${number}`}
      className={cx(!label && "!px-2", className)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        call(number);
      }}
    >
      <Phone className="h-4 w-4 text-emerald-600" /> {label}
    </Button>
  );
}
