/**
 * The Studio's Outline (#284): each scene's title and the lines it says,
 * edited in place. A line is shown whole however long it is (#368), a line
 * shown in several scenes has its own marks in each (#356), and what a locked
 * scene shows is read-only, because the engine refuses to change it (#372).
 * The panel is rendered to HTML as the server renders it, and its fields'
 * commit handlers are called as a field calls them, with the workspace given
 * by a stand-in.
 */
import { isValidElement, createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OutlineStory } from "@/components/studio/OutlineStory";
import { applyChangeSet } from "@/lib/video/production/changes";
import type { Production } from "@/types/production";
import { handBuiltProduction } from "./helpers/production-fixtures";

const workspace = vi.hoisted(() => ({
  applied: [] as Array<{ label: string; ops: unknown[] }>,
  production: null as unknown,
}));

vi.mock("@/components/studio/workspace", () => ({
  useWorkspace: () => ({
    session: {
      apply: async (label: string, ops: unknown[]) => {
        workspace.applied.push({ label, ops });
        return "applied";
      },
    },
    media: [],
    playhead: { seek: () => undefined, getSnapshot: () => ({ frame: 0, playing: false }) },
    playheadState: { frame: 0, playing: false },
    state: { busy: false, view: { production: workspace.production } },
  }),
}));

// The app's brands, which the lesson form reads (#512).
vi.mock("@/components/app/AppContext", () => ({ useApp: () => ({ brands: [], reload: async () => undefined, toast: () => undefined }) }));

const { OutlinePanel } = await import("@/components/studio/OutlinePanel");
const { StoryPanel } = await import("@/components/studio/StoryPanel");

/** The Story tab, whose Outline is the one a person sees. */
const storyTab = () => renderToStaticMarkup(createElement(StoryPanel));

/** What places the Outline on the timeline, for reading its fields without drawing them. */
const STORY: OutlineStory = { fps: 30, ranges: new Map(), current: null, chapters: new Map(), voice: () => ({ kind: "narration", label: "Narration" }), seek: () => undefined, select: () => undefined };
const outline = () => OutlinePanel({ story: STORY });

type FieldProps = { label: string; describedBy?: string; onCommit: (next: string) => Promise<string> };

/** The field element of a label in the tree the panel returns, without rendering it. */
function field(node: ReactNode, label: string): ReactElement<FieldProps> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = field(child, label);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ label?: string; children?: ReactNode }>(node)) return null;
  if (node.props.label === label) return node as ReactElement<FieldProps>;
  return field(node.props.children, label);
}

/** A narrated script: its first scene says both lines. */
const narrated = (): Production => {
  const doc = handBuiltProduction();
  doc.storyboard!.scenes[0].scriptLineIds = ["line-1", "line-2"];
  doc.storyboard!.scenes[1].scriptLineIds = [];
  return doc;
};

/** What each line's field is described by. */
const described = (markup: string) => Object.fromEntries([...markup.matchAll(/<textarea aria-label="([^"]*)"[^>]*aria-describedby="([^"]*)"/g)].map((m) => [m[1], m[2].split(" ")]));

beforeEach(() => {
  workspace.applied = [];
  workspace.production = narrated();
});

describe("rewriting in the Outline", () => {
  it("sends a line's new text, which the engine applies as the person's own", async () => {
    const doc = narrated();
    expect(await field(outline(), "Scene 1 line 1")!.props.onCommit("Start tomorrow.")).toBe("applied");
    expect(workspace.applied).toEqual([{ label: "Line 1 of scene 1", ops: [{ op: "editScriptLine", lineId: "line-1", text: "Start tomorrow." }] }]);
    const result = applyChangeSet(doc, { id: "cs-words", baseRevision: doc.revision, at: "2026-12-07T10:00:00.000Z", by: "user", summary: workspace.applied[0].label, ops: workspace.applied[0].ops });
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
    expect(result.production.script!.sections[0].lines[0]).toMatchObject({ text: "Start tomorrow.", author: { by: "user", changeSetId: "cs-words" } });
  });

  it("changes a title with editScene alone", async () => {
    await field(outline(), "Scene 1 title")!.props.onCommit("A new title");
    expect(workspace.applied).toEqual([{ label: "Title of scene 1", ops: [{ op: "editScene", sceneId: "scene-1", patch: { title: "A new title" } }] }]);
  });
});

