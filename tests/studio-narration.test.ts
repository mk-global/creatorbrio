/**
 * Narration in the Studio (#348): the automatic run's narration budget, whose
 * summary says how many characters narration has used of the cap, or that no
 * cap is set, and whose form sets a cap within the rule the server enforces,
 * refusing anything else before it is sent; and the preview's note on a
 * narration take it does not play. Rendered and driven without a browser:
 * React's state is stood in for, as in tests/studio-picker-render.test.ts, so
 * the form's own handlers can be called one render after another.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

const { NarrationBudgetForm, narrationSummary } = await import("@/components/studio/NarrationBudgetForm");
const { MAX_NARRATION_CHARACTERS } = await import("@/lib/video/autopilot/budget-limits");
const { PreviewNotices } = await import("@/components/studio/PreviewNotices");

type Budget = Parameters<typeof narrationSummary>[0];
const budget = (narrationCharacters: number, narrationCapCharacters: number | null): Budget => ({ capUsd: 5, spentUsd: 0, uncertainUsd: 0, narrationCharacters, narrationCapCharacters, otherPaidUsd: 0, estimate: true });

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

  it("can be used only while the run's controls are", () => {
    expect(find(render(budget(0, null), false), (p) => p.id === "nb-narration")!.props.disabled).toBe(true);
    expect(find(render(budget(0, null), false), (p) => p.type === "submit")!.props.disabled).toBe(true);
  });
});

describe("the preview's note on narration it does not play", () => {
  it("names each take not heard and why, with a way to select its clip, and says nothing when every take is heard", () => {
    const selected: string[] = [];
    const notice = { code: "narration_not_heard" as const, path: "/timeline/tracks/3/clips/0", message: "this narration is not heard: it says words its scene's lines no longer say, or a line held from narration", clipId: "scene-1-voice" };
    const tree = PreviewNotices({ notices: [notice], onSelectClip: (id) => void selected.push(id) }) as ReactElement;
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("This narration is not heard: it says words its scene&#x27;s lines no longer say, or a line held from narration.");
    expect(html).toContain('role="status"');
    (find(tree, (p) => typeof p.onClick === "function")!.props.onClick as () => void)();
    expect(selected).toEqual(["scene-1-voice"]);
    expect(PreviewNotices({ notices: [], onSelectClip: () => {} })).toBeNull();
  });
});
