/**
 * Narration in the Studio (#348): the narration budget's summary and form,
 * and the preview's note on a take it does not play. Rendered without a
 * browser, React's state stood in for.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Finding } from "@/lib/video/autopilot/types";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], next: 0 }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const k = hooks.next++;
      if (!(k in hooks.values)) hooks.values[k] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks.values[k], (v: unknown) => (hooks.values[k] = typeof v === "function" ? (v as (x: unknown) => unknown)(hooks.values[k]) : v)];
    },
    useId: () => "nb",
  };
});

const { NarrationBudgetForm, narrationSummary, possiblyChargedSummary } = await import("@/components/studio/NarrationBudgetForm");
const { MAX_NARRATION_CHARACTERS } = await import("@/lib/video/autopilot/budget-limits");
const { PreviewNotices } = await import("@/components/studio/PreviewNotices");

type Budget = Parameters<typeof narrationSummary>[0];
const budget = (narrationCharacters: number, narrationCapCharacters: number | null, narrationUncertainCharacters = 0): Budget => ({ capUsd: 5, spentUsd: 0, uncertainUsd: 0, narrationCharacters, narrationUncertainCharacters, narrationCapCharacters, otherPaidUsd: 0, estimate: true });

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

describe("the narration summary", () => {
  it("says no budget is set, what was used without a cap, or what was used of the cap", () => {
    expect(narrationSummary(budget(0, null))).toBe("No narration budget");
    expect(narrationSummary(budget(1234, null))).toBe("Narration 1,234 characters, no cap");
    expect(narrationSummary(budget(1234, 20_000))).toBe("Narration 1,234 of 20,000 characters");
  });

  it("says the characters that may have been charged apart from those charged, never folded into them (#366)", () => {
    expect(narrationSummary(budget(1234, 20_000, 300))).toBe("Narration 1,234 of 20,000 characters");
    expect(possiblyChargedSummary(budget(1234, 20_000, 300))).toBe("300 possibly charged");
    expect(possiblyChargedSummary(budget(1234, 20_000, 1_500))).toBe("1,500 possibly charged");
    expect(possiblyChargedSummary(budget(1234, 20_000))).toBeNull();
    // A run the API read before the field existed has none.
    expect(possiblyChargedSummary({} as Budget)).toBeNull();
  });
});

describe("the narration budget form", () => {
  const sent: number[] = [];
  const said: Array<string | null> = [];
  let answer: string | null = null;
  const props = (b: Budget, enabled = true) => ({
    budget: b,
    busy: false,
    enabled,
    set: async (characters: number) => {
      sent.push(characters);
      return answer;
    },
    say: (text: string | null) => void said.push(text),
  });
  const render = (b: Budget, enabled = true) => {
    hooks.next = 0;
    return NarrationBudgetForm(props(b, enabled)) as ReactNode;
  };
  const type = (b: Budget, value: string) => (find(render(b), (p) => p.id === "nb-narration")!.props.onChange as (e: unknown) => void)({ target: { value } });
  const submit = (b: Budget) => (find(render(b), (_p, t) => t === "form")!.props.onSubmit as (e: unknown) => void)({ preventDefault: () => {} });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    hooks.values = [];
    sent.length = 0;
    said.length = 0;
    answer = null;
  });

  it("shows the cap, or None, and wraps rather than crowding a narrow column", () => {
    const html = renderToStaticMarkup(NarrationBudgetForm(props(budget(0, null))) as ReactElement);
    expect(html).toContain('placeholder="None"');
    expect(html).toMatch(/<form class="[^"]*flex-wrap/);
    hooks.next = 0;
    expect(renderToStaticMarkup(NarrationBudgetForm(props(budget(10, 5000))) as ReactElement)).toContain('placeholder="5000"');
  });

  it("sends a whole number of characters and clears the field once the server took it", async () => {
    const b = budget(0, null);
    type(b, " 20000 ");
    submit(b);
    await settle();
    expect(sent).toEqual([20_000]);
    expect(said).toEqual([null]);
    expect(find(render(b), (p) => p.id === "nb-narration")!.props.value).toBe("");
  });

  it("keeps what was typed, and says the server's refusal, when the server refuses it", async () => {
    answer = "the run is not yours to change";
    const b = budget(0, null);
    type(b, "20000");
    submit(b);
    await settle();
    expect(said).toEqual(["the run is not yours to change"]);
    expect(find(render(b), (p) => p.id === "nb-narration")!.props.value).toBe("20000");
  });

  it("refuses a cap below what narration already used, past the most allowed or not a whole number, and sends nothing", async () => {
    const b = budget(1500, 5000);
    for (const value of ["1499", "0", "2.5", "many", String(MAX_NARRATION_CHARACTERS + 1)]) {
      type(b, value);
      submit(b);
      await settle();
    }
    expect(sent).toEqual([]);
    expect(said.every((s) => s === `Choose a whole number of characters from 1,500 to ${MAX_NARRATION_CHARACTERS.toLocaleString("en-US")}.`)).toBe(true);
    expect(said).toHaveLength(5);
  });

  it("refuses a cap below the characters charged and possibly charged together (#366)", async () => {
    const b = budget(1000, 5000, 500);
    type(b, "1499");
    submit(b);
    await settle();
    expect(sent).toEqual([]);
    expect(said).toEqual([`Choose a whole number of characters from 1,500 to ${MAX_NARRATION_CHARACTERS.toLocaleString("en-US")}.`]);
    type(b, "1500");
    submit(b);
    await settle();
    expect(sent).toEqual([1500]);
  });

  it("can be used only while the run's controls are", () => {
    expect(find(render(budget(0, null), false), (p) => p.id === "nb-narration")!.props.disabled).toBe(true);
    expect(find(render(budget(0, null), false), (p) => p.type === "submit")!.props.disabled).toBe(true);
  });
});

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

describe("the run's finding that no narration voice is chosen (#366)", () => {
  it("links to the brand's screen, where the voice is set, and only for that finding", async () => {
    const { AutopilotReport } = await import("@/components/studio/AutopilotReport");
    const run = (findings: Array<{ code: string; severity: "material" | "info"; message: string }>) => ({
      state: "idle" as const,
      reason: null,
      active: false,
      passes: 1,
      budget: budget(0, 5000),
      report: { pass: 1, startedAt: "", endedAt: "", trigger: "start", state: "idle" as const, committedChangeSets: 0, costUsd: 0, steps: [], findings },
    });
    const noVoice = renderToStaticMarkup(AutopilotReport({ run: run([{ code: "narration_no_voice", severity: "material", message: "No narration voice is chosen, so the video is silent" }]), brandId: "brand one" }) as ReactElement);
    // Straight to the brand's Narration voice section.
    expect(noVoice).toMatch(/<a [^>]*href="\/brands\/brand%20one#voice"[^>]*>Set the brand(&#x27;|')s voice<\/a>/);
    const other = renderToStaticMarkup(AutopilotReport({ run: run([{ code: "narration_engine_not_set_up", severity: "material", message: "No narration engine is set up" }]), brandId: "default" }) as ReactElement);
    expect(other).not.toContain("/brands/");
  });
});

describe("Try once more, for a take charged and not delivered (#366)", () => {
  const run = (findings: Finding[]) => ({
    state: "failed" as const,
    reason: "scene 2 could not be narrated",
    active: false,
    passes: 1,
    budget: budget(37, 5000),
    report: { pass: 1, startedAt: "", endedAt: "", trigger: "start", state: "failed" as const, committedChangeSets: 0, costUsd: 0, steps: [], findings },
  });
  const failed: Finding = { code: "narration_take_failed", severity: "material", sceneId: "scene-2", message: "this scene's narration failed", retryCharacters: 1234 };

  it("offers the button only while the finding offers it, saying it resumes the run and what it may spend", async () => {
    const { AutopilotReport } = await import("@/components/studio/AutopilotReport");
    const sent: string[] = [];
    const tree = AutopilotReport({ run: run([failed]), brandId: "default", retry: { busy: false, send: (sceneId) => void sent.push(sceneId) } }) as ReactNode;
    const button = find(tree, (p) => typeof p.onClick === "function")!;
    expect(button.props.disabled).toBe(false);
    expect(renderToStaticMarkup(button as ReactElement)).toContain("Try once more and resume");
    // Described: this request's characters, charged again, and the resumed run, which may narrate other scenes too.
    const html = renderToStaticMarkup(tree as ReactElement);
    const described = new RegExp(`id="${button.props["aria-describedby"] as string}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? "";
    expect(described).toContain("About 1,234 characters for this scene, charged again");
    expect(described).toContain("the resumed run may also narrate other scenes still waiting, within the narration budget");
    // The scene is named once, by the finding's own prefix.
    expect(html).toContain("Scene 2: </span>this scene&#x27;s narration failed");
    (button.props.onClick as () => void)();
    expect(sent).toEqual(["scene-2"]);
    // Busy, or while a pass runs (the report shown is the one before it): shown but not pressable.
    const pressable = (over: Partial<ReturnType<typeof run>>, busy = false) => !find(AutopilotReport({ run: { ...run([failed]), ...over }, brandId: "default", retry: { busy, send: () => undefined } }) as ReactNode, (p) => typeof p.onClick === "function")!.props.disabled;
    expect(pressable({}, true)).toBe(false);
    expect(pressable({ state: "running" as never })).toBe(false);
    expect(pressable({ active: true })).toBe(false);
    expect(pressable({})).toBe(true);
    // Already tried once more, or another finding: no button.
    const tried: Finding = { ...failed, retryCharacters: undefined };
    for (const findings of [[tried], [{ ...failed, code: "narration_no_voice" }]]) {
      expect(renderToStaticMarkup(AutopilotReport({ run: run(findings), brandId: "default", retry: { busy: false, send: () => undefined } }) as ReactElement)).not.toContain("Try once more");
    }
  });
});
