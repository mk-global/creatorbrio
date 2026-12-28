import { describe, expect, it } from "vitest";

// What a brand's videos teach about its motion graphics (#531): two videos the person corrected the same way say how the
// next one starts, and nothing less does. Every correction goes through the real engine.
import { playbookFacts, playbookProblem, playbookSnapshot, withLearned, withPlaybookJudgeRule, withPlaybookRule } from "@/lib/video-playbook";
import { briefPart } from "@/lib/video/autopilot/source-research";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { learnedGraphics } from "@/lib/video/motion/learned";
import type { LibraryGraphic } from "@/lib/video/motion/library-types";
import { applyToHistory, createHistory, undo } from "@/lib/video/production/changes";
import type { LearnedPreference, VideoPlaybook } from "@/types/playbook";
import type { Production } from "@/types/production";
import { edited, graphicsVideo, remove, set, type GraphicsVideo } from "./helpers/graphics-videos";

let made = 0;
const video = (over: Partial<GraphicsVideo> = {}): Production => graphicsVideo({ id: `video-${++made}`, name: `Path ${made}`, brandId: "brand-1", hour: made, graphics: ["lower-third", "statistic", "quote"], ...over });
const faster = (doc: Production) => set(doc, 1, { speed: 1.3 });
const slower = (doc: Production) => set(doc, 1, { speed: 0.8 });
/** What is learned, without the names. */
const said = (...videos: Production[]) => learnedGraphics(videos).map((l) => (l.setting === "kinds" ? `no ${l.kind}` : `${l.setting} ${l.value}`));

