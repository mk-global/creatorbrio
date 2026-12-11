/**
 * The Studio's client hooks run against a small stand-in for React's hooks (#368): state, refs, memoised callbacks and
 * effects keep their slots across renders, a set state or a session update renders again, and `flushSync` renders at
 * once. Every render is recorded, so a test sees each state the page would draw, as the browser test does, without a
 * browser. Covered: `useAutopilotRun` showing a pass's report with the production its pass committed, and its fallbacks
 * when that reload fails, is answered by another load, or never answers; its answers in the order they came; an
 * Outline field saving a pasted multi-line draft as one line; and `useMediaLibrary` reading the library again when the
 * production on screen uses media it does not hold (#392).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";

import type { StudioApi } from "@/lib/video/studio/api";
import type { AutopilotRunView, PreviewView, ProductionView } from "@/lib/video/studio/types";
import type { Clip } from "@/types/production";

const h = vi.hoisted(() => {
  type Slot = { has?: boolean; value?: unknown; set?: (v: unknown) => void; deps?: unknown[]; cleanup?: unknown };
  const harness = {
    slots: [] as Slot[],
    i: 0,
    effects: [] as Array<() => void>,
    render: null as null | (() => void),
    scheduled: false,
    schedule() {
      if (harness.scheduled) return;
      harness.scheduled = true;
      queueMicrotask(() => {
        if (harness.scheduled) harness.renderNow();
      });
    },
    renderNow() {
      harness.scheduled = false;
      harness.render?.();
    },
  };
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
  const slot = (): Slot => (harness.slots[harness.i++] ??= {});
  const effect = (fn: () => unknown, deps?: unknown[]) => {
    const s = slot();
    if (same(deps, s.deps)) return;
    s.deps = deps;
    harness.effects.push(() => {
      if (typeof s.cleanup === "function") (s.cleanup as () => void)();
      s.cleanup = fn();
    });
  };
  const hooks = {
    useState(init: unknown) {
      const s = slot();
      if (!s.has) {
        s.has = true;
        s.value = typeof init === "function" ? (init as () => unknown)() : init;
        s.set = (v: unknown) => {
          const next = typeof v === "function" ? (v as (p: unknown) => unknown)(s.value) : v;
          if (Object.is(next, s.value)) return;
          s.value = next;
          harness.schedule();
        };
      }
      return [s.value, s.set];
    },
    useRef(init: unknown) {
      const s = slot();
      if (!s.has) {
        s.has = true;
        s.value = { current: init };
      }
      return s.value;
    },
    useCallback(fn: unknown, deps: unknown[]) {
      const s = slot();
      if (!same(deps, s.deps)) {
        s.deps = deps;
        s.value = fn;
      }
      return s.value;
    },
    useMemo(make: () => unknown, deps: unknown[]) {
      const s = slot();
      if (!same(deps, s.deps)) {
        s.deps = deps;
        s.value = make();
      }
      return s.value;
    },
    useEffect: effect,
    useLayoutEffect: effect,
  };
  return { harness, hooks };
});

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), ...h.hooks }));
vi.mock("react-dom", async (original) => ({
  ...(await original<typeof import("react-dom")>()),
  flushSync: (fn: () => void) => {
    fn();
    h.harness.renderNow();
  },
}));

const workspace = vi.hoisted(() => ({ production: null as unknown, applied: [] as Array<{ label: string; ops: unknown[] }> }));
vi.mock("@/components/studio/workspace", () => ({
  useWorkspace: () => ({
    session: {
      apply: async (label: string, ops: unknown[]) => {
        workspace.applied.push({ label, ops });
        return "applied";
      },
    },
    state: { busy: false, view: { production: workspace.production, heldLineIds: [] } },
  }),
}));

const { useAutopilotRun } = await import("@/components/studio/useAutopilotRun");
const { ProductionSession } = await import("@/lib/video/studio/production-session");
const { StudioApiError } = await import("@/lib/video/studio/api");
const { OutlinePanel } = await import("@/components/studio/OutlinePanel");
// The real module: only the Outline's `useWorkspace` is stood in for above.
const { useMediaLibrary } = await vi.importActual<typeof import("@/components/studio/workspace")>("@/components/studio/workspace");

/** Mounts `render` and renders it again whenever its state changes; `seen` is called after every render. */
function mount<T>(render: () => T, seen: (out: T) => void = () => undefined) {
  const out = { current: undefined as T };
  h.harness.slots = [];
  h.harness.render = () => {
    h.harness.i = 0;
    out.current = render();
    for (const run of h.harness.effects.splice(0)) run();
    seen(out.current);
  };
  h.harness.renderNow();
  return out;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

const runView = (pass: number, committedChangeSets: number): AutopilotRunView => ({
  state: "idle",
  reason: null,
  active: false,
  passes: pass,
  budget: { capUsd: 5, spentUsd: 0, uncertainUsd: 0, narrationCharacters: 0, narrationUncertainCharacters: 0, narrationCapCharacters: null, otherPaidUsd: 0, estimate: true },
  report: { pass, startedAt: "2026-12-09T00:00:00.000Z", endedAt: "2026-12-09T00:00:01.000Z", trigger: "edit", state: "idle", committedChangeSets, costUsd: 0, steps: [], findings: [] },
});

/** A run panel over a session whose every read waits for the test, recording each state drawn. */
async function panel() {
  const reads: ReturnType<typeof deferred<AutopilotRunView | null>>[] = [];
  const controls: ReturnType<typeof deferred<AutopilotRunView>>[] = [];
  const loads: { production: ReturnType<typeof deferred<ProductionView>>; preview: ReturnType<typeof deferred<PreviewView>> }[] = [];
  const api = {
    autopilot: () => (reads.push(deferred()), reads.at(-1)!.promise),
    resumeAutopilot: () => (controls.push(deferred()), controls.at(-1)!.promise),
    production: () => (loads.push({ production: deferred(), preview: deferred() }), loads.at(-1)!.production.promise),
    preview: () => loads.at(-1)!.preview.promise,
  } as unknown as StudioApi;
  const session = new ProductionSession(api, "p");
  const answerLoad = (i: number, revision: number) => {
    loads[i].production.resolve({ revision, production: { id: "p" } } as unknown as ProductionView);
    loads[i].preview.resolve({ revision } as unknown as PreviewView);
  };
  const first = session.load();
  answerLoad(0, 1);
  await first;
  const drawn: { pass: number | null; revision: number | null; problem: string | null }[] = [];
  session.subscribe(() => h.harness.schedule());
  const hook = mount(
    () => useAutopilotRun(api, session, "p"),
    (out) => {
      const s = out.state;
      drawn.push({ pass: s.status === "ready" ? (s.run.report?.pass ?? null) : null, revision: session.getSnapshot().view?.revision ?? null, problem: s.status === "ready" ? s.problem : null });
    }
  );
  return { reads, controls, loads, session, answerLoad, drawn, hook, last: () => drawn.at(-1)! };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  h.harness.render = null;
});

