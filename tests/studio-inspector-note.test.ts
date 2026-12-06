/**
 * The Inspector's note on captions automatic production made (#345): the
 * preview and the render show what the narration says, or the script's lines
 * in a scene without narration (#348), which can differ from the stored cue
 * text the form shows, and writing or editing words there makes the captions
 * the person's. The form is rendered to HTML as the server renders
 * it, with the workspace given by a stand-in; the decision is the helper the
 * compiler and the Outline use (`isAutomaticCaption`).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GraphicsClip, Production } from "@/types/production";

const workspace = vi.hoisted(() => ({ production: null as unknown }));

vi.mock("@/components/studio/workspace", () => ({
  useWorkspace: () => ({
    session: { apply: async () => "applied", getSnapshot: () => ({}), dismissRefusal: () => undefined },
    state: { busy: false, refusal: null, view: { production: workspace.production } },
  }),
}));

const { InspectorGraphic } = await import("@/components/studio/InspectorGraphic");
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
    format: { fps: 30 },
    script: withScript ? { sections: [{ id: "sec-1", role: "point", lines: [{ id: "line-1", speaker: "narrator", text: "The line now.", claimIds: [] }] }] } : null,
    storyboard: { scenes: [{ id: "scene-1", title: "Scene", scriptLineIds: ["line-1"] }] },
  } as unknown as Production;
}

const form = (c: GraphicsClip) => renderToStaticMarkup(createElement(InspectorGraphic, { clip: c, info: graphicKindInfo("captions"), entry: null, update: () => undefined }));
// What the preview shows of a narrated scene is what its take says, and a re-timing of those words is kept (#348).
const NOTE = "Automatic captions. The preview and the render show what the narration says, or the script&#x27;s lines in a scene without narration, which can differ from the cue text below. Re-timing cues that hold those words is kept. Writing or editing words here makes the captions yours.";

beforeEach(() => {
  workspace.production = production();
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
