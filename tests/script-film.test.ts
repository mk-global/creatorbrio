import { describe, expect, it } from "vitest";

// The film a source script shows, settled before it is committed (#513, #581): what gives way to a stretch without a
// picture, what is never touched, and how long the script is then taken to be. The library is synthetic: no film, no model.
import { FOOTAGE } from "./helpers/source-space";
import { dialogueSceneMs } from "@/lib/video/autopilot/scene-length";
import { afterWordsMs, DEFAULT_ROOM, quotedFilm } from "@/lib/video/autopilot/scene-cut";
import { isScriptProposal, type LinePicture, type NarratableClaim, type ScriptProposal } from "@/lib/video/autopilot/script";
import { settleFilm } from "@/lib/video/autopilot/script-film";
import { parseSourceScript, sourceOffer } from "@/lib/video/autopilot/source-script";
import type { SourceRange } from "@/types/production";

const { library, CLIP, COLLECTION, seen, passages } = FOOTAGE;
const S = 1_000_000;
const HOLD_MS = 1_800;
const CLAIMS: NarratableClaim[] = [
  { ref: "C1", id: "claim-door", text: "Someone asks Theo to open the door.", basis: "assessed" },
  { ref: "C2", id: "claim-look", text: "She waits at the door and nobody answers.", basis: "assessed" },
];
const offer = sourceOffer(passages, () => true, (id) => (id === "claim-look" ? [seen] : []));
const says = (picture: object | null = null) => ({ kind: "narrator", role: "point", lines: [{ text: "Someone is standing at the door.", claims: ["C1"], tone: null, pause: null, picture }] });
const plays = (room: number | null) => ({ kind: "dialogue", role: "point", room, lines: [{ claim: "C1", quotation: "Open the door, Theo." }] });
const moment = { kind: "moment", role: "point", claim: "C2", words: null, seconds: 4, purpose: "She waits." };
const held = (claim: string) => says({ kind: "hold", claim, words: null, move: "none", purpose: "The look." });

function parsed(...sections: unknown[]): ScriptProposal {
  const answer = { hooks: [{ text: "Someone is at the door.", technique: "story", rationale: "It starts there." }], chapters: [{ title: "Before", sections: [says()] }, { title: "At the door", sections }] };
  const result = parseSourceScript(answer, CLAIMS, offer, library, COLLECTION, { wpm: 150, targetMs: { min: 1_000, max: 600_000 }, holdMs: HOLD_MS }, { maxDurationMs: 3_600_000, fps: 30 });
  if (!result.ok) throw new Error(result.message);
  return result.proposal;
}
/** Settled where these stretches have no picture, given in microseconds; null is film that cannot be measured. */
async function settle(proposal: ScriptProposal, blank: Array<[number, number]> | null) {
  const before = structuredClone(proposal);
  const clearest: number[][] = [];
  const result = await settleFilm(proposal, library, {
    blankIn: async (film) => blank && blank.map(([inUs, outUs]): SourceRange => ({ mediaId: CLIP, inUs, outUs })).filter((r) => r.inUs < film.outUs && film.inUs < r.outUs),
    clearest: async (moments) => (clearest.push([...moments]), moments[0]),
    each: async (items, work) => { for (const item of items) await work(item); },
    fps: 30,
    holdMs: HOLD_MS,
  });
  expect(proposal).toEqual(before);
  expect(isScriptProposal(JSON.parse(JSON.stringify(result.proposal)), new Set(CLAIMS.map((c) => c.id)))).toBe(true);
  return { ...result, clearest, sections: result.proposal.chapters[1]?.sections ?? [] };
}
const pictureIn = (p: ScriptProposal) => p.chapters[1].sections[0].lines[0].picture as Extract<LinePicture, { kind: "hold" }>;