/** Pass 1, seen; then the read that reports pass 2, which committed changes, so the editor reloads. */
async function toPassTwo(p: Awaited<ReturnType<typeof panel>>) {
  await vi.advanceTimersByTimeAsync(0);
  p.reads[0].resolve(runView(1, 0));
  await settle();
  expect(p.last()).toMatchObject({ pass: 1, revision: 1 });
  await vi.advanceTimersByTimeAsync(5_000);
  p.reads[1].resolve(runView(2, 1));
  await settle();
  expect(p.loads).toHaveLength(2);
}

describe("the run panel's report and the production its pass committed (#368)", () => {
  it("are drawn in one render when the reload answers", async () => {
    const p = await panel();
    await toPassTwo(p);
    p.answerLoad(1, 2);
    await settle();
    expect(p.last()).toMatchObject({ pass: 2, revision: 2 });
    // Neither the new report over the revision before it, nor the new revision under the report before it.
    expect(p.drawn.filter((d) => (d.pass === 2) !== (d.revision === 2))).toEqual([]);
  });

  it("reloads again on the next read when the reload failed, rather than leaving the report over the revision before it", async () => {
    const p = await panel();
    await toPassTwo(p);
    p.loads[1].production.reject(new StudioApiError(0, "network_error", "The network failed."));
    p.loads[1].preview.resolve({ revision: 2 } as unknown as PreviewView);
    await settle();
    // The run is shown on its own, so the panel is never stuck.
    expect(p.last()).toMatchObject({ pass: 2, revision: 1 });
    await vi.advanceTimersByTimeAsync(5_000);
    p.reads[2].resolve(runView(2, 1));
    await settle();
    expect(p.loads).toHaveLength(3);
    p.answerLoad(2, 2);
    await settle();
    expect(p.last()).toMatchObject({ pass: 2, revision: 2 });
  });

  it("shows the report with a later load's answer when that answers first, such as a command's own reload", async () => {
    const p = await panel();
    await toPassTwo(p);
    const command = p.session.load();
    p.answerLoad(2, 3);
    await command;
    await settle();
    expect(p.last()).toMatchObject({ pass: 2, revision: 3 });
    expect(p.drawn.filter((d) => d.pass === 1 && d.revision !== 1)).toEqual([]);
    // The run's own load answers last, with an older revision: nothing goes back.
    p.answerLoad(1, 2);
    await settle();
    expect(p.last()).toMatchObject({ pass: 2, revision: 3 });
  });

  it("shows the run on its own when the reload never answers, and goes on reading the run", async () => {
    const p = await panel();
    await toPassTwo(p);
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(p.last()).toMatchObject({ pass: 2, revision: 1 });
    // Polling goes on, and the next read reloads again.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(p.reads).toHaveLength(3);
    p.reads[2].resolve(runView(3, 1));
    await settle();
    expect(p.loads).toHaveLength(3);
    p.answerLoad(2, 3);
    await settle();
    expect(p.last()).toMatchObject({ pass: 3, revision: 3 });
    // The abandoned load answers at last: its revision is older, and the report it was paired with is not put back.
    p.answerLoad(1, 2);
    await settle();
    expect(p.last()).toMatchObject({ pass: 3, revision: 3 });
  });

  it("leaves the controls usable when a reload never answers", async () => {
    const p = await panel();
    await vi.advanceTimersByTimeAsync(0);
    p.reads[0].resolve(runView(1, 0));
    await settle();
    const resumed = p.hook.current.resume();
    await settle();
    expect(p.hook.current.busy).toBe(true);
    p.controls[0].resolve(runView(2, 1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await resumed).toBeNull();
    await settle();
    expect(p.hook.current.busy).toBe(false);
    expect(p.last()).toMatchObject({ pass: 2 });
  });

  it("applies answers in the order they came: a later one waits for an earlier one's reload, and a failed read is not hidden by it", async () => {
    const p = await panel();
    await vi.advanceTimersByTimeAsync(0);
    p.reads[0].resolve(runView(1, 0));
    await settle();
    // Resume answers with pass 2, which committed: its reload is pending.
    const resumed = p.hook.current.resume();
    p.controls[0].resolve(runView(2, 1));
    await settle();
    expect(p.loads).toHaveLength(2);
    // A poll then fails to read the run.
    await vi.advanceTimersByTimeAsync(5_000);
    p.reads[1].reject(new StudioApiError(0, "network_error", "CreatorBrio did not answer."));
    await settle();
    // Nothing is drawn ahead of the pending reload: not the report over the revision before it.
    expect(p.drawn.filter((d) => d.pass === 2 && d.revision === 1)).toEqual([]);
    p.answerLoad(1, 2);
    await resumed;
    await settle();
    // The failed read came after Resume's answer, so it is what the panel says last.
    expect(p.last()).toMatchObject({ pass: 2, revision: 2, problem: "CreatorBrio did not answer." });
  });
});

describe("an Outline field (#368)", () => {
  type FieldProps = { label: string; onCommit: (next: string) => Promise<string> };
  function find(node: ReactNode, label: string): ReactElement<FieldProps> | null {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = find(child, label);
        if (found) return found;
      }
      return null;
    }
    if (!isValidElement<{ label?: string; children?: ReactNode }>(node)) return null;
    if (node.props.label === label) return node as ReactElement<FieldProps>;
    return find(node.props.children, label);
  }

  it("saves a pasted multi-line draft as one line, single-spaced", async () => {
    workspace.applied = [];
    workspace.production = {
      script: { origin: "generated", chapters: [{ id: "ch-1", title: "Why", sectionIds: ["sec-1"] }], sections: [{ id: "sec-1", role: "point", lines: [{ id: "line-1", speaker: "narrator", text: "One line.", claimIds: [] }] }] },
      storyboard: { scenes: [{ id: "scene-1", title: "Why", scriptLineIds: ["line-1"] }] },
      timeline: { tracks: [] },
    };
    const element = find((OutlinePanel as (p: object) => ReactNode)({}), "Scene 1 line 1")!;
    const field = mount(() => (element.type as (p: FieldProps) => ReactElement<{ onChange: (e: unknown) => void; onKeyDown: (e: unknown) => void; value: string }>)(element.props));
    field.current.props.onChange({ target: { value: "Morning light,\n  then a walk.\r\n\tSleep comes sooner." } });
    await settle();
    expect(field.current.props.value).toBe("Morning light,\n  then a walk.\r\n\tSleep comes sooner.");
    field.current.props.onKeyDown({ key: "Enter", preventDefault: () => undefined });
    await settle();
    expect(workspace.applied).toEqual([{ label: "Line 1 of scene 1", ops: [{ op: "editScriptLine", lineId: "line-1", text: "Morning light, then a walk. Sleep comes sooner." }] }]);
  });
});

