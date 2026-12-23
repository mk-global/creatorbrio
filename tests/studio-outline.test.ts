/**
 * The Studio's Outline and the lines of a narrated script (#345): rewriting a
 * line that cites research claims makes it the person's own words, so the edit
 * also clears its claim links. That is how a held line is released from the
 * Studio, which cannot edit claims, and it stops a claim that changes later
 * from holding or revising a line the person wrote. A note says so, tied to
 * the lines it concerns. The panel is rendered to HTML as the server renders
 * it, and its fields' commit handlers are called as a field calls them, with
 * the workspace given by a stand-in. The lines it marks as held are the ones
 * the production's view names (#356), and the mark beside a held line says
 * what rewriting it does to the scene's caption, by whose words the caption
 * holds.
 */
import { isValidElement, createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Finding } from "@/lib/video/autopilot/types";
import type { AutopilotRunState } from "@/components/studio/useAutopilotRun";
import { withAcceptedNotes } from "@/lib/video/studio/production-cards";
import type { AutopilotRunView } from "@/lib/video/studio/types";
import type { Production } from "@/types/production";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { applyChangeSet } from "@/lib/video/production/changes";
import { heldLineIds, heldLines } from "@/lib/video/production/claims";
import { compile } from "@/lib/video/render/compile";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import { handBuiltProduction } from "./helpers/production-fixtures";

const workspace = vi.hoisted(() => ({
  applied: [] as Array<{ label: string; ops: unknown[] }>,
  production: null as unknown,
  heldLineIds: [] as string[],
  busy: false,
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
    state: { busy: workspace.busy, view: { production: workspace.production, heldLineIds: workspace.heldLineIds } },
  }),
}));

// The app's brands, which the lesson form and the video's voice read (#512).
vi.mock("@/components/app/AppContext", () => ({ useApp: () => ({ brands: [], reload: async () => undefined, toast: () => undefined }) }));

// The automatic run the panel reads, as `useAutopilotRun` last read it: none for a production made by hand.
const autopilot = vi.hoisted(() => ({ run: null as unknown }));

const { OutlinePanel } = await import("@/components/studio/OutlinePanel");
const { StoryPanel } = await import("@/components/studio/StoryPanel");
const { AutopilotPanel } = await import("@/components/studio/AutopilotPanel");
const { AutopilotReport } = await import("@/components/studio/AutopilotReport");

/** The Story tab for the run the panel last read, or none (#499). */
const storyTab = () => createElement(StoryPanel, { run: (autopilot.run ? { status: "ready", run: autopilot.run, problem: null } : { status: "none" }) as AutopilotRunState });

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

/** The element with a click handler whose children are exactly `text`: a button. */
function button(node: ReactNode, text: string): ReactElement<{ onClick: () => void }> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = button(child, text);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) return null;
  if (node.props.onClick && node.props.children === text) return node as ReactElement<{ onClick: () => void }>;
  return button(node.props.children, text);
}

/** A narrated script: one scene with a line that cites a claim and a line that cites none. */
function narrated(): Production {
  return {
    script: {
      origin: "generated",
      chapters: [{ id: "ch-1", title: "Why evenings matter", sectionIds: ["sec-1"] }],
      sections: [
        {
          id: "sec-1",
          role: "point",
          lines: [
            { id: "line-1", speaker: "narrator", text: "People who saw morning light fell asleep earlier.", claimIds: ["claim-1"] },
            { id: "line-2", speaker: "narrator", text: "That is a habit you can start tomorrow.", claimIds: [] },
          ],
        },
      ],
    },
    // Its clips are what the pass made: the engine records that the realization has not diverged.
    storyboard: { scenes: [{ id: "scene-1", title: "Why evenings matter", scriptLineIds: ["line-1", "line-2"], visual: { mode: "a-roll", description: "The speaker to camera", layers: [] }, realization: { clipIds: ["scene-1-cap"], diverged: false } }] },
    timeline: { tracks: [{ id: "t-captions", clips: [captionClip("system")] }] },
  } as unknown as Production;
}

/** The scene's captions clip, stamped by whoever last made or changed it. */
function captionClip(by: "system" | "user" | "agent", id = "scene-1-cap") {
  return { kind: "graphics", id, sceneId: "scene-1", start: 0, duration: 90, capability: { id: "captions.timed", version: "1.0.0", params: {} }, layer: "front", provenance: { by, changeSetId: "cs-1" } };
}

/** The production with the scene's clips as given. */
function withClips(clips: unknown[]): Production {
  return { ...(narrated() as unknown as object), timeline: { tracks: [{ id: "t-captions", clips }] } } as unknown as Production;
}