describe("the film a script shows, settled before it is committed", () => {
  it("changes nothing where all of it has a picture, or none of it can be measured", async () => {
    const proposal = parsed(held("C1"), plays(0), { ...moment, seconds: 2 });
    expect(await settle(proposal, [])).toMatchObject({ proposal, held: 1, moved: 0, unmeasured: 0 });
    expect(await settle(proposal, null)).toMatchObject({ proposal, held: 1, moved: 0, unmeasured: 3 });
  });

  it("holds another moment of the shot, and shows moving film where there is none", async () => {
    const proposal = parsed(held("C1"));
    const { frameUs } = pictureIn(proposal);
    const another = await settle(proposal, [[frameUs - 1_000, frameUs + 1_000]]);
    expect(another.moved).toBe(1);
    expect(another.clearest[0]).not.toContain(frameUs);
    expect(pictureIn(another.proposal).frameUs).toBe(another.clearest[0][0]);
    const none = await settle(proposal, [[frameUs - 5 * S, frameUs + 5 * S]]);
    expect(none.sections[0].lines[0]).toEqual({ text: "Someone is standing at the door.", claimIds: ["claim-door"] });
    expect([none.held, none.moved, none.clearest]).toEqual([1, 1, []]);
  });

  it("keeps a picture chosen by looking at it where it is, unless there is nothing to see", async () => {
    const proposal = parsed(held("C2"));
    const { frameUs } = pictureIn(proposal);
    const kept = await settle(proposal, [[frameUs + 1_000, frameUs + S]]);
    expect([pictureIn(kept.proposal).frameUs, kept.clearest, kept.moved]).toEqual([frameUs, [], 0]);
    expect((await settle(proposal, [[frameUs, frameUs + S]])).sections[0].lines[0].picture).toBeUndefined();
  });

  it("keeps the longest part of a moment with a picture in it, and leaves out one with too little", async () => {
    const proposal = parsed(moment, says());
    const { source } = proposal.chapters[1].sections[0].moment!;
    const cut = await settle(proposal, [[source.inUs - S, source.inUs + 300_000]]);
    expect(cut.sections[0].moment).toEqual({ purpose: "She waits.", source: { ...source, inUs: source.inUs + 300_000 } });
    const middle = (source.inUs + source.outUs) / 2;
    const gone = await settle(proposal, [[middle - 1_000_000, middle + 1_000_000]]);
    expect([gone.sections.map((s) => s.kind), gone.moved]).toEqual([[undefined], 1]);
  });

  it("ends the film after a quotation where a fade begins, and never cuts the words", async () => {
    const proposal = parsed(plays(3), says());
    const [section] = proposal.chapters[1].sections;
    const said = section.lines[0].quote!.range;
    const film = (roomMs: number) => quotedFilm(library, said, { ...DEFAULT_ROOM, afterMs: roomMs });
    const wordsEnd = film(0).outUs;
    const faded = await settle(proposal, [[wordsEnd + 400_000, wordsEnd + 5 * S]]);
    expect(faded.sections[0]).toEqual({ ...section, roomMs: 400, playsMs: dialogueSceneMs([{ range: film(400) }], 30) });
    expect(film(400).outUs).toBeLessThanOrEqual(wordsEnd + 400_000);
    // Black from inside the last word on: the film ends with the word.
    const over = await settle(proposal, [[wordsEnd - 200_000, wordsEnd + 5 * S]]);
    expect(over.sections[0]).toEqual({ ...section, roomMs: 0, playsMs: dialogueSceneMs([{ range: film(0) }], 30) });
    // Black under the words, or before them, is not for this to cut.
    expect(await settle(proposal, [[said.inUs - S, said.inUs + 100_000]])).toMatchObject({ proposal, moved: 0 });
  });

  it("counts the last picture's hold with a quotation that ends the video, also once a moment after it is gone", async () => {
    const proposal = parsed(plays(0), { ...moment, seconds: 2 });
    const { source } = proposal.chapters[1].sections.find((s) => s.moment)!.moment!;
    const { sections } = await settle(proposal, [[source.inUs, source.outUs]]);
    expect(sections.map((s) => s.kind)).toEqual(["dialogue"]);
    const film = quotedFilm(library, sections[0].lines[0].quote!.range, { ...DEFAULT_ROOM, afterMs: sections[0].roomMs! });
    const after = afterWordsMs(library.analysis(CLIP)!, film)!;
    expect(after).toBeLessThan(HOLD_MS);
    expect(sections[0].playsMs).toBe(dialogueSceneMs([{ range: film }], 30) + Math.max(0, HOLD_MS - after));
    expect(sections[0].playsMs).toBeGreaterThan(proposal.chapters[1].sections[0].playsMs!);
  });
});
