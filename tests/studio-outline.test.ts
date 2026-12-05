/**
 * The Studio's Outline and the lines of a narrated script (#345): rewriting a
 * line that cites research claims makes it the person's own words, so the edit
 * also clears its claim links. That is how a held line is released from the
 * Studio, which cannot edit claims, and it stops a claim that changes later
 * from holding or revising a line the person wrote. A note says so, tied to
 * the lines it concerns. The panel is rendered to HTML as the server renders
 * it, and its fields' commit handlers are called as a field calls them, with
 * the workspace given by a stand-in.
 */
import { isValidElement, createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Production } from "@/types/production";

const workspace = vi.hoisted(() => ({
  applied: [] as Array<{ label: string; ops: unknown[] }>,
  production: null as unknown,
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
    state: { busy: workspace.busy, view: { production: workspace.production } },
  }),
}));

const { OutlinePanel } = await import("@/components/studio/OutlinePanel");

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
    storyboard: { scenes: [{ id: "scene-1", title: "Why evenings matter", scriptLineIds: ["line-1", "line-2"] }] },
  } as unknown as Production;
}

beforeEach(() => {
  workspace.applied = [];
  workspace.busy = false;
  workspace.production = narrated();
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
    workspace.production = { script: { sections: [{ id: "sec-1", role: "point", lines: [{ id: "line-1", speaker: "narrator", text: "Move the last cup before noon.", claimIds: [] }] }] }, storyboard: { scenes: [{ id: "scene-1", title: "Earlier coffee", scriptLineIds: ["line-1"] }] } };
    expect(renderToStaticMarkup(createElement(OutlinePanel, {}))).not.toContain("outline-lines-note");
    await field(OutlinePanel({}), "Scene 1 caption")!.props.onCommit("Coffee before noon.");
    expect(workspace.applied).toEqual([{ label: "Caption of scene 1", ops: [{ op: "editScriptLine", lineId: "line-1", text: "Coffee before noon." }] }]);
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
    const described = [...markup.matchAll(/<input aria-label="([^"]*)"[^>]*aria-describedby="outline-lines-note"/g)].map((m) => m[1]);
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
  const html = (held?: string[]) => renderToStaticMarkup(createElement(OutlinePanel, { held }));

  it("is marked in words beside its field, which the field is described by, and in no other line", () => {
    const markup = html(["line-1", "line-2"]);
    // line-2 cites nothing (it is the person's own words), so whatever the last pass saw, it is not held now.
    expect([...markup.matchAll(/id="(outline-held-[^"]*)"/g)].map((m) => m[1])).toEqual(["outline-held-line-1"]);
    expect(markup).toContain("Held from narration.");
    expect(markup).toContain("Rewrite it here to release it.");
    const described = [...markup.matchAll(/<input aria-label="([^"]*)"[^>]*aria-describedby="([^"]*)"/g)].map((m) => [m[1], m[2]]);
    expect(described).toEqual([["Scene 1 line 1", "outline-lines-note outline-held-line-1"]]);
  });

  it("marks every held line the finding names, each described by its own mark", () => {
    const two = narrated() as unknown as { script: { sections: { lines: { id: string; text: string; claimIds: string[]; speaker: string }[] }[] } };
    two.script.sections[0].lines[1].claimIds = ["claim-2"];
    workspace.production = two;
    const markup = html(["line-1", "line-2"]);
    expect([...markup.matchAll(/id="(outline-held-[^"]*)"/g)].map((m) => m[1])).toEqual(["outline-held-line-1", "outline-held-line-2"]);
    expect([...markup.matchAll(/aria-describedby="([^"]*)"/g)].map((m) => m[1])).toEqual(["outline-lines-note outline-held-line-1", "outline-lines-note outline-held-line-2"]);
  });

  it("is not shown when the last pass held nothing", () => {
    expect(html()).not.toContain("Held from narration");
    expect(html([])).not.toContain("outline-held-");
  });

  it("uses the app's colour tokens and no colour of its own", () => {
    const markup = html(["line-1"]);
    const note = /<p id="outline-held-line-1" class="([^"]*)"/.exec(markup)![1];
    expect(note).toBe("col-start-2 text-[11px] text-destructive");
    const input = /<input aria-label="Scene 1 line 1" class="([^"]*)"/.exec(markup) ?? /<input[^>]*aria-label="Scene 1 line 1"[^>]*class="([^"]*)"/.exec(markup);
    expect(input![1]).toContain("border-destructive");
    expect(`${note} ${input![1]}`).not.toMatch(/#[0-9a-f]{3,6}|rgb/i);
  });
});