beforeEach(() => {
  workspace.applied = [];
  workspace.busy = false;
  workspace.production = narrated();
  workspace.heldLineIds = [];
  autopilot.run = null;
});

describe("rewriting a line in the Outline", () => {
  it("makes a line that cites claims the person's own words: the edit clears its claim links", async () => {
    const line = field(OutlinePanel({}), "Scene 1 line 1")!;
    expect(await line.props.onCommit("My own words about morning light.")).toBe("applied");
    expect(workspace.applied).toEqual([{ label: "Line 1 of scene 1", ops: [{ op: "editScriptLine", lineId: "line-1", text: "My own words about morning light.", claimIds: [] }] }]);
  });

  it("sends only the text for a line that cites nothing, as before", async () => {
    await field(OutlinePanel({}), "Scene 1 line 2")!.props.onCommit("Start tomorrow.");
    expect(workspace.applied).toEqual([{ label: "Line 2 of scene 1", ops: [{ op: "editScriptLine", lineId: "line-2", text: "Start tomorrow." }] }]);
  });

  it("changes a title with editScene alone", async () => {
    await field(OutlinePanel({}), "Scene 1 title")!.props.onCommit("A new title");
    expect(workspace.applied).toEqual([{ label: "Title of scene 1", ops: [{ op: "editScene", sceneId: "scene-1", patch: { title: "A new title" } }] }]);
  });

  it("edits the caption of a script that was not written automatically as before, with no note", async () => {
    workspace.production = { script: { sections: [{ id: "sec-1", role: "point", lines: [{ id: "line-1", speaker: "narrator", text: "Move the last cup before noon.", claimIds: [] }] }] }, storyboard: { scenes: [{ id: "scene-1", title: "Earlier coffee", scriptLineIds: ["line-1"], visual: { mode: "a-roll", description: "The speaker to camera", layers: [] } }] }, timeline: { tracks: [] } };
    expect(renderToStaticMarkup(createElement(OutlinePanel, {}))).not.toContain("outline-lines-note");
    await field(OutlinePanel({}), "Scene 1 caption")!.props.onCommit("Coffee before noon.");
    expect(workspace.applied).toEqual([{ label: "Caption of scene 1", ops: [{ op: "editScriptLine", lineId: "line-1", text: "Coffee before noon." }] }]);
  });
});

describe("a long line in the Outline (#368)", () => {
  it("is shown whole: its field wraps and grows with its words, holding the stored text as it is", () => {
    const long = "But the hours before bed set the stage, and light is the loudest signal of all, so dim the lamps after dinner, put the phone in another room, and let the evening wind down slowly enough that your body notices night is coming long before you climb into bed tonight.";
    const production = narrated();
    production.script!.sections[0].lines[1] = { ...production.script!.sections[0].lines[1], text: long };
    workspace.production = production;
    const markup = renderToStaticMarkup(createElement(OutlinePanel, {}));
    const [, tag, attributes, text] = /<(input|textarea) aria-label="Scene 1 line 2"([^>]*)>([^<]*)/.exec(markup)!;
    // A text field, unlike a one-line input, wraps its words; it is sized to its content, so none is hidden.
    expect(tag).toBe("textarea");
    expect(attributes).toContain("field-sizing-content");
    expect(attributes).toMatch(/rows="1"/);
    expect(text).toBe(long);
  });
});

describe("the note about rewriting a line", () => {
  const html = () => renderToStaticMarkup(createElement(OutlinePanel, {}));

  it("says a rewritten line is the person's own words that stops citing claims, and is tied to the lines that cite one", () => {
    const markup = html();
    expect(markup).toContain('<p id="outline-lines-note"');
    expect(markup).toContain("A line you rewrite here is your own words");
    expect(markup).toContain("never held from narration or revised when a claim changes");
    // Only the line that cites a claim is described by it.
    const described = [...markup.matchAll(/<textarea aria-label="([^"]*)"[^>]*aria-describedby="outline-lines-note"/g)].map((m) => m[1]);
    expect(described).toEqual(["Scene 1 line 1"]);
  });

  it("is not shown when no line cites a claim, since there is nothing to release", () => {
    const plain = narrated() as unknown as { script: { sections: { lines: { claimIds: string[] }[] }[] } };
    plain.script.sections[0].lines[0].claimIds = [];
    workspace.production = plain;
    expect(html()).not.toContain("outline-lines-note");
    expect(html()).not.toContain("aria-describedby");
  });

  it("uses the app's colour tokens and no colour of its own", () => {
    const note = /<p id="outline-lines-note" class="([^"]*)"/.exec(html())![1];
    expect(note).toBe("mt-0.5 text-xs text-muted-foreground");
    expect(note).not.toMatch(/#[0-9a-f]{3,6}|rgb|\[/i);
  });
});

