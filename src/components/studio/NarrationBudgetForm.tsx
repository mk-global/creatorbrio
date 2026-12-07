"use client";

/**
 * The automatic run's narration budget (#348): how many characters the
 * narration engine has counted against the person's cap, those possibly
 * charged apart (#366), and a form to set the cap. Without a cap nothing is narrated, because narration spends the
 * person's provider credits; the run then makes the silent version and says so.
 */
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { MAX_NARRATION_CHARACTERS } from "@/lib/video/autopilot/budget-limits";
import type { AutopilotRunView } from "@/lib/video/studio/types";

const count = (n: number) => n.toLocaleString("en-US");

/** The summary line's narration part: characters charged of the cap, or that none is set. Possibly charged ones are said apart (`possiblyChargedSummary`). */
export function narrationSummary(budget: AutopilotRunView["budget"]): string {
  if (budget.narrationCapCharacters === null) return budget.narrationCharacters > 0 ? `Narration ${count(budget.narrationCharacters)} characters, no cap` : "No narration budget";
  return `Narration ${count(budget.narrationCharacters)} of ${count(budget.narrationCapCharacters)} characters`;
}

/**
 * The summary line's possibly charged narration (#366): characters of takes
 * whose outcome is unknown, which the provider may have billed. They count
 * against the cap, and are never folded into what was charged; null when none.
 */
export function possiblyChargedSummary(budget: Pick<AutopilotRunView["budget"], "narrationUncertainCharacters">): string | null {
  const n = budget.narrationUncertainCharacters ?? 0;
  return n > 0 ? `${count(n)} possibly charged` : null;
}

/** Characters counted against the narration cap: charged and possibly charged. */
const counted = (budget: AutopilotRunView["budget"]) => budget.narrationCharacters + (budget.narrationUncertainCharacters ?? 0);

export function NarrationBudgetForm({
  budget,
  busy,
  enabled,
  set,
  say,
}: {
  budget: AutopilotRunView["budget"];
  busy: boolean;
  enabled: boolean;
  set: (characters: number) => Promise<string | null>;
  say: (text: string | null) => void;
}) {
  const [value, setValue] = useState("");
  const id = useId();

  async function submit() {
    const characters = Number(value.trim());
    if (!Number.isSafeInteger(characters) || characters < Math.max(1, counted(budget)) || characters > MAX_NARRATION_CHARACTERS) {
      say(`Choose a whole number of characters from ${count(Math.max(1, counted(budget)))} to ${count(MAX_NARRATION_CHARACTERS)}.`);
      return;
    }
    const refused = await set(characters);
    say(refused);
    if (!refused) setValue("");
  }

  return (
    <form
      className="mt-2 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={`${id}-narration`} className="text-xs text-muted-foreground">
        Narration (characters)
      </label>
      <input
        id={`${id}-narration`}
        inputMode="numeric"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={budget.narrationCapCharacters === null ? "None" : String(budget.narrationCapCharacters)}
        disabled={!enabled}
        className="h-8 w-24 rounded-md border border-border bg-surface px-2 text-xs tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <Button type="submit" variant="outline" size="sm" disabled={busy || !enabled || value.trim() === ""}>
        Set narration budget
      </Button>
    </form>
  );
}
