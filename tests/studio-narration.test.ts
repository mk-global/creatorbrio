/**
 * What the preview says of narration it does not play (#348) and of a look it
 * does not draw (#615). Rendered without a browser.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PreviewNotices } from "@/components/studio/PreviewNotices";

function find(node: ReactNode, accept: (props: Record<string, unknown>, type: unknown) => boolean): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, accept);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (accept(node.props, node.type)) return node;
  return find(node.props.children as ReactNode, accept);
}

describe("the preview's note on narration it does not play", () => {
  it("names each take not heard and why, with a way to select its clip, and says nothing when every take is heard", () => {
    const selected: string[] = [];
    const notice = { code: "narration_not_heard" as const, path: "/timeline/tracks/3/clips/0", message: "this narration is not heard: it says words its scene's lines no longer say, or a line held from narration", clipId: "scene-1-voice" };
    const tree = PreviewNotices({ notices: [notice], onSelectClip: (id) => void selected.push(id), onRemoveTreatment: () => {} }) as ReactElement;
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("This narration is not heard: it says words its scene&#x27;s lines no longer say, or a line held from narration.");
    expect(html).toContain('role="status"');
    (find(tree, (p) => typeof p.onClick === "function")!.props.onClick as () => void)();
    expect(selected).toEqual(["scene-1-voice"]);
    expect(PreviewNotices({ notices: [], onSelectClip: () => {}, onRemoveTreatment: () => {} })).toBeNull();
  });

  it("shows why a transition or effect is not drawn, and takes it away from there, as no shot leads to it (#615, #627)", () => {
    const notice = { code: "picture_edit_idle" as const, path: "/timeline/picture/0", message: '"Dissolve" is not drawn: its film is not in the video', clipId: "look-1" };
    const removed: string[] = [];
    const note = (busy: boolean) => PreviewNotices({ notices: [notice], onSelectClip: () => {}, onRemoveTreatment: (id) => void removed.push(id), busy }) as ReactElement;
    const html = renderToStaticMarkup(note(false));
    expect(html).toContain("is not drawn: its film is not in the video.");
    expect(html).toContain("lucide-eye-off");
    expect(html).toContain("Remove it");
    const button = find(note(false), (p) => typeof p.onClick === "function")!;
    (button.props.onClick as () => void)();
    expect(removed).toEqual(["look-1"]);
    expect(find(note(true), (p) => typeof p.onClick === "function")!.props.disabled).toBe(true);
  });
});