describe("a line held from narration, in the Outline", () => {
  /** The panel for a production whose view names these lines as held, as the Production API answers it. */
  const html = (held: string[] = []) => {
    workspace.heldLineIds = held;
    return renderToStaticMarkup(createElement(OutlinePanel));
  };

  it("is marked in words beside its field, which the field is described by, and in no other line", () => {
    // The view names the lines the compiler holds in this production, whatever a pass last reported, so the panel needs nothing else.
    const markup = html(["line-1"]);
    expect([...markup.matchAll(/id="(outline-held-[^"]*)"/g)].map((m) => m[1])).toEqual(["outline-held-scene-1:line-1"]);
    expect(markup).toContain("Held from narration.");
    expect(markup).toContain("Rewrite it here to release it");
    const described = [...markup.matchAll(/<textarea aria-label="([^"]*)"[^>]*aria-describedby="([^"]*)"/g)].map((m) => [m[1], m[2]]);
    expect(described).toEqual([["Scene 1 line 1", "outline-lines-note outline-held-scene-1:line-1"]]);
  });

  it("marks every held line the view names, each described by its own mark", () => {
    const two = narrated() as unknown as { script: { sections: { lines: { id: string; text: string; claimIds: string[]; speaker: string }[] }[] } };
    two.script.sections[0].lines[1].claimIds = ["claim-2"];
    workspace.production = two;
    const markup = html(["line-1", "line-2"]);
    expect([...markup.matchAll(/id="(outline-held-[^"]*)"/g)].map((m) => m[1])).toEqual(["outline-held-scene-1:line-1", "outline-held-scene-1:line-2"]);
    expect([...markup.matchAll(/<textarea[^>]*aria-describedby="([^"]*)"/g)].map((m) => m[1])).toEqual(["outline-lines-note outline-held-scene-1:line-1", "outline-lines-note outline-held-scene-1:line-2"]);
    // Each line's own release is described by that line's mark.
    expect([...markup.matchAll(/<button[^>]*aria-describedby="([^"]*)"[^>]*>Make this line mine/g)].map((m) => m[1])).toEqual(["outline-held-scene-1:line-1", "outline-held-scene-1:line-2"]);
  });

  it("is not shown when the view names no held line", () => {
    expect(html()).not.toContain("Held from narration");
    expect(html([])).not.toContain("outline-held-");
  });

  it("uses the Warning tone's tokens, since a held line needs attention and nothing failed, and no colour of its own", () => {
    const markup = html(["line-1"]);
    const note = /<p id="outline-held-scene-1:line-1" class="([^"]*)"/.exec(markup)![1];
    expect(note).toContain("text-foreground border-warning/40 bg-warning-surface");
    expect(markup).toMatch(/<svg[^>]*class="[^"]*text-warning"/);
    const input = /<textarea aria-label="Scene 1 line 1" class="([^"]*)"/.exec(markup) ?? /<textarea[^>]*aria-label="Scene 1 line 1"[^>]*class="([^"]*)"/.exec(markup);
    expect(input![1]).toContain("border-warning");
    expect(`${note} ${input![1]}`).not.toMatch(/destructive|#[0-9a-f]{3,6}|rgb/i);
  });
});

describe("what the mark says rewriting a held line does to the scene's caption", () => {
  /** The words of the mark beside a held line, as a reader gets them (tags dropped, apostrophes restored). */
  const mark = (production: Production) => {
    workspace.production = production;
    workspace.heldLineIds = ["line-1"];
    const html = renderToStaticMarkup(createElement(OutlinePanel));
    return /<p id="outline-held-scene-1:line-1"[^>]*>([\s\S]*?)<\/p>/.exec(html)![1].replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
  };
  const WARNING = "does not change this scene's caption";

  it("says the caption shows the rewritten words when automatic production made it, and does not send the person to Properties", () => {
    const words = mark(narrated());
    expect(words).toContain("Rewrite it here to release it, and the scene's caption shows your words.");
    expect(words).not.toContain(WARNING);
    expect(words).not.toContain("Properties");
  });

  it("says a scene edited by hand may not show the rewritten words until the person undoes the edit or edits the caption, and never says it was trimmed", () => {
    const edited = narrated() as unknown as { storyboard: { scenes: { realization?: { diverged: boolean } }[] } };
    edited.storyboard.scenes[0].realization!.diverged = true;
    const unrealized = narrated() as unknown as { storyboard: { scenes: { realization?: unknown }[] } };
    delete unrealized.storyboard.scenes[0].realization;
    for (const production of [edited as unknown as Production, unrealized as unknown as Production]) {
      const words = mark(production);
      expect(words).toContain("Rewrite it here to release it. You edited this scene by hand, so its caption may not show your words until you undo that edit or edit the caption in Properties.");
      expect(words).not.toContain("shows your words");
      expect(words).not.toContain(WARNING);
      // The scene may have been nudged or had another clip changed: the mark does not say what was done.
      expect(words).not.toMatch(/trim|split|cut/i);
    }
  });

  it.each(["user", "agent"] as const)("warns, before anything is rewritten, that a caption %s wrote or edited is left as it is, and points to Properties", (by) => {
    const words = mark(withClips([captionClip(by)]));
    expect(words).toContain("Held from narration.");
    expect(words).toContain(`Rewriting it here releases it but ${WARNING}`);
    expect(words).toContain("it shows its own words again once no line of the scene is held");
    expect(words).toContain("Properties is where to edit it");
    expect(words).not.toContain("shows your words");
  });

  it("warns when any one of the scene's captions clips is not automatic", () => {
    const words = mark(withClips([captionClip("system", "a"), captionClip("user", "b")]));
    expect(words).toContain(WARNING);
  });

  it("makes no promise about a caption when the scene has none, and does not send the person to Properties", () => {
    const words = mark(withClips([]));
    expect(words).toContain("Rewrite it here to release it.");
    expect(words).not.toContain("shows your words");
    expect(words).not.toContain(WARNING);
    expect(words).not.toContain("Properties");
  });

  it("ignores a clip that is not captions, whoever last changed it", () => {
    const title = { ...captionClip("user", "scene-1-title"), capability: { id: "graphics.title-card", version: "1.0.0", params: {} } };
    const words = mark(withClips([captionClip("system"), title]));
    expect(words).toContain("the scene's caption shows your words");
    expect(words).not.toContain(WARNING);
  });

  it("uses the app's colour tokens in every variant, and states the difference in words rather than colour", () => {
    for (const production of [narrated(), withClips([captionClip("user")]), withClips([])]) {
      workspace.production = production;
      workspace.heldLineIds = ["line-1"];
      const markup = renderToStaticMarkup(createElement(OutlinePanel));
      expect(/<p id="outline-held-scene-1:line-1" class="([^"]*)"/.exec(markup)![1]).toContain("border-warning/40 bg-warning-surface");
      expect(markup).toMatch(/aria-describedby="outline-lines-note outline-held-scene-1:line-1"/);
    }
  });
});

describe("an editorial finding about a line, in the Outline (#356)", () => {
  type Mark = { code: "editorial_open" | "editorial_on_your_line"; message: string; changed: boolean };
  const OPEN: Mark = { code: "editorial_open", message: 'Why evenings matter, repetition: Repeats the hook. ("That is a habit you can start tomorrow.", still open after 2 repair rounds; suggested: Say what changes in the evening instead.)', changed: false };
  const YOURS: Mark = { code: "editorial_on_your_line", message: 'Why evenings matter, clarity: Two ideas in one line. ("People who saw morning light", in a scene you marked final; suggested: Keep one idea.)', changed: false };
  /** The classes of the first finding in a line's editorial mark. */
  const classes = (markup: string, lineId: string) => /<p class="([^"]*)"/.exec(markup.slice(markup.indexOf(`id="outline-editorial-scene-1:${lineId}"`)))![1];
  const html = (editorial: Record<string, Mark[]>, held: string[] = []) => {
    workspace.heldLineIds = held;
    return renderToStaticMarkup(createElement(OutlinePanel, { editorial: new Map(Object.entries(editorial)) }));
  };
  /** The words of a line's editorial mark, as a reader gets them. */
  const words = (markup: string, lineId: string) =>
    /<div id="outline-editorial-([^"]*)"[^>]*>([\s\S]*?)<\/div>/.exec(markup.slice(markup.indexOf(`id="outline-editorial-scene-1:${lineId}"`) - 5))![2].replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
  const described = (markup: string) => Object.fromEntries([...markup.matchAll(/<textarea aria-label="([^"]*)"[^>]*aria-describedby="([^"]*)"/g)].map((m) => [m[1], m[2]]));

  it("shows each finding's whole message beside the line it names, which the field is described by", () => {
    const markup = html({ "line-2": [OPEN] });
    expect(words(markup, "line-2")).toContain(OPEN.message);
    expect(described(markup)).toEqual({ "Scene 1 line 1": "outline-lines-note", "Scene 1 line 2": "outline-editorial-scene-1:line-2" });
    expect(markup).not.toContain("outline-editorial-scene-1:line-1");
  });

  it("tells an open finding, which holds the video from review, from one on the person's own line, in words and in the design system's tones", () => {
    const markup = html({ "line-1": [YOURS], "line-2": [OPEN] });
    const open = words(markup, "line-2");
    const yours = words(markup, "line-1");
    expect(open).toContain("Editorial finding, open.");
    expect(open).toContain("It holds the video from review");
    expect(yours).toContain("Editorial finding on your line.");
    expect(yours).toContain("never rewrites it");
    expect(yours).not.toContain("holds the video");
    expect(classes(markup, "line-2")).toContain("border-warning/40 bg-warning-surface");
    expect(classes(markup, "line-1")).not.toContain("warning");
    expect(classes(markup, "line-1")).toContain("border-border");
    expect(markup).toMatch(/text-warning/);
    expect(`${classes(markup, "line-1")} ${classes(markup, "line-2")}`).not.toMatch(/#[0-9a-f]{3,6}|rgb|\[#/i);
  });

  it("says a finding is from before its line changed, in a neutral tone, and never again that rewriting the line settles it", () => {
    const markup = html({ "line-1": [{ ...YOURS, changed: true }], "line-2": [{ ...OPEN, changed: true }] });
    for (const [lineId, mark] of [["line-1", YOURS], ["line-2", OPEN]] as const) {
      const said = words(markup, lineId);
      expect(said).toContain("Editorial finding, from before this line changed.");
      expect(said).toContain(mark.message);
      expect(said).toContain("The latest pass reviewed the line as it was; the next pass reviews it as it is now, and leaves out a line you rewrote, which is yours.");
      expect(said).not.toMatch(/settles it|holds the video|never rewrites it/);
      expect(classes(markup, lineId)).toContain("border-border");
      expect(classes(markup, lineId)).not.toContain("warning");
    }
    expect(described(markup)["Scene 1 line 2"]).toBe("outline-editorial-scene-1:line-2");
  });

  it("shows a line both held and flagged with both marks, held first, and the field is described by both in that order", () => {
    const markup = html({ "line-1": [OPEN, YOURS] }, ["line-1"]);
    expect(markup.indexOf('id="outline-held-scene-1:line-1"')).toBeLessThan(markup.indexOf('id="outline-editorial-scene-1:line-1"'));
    expect(described(markup)["Scene 1 line 1"]).toBe("outline-lines-note outline-held-scene-1:line-1 outline-editorial-scene-1:line-1");
    // Each finding is shown whole, open first.
    const both = words(markup, "line-1");
    expect(both.indexOf(OPEN.message)).toBeGreaterThanOrEqual(0);
    expect(both.indexOf(OPEN.message)).toBeLessThan(both.indexOf(YOURS.message));
  });

  it("is not shown when the latest pass named no line", () => {
    expect(html({})).not.toContain("outline-editorial-");
    expect(renderToStaticMarkup(createElement(OutlinePanel))).not.toContain("outline-editorial-");
  });
});

