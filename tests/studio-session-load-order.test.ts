/**
 * The production session shows only its newest load (#284). The automatic
 * run's panel reloads the session when a pass ends, which can overlap a
 * command's own reload; an older answer arriving last must not put an older
 * revision back on screen.
 */
import { describe, expect, it } from "vitest";

import type { StudioApi } from "@/lib/video/studio/api";
import { ProductionSession } from "@/lib/video/studio/production-session";
import type { PreviewView, ProductionView } from "@/lib/video/studio/types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const view = (revision: number) => ({ revision, production: { id: "p" } }) as unknown as ProductionView;
const preview = (revision: number) => ({ revision }) as unknown as PreviewView;

/** An API whose every read waits until the test answers it, in any order. */
function slowApi() {
  const reads: { production: ReturnType<typeof deferred<ProductionView>>; preview: ReturnType<typeof deferred<PreviewView>> }[] = [];
  const api = {
    production: () => {
      reads.push({ production: deferred(), preview: deferred() });
      return reads[reads.length - 1].production.promise;
    },
    preview: () => reads[reads.length - 1].preview.promise,
  } as unknown as StudioApi;
  const answer = async (i: number, revision: number) => {
    reads[i].production.resolve(view(revision));
    reads[i].preview.resolve(preview(revision));
  };
  return { api, reads, answer };
}

describe("overlapping loads", () => {
  it("keeps the newest load's revision when an older load answers last", async () => {
    const { api, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    const older = session.load(); // e.g. the run panel's reload, sent before the edit committed
    const newer = session.load(); // the command's own reload, after the edit
    await answer(1, 8);
    await newer;
    expect(session.getSnapshot().view?.revision).toBe(8);
    await answer(0, 7);
    await older;
    expect(session.getSnapshot().view?.revision).toBe(8);
    expect(session.getSnapshot().preview).toEqual(preview(8));
  });

  it("ignores an older load's failure once a newer load has answered", async () => {
    const { api, reads, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    const older = session.load();
    const newer = session.load();
    await answer(1, 8);
    await newer;
    reads[0].production.reject(new Error("network"));
    reads[0].preview.resolve(preview(7));
    await older;
    expect(session.getSnapshot()).toMatchObject({ status: "ready", error: null });
    expect(session.getSnapshot().view?.revision).toBe(8);
  });

  it("shows a newer answer at once, even while a later-started load is still pending", async () => {
    // A command's own reload starts, then the run panel's; the command's answer arrives first.
    const { api, reads, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    const command = session.load();
    const panel = session.load();
    await answer(0, 8);
    await command;
    expect(session.getSnapshot().view?.revision).toBe(8);
    // The panel's load fails: the command's revision stays on screen, and the failure is recorded beside it.
    reads[1].production.reject(new Error("network"));
    reads[1].preview.resolve(preview(8));
    await panel;
    expect(session.getSnapshot()).toMatchObject({ status: "ready", error: { code: "unexpected_error" } });
    expect(session.getSnapshot().view?.revision).toBe(8);
  });

  it("still shows a later-started load's answer after an earlier one was shown", async () => {
    const { api, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    const first = session.load();
    const second = session.load();
    await answer(0, 8);
    await first;
    await answer(1, 9);
    await second;
    expect(session.getSnapshot().view?.revision).toBe(9);
  });

  it("still shows a single load's answer", async () => {
    const { api, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    const only = session.load();
    await answer(0, 3);
    await only;
    expect(session.getSnapshot().view?.revision).toBe(3);
  });
});

describe("showing something together with a load's answer (#368)", () => {
  it("hands the caller the update that shows the answer, so the run's report and the production it committed appear at once", async () => {
    const { api, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    const seen: string[] = [];
    session.subscribe(() => seen.push(`production ${session.getSnapshot().view?.revision}`));
    const load = session.load((show) => {
      seen.push("report");
      show();
    });
    await answer(0, 4);
    expect(await load).toBe(true);
    expect(seen).toEqual(["report", "production 4"]);
  });

  it("shows it with a later load's answer when that answers first, as a command's own reload may (#368)", async () => {
    const { api, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    const seen: string[] = [];
    session.subscribe(() => seen.push(`production ${session.getSnapshot().view?.revision}`));
    const run = session.load((show) => {
      seen.push("report");
      show();
    });
    const command = session.load();
    await answer(1, 8);
    expect(await command).toBe(true);
    expect(seen).toEqual(["report", "production 8"]);
    // The run's own load answers last: it shows nothing, and the pairing was kept.
    await answer(0, 7);
    expect(await run).toBe(true);
    expect(seen).toEqual(["report", "production 8"]);
    expect(session.getSnapshot().view?.revision).toBe(8);
  });

  it("does not call it, and says so, when the read failed before any answer was shown", async () => {
    const { api, reads, answer } = slowApi();
    const session = new ProductionSession(api, "p");
    let called = 0;
    const failed = session.load(() => void (called += 1));
    reads[0].production.reject(new Error("network"));
    reads[0].preview.resolve(preview(9));
    expect(await failed).toBe(false);
    // A later load is not shown with it either: nothing waits for a load that failed.
    const later = session.load();
    await answer(1, 8);
    expect(await later).toBe(true);
    expect(called).toBe(0);
    expect(session.getSnapshot().view?.revision).toBe(8);
  });
});
