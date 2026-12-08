/**
 * The Inspector's note on captions automatic production made (#345): the
 * preview and the render show what the narration says, or the script's lines
 * in a scene without narration (#348), which can differ from the stored cue
 * text the form shows, and writing or editing words there makes the captions
 * the person's. The form is rendered to HTML as the server renders
 * it, with the workspace given by a stand-in; the decision is the helper the
 * compiler and the Outline use (`isAutomaticCaption`).
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { captionWords } from "@/lib/video/capabilities/captions";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { heldLineIds } from "@/lib/video/production/claims";
import { applyChangeSet, realizationDigest } from "@/lib/video/production/changes";
import { compile } from "@/lib/video/render/compile";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import { keepableWords } from "@/lib/video/studio/caption-words";
import type { Clip, GraphicsClip, Production } from "@/types/production";
import { handBuiltProduction, TYPED_CAPTION } from "./helpers/production-fixtures";

const workspace = vi.hoisted(() => ({
  production: null as unknown,
  // The preview the server compiled, of the revision it names; none by default.
  preview: { revision: 0, preview: { ok: false } } as unknown,
  heldLineIds: [] as string[],
  // Who wrote each automatic caption's stored words, as the production view says from the journal (#372).
  captionAuthors: [] as Array<{ clipId: string; writtenBy: string }>,
  applied: [] as Array<{ label: string; ops: unknown[] }>,
  busy: false,
}));

vi.mock("@/components/studio/workspace", () => ({
  useWorkspace: () => ({
    session: {
      apply: async (label: string, ops: unknown[]) => {
        workspace.applied.push({ label, ops });
        return "applied";
      },
      getSnapshot: () => ({}),
      dismissRefusal: () => undefined,
    },
    state: { busy: workspace.busy, refusal: null, preview: workspace.preview, view: { production: workspace.production, heldLineIds: workspace.heldLineIds, captionAuthors: workspace.captionAuthors } },
  }),
}));

const { InspectorGraphic } = await import("@/components/studio/InspectorGraphic");
const { CaptionWordsOffer } = await import("@/components/studio/CaptionWordsOffer");
const { graphicKindInfo } = await import("@/lib/video/studio/capability-forms");

const clip = (by: "system" | "user" | "agent", overrides: Partial<GraphicsClip> = {}) =>
  ({
    kind: "graphics",
    id: "scene-1-cap",
    sceneId: "scene-1",
    start: 0,
    duration: 90,
    layer: "front",
    capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 90, text: "A line the script no longer says." }] } },
    provenance: { by, changeSetId: "cs-1" },
    ...overrides,
  }) as unknown as GraphicsClip;

function production(withScript = true): Production {
  return {
    revision: 0,
    format: { fps: 30 },
    script: withScript ? { sections: [{ id: "sec-1", role: "point", lines: [{ id: "line-1", speaker: "narrator", text: "The line now.", claimIds: [] }] }] } : null,
    storyboard: { scenes: [{ id: "scene-1", title: "Scene", scriptLineIds: ["line-1"] }] },
    // The clip's track: only where it is matters to the form.
    timeline: { captions: { presetId: null, hidden: false }, tracks: [{ id: "t-captions", kind: "graphics", hidden: false, clips: [{ id: "scene-1-cap" }] }] },
  } as unknown as Production;
}

const form = (c: GraphicsClip) => renderToStaticMarkup(createElement(InspectorGraphic, { clip: c, info: graphicKindInfo("captions"), entry: null, update: () => undefined }));
// What the preview shows of a narrated scene is what its take says, and a re-timing of those words is kept (#348).
const NOTE = "Automatic captions. The preview and the render show what the narration says, or the script&#x27;s lines in a scene without narration, which can differ from the cue text below. Re-timing cues that hold those words is kept. Writing or editing words here makes the captions yours.";

beforeEach(() => {
  workspace.production = production();
  workspace.preview = { revision: 0, preview: { ok: false } };
  workspace.heldLineIds = [];
  workspace.captionAuthors = [];
  workspace.applied = [];
  workspace.busy = false;
});

describe("the Inspector's note on automatic captions", () => {
  it("says the preview and the render follow the script, and that writing words makes the captions the person's, and describes the cue list by it", () => {
    const html = form(clip("system"));
    expect(html).toContain(NOTE);
    const id = /<p id="([^"]+)" class="[^"]*">Automatic captions\./.exec(html)![1];
    expect(html).toMatch(new RegExp(`<ol aria-labelledby="[^"]+" aria-describedby="${id}"`));
    // The stored cue text is still what the form shows and edits.
    expect(html).toContain("A line the script no longer says.");
  });

  it("uses the app's colour tokens and states it in words", () => {
    const note = /<p id="[^"]+" class="([^"]*)">Automatic captions\./.exec(form(clip("system")))![1];
    expect(note).toBe("text-[11px] leading-4 text-muted-foreground");
    expect(note).not.toMatch(/#[0-9a-f]{3,6}|rgb/i);
  });

  it.each(["user", "agent"] as const)("is not shown on captions %s wrote", (by) => {
    const html = form(clip(by));
    expect(html).not.toContain("Automatic captions.");
    expect(html).not.toMatch(/<ol[^>]*aria-describedby/);
  });

  it("is not shown where the compiler would not treat the clip as automatic: no scene, or a production with no script", () => {
    expect(form(clip("system", { sceneId: undefined }))).not.toContain("Automatic captions.");
    workspace.production = production(false);
    expect(form(clip("system"))).not.toContain("Automatic captions.");
  });
});

// A caption a person typed before #345 that a pass of the earlier engine moved is stamped `system`, so the preview shows the
// script's line in it; the form offers to keep its words, quoting them, in one step (#357).
describe("the offer to keep a caption's words", () => {
  const TYPED = "Words I typed before a pass moved this caption.";
  const typed = () => clip("system", { capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: [{ start: 0, end: 90, text: TYPED }] } } } as Partial<GraphicsClip>);
  /** The preview of revision `revision`, whose captions show `shown` in the clip. */
  const previewing = (shown: string | null, revision = 0) => {
    workspace.preview = { revision, preview: { ok: true, plan: { captions: shown === null ? [] : [{ clipId: "scene-1-cap", startFrame: 0, endFrame: 90, text: shown }] } } };
  };
  const offer = (html: string) => /<div role="group" aria-labelledby="([^"]+)"[^>]*>([\s\S]*?)<\/button><\/div>/.exec(html);
  const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

  it("quotes the stored words when the preview shows others, says what using them does, and describes its button by both", () => {
    previewing("The line now.");
    const html = form(typed());
    const found = offer(html);
    expect(found).not.toBeNull();
    const said = words(found![2]);
    expect(said).toContain(`These words are not shown ${TYPED}`);
    expect(said).toContain("The preview and the render show \u201cThe line now.\u201d in these captions instead. If you typed these words, use them: the captions become yours and show them, and stop following the script. Undo takes it back.");
    expect(said).toContain("Use these words");
    const button = /<button[^>]*type="button"[^>]*aria-describedby="([^"]+)"[^>]*>/.exec(found![2])![1].split(" ");
    expect(button.map((id) => words(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</(p|blockquote)>`).exec(html)![1]))).toEqual([TYPED, expect.stringContaining("If you typed these words")]);
    // It follows the note, in the app's neutral tokens, never a raw colour.
    expect(html.indexOf("Automatic captions.")).toBeLessThan(html.indexOf("These words are not shown"));
    expect(found![0]).toContain("border-border bg-muted/40");
    expect(found![0]).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
  });

  it("commits one change set that keeps the clip's words, which the engine makes the person's caption, showing them", () => {
    previewing("The line now.");
    /** The element in the tree the offer returns whose click handler is set: its button. */
    const button = (node: ReactNode): ReactElement<{ onClick: () => void; disabled: boolean }> | null => {
      if (Array.isArray(node)) return node.map(button).find(Boolean) ?? null;
      if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) return null;
      return node.props.onClick ? (node as ReactElement<{ onClick: () => void; disabled: boolean }>) : button(node.props.children);
    };
    button(CaptionWordsOffer({ clip: typed() }))!.props.onClick();
    expect(workspace.applied).toEqual([{ label: "Use the caption's words", ops: [{ op: "keepCaptionWords", clipId: "scene-1-cap" }] }]);
    // Applied by the engine to a production made by hand, it makes the compiler show the words the offer quoted, and nothing is offered then.
    const plan = (p: Production) => {
      const compiled = compile(p, new Map(), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
      return compiled.plan;
    };
    const doc = handBuiltProduction();
    const first = (p: Production) => p.timeline.tracks[0].clips[0] as GraphicsClip;
    expect(keepableWords(doc, first(doc), plan(doc), heldLineIds(doc))?.words).toBe(TYPED_CAPTION);
    const result = applyChangeSet(doc, { id: "cs-keep", baseRevision: doc.revision, at: "2026-12-07T10:00:00.000Z", by: "user", summary: "Use the caption's words", ops: workspace.applied[0].ops });
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
    expect(plan(result.production).captions.filter((c) => c.clipId === "scene-1-cap").map((c) => c.text)).toEqual([TYPED_CAPTION]);
    expect(keepableWords(result.production, first(result.production), plan(result.production), [])).toBeNull();
    // It is turned off while a command runs.
    workspace.busy = true;
    expect(button(CaptionWordsOffer({ clip: typed() }))!.props.disabled).toBe(true);
  });

  it("says what is shown when the preview shows nothing, and that nothing is while the scene's only line is held", () => {
    previewing("");
    workspace.heldLineIds = ["line-1"];
    expect(words(offer(form(typed()))![2])).toContain("The preview and the render show no words in these captions now. If you typed these words, use them");
    expect(words(offer(form(typed()))![2])).toContain("Undo takes it back. While a line of this scene is held from narration, they show nothing.");
  });

  it("is offered only for automatic captions whose stored words the current preview does not show", () => {
    // The preview shows what the clip holds: nothing to keep.
    previewing(TYPED);
    expect(form(typed())).not.toContain("These words are not shown");
    // The preview shows nothing of it: its words are offered.
    previewing(null);
    expect(form(typed())).toContain("These words are not shown");
    // A preview of another revision, or none, says nothing about these captions now.
    previewing("The line now.", 1);
    expect(form(typed())).not.toContain("These words are not shown");
    workspace.preview = { revision: 0, preview: { ok: false, issues: [] } };
    expect(form(typed())).not.toContain("These words are not shown");
    // Captions a person or an agent wrote are theirs already.
    previewing("The line now.");
    expect(form(clip("user"))).not.toContain("These words are not shown");
    // Hidden captions show nothing, so what they show cannot be told.
    workspace.production = { ...production(), timeline: { captions: { presetId: null, hidden: true }, tracks: [{ id: "t-captions", kind: "graphics", hidden: false, clips: [typed()] }] } };
    expect(form(typed())).not.toContain("These words are not shown");
  });

  it("says who wrote the words when the journal says a person or an agent did, and offers them without the hedge (#372)", () => {
    previewing("The line now.");
    workspace.captionAuthors = [{ clipId: "scene-1-cap", writtenBy: "user" }];
    const said = words(offer(form(typed()))![2]);
    expect(said).toContain("You wrote these words. The preview and the render show \u201cThe line now.\u201d in these captions instead. Use them, and the captions become yours and show them, and stop following the script. Undo takes it back.");
    expect(said).not.toContain("If you typed");
    workspace.captionAuthors = [{ clipId: "scene-1-cap", writtenBy: "agent" }];
    expect(words(offer(form(typed()))![2])).toContain("An agent wrote these words. The preview");
  });

  it("is never offered for words automatic production wrote, as the journal says (#372)", () => {
    previewing("The line now.");
    workspace.captionAuthors = [{ clipId: "scene-1-cap", writtenBy: "system" }];
    expect(form(typed())).not.toContain("These words are not shown");
    // Another clip's answer says nothing about this one.
    workspace.captionAuthors = [{ clipId: "scene-2-cap", writtenBy: "system" }];
    expect(form(typed())).toContain("These words are not shown");
  });

  it("says the history does not say who wrote the words, and keeps the hedge, when the journal cannot say (#372)", () => {
    previewing("The line now.");
    workspace.captionAuthors = [{ clipId: "scene-1-cap", writtenBy: "unknown" }];
    expect(words(offer(form(typed()))![2])).toContain("The history kept of this production does not say who wrote these words. The preview and the render show \u201cThe line now.\u201d in these captions instead. If you typed these words, use them:");
  });

  it("waits while the person has a draft of these captions, since saving typed words makes them theirs", () => {
    previewing("The line now.");
    const draft = { draft: { kind: "captions", preset: "sentence", position: "lower", accent: "", cues: [{ start: "0", end: "90", text: "Something else." }] }, base: "{}", issues: null };
    const html = renderToStaticMarkup(createElement(InspectorGraphic, { clip: typed(), info: graphicKindInfo("captions"), entry: draft as never, update: () => undefined }));
    expect(html).not.toContain("These words are not shown");
  });
});

// Only words automatic production did not write are offered: the audit's cases, on documents the engine admits (#357).
describe("which captions the offer is for", () => {
  const plan = (p: Production) => {
    const compiled = compile(p, new Map(), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
    return compiled.plan;
  };
  const clipIn = (p: Production, id: string) => p.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id) as GraphicsClip;
  const offer = (p: Production, id: string) => keepableWords(p, clipIn(p, id), plan(p), heldLineIds(p));
  const shown = (p: Production, id: string) => captionWords(plan(p).captions.filter((c) => c.clipId === id).map((c) => c.text).join(" "));
  const cues = (text: string) => ({ preset: "sentence", position: "lower", cues: [{ start: 0, end: 90, text }] });
  const person = (p: Production, ops: unknown[]) => {
    const result = applyChangeSet(p, { id: `cs-${p.revision}`, baseRevision: p.revision, at: "2026-12-07T10:00:00.000Z", by: "user", summary: "Test", ops });
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
    return result.production;
  };

  it("offers typed words with what the preview shows instead", () => {
    const doc = handBuiltProduction();
    expect(offer(doc, "scene-1-cap")).toEqual({ words: TYPED_CAPTION, shown: "Start the evening an hour earlier.", whileHeld: null, writtenBy: "unknown" });
  });

  it("offers nothing in a scene as its realization made it, whose words were the script's when realized", () => {
    const doc = handBuiltProduction();
    clipIn(doc, "scene-1-cap").capability.params = cues("Start the evening an hour earlier.");
    doc.storyboard!.scenes[0].realization = { clipIds: ["scene-1-cap"], materializedAtRevision: 0, fingerprint: realizationDigest(doc, "scene-1"), diverged: false };
    const edited = person(doc, [{ op: "editScriptLine", lineId: "line-1", text: "Start the evening two hours earlier." }]);
    expect(shown(edited, "scene-1-cap")).toBe("Start the evening two hours earlier.");
    expect(offer(edited, "scene-1-cap")).toBeNull();
  });

  it("offers nothing for words that are a run of the scene's lines, a held line's included, nor in a locked scene", () => {
    const doc = handBuiltProduction();
    const cap = clipIn(doc, "scene-2-cap");
    cap.provenance = { by: "system", changeSetId: "cs-1" };
    for (const text of ["Morning light helps you fall asleep sooner.", "fall asleep sooner."]) {
      cap.capability.params = cues(text);
      expect(offer(doc, "scene-2-cap")).toBeNull();
    }
    doc.storyboard!.scenes[0].status = "locked";
    expect(offer(doc, "scene-1-cap")).toBeNull();
  });

  it("says what kept words show while a line of the scene is held, as the compiler shows them", () => {
    const doc = handBuiltProduction();
    const cap = clipIn(doc, "scene-2-cap");
    cap.provenance = { by: "system", changeSetId: "cs-1" };
    cap.capability.params = cues("Light in the morning.");
    // Held, the scene's only line leaves nothing to show, before keeping or after.
    expect(offer(doc, "scene-2-cap")).toEqual({ words: "Light in the morning.", shown: "", whileHeld: "nothing", writtenBy: "unknown" });
    expect(shown(person(doc, [{ op: "keepCaptionWords", clipId: "scene-2-cap" }]), "scene-2-cap")).toBe("");
    // With a line that may be shown, the person's caption shows it while the other is held.
    doc.storyboard!.scenes[1].scriptLineIds = ["line-1", "line-2"];
    expect(offer(doc, "scene-2-cap")?.whileHeld).toBe("other lines");
    expect(shown(person(doc, [{ op: "keepCaptionWords", clipId: "scene-2-cap" }]), "scene-2-cap")).toBe("Start the evening an hour earlier.");
  });
});