describe("a line shown in several scenes, in the Outline (#356)", () => {
  it("has its own marks in each scene's row, and each field is described by its own scene's marks, every id once", () => {
    const shared = narrated() as unknown as { storyboard: { scenes: unknown[] } };
    shared.storyboard.scenes.push({ id: "scene-2", title: "Again in the evening", scriptLineIds: ["line-1"] });
    workspace.production = shared;
    workspace.heldLineIds = ["line-1"];
    const editorial = new Map([["line-1", [{ code: "editorial_open" as const, message: "Why evenings matter, clarity: Two ideas in one line.", changed: false }]]]);
    const markup = renderToStaticMarkup(createElement(OutlinePanel, { editorial }));
    const ids = [...markup.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size, ids.join(" ")).toBe(ids.length);
    const described = Object.fromEntries([...markup.matchAll(/<textarea aria-label="([^"]*)"[^>]*aria-describedby="([^"]*)"/g)].map((m) => [m[1], m[2].split(" ")]));
    expect(described["Scene 1 line 1"]).toEqual(["outline-lines-note", "outline-held-scene-1:line-1", "outline-editorial-scene-1:line-1"]);
    expect(described["Scene 2 line 1"]).toEqual(["outline-lines-note", "outline-held-scene-2:line-1", "outline-editorial-scene-2:line-1"]);
    // Each mark follows its own scene's field.
    for (const scene of ["scene-1", "scene-2"]) {
      const field = markup.indexOf(`aria-label="Scene ${scene.slice(-1)} line 1"`);
      expect(markup.indexOf(`id="outline-held-${scene}:line-1"`)).toBeGreaterThan(field);
      expect(markup.indexOf(`id="outline-editorial-${scene}:line-1"`)).toBeGreaterThan(field);
    }
  });
});

