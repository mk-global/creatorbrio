/**
 * The editor's Story tab and its panels (#499): when a scene plays, which
 * scene the playhead is in, where a chapter begins, who says a line and where
 * in the film a quoted passage is from, and that choosing a scene moves the
 * player to it; and the left panel's tabs.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { chapterOpenings, frameTime, lineVoice, sceneAt, sceneRanges } from "@/lib/video/studio/story";
import type { Clip, Production } from "@/types/production";
import { handBuiltProduction } from "./helpers/production-fixtures";

const FILM = "a".repeat(64);
const workspace = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/components/studio/workspace", () => ({ useWorkspace: () => workspace.value }));
const { OutlinePanel } = await import("@/components/studio/OutlinePanel");
const { SceneTime } = await import("@/components/studio/OutlineStory");
const { StoryAngle } = await import("@/components/studio/StoryAngle");
const { StoryPanel } = await import("@/components/studio/StoryPanel");
const { tabForKey } = await import("@/components/studio/WorkspacePanels");

const clip = (sceneId: string | undefined, start: number, duration: number, source?: { mediaId: string; inUs: number }) =>
  ({ id: `${sceneId}-${start}`, kind: source ? "video" : "graphics", start, duration, sceneId, ...(source ? { source: { ...source, outUs: source.inUs + 1_000_000 } } : {}) }) as unknown as Clip;
const timeline = (...tracks: Clip[][]) => ({ timeline: { tracks: tracks.map((clips, i) => ({ id: `t-${i}`, clips })) } }) as unknown as Pick<Production, "timeline">;

describe("when scenes play", () => {
  const ranges = sceneRanges(timeline([clip("scene-1", 10, 50), clip("scene-2", 90, 30)], [clip("scene-1", 0, 90), clip(undefined, 0, 500)]));

  it("runs from a scene's first clip to the end of its last, on any track, and leaves out clips of no scene", () => {
    expect([...ranges]).toEqual([["scene-1", { start: 0, end: 90 }], ["scene-2", { start: 90, end: 120 }]]);
  });

  it("finds the scene at a frame, the later one where two overlap, and none outside them", () => {
    expect([0, 89, 90, 119, 120].map((f) => sceneAt(ranges, f))).toEqual(["scene-1", "scene-1", "scene-2", "scene-2", null]);
    expect(sceneAt(new Map([["a", { start: 0, end: 50 }], ["b", { start: 40, end: 80 }]]), 45)).toBe("b");
  });

  it("never says a time after the frame it names", () => {
    expect([0, 59, 60, 1979].map((f) => frameTime(f, 30))).toEqual(["0:00", "0:01", "0:02", "1:05"]);
  });
});

it("opens a chapter at the first scene of each, by the scene's lines", () => {
  const doc = {
    script: {
      sections: [{ id: "s1", lines: [{ id: "l1" }, { id: "l2" }] }, { id: "s2", lines: [{ id: "l3" }] }],
      chapters: [{ id: "c1", title: "The rule", sectionIds: ["s1"] }, { id: "c2", title: "The cost", sectionIds: ["s2"] }],
    },
    storyboard: { scenes: [{ id: "a", scriptLineIds: ["l1"] }, { id: "b", scriptLineIds: ["l2"] }, { id: "c", scriptLineIds: ["l3"] }] },
  } as unknown as Production;
  expect([...chapterOpenings(doc)]).toEqual([["a", { number: 1, title: "The rule" }], ["c", { number: 2, title: "The cost" }]]);
  expect(chapterOpenings({ ...doc, script: { ...doc.script!, chapters: undefined } }).size).toBe(0);
});

describe("who says a line", () => {
  const spoken = { mediaId: FILM, fromWordId: "w1", toWordId: "w4" };
  const quoted = { speaker: "on-camera" as const, spoken };
  const placed = timeline([clip("scene-1", 0, 30, { mediaId: FILM, inUs: 351_900_000 }), clip("scene-2", 30, 30, { mediaId: FILM, inUs: 5_000_000 })]);

  it("marks a quoted line as original dialogue with its episode and where its passage begins", () => {
    expect(lineVoice(placed, { id: "scene-1" }, quoted, [{ mediaId: FILM, originalName: "Signal Shorts - S01E02 - The Door (1080p).mkv" }])).toEqual({ kind: "dialogue", label: "Original dialogue · S01E02, from 5:51" });
  });

  it("names a film with no episode by its title, and says only what it knows", () => {
    expect(lineVoice(placed, { id: "scene-1" }, quoted, [{ mediaId: FILM, originalName: "The.Door.mkv" }]).label).toBe("Original dialogue · The Door, from 5:51");
    expect(lineVoice(timeline([]), { id: "scene-1" }, quoted, []).label).toBe("Original dialogue");
  });

  it("tells the narrator from someone on camera", () => {
    expect(lineVoice(placed, { id: "scene-1" }, { speaker: "narrator" }, []).label).toBe("Narration");
    expect(lineVoice(placed, { id: "scene-1" }, { speaker: "on-camera" }, []).label).toBe("On camera");
    expect(lineVoice(placed, { id: "scene-1" }, { speaker: "character" }, []).label).toBe("Character");
  });
});

describe("the Story tab", () => {
  const seeks: number[] = [];
  let frame = 0;
  beforeEach(() => {
    seeks.length = 0;
    frame = 0;
  });
  const open = () => {
    const production = handBuiltProduction();
    workspace.value = {
      session: { apply: async () => "applied" },
      media: [],
      playhead: { seek: (f: number) => seeks.push(f), getSnapshot: () => ({ frame, playing: false }) },
      playheadState: { frame, playing: false },
      state: { busy: false, view: { production, heldLineIds: [] } },
    };
    return production;
  };

  it("shows each scene's time, marks the one playing, and labels its lines", () => {
    const start = sceneRanges(open()).get("scene-2")!.start;
    frame = start;
    open();
    const markup = renderToStaticMarkup(createElement(StoryPanel, { run: { status: "none" } }));
    expect(markup).toMatch(/<button[^>]*aria-label="Go to scene 1, 0:00 to /);
    expect(markup.match(/aria-current="true"/g)).toHaveLength(1);
    expect(markup).toMatch(new RegExp(`aria-label="Go to scene 2, ${frameTime(start, 30)} to [0-9:]+" aria-current="true"`));
    expect(markup).toContain("Narration");
    // Who says a line is heard on its field too, not only beside it.
    const mark = /<p id="(outline-voice-[^"]+)"[^>]*>.*?Narration<\/p>/.exec(markup)![1];
    expect(markup).toMatch(new RegExp(`<textarea[^>]*aria-describedby="${mark}[" ]`));
  });

  it("moves the player to a scene its button names, and to a chosen line's scene only when it is not there already", () => {
    const ranges = sceneRanges(open());
    // What the tab hands the Outline, taken from the element it renders.
    const held = StoryPanelStory();
    const button = SceneTime({ story: held, sceneId: "scene-2", number: 2 }) as { props: { onClick(): void } };
    button.props.onClick();
    expect(seeks).toEqual([ranges.get("scene-2")!.start]);
    held.select("scene-1");
    expect(seeks).toHaveLength(1);
    held.select("scene-2");
    expect(seeks).toHaveLength(2);
    held.seek("no-such-scene");
    expect(seeks).toHaveLength(2);
  });

  /** The story the tab gives the Outline, read from a render of it. */
  function StoryPanelStory() {
    let story: Parameters<typeof OutlinePanel>[0]["story"];
    const Probe = () => {
      const element = StoryPanel({ run: { status: "none" } }) as { props: { story: typeof story } };
      story = element.props.story;
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    return story!;
  }

  it("leaves the Outline as it was where no story is given", () => {
    open();
    expect(renderToStaticMarkup(createElement(OutlinePanel, { spoken: true }))).not.toContain("Go to scene");
  });
});

