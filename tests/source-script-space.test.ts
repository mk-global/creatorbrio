import { describe, expect, it } from "vitest";

// Where nobody speaks in a source script (#555): a silence after a line, how long the film stays after a quotation, and a
// moment that plays by itself. What the writer asks for, where in the footage it falls, how long the script is then taken
// to be, and the scenes it becomes. The library is the synthetic fixture: no model and no film.
import { FOOTAGE } from "./helpers/source-space";
import { scriptBudget, scriptOps, expectedSectionMs, isScriptProposal, type NarratableClaim, type ScriptProposal } from "@/lib/video/autopilot/script";
import { DEFAULT_DIRECTION, DEFAULT_ROOM, wordlessAround } from "@/lib/video/autopilot/scene-cut";
import { snapRange } from "@/lib/video/library/composition";
import { expectedSceneMs } from "@/lib/video/autopilot/scene-length";
import { parseSourceScript, SOURCE_SCRIPT_SYSTEM_PROMPT, sourceOffer, sourceScriptInput } from "@/lib/video/autopilot/source-script";
import { storyReviewInput } from "@/lib/video/autopilot/story-review";
import { joinTailMs } from "@/lib/video/autopilot/narration";
import { applyChangeSet } from "@/lib/video/production/changes";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { Production } from "@/types/production";

const { library, CLIP, COLLECTION, seen, passages } = FOOTAGE;
const S = 1_000_000;
const AT = "2026-12-25T00:00:00.000Z";
const CLAIMS: NarratableClaim[] = [
  { ref: "C1", id: "claim-door", text: "Someone asks Theo to open the door.", basis: "assessed" },
  { ref: "C2", id: "claim-look", text: "She waits at the door and nobody answers.", basis: "assessed" },
];
const offer = sourceOffer(passages, () => true, (id) => (id === "claim-look" ? [seen] : []));
const BUDGET = { wpm: 150, targetMs: { min: 1_000, max: 600_000 } };
const says = (...lines: Array<{ text: string; tone?: string; pause?: number | null }>) => ({ kind: "narrator", role: "point", lines: lines.map((l) => ({ claims: [], tone: null, pause: null, picture: null, ...l })) });
const plays = (room: number | null) => ({ kind: "dialogue", role: "point", room, lines: [{ claim: "C1", quotation: "Open the door, Theo." }] });
const moment = (more: object = {}) => ({ kind: "moment", role: "point", claim: "C2", words: null, seconds: 2, purpose: "She waits.", ...more });
const answer = (first: unknown[], second: unknown[] = [says({ text: "And that is where it ends, for now." })]) => ({
  hooks: [{ text: "Someone is at the door.", technique: "story", rationale: "It starts there." }],
  chapters: [{ title: "At the door", sections: first }, { title: "After", sections: second }],
});
function parsed(output: unknown): ScriptProposal {
  const result = parseSourceScript(output, CLAIMS, offer, library, COLLECTION, BUDGET, { maxDurationMs: 3_600_000, fps: 30 });
  if (!result.ok) throw new Error(result.message);
  // What is bought can always be committed later, from the record, as it was.
  expect(isScriptProposal(JSON.parse(JSON.stringify(result.proposal)), new Set(CLAIMS.map((c) => c.id)))).toBe(true);
  return result.proposal;
}
const sections = (p: ScriptProposal) => p.chapters.flatMap((c) => c.sections);
const LINE = "Someone is standing at the door.";

