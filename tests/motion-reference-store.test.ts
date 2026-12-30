/** What is kept of a reference video when it has been studied often (#529). */
import { describe, expect, it } from "vitest";

import { addAnimations, KEPT, newAnimation, type StoredReference } from "@/lib/video/motion/reference-store";

const animation = (n: number, graphicId: string | null) => ({ ...newAnimation({ startUs: n * 1_000_000, endUs: (n + 1) * 1_000_000 }, null), id: `animation-${n}`, graphicId });
const holding = (animations: StoredReference["animations"]) => ({ animations }) as StoredReference;
const ids = (reference: StoredReference) => reference.animations.map((a) => a.id);

describe("the animations kept of one video", () => {
  it("never lets go of one a graphic was made from, however many there are", () => {
    const reference = holding(Array.from({ length: KEPT }, (_, n) => animation(n, `graphic-${n}`)));
    const before = ids(reference);
    addAnimations(reference, [animation(100, null), animation(101, null)]);
    expect(ids(reference)).toEqual([...before, "animation-100", "animation-101"]);
  });

  it("lets go of the oldest without a graphic first, and only as many as are too many", () => {
    const reference = holding(Array.from({ length: KEPT }, (_, n) => animation(n, n === 1 || n === 3 || n === 5 ? null : `graphic-${n}`)));
    addAnimations(reference, [animation(100, null), animation(101, null)]);
    expect(reference.animations).toHaveLength(KEPT);
    expect(ids(reference)).not.toContain("animation-1");
    expect(ids(reference)).not.toContain("animation-3");
    expect(ids(reference)).toEqual(expect.arrayContaining(["animation-0", "animation-5", "animation-100", "animation-101"]));
  });

  it("never lets go of what a search found and has still to make, though a study adds one more meanwhile (#530)", () => {
    const reference = holding(Array.from({ length: KEPT }, (_, n) => animation(n, n < 4 ? null : `graphic-${n}`)));
    reference.search = { count: 2, ask: "", looked: true, found: ["animation-0", "animation-1", "animation-2"] } as StoredReference["search"];
    reference.animations[1].problem = { code: "failed", message: "It could not be made." };
    addAnimations(reference, [animation(100, null), animation(101, null), animation(102, null)]);
    expect(ids(reference)).toEqual(expect.arrayContaining(["animation-0", "animation-2", "animation-100", "animation-101", "animation-102"]));
    // One that could not be made is over, and one no search waits for may go.
    expect(ids(reference)).not.toContain("animation-1");
    expect(ids(reference)).not.toContain("animation-3");
  });

  it("never lets go of anything a search for all graphics found, nor of what the person studied for it (#606)", () => {
    const mine = Array.from({ length: 5 }, (_, n) => animation(200 + n, null));
    const reference = holding([...mine]);
    const found = Array.from({ length: KEPT + 20 }, (_, n) => ({ ...animation(n, null), ofAll: true as const }));
    reference.search = { count: null, ask: "", brandId: null, looked: true, found: found.map((a) => a.id) };
    addAnimations(reference, found);
    reference.animations[10].problem = { code: "failed", message: "It could not be made." };
    addAnimations(reference, [animation(100, null)]);
    addAnimations(reference, [animation(101, null)]);
    expect(ids(reference)).toEqual([...mine, ...found].map((a) => a.id).concat("animation-100", "animation-101"));
  });
});
