import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

// Who is seen in each shot, and what goes by it (#602): a name over the film, the pictures a graphic may show, and the
// look of what is drawn beside film. Synthetic people.
import { FOOTAGE_EDITOR_SCHEMA, FOOTAGE_EDITOR_SYSTEM_PROMPT } from "@/lib/video/autopilot/footage-choice";
import { GRAPHICS_CHECK_SYSTEM_PROMPT, GRAPHICS_EDITOR_SYSTEM_PROMPT, graphicsEditorInput } from "@/lib/video/autopilot/graphics-choice";
import { placeGraphics, reachOf, type SaidLine, type SceneShown, type ShownGraphic } from "@/lib/video/autopilot/graphics-layout";
import { eventsOffered, picturesIn, picturesOffered } from "@/lib/video/autopilot/graphics-pictures";
import { aloneAmong, aloneIn, namesOf, shotsOnScreen, shotsSeen, timesAlone } from "@/lib/video/autopilot/people-on-screen";
import type { SceneShot } from "@/lib/video/autopilot/picture-layout";
import { TREATMENT_GRAPHICS_ADDENDUM } from "@/lib/video/autopilot/treatment";
import { contrast, brandStyle, luminance } from "@/lib/video/motion/brand";
import { besideFilm, dimOf, lookBesideFilm } from "@/lib/video/motion/film-look";
import { STARTERS } from "@/lib/video/motion/starters";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { DEFAULT_BRAND } from "@/types/brand";
import type { PlannedGraphic } from "@/types/production";
import type { MediaUnderstanding, Moment } from "@/types/understanding";
import { storedMoment } from "./helpers/understanding-fixtures";

const S = 1_000_000;
const FPS = 30;
const SHOTS = Array.from({ length: 30 }, (_, i) => ({ id: `shot${String(i + 1).padStart(3, "0")}`, startUs: i * 4 * S, endUs: (i + 1) * 4 * S }));
const people = (...who: string[]) => who.map((name) => ({ who: name, basis: "named" as const }));
/** A talk of two, a shot each, one of both, and one nobody described; then someone by herself. */
const TALK: Pick<MediaUnderstanding, "mediaId" | "moments" | "shots"> = {
  mediaId: "film",
  shots: SHOTS,
  moments: [
    storedMoment(SHOTS, 1, 0, 3, {
      people: people("Ada Voss", "Rolf Berg"), told: "now", kinds: ["reaction"], seen: "Two people talk on a pier.",
      pictures: [
        { atUs: 2 * S, shows: "Close on Ada, eyes down", use: ["reaction"], means: "" },
        { atUs: 6 * S, shows: "Rolf grips the rail", use: ["reaction", "freeze"], means: "" },
        { atUs: 10 * S, shows: "Ada hands Rolf the lamp", use: ["cutaway"], means: "" },
      ],
    } as Partial<Moment>),
    storedMoment(SHOTS, 2, 4, 4, { people: people("Ada Voss"), told: "now", kinds: ["reaction"], seen: "She rows.", pictures: [{ atUs: 18 * S, shows: "Ada rowing, calm", use: ["reaction"], means: "" }] } as Partial<Moment>),
  ],
};
const shot = (from: number, seconds: number): SceneShot => ({ kind: "film", frames: seconds * FPS, source: { mediaId: "film", inUs: from * S, outUs: (from + seconds) * S } });

describe("who is alone in a picture", () => {
  const [talk] = TALK.moments;
  const who = (shows: string, moment: Pick<Moment, "people" | "told" | "kinds"> = talk) => aloneIn(moment, { shows }, namesOf(TALK));

  it("is the one its note names, and nobody when it tells of anybody else", () => {
    expect([who("Close on Ada, eyes down"), who("Rolf's face, half lit"), who("Close: Ada Voss at the rail")]).toEqual(["Ada Voss", "Rolf Berg", "Ada Voss"]);
    for (const shows of ["Ada and Rolf at the rail", "Ada's lamp on the pier", "A gull reaching towards Ada", "Wide: Ada far out on the ice", "Ada with the crew's queue behind her", "Ada, a man at her side", "Two of them, Ada in front", "A lamp", "Ada from behind"]) expect(who(shows), shows).toBeNull();
    expect(who("Ada looks up", { ...talk, people: [{ who: "Ada Voss", basis: "unknown" }] })).toBeNull();
    // Named in the note, but not known to be in the moment.
    expect(who("Ada looks up", { ...talk, people: people("Rolf Berg") })).toBeNull();
  });

  it("is told shot by shot to whoever puts a name there", () => {
    const shots = [shot(0, 3), shot(5, 2), shot(8, 3), shot(3, 2), { kind: "film", frames: 30, source: { mediaId: "unwatched", inUs: 0, outUs: S } } as SceneShot];
    const text = shotsOnScreen(shots, 0, 1000, [TALK], FPS);
    expect(text).toBe("3.0 s, Ada Voss, alone in the shot: Close on Ada, eyes down; then 2.0 s, Rolf Berg, alone in the shot: Rolf grips the rail; then 3.0 s, who is in the shot is not certain, of Ada Voss and Rolf Berg: Ada hands Rolf the lamp; then 2.0 s, a shot not described by itself, from a moment with Ada Voss and Rolf Berg: Two people talk on a pier.; then 1.0 s, film nobody has described, so who is in it is not known");
    expect(shotsOnScreen(shots, 100, 140, [TALK], FPS)).toContain("2.0 s, Rolf Berg, alone in the shot");
    expect(timesAlone(shotsSeen([shot(1, 2), shot(17, 2), shot(5, 2)], [TALK]))).toEqual([{ from: 0, to: 120, who: "Ada Voss" }, { from: 120, to: 180, who: "Rolf Berg" }]);
  });
});