describe("the room a source script asks for", () => {
  it("keeps the silence after a line inside its limits, and none for an ordinary breath", () => {
    const [section] = sections(parsed(answer([says({ text: LINE, pause: 2.5 }, { text: "She knocks.", pause: null }, { text: "She waits.", pause: 30 }, { text: "Still nothing.", pause: 0 })])));
    expect(section.lines.map((l) => l.pauseMs)).toEqual([2_500, undefined, 4_000, undefined]);
  });

  it("counts silences, the film kept after a quotation, and moments in the script's length", () => {
    const length = (...first: unknown[]) => sections(parsed(answer(first))).slice(0, -1).reduce((sum, s) => sum + expectedSectionMs(s, 150, 30), 0);
    const line = length(says({ text: LINE }));
    // The breath every section's estimate already has is not counted twice.
    expect(length(says({ text: LINE, pause: 2.4 })) - line).toBe(2_000);
    const at = (room: number | null) => length(says({ text: LINE }), plays(room)) - line;
    expect(at(2) - at(0)).toBeCloseTo(2_000, -2);
    expect(at(null)).toBeGreaterThan(at(0));
    expect(length(says({ text: LINE }), moment()) - line).toBeCloseTo(2_000, -2);
    // Outside its target it is refused, and what fills the time besides words is named.
    const long = parseSourceScript(answer([says({ text: LINE, pause: 4 }), plays(3)]), CLAIMS, offer, library, COLLECTION, { wpm: 150, targetMs: { min: 1_000, max: 5_000 } }, { maxDurationMs: 3_600_000, fps: 30 });
    expect(long.ok ? "" : long.message).toContain("seconds of quoted footage, wordless moments and silence");
  });

  it("counts the last picture's hold, so a Reel written to its limit still fits once it is narrated", () => {
    const reel = { ...newAutopilotProduction({ id: "auto-reel", name: "Reel", at: AT, format: "instagram-reel", instruction: "She waits at the door", fromCollection: true }) };
    reel.brief = { ...reel.brief, targetDurationMs: { min: 75_000, max: 90_000 } };
    const rate = { wpm: 150, takes: 0 } as never;
    const ending = DEFAULT_DIRECTION.ending;
    const [plain, held] = [scriptBudget(reel, rate), scriptBudget(reel, rate, ending)];
    // 1.4 seconds beyond the breath every section keeps, at 2.5 words a second.
    expect(plain.acceptedWords.max - held.acceptedWords.max).toBeGreaterThanOrEqual(3);
    const words = (n: number) => Array.from({ length: n }, () => "door").join(" ") + ".";
    const written = (total: number) => {
      const lines = Array.from({ length: held.sections }, (_, i) => says({ text: words(Math.floor(total / held.sections) + (i < total % held.sections ? 1 : 0)) }));
      return parseSourceScript(answer(lines.slice(0, 3), lines.slice(3)), CLAIMS, offer, library, COLLECTION, held, { maxDurationMs: 90_000, fps: 30 });
    };
    expect(written(held.acceptedWords.max).ok).toBe(true);
    expect(written(plain.acceptedWords.max).ok).toBe(false);
  });

  it("counts the hold in the last scene before its narration is bought, and a pause its last line asks for in its place", () => {
    const line = (id: string) => ({ id, text: "And that is where it ends, for now.", claimIds: [], speaker: "narrator" });
    const scene = (id: string, lineId: string, cut?: object) => ({ id, scriptLineIds: [lineId], ...(cut ? { cut } : {}) });
    const doc = (direction?: object, cut?: object) => ({ script: { sections: [{ id: "sec-1", lines: [line("a"), line("b")] }] }, storyboard: { structure: direction ? { direction } : {}, scenes: [scene("s1", "a"), scene("s2", "b", cut)] } }) as unknown as Production;
    const ms = (d: Production) => d.storyboard!.scenes.map((s) => expectedSceneMs(d, s, new Set(), 150));
    const [plain] = ms(doc());
    expect(ms(doc(DEFAULT_DIRECTION))).toEqual([plain, plain + 1_400]);
    expect(ms(doc(DEFAULT_DIRECTION, { pauses: [{ lineId: "b", ms: 1_000 }] }))).toEqual([plain, plain + 600]);
  });

  it("plays a moment where nobody speaks, inside what is seen, and leaves out one it cannot place without refusing the script", () => {
    const [, played] = sections(parsed(answer([says({ text: LINE }), moment()])));
    const { source } = played.moment!;
    expect([played.kind, played.lines, source.mediaId]).toEqual(["moment", [], CLIP]);
    expect(source.outUs - source.inUs).toBeCloseTo(2 * S, -5);
    for (const w of library.analysis(CLIP)!.transcript.words) expect(w.endUs <= source.inUs || w.startUs >= source.outUs, w.text).toBe(true);
    expect(source.inUs >= seen.moment.startUs && source.outUs <= seen.moment.endUs).toBe(true);
    const kinds = (first: unknown[]) => sections(parsed(answer(first))).map((s) => s.kind ?? "narrator");
    // A claim that rests on nothing seen, the film a quotation keeps after it, and the same moment twice.
    expect(kinds([says({ text: LINE }), moment({ claim: "C1" })])).toEqual(["narrator", "narrator"]);
    expect(kinds([says({ text: LINE }), moment(), plays(3)])).toEqual(["narrator", "dialogue", "narrator"]);
    expect(kinds([says({ text: LINE }), moment(), moment()])).toEqual(["narrator", "moment", "narrator"]);
  });

  const FORMAT = { maxDurationMs: 3_600_000, fps: 30 };
  const read = (output: unknown, budget: Parameters<typeof parseSourceScript>[5] = BUDGET) => parseSourceScript(output, CLAIMS, offer, library, COLLECTION, budget, FORMAT);
  const total = (p: ScriptProposal) => sections(p).reduce((sum, s) => sum + expectedSectionMs(s, 150, 30), 0);

  it("joins a chapter in which nothing is said to the one beside it, and refuses only a script that says nothing", () => {
    const chapters = (p: ScriptProposal) => p.chapters.map((c) => [c.title, c.sections.map((s) => s.kind ?? "narrator")]);
    expect(chapters(parsed(answer([says({ text: LINE })], [moment()])))).toEqual([["At the door", ["narrator", "moment"]]]);
    expect(chapters(parsed(answer([moment()])))).toEqual([["After", ["moment", "narrator"]]]);
    // One that could not be placed leaves an empty chapter, which goes; a chapter with no room left leaves the moment out.
    expect(chapters(parsed(answer([says({ text: LINE })], [moment({ claim: "C1" })])))).toEqual([["At the door", ["narrator"]]]);
    const full = Array.from({ length: 4 }, () => says({ text: LINE }));
    expect(chapters(parsed(answer(full, [moment()])))).toEqual([["At the door", full.map(() => "narrator")]]);
    const silent = read(answer([moment()], [moment({ claim: "C1" })]));
    expect(silent.ok ? "" : silent.message).toContain("no section that says anything");
  });

  it("does not refuse a script as too short for the time a moment could not be given", () => {
    const first = (m: object) => answer([says({ text: LINE }, { text: LINE }), m]);
    // Two seconds of quiet where eight were asked for, and none for something nobody saw.
    for (const m of [moment({ seconds: 8 }), moment({ claim: "C1", seconds: 8 })]) {
      const length = total(parsed(first(m)));
      const placed = sections(parsed(first(m))).find((s) => s.moment)?.moment!.source;
      const lost = 8_000 - (placed ? Math.round((placed.outUs - placed.inUs) / 1000) : 0);
      expect(lost).toBeGreaterThan(3_000);
      expect(read(first(m), { wpm: 150, targetMs: { min: length + lost - 100, max: 600_000 } }).ok).toBe(true);
      expect(read(first(m), { wpm: 150, targetMs: { min: length + lost + 100, max: 600_000 } }).ok).toBe(false);
    }
  });

  it("does not refuse a script as too short for the room a quotation's film could not give, as where people talk quickly", () => {
    const first = answer([says({ text: LINE }), plays(3), says({ text: LINE })]);
    const kept = sections(parsed(first))[1].playsMs!;
    // The whole sentence, half a second before it and three after: what the writer is told to leave.
    const said = snapRange(library, passages[0].passages[0].span.range);
    const lost = Math.round((said.outUs - said.inUs) / 1000) + DEFAULT_ROOM.beforeMs + 3_000 - kept;
    expect(lost).toBeGreaterThan(500);
    const length = total(parsed(first));
    expect(read(first, { wpm: 150, targetMs: { min: length + lost - 200, max: 600_000 } }).ok).toBe(true);
    expect(read(first, { wpm: 150, targetMs: { min: length + lost + 200, max: 600_000 } }).ok).toBe(false);
  });

  it("replaces a moment's purpose that cannot be kept, and never refuses the script for it", () => {
    for (const purpose of ["She waits.\nNobody comes.", "She\twaits.", "wait ".repeat(60), ""]) {
      expect(sections(parsed(answer([says({ text: LINE }), moment({ purpose })]))).map((s) => s.moment?.purpose ?? null)).toEqual([null, "Lets the footage speak", null]);
    }
  });

  it("counts what the last picture is held for after a quotation, and nothing after a moment", () => {
    const held = { ...BUDGET, holdMs: 1_800 };
    const ends = (last: unknown, budget = held) => {
      const result = read(answer([says({ text: LINE })], [says({ text: LINE }), last]), budget);
      if (!result.ok) throw new Error(result.message);
      return result.proposal;
    };
    const plain = (last: unknown) => total(ends(last, { ...BUDGET, holdMs: 0 }));
    // The film stays for its room; the rest of the hold is a held picture, in the length its scene is planned at.
    expect(total(ends(plays(null))) - plain(plays(null))).toBe(1_800 - DEFAULT_ROOM.afterMs);
    expect(total(ends(plays(0))) - plain(plays(0))).toBe(1_800);
    // Where another line of the film follows before the room asked for is over, what the film really keeps counts.
    const kept = ends(plays(3)).chapters[1].sections[1].playsMs! - ends(plays(0)).chapters[1].sections[1].playsMs!;
    expect(kept).toBeGreaterThan(300);
    expect(kept).toBeLessThan(1_200);
    expect(total(ends(moment()))).toBe(plain(moment()));
    const exact = { ...held, targetMs: { min: 1_000, max: plain(moment()) } };
    expect(read(answer([says({ text: LINE })], [says({ text: LINE }), moment()]), exact).ok).toBe(true);
  });

  it("tells the writer to count a pause as the check does", () => {
    expect(SOURCE_SCRIPT_SYSTEM_PROMPT).toContain("each second of a line's pause beyond the first 0.4, take");
    expect(SOURCE_SCRIPT_SYSTEM_PROMPT).toContain("Both already leave 1.8 seconds of silence at the very end");
    expect(SOURCE_SCRIPT_SYSTEM_PROMPT).toContain("at least one of them a narrator or a dialogue section");
  });

  it("finds the nearest quiet stretch, never starting or ending on a flash of another shot", () => {
    const analysis = library.analysis(CLIP)!;
    const within = { inUs: 0, outUs: 24 * S };
    // Said at 16.4 s: a cut at 16 s is too near the words' start to begin a stretch across it.
    const near = wordlessAround(analysis, within, 15 * S, 10 * S, 1.5 * S, [])!;
    expect(near.outUs).toBe(16 * S);
    expect(wordlessAround(analysis, within, 15 * S, 2 * S, 1.5 * S, [{ inUs: 13 * S, outUs: 16 * S }])!.inUs).toBeGreaterThanOrEqual(16 * S);
    expect(wordlessAround(analysis, { inUs: 4 * S, outUs: 7 * S }, 5 * S, 2 * S, 1.5 * S, [])).toBeNull();
  });
});