describe("the Story tab's Outline for an automatic run (#356)", () => {
  const AT = "2026-12-06T00:00:00.000Z";
  const REVIEWED = { text: "That is a habit you can start tomorrow.", claimIds: [] as string[] };
  const OPEN: Finding = {
    code: "editorial_open",
    severity: "material",
    sceneId: "scene-1",
    lineIds: ["line-2"],
    lineContents: { "line-2": REVIEWED },
    message: 'Why evenings matter, repetition: Repeats the hook. ("That is a habit you can start tomorrow.", still open after 2 repair rounds; suggested: Say what changes in the evening instead.)',
  };
  /** A run whose latest pass ended in `state` and reported `findings`, as `GET .../autopilot` answers it. */
  const runOf = (state: AutopilotRunView["state"], findings: Finding[]): AutopilotRunView => ({
    state,
    reason: null,
    active: false,
    passes: 2,
    budget: { capUsd: 5, spentUsd: 1, uncertainUsd: 0, narrationCharacters: 0, narrationUncertainCharacters: 0, narrationCapCharacters: null, otherPaidUsd: 0, estimate: true },
    report: { pass: 2, startedAt: AT, endedAt: AT, trigger: "resume", state, committedChangeSets: 0, costUsd: 0, steps: [], findings },
  });
  /** The panel for the workspace's production, with line 2 as given. */
  const panel = (run: AutopilotRunView, line2: { text: string; claimIds: string[] } = REVIEWED) => {
    const production = narrated() as unknown as { id: string; stage: string; script: { sections: { lines: { text: string; claimIds: string[] }[] }[] } };
    Object.assign(production.script.sections[0].lines[1], line2);
    workspace.production = { format: { fps: 30 }, timeline: { tracks: [] }, ...production, id: "prod-1", stage: "script" };
    autopilot.run = run;
    return renderToStaticMarkup(storyTab());
  };
  /** The words of the Outline's editorial mark beside a line, as a reader gets them. */
  const mark = (markup: string, lineId: string) => {
    const at = markup.indexOf(`<div id="outline-editorial-scene-1:${lineId}"`);
    return at < 0 ? null : /<div[^>]*>([\s\S]*?)<\/div>/.exec(markup.slice(at))![1].replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
  };

  it("opens the run's panel by itself only while something waits on the person, which notes on a script they approved do not (#499)", () => {
    const runPanel = (run: AutopilotRunView, script: "draft" | "approved") => {
      panel(run);
      const production = workspace.production as { stage: string; script: { status: string } };
      production.stage = "review";
      production.script.status = script;
      const markup = renderToStaticMarkup(createElement(AutopilotPanel, { autopilot: { state: { status: "ready", run, problem: null }, busy: false } as unknown as Parameters<typeof AutopilotPanel>[0]["autopilot"] }));
      return { open: /<button[^>]*aria-expanded="([^"]*)"/.exec(markup)![1], asks: markup.includes(">Needs your decision<"), ready: markup.includes("Up to date") && markup.includes("Ready for your review"), resume: markup.includes("Resume") };
    };
    expect(runPanel(runOf("idle", [OPEN]), "draft")).toEqual({ open: "true", asks: true, ready: false, resume: true });
    expect(runPanel(runOf("idle", [OPEN]), "approved")).toEqual({ open: "false", asks: false, ready: true, resume: false });
    // Opened, its report lists them as notes and asks for nothing.
    const accepted = withAcceptedNotes(workspace.production as Production, runOf("idle", [OPEN]));
    const report = renderToStaticMarkup(createElement(AutopilotReport, { run: accepted, brandId: "default", production: workspace.production as Production }));
    expect(report).not.toMatch(/needs? your decision/i);
    expect(report).toContain("Notes");
    expect(report).toContain("Repeats the hook.");
    // A title on screen is never settled by approving the script, and a failure always needs them.
    expect(runPanel(runOf("idle", [{ ...OPEN, title: "Why evenings matter" }]), "approved")).toEqual({ open: "true", asks: true, ready: false, resume: true });
    expect(runPanel(runOf("failed", [OPEN]), "approved").open).toBe("true");
    expect(runPanel(runOf("idle", []), "draft")).toEqual({ open: "false", asks: false, ready: true, resume: false });
  });

  it("passes the latest pass's editorial findings to its Outline, which marks the line they name and describes its field by the mark", () => {
    const markup = panel(runOf("idle", [OPEN]));
    expect(mark(markup, "line-2")).toContain(`Editorial finding, open. ${OPEN.message} It holds the video from review`);
    expect(markup).toMatch(/<textarea aria-label="Scene 1 line 2"[^>]*aria-describedby="outline-voice-scene-1:line-2 outline-editorial-scene-1:line-2"/);
    expect(mark(markup, "line-1")).toBeNull();
    expect(mark(panel(runOf("idle", [])), "line-2")).toBeNull();
  });

  it.each(["stopped", "failed", "budget_exhausted"] as const)("says an open finding is from before its line changed once the person rewrote the line in a %s run, and no longer that rewriting it settles it", (state) => {
    const markup = panel(runOf(state, [OPEN]), { text: "Start with one evening this week.", claimIds: [] });
    const said = mark(markup, "line-2")!;
    expect(said).toContain(`Editorial finding, from before this line changed. ${OPEN.message}`);
    expect(said).not.toContain("settles it");
    // Put back as it was reviewed, the line has the finding's own mark again.
    expect(mark(panel(runOf(state, [OPEN])), "line-2")).toContain("rewriting the line here makes it yours and settles it");
  });
});

