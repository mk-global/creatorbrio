"use client";

/**
 * The conversation about one video (#556), read from the server, which owns
 * it. While a request is worked on it is read often; when one has changed the
 * video, the production session reloads, so the player and the timeline show
 * the change at once, and the automatic run is read again.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { AssistantContext, AssistantView } from "@/lib/video/assistant/types";
import { StudioApiError, type StudioApi } from "@/lib/video/studio/api";
import { answerAssistant, askAssistant, readAssistant, reviewVideo, type TurnAction } from "@/lib/video/studio/assistant";
import type { ProductionSession } from "@/lib/video/studio/production-session";

const POLL_MS = 700;
const told = (e: unknown) => (e instanceof StudioApiError ? e.message : "The request did not reach CreatorBrio.");
const working = (view: AssistantView | null) => view?.turns.some((t) => t.state === "working") ?? false;

export function useAssistant(api: StudioApi, session: ProductionSession, productionId: string, revision: number, refreshRun: () => Promise<void>) {
  const [view, setView] = useState<AssistantView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const latest = useRef(0);
  const busy = working(view);
  const wasBusy = useRef(false);

  /** Shows an answer unless a later request has been answered already. */
  const show = useCallback(async (from: () => Promise<AssistantView>): Promise<boolean> => {
    const mine = ++latest.current;
    try {
      const next = await from();
      if (mine === latest.current) {
        setView(next);
        setProblem(null);
      }
      return true;
    } catch (e) {
      if (mine === latest.current) setProblem(told(e));
      return false;
    }
  }, []);
  const read = useCallback(() => show(() => readAssistant(api, productionId)), [api, productionId, show]);
  const follow = useCallback(async () => {
    await session.load();
    await refreshRun();
  }, [session, refreshRun]);

  // Whether a change can still be taken back depends on what happened to the video since.
  useEffect(() => {
    const timer = setTimeout(() => void read(), 0);
    return () => clearTimeout(timer);
  }, [read, revision]);

  useEffect(() => {
    if (!busy) {
      if (wasBusy.current) void follow();
      wasBusy.current = false;
      return;
    }
    wasBusy.current = true;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await read();
      if (live) timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [busy, read, follow]);

  const start = useCallback(
    async (from: () => Promise<unknown>): Promise<boolean> => {
      setSending(true);
      try {
        await from();
      } catch (e) {
        setProblem(told(e));
        setSending(false);
        return false;
      }
      // Read once it is stored, so an earlier reading answered late never hides it.
      await read();
      setSending(false);
      return true;
    },
    [read]
  );
  const ask = useCallback((text: string, context: AssistantContext) => start(() => askAssistant(api, productionId, text, context)), [api, productionId, start]);
  const review = useCallback((improve: boolean) => start(() => reviewVideo(api, productionId, improve)), [api, productionId, start]);
  const answer = useCallback(
    async (turnId: string, action: TurnAction, ideas?: string[]) => {
      setSending(true);
      const done = await show(() => answerAssistant(api, productionId, turnId, action, ideas));
      if (done && (action === "undo" || action === "go_back")) await follow();
      setSending(false);
    },
    [api, productionId, show, follow]
  );
  return { view, problem, busy, sending, ask, review, answer };
}