describe("a long line in the Outline (#368)", () => {
  it("is shown whole: its field wraps and grows with its words, holding the stored text as it is", () => {
    const long = "But the hours before bed set the stage, and light is the loudest signal of all, so dim the lamps after dinner, put the phone in another room, and let the evening wind down slowly enough that your body notices night is coming long before you climb into bed tonight.";
    const production = narrated();
    production.script!.sections[0].lines[1] = { ...production.script!.sections[0].lines[1], text: long };
    workspace.production = production;
    const markup = storyTab();
    const [, tag, attributes, text] = /<(input|textarea) aria-label="Scene 1 line 2"([^>]*)>([^<]*)/.exec(markup)!;
    // A text field, unlike a one-line input, wraps its words; it is sized to its content, so none is hidden.
    expect(tag).toBe("textarea");
    expect(attributes).toContain("field-sizing-content");
    expect(attributes).toMatch(/rows="1"/);
    expect(text).toBe(long);
  });
});

describe("a line shown in several scenes, in the Outline (#356)", () => {
  it("has its own marks in each scene's row, and each field is described by its own scene's marks, every id once", () => {
    const shared = handBuiltProduction();
    shared.storyboard!.scenes[1].status = "locked";
    for (const scene of shared.storyboard!.scenes) scene.scriptLineIds = ["line-1"];
    workspace.production = shared;
    const markup = storyTab();
    const ids = [...markup.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size, ids.join(" ")).toBe(ids.length);
    expect(described(markup)["Scene 1 line 1"]).toEqual(["outline-voice-scene-1:line-1", "outline-locked-scene-1:line-1"]);
    expect(described(markup)["Scene 2 line 1"]).toEqual(["outline-voice-scene-2:line-1", "outline-locked-scene-2"]);
    // Every mark a field is described by is on the page.
    for (const marks of Object.values(described(markup))) for (const id of marks) expect(ids).toContain(id);
  });
});

describe("a locked scene, in the Outline (#372)", () => {
  it("offers nothing the engine refuses: a read-only title and lines, wherever they are shown, that say why", () => {
    const doc = handBuiltProduction();
    doc.storyboard!.scenes[1].status = "locked";
    // Scene 1 shows the locked scene's line too: it cannot change there either.
    doc.storyboard!.scenes[0].scriptLineIds = ["line-1", "line-2"];
    workspace.production = doc;
    const markup = storyTab();
    const input = (label: string) => new RegExp(`<textarea aria-label="${label}"[^>]*>`).exec(markup)![0];
    expect(input("Scene 2 line 1")).toContain('aria-describedby="outline-voice-scene-2:line-2 outline-locked-scene-2"');
    expect(input("Scene 1 line 2")).toContain('aria-describedby="outline-voice-scene-1:line-2 outline-locked-scene-1:line-2"');
    for (const label of ["Scene 2 line 1", "Scene 1 line 2", "Scene 2 title"]) expect(input(label), label).toContain('readOnly=""');
    expect(input("Scene 2 title")).toContain('aria-describedby="outline-locked-scene-2"');
    // Another scene's title and lines are edited as before.
    for (const label of ["Scene 1 title", "Scene 1 line 1"]) expect(input(label), label).not.toContain("readOnly");
    const said = markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(said).toContain("This scene is locked, so it cannot change.");
    expect(said).toContain("A locked scene shows this line too, so it cannot change.");
    // What is not offered is what the engine refuses.
    for (const ops of [[{ op: "editScriptLine", lineId: "line-2", text: "Light helps." }], [{ op: "editScene", sceneId: "scene-2", patch: { title: "Light" } }]]) {
      const result = applyChangeSet(doc, { id: "cs-locked", baseRevision: doc.revision, at: "2026-12-07T10:00:00.000Z", by: "user", summary: "Edit", ops });
      expect(result.status).toBe("rejected");
    }
  });
});