describe("held lines in a production with no automatic run (#357)", () => {
  /** A production built by hand through the API, with the lines its view names as held. */
  const handBuilt = () => {
    const doc = handBuiltProduction();
    workspace.production = doc;
    workspace.heldLineIds = heldLineIds(doc);
    return doc;
  };
  const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

  it("shows the Outline in the Story tab with the held line marked, and says why only a rewrite releases it here", () => {
    handBuilt();
    expect(workspace.heldLineIds).toEqual(["line-2"]);
    const markup = renderToStaticMarkup(storyTab());
    expect(markup).toContain('<section aria-label="Held lines"');
    expect(markup).not.toContain("Automatic production");
    const said = text(markup);
    expect(said).toContain("1 line");
    expect(said).toContain("Only automatic production assesses claims, and this production has no automatic run: rewrite a held line in your own words, or make it yours as it is, to release it.");
    // The Outline itself, with the held line's mark describing its field; its lines are spoken lines, named by scene and place.
    expect(markup).toMatch(/<textarea aria-label="Scene 2 line 1"[^>]*aria-describedby="outline-voice-scene-2:line-2 outline-lines-note outline-held-scene-2:line-2"/);
    expect(said).toContain("Held from narration.");
    expect(said).toContain("A line you rewrite here is your own words");
    // The explanation comes before the Outline and outside the region that scrolls, and the status is in words and in the
    // Warning tone's tokens (a held line needs attention; nothing failed), never a raw colour.
    expect(markup.indexOf("A held line cites a research claim")).toBeGreaterThan(0);
    expect(markup.indexOf("A held line cites a research claim")).toBeLessThan(markup.indexOf("data-outline-region"));
    expect(markup).toContain("border-warning/40 bg-warning-surface");
    expect(markup).not.toMatch(/destructive|#[0-9a-f]{3,6}\b|rgb\(/i);
  });

  it("shows the script without a word about held lines when no scene shows one, and says a video started by hand has none (#499)", () => {
    handBuilt();
    workspace.heldLineIds = [];
    const plain = renderToStaticMarkup(storyTab());
    expect(plain).toContain('<section aria-label="Script"');
    expect(plain).not.toContain("Held lines");
    expect(plain).toContain('aria-label="Scene 2 line 1"');
    workspace.production = { ...handBuiltProduction(), storyboard: { scenes: [] } };
    workspace.heldLineIds = ["line-1"];
    // A held line no scene shows is in no caption, so there is nothing to say about it.
    const empty = renderToStaticMarkup(storyTab());
    expect(text(empty)).toContain("This video was started by hand, so it has no script.");
    expect(empty).not.toContain("Held lines");
  });

  it("releases the line: the rewrite it sends, applied by the engine, leaves no line held and the scene's caption shown again", async () => {
    const doc = handBuilt();
    const words = (p: Production, clipId: string) => {
      const result = compile(p, new Map(), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
      if (!result.ok) throw new Error(JSON.stringify(result.issues));
      return result.plan.captions.filter((c) => c.clipId === clipId).map((c) => c.text).join(" ");
    };
    // Held, the line keeps the scene's caption out of the picture.
    expect(words(doc, "scene-2-cap")).toBe("");
    // The panel's Outline is the one the automatic production panel shows, for spoken lines (the first case shows the label).
    await field(OutlinePanel({ spoken: true }), "Scene 2 line 1")!.props.onCommit("A walk in the morning helps me sleep.");
    expect(workspace.applied).toEqual([{ label: "Line 1 of scene 2", ops: [{ op: "editScriptLine", lineId: "line-2", text: "A walk in the morning helps me sleep.", claimIds: [] }] }]);
    const result = applyChangeSet(doc, { id: "cs-release", baseRevision: doc.revision, at: "2026-12-07T10:00:00.000Z", by: "user", summary: workspace.applied[0].label, ops: workspace.applied[0].ops });
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
    expect(heldLines(result.production)).toEqual([]);
    // The scene's caption is the person's, so it shows its own words again once no line of the scene is held.
    expect(words(result.production, "scene-2-cap")).toBe("Light in the morning.");
  });

  it("offers nothing the engine refuses on a locked scene's held line: no Make this line mine, a read-only title and lines, and the mark and the panel say it stays held (#372)", () => {
    const doc = handBuilt();
    doc.storyboard!.scenes[1].status = "locked";
    // Scene 1 shows the held line too: it cannot change there either.
    doc.storyboard!.scenes[0].scriptLineIds = ["line-1", "line-2"];
    workspace.heldLineIds = heldLineIds(doc);
    const markup = renderToStaticMarkup(storyTab());
    const input = (label: string) => new RegExp(`<textarea aria-label="${label}"[^>]*>`).exec(markup)![0];
    expect(markup).not.toContain("Make this line mine");
    expect(input("Scene 2 line 1")).toContain('aria-describedby="outline-voice-scene-2:line-2 outline-lines-note outline-locked-scene-2 outline-held-scene-2:line-2"');
    expect(input("Scene 1 line 2")).toContain('aria-describedby="outline-voice-scene-1:line-2 outline-lines-note outline-locked-scene-1:line-2 outline-held-scene-1:line-2"');
    for (const label of ["Scene 2 line 1", "Scene 1 line 2", "Scene 2 title"]) expect(input(label), label).toContain('readOnly=""');
    expect(input("Scene 2 title")).toContain('aria-describedby="outline-locked-scene-2"');
    // Another scene's title and lines are edited as before.
    for (const label of ["Scene 1 title", "Scene 1 line 1"]) expect(input(label), label).not.toContain("readOnly");
    const said = text(markup);
    expect(said).toContain("This scene is locked, so it cannot change.");
    expect(said).toContain("A locked scene shows this line too, so it cannot change.");
    expect(said).toContain("It is in a locked scene, so it cannot be rewritten or made yours, and it stays held.");
    expect(said).not.toContain("Rewrite it here to release it");
    expect(said).toContain("A held line in a locked scene cannot change, so it stays held.");
    // In a silent outline the same field is a caption, and the note calls it one.
    const silent = text(renderToStaticMarkup(createElement(OutlinePanel, {})));
    expect(silent).toContain("A locked scene shows this caption too, so it cannot change.");
    expect(silent).not.toContain("shows this line too");
    // What is not offered is what the engine refuses.
    for (const ops of [[{ op: "editScriptLine", lineId: "line-2", text: "Morning light helps you fall asleep sooner.", claimIds: [] }], [{ op: "editScriptLine", lineId: "line-2", text: "Light helps." }], [{ op: "editScene", sceneId: "scene-2", patch: { title: "Light" } }]]) {
      const result = applyChangeSet(doc, { id: "cs-locked", baseRevision: doc.revision, at: "2026-12-07T10:00:00.000Z", by: "user", summary: "Edit", ops });
      expect(result.status).toBe("rejected");
    }
  });

  it("releases a line that is right as it is: Make this line mine sends it unchanged, citing nothing, and the caption shows again", () => {
    const doc = handBuilt();
    const markup = renderToStaticMarkup(createElement(OutlinePanel, { spoken: true }));
    // One action per held line, described by the line's mark.
    expect(markup.match(/>Make this line mine</g)).toHaveLength(1);
    expect(markup).toMatch(/<button[^>]*aria-describedby="outline-held-scene-2:line-2"[^>]*>Make this line mine<\/button>/);
    button(OutlinePanel({ spoken: true }), "Make this line mine")!.props.onClick();
    expect(workspace.applied).toEqual([{ label: "Make line 1 of scene 2 yours", ops: [{ op: "editScriptLine", lineId: "line-2", text: "Morning light helps you fall asleep sooner.", claimIds: [] }] }]);
    const result = applyChangeSet(doc, { id: "cs-mine", baseRevision: doc.revision, at: "2026-12-07T10:00:00.000Z", by: "user", summary: workspace.applied[0].label, ops: workspace.applied[0].ops });
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
    expect(heldLines(result.production)).toEqual([]);
    const compiled = compile(result.production, new Map(), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    expect(compiled.plan.captions.filter((c) => c.clipId === "scene-2-cap").map((c) => c.text)).toEqual(["Light in the morning."]);
  });
});
