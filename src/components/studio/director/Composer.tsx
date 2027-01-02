"use client";

/** Where the person writes to Claude (#622), at any time, also while it works. Enter sends, Shift and Enter begins a line. */
import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp } from "lucide-react";

import { DIRECTOR_LIMITS } from "@/lib/video/director/types";

export function Composer({ placeholder, disabled, problem, goesAlong, suggestions, onSend }: {
  placeholder: string;
  disabled: boolean;
  problem: string | null;
  /** What is sent along with the words, shown over the field. */
  goesAlong?: ReactNode;
  suggestions?: readonly string[];
  /** False when it was not sent: the words stay. */
  onSend: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const send = async () => {
    const said = text.trim();
    if (said === "" || disabled) return;
    if (await onSend(said)) setText("");
    field.current?.focus();
  };
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void send();
      }}
    >
      {suggestions && (
        <ul className="mb-3 space-y-1.5 text-[13px]">
          {suggestions.map((s) => (
            <li key={s}>
              <button
                type="button"
                className="w-full rounded-md border border-border px-2.5 py-1.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => {
                  setText(s);
                  field.current?.focus();
                }}
              >
                {s}
              </button>
            </li>
          ))}
        </ul>
      )}
      {goesAlong}
      {problem && (
        <p role="alert" className="mb-1.5 text-xs text-destructive">
          {problem}
        </p>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={field}
          className="field max-h-40 min-h-16 resize-none text-[13.5px]"
          rows={2}
          maxLength={DIRECTOR_LIMITS.message}
          aria-label="Write to Claude"
          placeholder={placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void send();
          }}
        />
        <button type="submit" className="btn btn-primary btn-icon btn-sm" disabled={text.trim() === "" || disabled} aria-label="Send">
          <ArrowUp className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </form>
  );
}