describe("a name over the film", () => {
  const { design, id, name } = STARTERS.find((s) => s.id === "starter-lower-third")!;
  const label = (who: string): ShownGraphic => {
    const graphic: MotionGraphic = { design, values: { name: who, role: "Harbour pilot" }, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 }, from: { id, name } };
    return { graphic, entry: { id: "g", fromLineId: "l1", toLineId: "l1", basis: "", kind: "lower-third", graphic, why: "" } as PlannedGraphic };
  };
  const said: SaidLine[] = [{ lineId: "l1", text: "She was the pilot", from: 30, to: 90, words: [30, 45, 60, 75] }, { lineId: "l2", text: "and he was not", from: 90, to: 300, words: [90, 105, 120, 135] }];
  const scene = (alone: Array<{ from: number; to: number; who: string }> | null): SceneShown => ({ format: { width: 1920, height: 1080, fps: FPS }, frames: 300, said, clips: [], backgroundId: "", ...(alone ? { people: { known: ["Ada Voss", "Rolf Berg"], alone } } : {}) });

  it("comes with the first shot that shows them alone for long enough to read it, and leaves with it", () => {
    const at = (alone: Array<{ from: number; to: number; who: string }>, who = "Ada") => placeGraphics([label(who)], scene(alone)).placed.map((p) => [p.start, p.duration]);
    expect(at([{ from: 40, to: 70, who: "Ada Voss" }, { from: 100, to: 190, who: "Rolf Berg" }, { from: 190, to: 280, who: "Ada Voss" }])).toEqual([[190, 90]]);
    expect(at([{ from: 100, to: 190, who: "Rolf Berg" }], "Rolf Berg")).toEqual([[100, 90]]);
    // A shot already there when the line begins is used only when no other is.
    expect(at([{ from: 0, to: 120, who: "Ada Voss" }])).toEqual([[30, 90]]);
    expect(at([{ from: 0, to: 120, who: "Ada Voss" }, { from: 130, to: 220, who: "Ada Voss" }])).toEqual([[130, 90]]);
    expect(reachOf(label("Ada").entry, scene([{ from: 190, to: 280, who: "Ada Voss" }]))).toEqual({ from: 190, to: 280 });
  });

  it("introduces nobody long after they were named", () => {
    const late = (from: number) => placeGraphics([label("Ada")], { ...scene([{ from, to: from + 90, who: "Ada Voss" }]), frames: 900 }).placed.length;
    expect([late(90 + 6 * FPS), late(91 + 6 * FPS)]).toEqual([1, 0]);
  });

  it("is left out, and said to be, when nobody of that name is seen alone; a place is named as before", () => {
    const { placed, left } = placeGraphics([label("Ada")], scene([{ from: 100, to: 190, who: "Rolf Berg" }]));
    expect([placed, left]).toEqual([[], [{ name: "Sweep name label", why: "nobody of that name is seen alone for long enough to read it" }]]);
    expect(placeGraphics([label("North pier")], scene([])).placed[0].start).toBe(30);
    // One planned over a line the scene does not say is not a name nobody is seen under.
    const beyond = label("Ada");
    expect(placeGraphics([{ ...beyond, entry: { ...beyond.entry, toLineId: "l9" } }], scene([{ from: 40, to: 200, who: "Ada Voss" }]))).toEqual({ placed: [], left: [] });
    expect(placeGraphics([label("Ada")], scene(null)).placed[0].start).toBe(30);
  });
});