describe("the story of the video (#515)", () => {
  const plan = { question: "Why open it?", angle: "The warning decides it.", beats: [{ beat: "A warning.", link: "opening" }, { beat: "They agree with it.", link: "contrast" }], ending: "They never meant to close it.", pictures: [{ kind: "still", shows: "The hand on the door." }] };
  const report = { findings: [{ code: "story_note", severity: "info", message: "The stakes could come sooner." }, { code: "editorial_open", severity: "material", message: "A held line." }] };
  const production = () => {
    const base = handBuiltProduction();
    return { ...base, storyboard: { ...base.storyboard!, structure: { pattern: "explainer", hookSceneId: "scene-1", targetDurationMs: 1000, rationale: "r", plan } }, script: { ...base.script!, selectedHookId: "h1", hookOptions: [{ id: "h1", text: "t", technique: "contrast", rationale: "The strongest line." }] } } as unknown as Production;
  };
  const show = (p: Production, r: unknown) => renderToStaticMarkup(createElement(StoryAngle, { production: p, report: r as never }));

  it("says the question, the angle, why it opens as it does, its beats and ending, and lists the advice apart from any decision", () => {
    const markup = show(production(), report);
    for (const said of [plan.question, plan.angle, "The strongest line.", "But:", "They agree with it.", plan.ending, "A still: The hand on the door.", "1 suggestion about the story", "The stakes could come sooner."]) expect(markup).toContain(said);
    expect(markup).not.toContain("A held line.");
  });

  it("shows nothing for a video with no plan and no advice", () => {
    expect(show(handBuiltProduction(), { findings: [] })).toBe("");
    expect(show(handBuiltProduction(), null)).toBe("");
  });
});

it("moves between the left panel's tabs with the arrow keys, Home and End", () => {
  expect(tabForKey("story", "ArrowRight")).toBe("media");
  expect(tabForKey("properties", "ArrowRight")).toBe("assistant");
  expect(tabForKey("assistant", "ArrowRight")).toBe("story");
  expect(tabForKey("story", "ArrowLeft")).toBe("assistant");
  expect(tabForKey("media", "Home")).toBe("story");
  expect(tabForKey("media", "End")).toBe("assistant");
  expect(tabForKey("media", "a")).toBeNull();
});