describe("the plan it becomes", () => {
  const start = newAutopilotProduction({ id: "auto-space", name: "Space", at: AT, format: "youtube", instruction: "She waits at the door", fromCollection: true });
  function committed(proposal: ScriptProposal): Production {
    const doc = structuredClone(start);
    doc.research = null;
    for (const s of sections(proposal)) for (const l of s.lines) l.claimIds = [];
    const ops = scriptOps(proposal, 150, { fps: 30, present: new Set([CLIP]) }).filter((op) => op.op !== "addMedia");
    const withMedia = { ...doc, media: [{ mediaId: CLIP, role: "a-roll" as const, label: "Film" }] } as Production;
    const applied = applyChangeSet(withMedia, { id: "cs-1", baseRevision: withMedia.revision, at: AT, by: "user", summary: "Script", ops } as never, { mediaExists: () => true } as never);
    expect((applied as { status: string }).status, JSON.stringify(applied).slice(0, 600)).toBe("applied");
    return (applied as unknown as { doc?: Production; production?: Production; current?: Production }).doc ?? (applied as unknown as { production: Production }).production;
  }

  it("makes a moment a scene of its own between its neighbours, and pauses and room part of their scenes", () => {
    const doc = committed(parsed(answer([says({ text: LINE, pause: 2 }), moment(), plays(0), says({ text: "Nobody comes." })])));
    const scenes = doc.storyboard!.scenes;
    expect(scenes.map((s) => [s.id, s.scriptLineIds])).toEqual([["scene-1", ["line-1"]], ["scene-2", []], ["scene-3", ["line-2"]], ["scene-4", ["line-3"]], ["scene-5", ["line-4"]]]);
    expect(scenes[0].cut).toEqual({ pauses: [{ lineId: "line-1", ms: 2_000 }] });
    expect(scenes[1].cut?.moment?.mediaId).toBe(CLIP);
    expect(scenes[2].cut).toEqual({ room: { beforeMs: 500, afterMs: 0 } });
    expect(scenes[3].cut).toBeUndefined();
    expect(doc.script!.chapters!.map((c) => c.sectionIds)).toEqual([["sec-1", "sec-3", "sec-4"], ["sec-5"]]);
    // The narrator leaves the film the same short silence before a moment as before a quotation.
    expect(joinTailMs(doc, "scene-1")).toBe(joinTailMs({ ...doc, storyboard: { ...doc.storyboard!, scenes: [scenes[0], scenes[2]] } }, "scene-1"));
  });

  it("carries a tone into the chapter's next narrated scene, whose take is made by itself, and not into the next chapter", () => {
    const doc = committed(parsed(answer([says({ text: LINE, tone: "tense" }, { text: "She knocks." }), moment(), says({ text: "Nobody comes." }, { text: "She laughs.", tone: "amused" }), says({ text: "Then she goes." })])));
    const tones = doc.script!.sections.map((s) => s.lines.map((l) => l.delivery?.tone ?? null));
    expect(tones).toEqual([["tense", null], ["tense", "amused"], ["amused"], [null]]);
  });
});