describe("the pictures a graphic may show, by the shot", () => {
  it("are of one person also out of a talk between two", () => {
    expect(picturesOffered(["Ada and Rolf disagree."], [TALK]).map((p) => p.value.frameUs! / S)).toEqual([18]);
    expect(picturesOffered(["Ada and Rolf disagree."], [TALK], new Set(), aloneAmong([TALK])).map((p) => [p.who, p.value.frameUs! / S])).toEqual([["Ada Voss", 2], ["Ada Voss", 18], ["Rolf Berg", 6]]);
  });

  it("are of the events a line cites, for that line only, with who may be in them", () => {
    const events = eventsOffered([{ lineId: "l1", ranges: [{ mediaId: "film", inUs: 0, outUs: 3 * S }] }, { lineId: "l2", ranges: [{ mediaId: "film", inUs: 17 * S, outUs: 18 * S }] }], [TALK], [{ label: "P2" }]);
    expect(events.map((p) => [p.label, p.value.frameUs! / S, p.lineIds])).toEqual([["P3", 6, ["l1"]], ["P4", 2, ["l1"]], ["P5", 18, ["l2"]]]);
    // One left out before leaves a gap in the labels, and none is given twice.
    expect(eventsOffered([{ lineId: "l1", ranges: [{ mediaId: "film", inUs: 0, outUs: 3 * S }] }], [TALK], [{ label: "P1" }, { label: "P3" }]).map((p) => p.label)).toEqual(["P4", "P5"]);
    const line = (id: string) => ({ id, text: "It is said.", seconds: 4, claims: [], asked: true });
    const input = graphicsEditorInput({ instruction: "", scenes: [{ kind: "narrator", sceneId: "s", title: "The pier", lines: [line("l1"), line("l2")], lineIds: ["l1", "l2"], has: [] }], graphics: [], pictures: events, planned: ["contrast: the lamp, lit and unlit"], taken: new Set(), fromFootage: true });
    expect(input).toContain("P5, for L2: Ada rowing, calm (from a moment with Ada Voss)");
    expect(input).toContain("contrast: the lamp, lit and unlit");
    const { design } = STARTERS.find((s) => s.id === "starter-two-events")!;
    const [first, second] = [6, 10].map((at) => ({ mediaId: "film", frameUs: at * S }));
    expect(picturesIn({ design, values: { first, second } }, [TALK], aloneAmong([TALK])).map((p) => p.who)).toEqual(["Rolf Berg, alone", "from a moment with Ada Voss, Rolf Berg, in which only the note says who is in the picture itself"]);
  });
});

describe("a brand's look beside film", () => {
  const fonts = { heading: "Inter", body: "Inter" };
  const cream = { colors: { primary: "#2e2e2e", secondary: "#dde4da", accent: "#c77b5a", background: "#f7f4ef", surface: "#faf8f4" }, fonts };
  const dark = { colors: { primary: "#171b22", secondary: "#f5f1e9", accent: "#f26c44", background: "#171b22", surface: "#252b34" }, fonts };

  it("stands on its darkest colour and is written in its light one where its own background is light", () => {
    const { palette } = brandStyle(lookBesideFilm(cream));
    expect([palette.background, palette.text, palette.accent]).toEqual(["#2e2e2e", "#f7f4ef", "#c77b5a"]);
    // A brand without a dark of its own gets a plain one, never a colour.
    const bright = brandStyle(lookBesideFilm({ ...cream, colors: { ...cream.colors, primary: "#e0442a", secondary: "#ffb24b" } })).palette;
    expect(luminance(bright.background)).toBeLessThan(0.02);
    expect(contrast(bright.background, bright.text)).toBeGreaterThan(7);
    expect(lookBesideFilm(dark)).toBe(dark);
    expect(lookBesideFilm(DEFAULT_BRAND)).toBe(DEFAULT_BRAND);
  });

  it("leaves no light half in what is copied, dims film with its own dark, and changes nothing in the library", () => {
    const of = (id: string) => {
      const { design } = STARTERS.find((s) => s.id === id)!;
      return { brandId: null as string | null, content: { design, values: {}, style: {}, speed: 1 } };
    };
    const before = JSON.stringify(of("starter-says-does"));
    const sides = JSON.stringify(besideFilm(of("starter-says-does"), cream).content.design.layers);
    expect([sides.includes('"fill":"$text"'), sides.includes('"color":"$background"')]).toEqual([false, false]);
    expect(JSON.stringify(of("starter-says-does"))).toBe(before);
    const question = JSON.stringify(besideFilm(of("starter-question"), cream).content.design.layers);
    expect([question.includes("#0b0d12"), question.includes(`${dimOf(cream)}/74`)]).toEqual([false, true]);
    const theirs = { ...of("starter-question"), brandId: "a-brand" };
    expect(besideFilm(theirs, cream)).toBe(theirs);
  });
});

it("asks for a video made before #602 in the very words it was asked in", () => {
  const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  expect([GRAPHICS_EDITOR_SYSTEM_PROMPT, GRAPHICS_CHECK_SYSTEM_PROMPT, FOOTAGE_EDITOR_SYSTEM_PROMPT, TREATMENT_GRAPHICS_ADDENDUM, JSON.stringify(FOOTAGE_EDITOR_SCHEMA)].map(digest)).toEqual(["0cc06a92ce91e1ef", "83899c7c6169d800", "810d6837cef8acd1", "ae9e817f83158a84", "89b950c0557ee8bf"]);
});
