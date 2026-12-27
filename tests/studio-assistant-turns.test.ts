/** What the Assistant's panel says of a request that waits, was turned down or was made (#556, #557). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Turns } from "@/components/studio/assistant/Turns";
import type { AssistantTurn } from "@/lib/video/assistant/types";
import { followLabel } from "@/lib/video/studio/assistant";

const turn = (over: Partial<AssistantTurn>): AssistantTurn => ({ id: "t1", at: "2026-01-01T00:00:00.000Z", asked: "Give it room", about: null, state: "changed", stage: null, reply: "I put two seconds of quiet there.", changes: ["2 seconds of quiet after “The bread waits”"], missed: [], narration: null, asks: null, lesson: null, changeSetId: null, error: null, ...over });
const shown = (t: AssistantTurn) => renderToStaticMarkup(createElement(Turns, { turns: [t], undoable: null, brandId: "default", following: null, disabled: false, busy: false, onAnswer: () => undefined }));

describe("what the Assistant's panel says (#556, #557)", () => {
  it("never tells as done what still waits for a yes, or got a no", () => {
    const asking = shown(turn({ state: "asking", asks: "You edited “The oven” by hand." }));
    expect(asking).not.toContain("I put two seconds");
    expect(asking).toContain("Nothing has changed yet. This would be done:");
    expect(asking).toContain("2 seconds of quiet after");
    const declined = shown(turn({ state: "declined" }));
    expect(declined).not.toContain("I put two seconds");
    expect(declined).toContain("Left as it was.");
    expect(shown(turn({}))).toContain("I put two seconds of quiet there.");
    expect(shown(turn({ state: "answered", changes: [], reply: "Which scene do you mean?" }))).toContain("Which scene do you mean?");
  });

  it("does not promise the finished video while an undo has paused it", () => {
    const run = { active: false, renderDue: true as const, progress: null };
    expect(followLabel({ ...run, state: "paused_for_history" } as never, true)).toMatch(/after your next change, or when you press Continue/);
    expect(followLabel({ ...run, state: "idle" } as never, true)).toMatch(/once you stop editing/);
  });
});