describe("what two videos teach", () => {
  it("is a pace, a size or a kind, with the names of both, the newer first", () => {
    const [one, two] = [video(), video()].map((doc) => remove(set(set(doc, 2, { speed: 1.4 }), 1, { scale: 0.8 }), 3));
    const from = [two.name, one.name];
    const expected = [{ setting: "pace", value: "faster", from }, { setting: "size", value: "smaller", from }, { setting: "kinds", kind: "quote", value: "never", from }];
    expect(learnedGraphics([one, two])).toEqual(expected);
    expect(learnedGraphics([two, one])).toEqual(expected);
    expect(said(...[video(), video()].map((doc) => set(slower(doc), 1, { scale: 1.2 })))).toEqual(["pace slower", "size larger"]);
  });

  it("is nothing from one video, however much the person corrected there", () => {
    let doc = video({ graphics: ["lower-third", "lower-third", "statistic", "quote", "quote"] });
    for (const n of [1, 2, 3]) doc = set(doc, n, { speed: 1.5 });
    doc = remove(remove(doc, 4), 5);
    expect(said(doc)).toEqual([]);
    expect(said(video(), doc, video())).toEqual([]);
    expect(said(doc, faster(video()))).toEqual(["pace faster"]);
  });

  it("is nothing where they disagree, or where one was changed both ways", () => {
    expect(said(faster(video()), slower(video()))).toEqual([]);
    const both = set(faster(video()), 2, { speed: 0.7 });
    expect(said(faster(video()), both)).toEqual([]);
    // One that went both ways has no say, and does not stand between two that agree.
    const [first, mixed, last] = [faster(video()), set(faster(video()), 2, { speed: 0.7 }), faster(video())];
    expect(said(first, mixed, last)).toEqual(["pace faster"]);
  });

  it("goes by the newest two that have a say, and one nobody corrected has none on pace and size", () => {
    const [a, b, c, d] = [faster(video()), faster(video()), video(), slower(video())];
    expect(said(a, b, c)).toEqual(["pace faster"]);
    expect(said(a, b, c, d)).toEqual([]);
    expect(said(a, b, c, d, slower(video()))).toEqual(["pace slower"]);
  });

  it("is never that a kind is unwanted while one of it was kept, in the video or in a newer one", () => {
    const two = (doc: Production) => remove(doc, 1);
    expect(said(...[video(), video()].map((doc) => two(remove(doc, 3))))).toEqual(["no lower-third", "no quote"]);
    const some = () => video({ graphics: ["quote", "quote"] });
    expect(said(two(some()), two(some()))).toEqual([]);
    const [a, b, kept, without] = [remove(video(), 3), remove(video(), 3), video(), video({ graphics: ["statistic"] })];
    expect(said(a, b, kept)).toEqual([]);
    expect(said(a, b, without)).toEqual(["no quote"]);
  });

  it("is nothing from rewording, restyling, moving, a slight correction, or a change of one that was then deleted", () => {
    const corrected = (doc: Production) => edited(set(set(doc, 2, { values: { value: 12, label: "of the path" } }), 1, { style: { palette: { accent: "#ff0000" } }, speed: 1.04, scale: 0.96 }), { op: "moveClip", clipId: `${doc.id}-1`, start: 9 });
    expect(said(corrected(video()), corrected(video()))).toEqual([]);
    const gone = (doc: Production) => remove(faster(doc), 1);
    expect(said(gone(video()), gone(video()))).toEqual(["no lower-third"]);
    const enough = () => set(video(), 1, { speed: 1.06, scale: 0.93 });
    expect(said(enough(), enough())).toEqual(["pace faster", "size smaller"]);
  });

  it("has no size from one that fills the picture", () => {
    const smaller = (doc: Production) => set(doc, 2, { scale: 0.7 });
    expect(said(smaller(video()), smaller(video()))).toEqual([]);
  });

  it("is nothing from an edit that is undone", () => {
    const doc = video();
    const context = { capabilities: DEFAULT_CATALOG };
    const history = createHistory(doc, context);
    if (!history.ok) throw new Error("not admitted");
    const removed = applyToHistory(history.history, { id: "cs-1", baseRevision: doc.revision, at: doc.updatedAt, by: "user", summary: "Test", ops: [{ op: "removeClip", clipId: `${doc.id}-3`, ripple: false }] }, context).history;
    const other = remove(video(), 3);
    expect(said(other, removed.current)).toEqual(["no quote"]);
    expect(said(other, undo(removed, { changeSetId: "cs-undo", at: doc.updatedAt }, context).history.current)).toEqual([]);
  });

  /** The person puts a graphic of their own at `start`; the scene all were chosen for ends at 1800. */
  const placed = (doc: Production, start: number) => {
    const own = { ...doc.storyboard!.structure!.graphics![0].graphic, speed: 2 };
    const added = edited(doc, { op: "insertClip", trackId: "t-motion", clip: { kind: "graphics", id: "mine", start, duration: 90, layer: "front", capability: { id: "graphics.motion", version: "1.0.0", params: own } } });
    return edited(added, { op: "setGraphicParams", clipId: "mine", params: { ...own, speed: 3 } });
  };

  it("is nothing from graphics the person placed themselves", () => {
    expect(said(placed(video(), 700), placed(video(), 700))).toEqual([]);
    expect(said(placed(remove(video({ graphics: ["statistic", "quote"] }), 1), 2_400), placed(remove(video({ graphics: ["statistic"] }), 1), 2_400))).toEqual(["no statistic"]);
  });

  it("is never that a kind is unwanted where the person put a graphic of their own in its place", () => {
    const replaced = () => placed(remove(video({ graphics: ["quote"] }), 1), 0);
    expect(said(replaced(), replaced())).toEqual([]);
    const [a, b] = [remove(video(), 3), remove(video(), 3)];
    expect(said(a, b, replaced())).toEqual(["no quote"]);
    // One that is still there says that the kind is wanted.
    expect(said(a, b, placed(remove(video({ graphics: ["quote", "quote"] }), 1), 0))).toEqual([]);
    // Without its scene nothing says where it was.
    const cut = replaced();
    for (const track of cut.timeline.tracks) (track as { clips: unknown[] }).clips = track.clips.filter((c) => c.id === "mine");
    expect(said(a, cut)).toEqual([]);
  });

  it("does not take a graphic there was no room for as one the person kept", () => {
    const unshown = (doc: Production, n: number) => {
      const own = structuredClone(doc);
      for (const track of own.timeline.tracks) (track as { clips: unknown[] }).clips = track.clips.filter((c) => c.id !== `${doc.id}-${n}`);
      return own;
    };
    const one = () => remove(unshown(video({ graphics: ["quote", "quote"] }), 2), 1);
    expect(said(one(), one())).toEqual(["no quote"]);
    expect(said(remove(video(), 3), remove(video(), 3), unshown(video(), 3))).toEqual(["no quote"]);
  });

  it("is a step from what each video was made with, so putting two back takes the preference away", () => {
    const quick = { graphics: { pace: "faster", size: "smaller" } } as const satisfies VideoPlaybook;
    const [a, b] = [faster(video()), faster(video())];
    const back = () => set(video({ playbook: quick, speed: 1.2, scale: 0.85 }), 1, { speed: 1, scale: 1 });
    expect(said(a, b)).toEqual(["pace faster"]);
    expect(said(a, b, back())).toEqual([]);
    expect(said(a, b, back(), back())).toEqual([]);
    // One that was made faster and is made faster still says the same as one that began as designed.
    expect(said(a, set(video({ playbook: quick, speed: 1.2 }), 1, { speed: 1.5 }))).toEqual(["pace faster"]);
  });

  it("is as far as the person went, whatever each video was made with", () => {
    const quick = { graphics: { pace: "faster", size: "larger" } } as const satisfies VideoPlaybook;
    const made = (speed: number, scale: number) => set(video({ playbook: quick, speed: 1.2, scale: 1.15 }), 1, { speed, scale });
    expect(said(set(video(), 1, { speed: 0.75, scale: 0.8 }), made(0.75, 0.8))).toEqual(["pace slower", "size smaller"]);
    // Slowed, but still above the designed speed: never that faster is wanted.
    expect(said(made(1.1, 1.08), made(1.1, 1.08))).toEqual([]);
    // As far as every one of them went.
    const two = () => set(set(video({ playbook: quick, speed: 1.2 }), 1, { speed: 1 }), 2, { speed: 0.7 });
    expect(said(two(), two())).toEqual([]);
    // One that stayed as designed because it would not fit larger is measured from what it was designed with.
    const kept = () => set(video({ playbook: quick, speed: 1.2 }), 1, { scale: 0.96 * 0.9 });
    expect(said(kept(), kept())).toEqual(["size smaller"]);
  });

  it("is nothing from videos made before their graphics were chosen, and a damaged one stops no other", () => {
    const old = video();
    delete old.storyboard!.structure!.graphics;
    expect(said(old, { ...old, storyboard: null })).toEqual([]);
    const damaged = structuredClone(faster(video()));
    (damaged.storyboard!.structure!.graphics![0] as unknown as { graphic: null }).graphic = null;
    expect(said(faster(video()), faster(video()), old, damaged)).toEqual(["pace faster"]);
  });
});