describe("what the models are told of it", () => {
  const doc = newAutopilotProduction({ id: "auto-space", name: "Space", at: AT, format: "youtube", instruction: "She waits at the door", fromCollection: true });
  const budget = scriptBudget(doc, { wpm: 150, takes: 0 } as never);

  it("works the creator's preferred balance out in words and seconds, only where they have one", () => {
    const plain = sourceScriptInput(doc, "Harbour", CLAIMS, offer, budget);
    expect(plain).not.toContain("preferredSeconds");
    const theirs = { ...doc, brief: { ...doc.brief, playbook: { mix: { dialogueSeconds: 60, breathingSeconds: 30 }, lessons: [] } } } as unknown as Production;
    expect(sourceScriptInput(theirs, "Harbour", CLAIMS, offer, budget)).toMatch(/about \d+ narrator words, \d+ seconds of the footage's own words, and \d+ seconds in which nobody speaks/);
  });

  it("shows the story editor each silence, each moment and how long the film stays", () => {
    const input = storyReviewInput(doc, "Harbour", CLAIMS, parsed(answer([says({ text: LINE, pause: 2 }), moment(), plays(0)])), budget);
    expect(input).toContain("Then a silence of 2.0 seconds.");
    expect(input).toMatch(/the footage plays for about 2\.0 seconds with nobody speaking:/);
    expect(input).toContain("The film then leaves the scene at once.");
    expect(storyReviewInput(doc, "Harbour", CLAIMS, parsed(answer([says({ text: LINE }), plays(2.5)])), budget)).toContain("The film then stays on the scene for up to 2.5 seconds.");
  });
});
