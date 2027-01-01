"use client";

/** What the video has used of what it may use (#622), and allowing it more, which also goes on with the work. */
import { useId, useState } from "react";

import { MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS } from "@/lib/video/autopilot/budget-limits";
import type { DirectorView } from "@/lib/video/director/types";
import { spentWords, type WorkAction } from "@/lib/video/studio/director";

/** A number as typed, or null when it is not one in range. */
const amount = (typed: string, max: number): number | null => {
  const n = Number(typed.replace(/[,$\s]/g, ""));
  return typed.trim() !== "" && Number.isFinite(n) && n > 0 && n <= max ? n : null;
};

export function Allowances({ view, disabled, onContinue }: { view: DirectorView; disabled: boolean; onContinue: (action: WorkAction) => Promise<boolean> }) {
  const id = useId();
  const [usd, setUsd] = useState("");
  const [characters, setCharacters] = useState("");
  const more = Math.min(MAX_BUDGET_USD, Math.ceil(view.spent.allowanceUsd * 1.5));
  const allowanceUsd = usd.trim() === "" ? (view.held?.code === "allowance" ? more : null) : amount(usd, MAX_BUDGET_USD);
  const narrationCharacters = characters.trim() === "" ? null : amount(characters, MAX_NARRATION_CHARACTERS);
  const wrong = (usd.trim() !== "" && (allowanceUsd === null || allowanceUsd <= view.spent.usd)) || (characters.trim() !== "" && (narrationCharacters === null || !Number.isInteger(narrationCharacters)));
  const nothing = allowanceUsd === null && narrationCharacters === null;
  return (
    <form
      className="mt-3 space-y-3 text-[13px]"
      onSubmit={(e) => {
        e.preventDefault();
        if (wrong || nothing) return;
        void onContinue({ action: "continue", ...(allowanceUsd === null ? {} : { allowanceUsd }), ...(narrationCharacters === null ? {} : { narrationCharacters }) }).then((done) => {
          if (!done) return;
          setUsd("");
          setCharacters("");
        });
      }}
    >
      {spentWords(view).map((line) => (
        <p key={line} className="text-graphite">{line}</p>
      ))}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor={`${id}-usd`} className="mb-1 block text-xs font-semibold">Claude may use (USD)</label>
          <input id={`${id}-usd`} data-allowance className="field num w-28" inputMode="decimal" autoComplete="off" placeholder={String(more)} value={usd} onChange={(e) => setUsd(e.target.value)} />
        </div>
        {view.narration && (
          <div>
            <label htmlFor={`${id}-characters`} className="mb-1 block text-xs font-semibold">Narration (characters)</label>
            <input id={`${id}-characters`} className="field num w-32" inputMode="numeric" autoComplete="off" placeholder={view.narration.cap.toLocaleString("en-US")} value={characters} onChange={(e) => setCharacters(e.target.value)} />
          </div>
        )}
        <button type="submit" className="btn btn-primary btn-sm" disabled={disabled || wrong || nothing}>Allow and continue</button>
      </div>
      {wrong && <p role="alert" className="text-xs text-alert">Type a whole new amount, more than what is used: at most ${MAX_BUDGET_USD}, and at most {MAX_NARRATION_CHARACTERS.toLocaleString("en-US")} characters.</p>}
    </form>
  );
}