describe("the media library and the production on screen (#392)", () => {
  type Library = Parameters<typeof useMediaLibrary>[1];
  const item = (mediaId: string) => ({ mediaId, derived: { state: "succeeded", files: ["proxy.m4a"] } });
  const base = { start: 0, duration: 30, provenance: { by: "user", changeSetId: "cs" } } as const;
  const sound = (mediaId: string): Clip => ({ ...base, id: `clip-${mediaId}`, kind: "audio", source: { mediaId, inUs: 0, outUs: 1_000_000 }, gainDb: [] });
  const footage = (mediaId: string): Clip => ({ ...base, id: `clip-${mediaId}`, kind: "video", source: { mediaId, inUs: 0, outUs: 1_000_000 } });
  const still = (mediaId: string): Clip => ({ ...base, id: `clip-${mediaId}`, kind: "still", mediaId });
  const title: Clip = { ...base, id: "clip-title", kind: "graphics", capability: { id: "title-card", version: "1", params: {} }, layer: "overlay" } as unknown as Clip;
  /** A production whose timeline holds `clips`, with a compiled preview of `inputs`, or one the compiler refused (null). */
  const showing = (generation: number, clips: Clip[], inputs: string[] | null) =>
    ({
      view: { generation, production: { timeline: { tracks: [{ clips: [...clips, title] }] } } },
      preview: { preview: inputs ? { ok: true, plan: { inputs: inputs.map((mediaId) => ({ mediaId })) } } : { ok: false, issues: [] } },
    }) as unknown as Library;
  const using = (generation: number, clips: string[], inputs: string[] = clips) => showing(generation, clips.map(sound), inputs);

  /** The hook over a library whose every read answers with what `answer` says at that moment. */
  async function library(answer: () => string[] | Error, first: Library) {
    let reads = 0;
    let production = first;
    const api = {
      listMedia: async () => {
        reads++;
        const now = answer();
        if (now instanceof Error) throw now;
        return now.map(item);
      },
    } as unknown as StudioApi;
    const hook = mount(() => useMediaLibrary(api, production));
    await settle();
    return {
      reads: () => reads,
      held: () => hook.current.media.map((m) => m.mediaId),
      show: async (next: Library) => {
        production = next;
        h.harness.schedule();
        await settle();
      },
    };
  }

  it("is read again when a run brings in recordings made since the page opened", async () => {
    let made = ["scene-1"];
    const l = await library(() => made, using(1, ["scene-1"]));
    expect([l.reads(), l.held()]).toEqual([1, ["scene-1"]]);
    made = ["scene-1", "scene-2", "background"];
    await l.show(using(2, ["scene-1", "scene-2", "background"]));
    expect([l.reads(), l.held()]).toEqual([2, made]);
    // Nothing is missing now, so a later edit reads nothing.
    await l.show(using(3, ["scene-2", "scene-1", "background"]));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(l.reads()).toBe(2);
  });

  it("is read again for media only the compiled preview names", async () => {
    let made = ["a"];
    const l = await library(() => made, using(1, ["a"]));
    made = ["a", "b"];
    await l.show(using(1, ["a"], ["a", "b"]));
    expect([l.reads(), l.held()]).toEqual([2, ["a", "b"]]);
  });

  it.each([["sound", sound], ["footage", footage], ["a still", still]])("is read again for %s on the timeline while the preview is refused", async (_, clip) => {
    let made = ["a"];
    const l = await library(() => made, using(1, ["a"]));
    made = ["a", "b"];
    await l.show(showing(2, [sound("a"), clip("b")], null));
    expect([l.reads(), l.held()]).toEqual([2, ["a", "b"]]);
  });

  it("tries a failed read again until it answers", async () => {
    let answer: string[] | Error = ["a"];
    const l = await library(() => answer, using(1, ["a"]));
    answer = new Error("offline");
    await l.show(using(2, ["a", "b"]));
    expect([l.reads(), l.held()]).toEqual([2, ["a"]]);
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(l.reads()).toBe(3);
    answer = ["a", "b"];
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect([l.reads(), l.held()]).toEqual([4, ["a", "b"]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(l.reads()).toBe(4);
  });

  it("asks once for each state of the production for media the library does not hold", async () => {
    const l = await library(() => ["a"], using(1, ["a", "lost"]));
    expect(l.reads()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(l.reads()).toBe(2);
    await l.show(using(2, ["a", "lost"]));
    expect(l.reads()).toBe(3);
  });
});
