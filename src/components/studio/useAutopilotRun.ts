"use client";

/**
 * A production's automatic run, read from the API (#284). It polls quickly
 * while a pass works and slowly otherwise, because an edit starts a pass a
 * few seconds later. When a pass ends, or the run reports a pass the page has
 * not seen, the production session reloads so the editor shows what the run
 * committed, and the run's answer is shown in the same render as the
 * reloaded production, never before it (#368). A reload that fails or takes
 * longer than ten seconds lets the run be shown on its own, and the next read
 * reloads again. The page owns no run state: the server's answer is the truth.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { StudioApiError, type StudioApi } from "@/lib/video/studio/api";
import { passToReload } from "@/lib/video/studio/autopilot-status";
import type { ProductionSession } from "@/lib/video/studio/production-session";
import type { AutopilotRunView } from "@/lib/video/studio/types";

const FAST_MS = 1_500;
const SLOW_MS = 5_000;
/** How long a pass's report waits for the production its pass committed before it is shown on its own. */
const RELOAD_MS = 10_000;

/** `problem` is set when the latest read failed after a good one: `run` is then the last known state, not the current one. */
export type AutopilotRunState =
  | { status: "loading" }
  | { status: "none" }
  | { status: "ready"; run: AutopilotRunView; problem: string | null }
  | { status: "error"; message: string };

export function useAutopilotRun(api: StudioApi, session: ProductionSession, productionId: string) {
  const [state, setState] = useState<AutopilotRunState>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  // The last pass the page has shown; undefined until the first read.
  const seen = useRef<string | null | undefined>(undefined);
  // Answers, and failures to read, are applied one at a time in the order they came, so none is shown while an
  // earlier one waits for its reload, and an earlier answer never clears a later failure.
  const applying = useRef<Promise<void>>(Promise.resolve());
  const inOrder = useCallback((step: () => Promise<void> | void): Promise<void> => {
    const next = applying.current.then(step);
    applying.current = next.catch(() => undefined);
    return next;
  }, []);

  const apply = useCallback(
    (run: AutopilotRunView | null): Promise<void> =>
      inOrder(async () => {
        if (!run) return setState({ status: "none" });
        const show = () => setState({ status: "ready", run, problem: null });
        const before = seen.current;
        const { mark, reload } = passToReload(before, run);
        seen.current = mark;
        if (!reload) return show();
        // A pass's report beside the revision before it marks a line the pass rewrote as changed since its review,
        // and the report before it beside the new revision can too: both are shown in one render (#368), with this
        // reload's answer or that of a load started after it which answers first.
        let abandoned = false;
        const paired = session.load((showProduction) =>
          flushSync(() => {
            if (!abandoned) show();
            showProduction();
          })
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        const outcome = await Promise.race([paired, new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), RELOAD_MS)))]);
        clearTimeout(timer);
        if (outcome === true) return;
        // The reload failed, or has not answered in time: the run is shown on its own so the panel and its controls go
        // on, and the pass counts as unseen, so the next read reloads again. A late answer shows its production only.
        abandoned = true;
        seen.current = before;
        show();
      }),
    [inOrder, session]
  );

  const read = useCallback(async () => {
    let run: AutopilotRunView | null;
    try {
      run = await api.autopilot(productionId);
    } catch (e) {
      const message = e instanceof StudioApiError ? e.message : "The automatic run could not be read.";
      return inOrder(() => setState((s) => (s.status === "ready" ? { ...s, problem: message } : { status: "error", message })));
    }
    return apply(run);
  }, [api, apply, inOrder, productionId]);

  const working = state.status === "ready" && state.problem === null && (state.run.active || state.run.state === "running");
  useEffect(() => {
    // A production made by hand has no automatic run and cannot gain one (a run
    // is created together with its production), so it is not asked again.
    if (state.status === "none") return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await read();
      if (live) timer = setTimeout(() => void tick(), working ? FAST_MS : SLOW_MS);
    };
    timer = setTimeout(() => void tick(), state.status === "loading" ? 0 : working ? FAST_MS : SLOW_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [read, working, state.status]);

  /** Runs a control and shows its answer; a refusal becomes the panel's message. */
  const control = useCallback(
    async (send: () => Promise<AutopilotRunView>) => {
      if (busy) return null;
      setBusy(true);
      try {
        const run = await send();
        await apply(run);
        return null;
      } catch (e) {
        return e instanceof StudioApiError ? e.message : "The request did not reach CreatorBrio.";
      } finally {
        setBusy(false);
      }
    },
    [apply, busy]
  );

  return {
    state,
    busy,
    /** Reads the run now, e.g. after something else changed the production. */
    refresh: read,
    stop: () => control(() => api.stopAutopilot(productionId)),
    resume: () => control(() => api.resumeAutopilot(productionId)),
    retryNarration: (sceneId: string) => control(() => api.retryAutopilotNarration(productionId, sceneId)),
    setBudget: (capUsd: number) => control(() => api.setAutopilotBudget(productionId, capUsd)),
    setNarrationBudget: (characters: number) => control(() => api.setAutopilotNarrationBudget(productionId, characters)),
  };
}