describe("the energy of what the person learned from", () => {
  const graphic = (n: number, reference: string, energy: string, brandId: string | null = null) =>
    ({ id: `graphic-${n}`, brandId, createdAt: new Date(Date.UTC(2026, 11, 1, n)).toISOString(), editorial: { energy }, learnedFrom: { referenceId: reference, name: `${reference}.mp4` } }) as unknown as LibraryGraphic;
  const offered = (...library: LibraryGraphic[]) => learnedGraphics([], library);

  it("is offered when the newest graphics of two videos share it", () => {
    expect(offered(graphic(1, "a", "calm"), graphic(2, "b", "calm"))).toEqual([{ setting: "energy", value: "calm", from: ["b.mp4", "a.mp4"] }]);
    expect(offered(graphic(1, "a", "calm"), graphic(2, "a", "calm"))).toEqual([]);
    expect(offered(graphic(1, "a", "calm"), graphic(2, "b", "calm"), graphic(3, "b", "high"))).toEqual([]);
    expect(offered(graphic(1, "a", "calm"), { ...graphic(2, "b", "calm"), learnedFrom: undefined })).toEqual([]);
  });
});

describe("a new video's playbook with what was learned", () => {
  const from: [string, string] = ["B", "A"];
  const learned: LearnedPreference[] = [{ setting: "pace", value: "faster", from }, { setting: "size", value: "smaller", from }, { setting: "kinds", kind: "quote", value: "never", from }, { setting: "energy", value: "calm", from }];

  it("has it wherever the brand says nothing, whatever the brand says comes first, and an energy is not in it", () => {
    const all = { pace: "faster", size: "smaller", kinds: { quote: "never" } };
    expect(withLearned(null, learned)).toEqual({ graphics: all });
    expect(withLearned({ tone: "Dry" }, learned)).toEqual({ tone: "Dry", graphics: all });
    const own: VideoPlaybook = { graphics: { energy: "any", pace: "as-designed", kinds: { quote: "allowed", list: "never" } } };
    expect(withLearned(own, learned)).toEqual({ graphics: { energy: "any", pace: "as-designed", size: "smaller", kinds: { quote: "allowed", list: "never" } } });
    expect(own.graphics).not.toHaveProperty("size");
    expect(playbookProblem(withLearned(own, learned))).toBeNull();
    expect(withLearned(null, [])).toBeNull();
    expect(withLearned(null, learned.slice(3))).toBeNull();
    expect(withLearned(playbookSnapshot({ channelName: "Paths", tone: "Dry" }), [])).toEqual({ tone: "Dry" });
  });

  it("is not told to those who write and judge, not even that there is a playbook", () => {
    const only = withLearned(null, learned)!;
    expect(playbookFacts(only, { min: 60_000, max: 90_000 }, true)).toBeUndefined();
    expect([withPlaybookRule("Write.", only, true), withPlaybookJudgeRule("Judge.", only, true)]).toEqual(["Write.", "Judge."]);
    const doc = video({ playbook: only });
    expect(briefPart(doc)).toBe(briefPart(video()));
    expect(briefPart(doc)).not.toContain("How this creator tells stories");
    expect(playbookFacts({ ...only, tone: "Dry" }, { min: 60_000, max: 90_000 }, true)).toEqual({ tone: "Dry" });
  });
});
