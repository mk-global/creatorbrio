"use client";

/**
 * Claude's work on one video, read from the server, which owns it (#622). It
 * is read often while Claude works. When the video has a revision the page
 * does not show yet, the production session reloads, so the player and the
 * timeline follow every change as it is made.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { SaidAt, DirectorView } from "@/lib/video/director/types";
import { StudioApiError, type StudioApi } from "@/lib/video/studio/api";
import { readDirected, tellDirected, workDirected, type WorkAction } from "@/lib/video/studio/director";
import type { ProductionSession } from "@/lib/video/studio/production-session";

const WORKING_MS = 1_200;
const QUIET_MS = 6_000;
const told = (e: unknown) => (e instanceof StudioApiError ? e.message : "The request did not reach CreatorBrio.");

/** `problem` is set when the latest request failed, `view` being then the last known state, and when something the person sent was refused, until they send again. */
export type DirectedRead = { status: "loading" } | { status: "none" } | { status: "ready"; view: DirectorView } | { status: "error"; message: string };

export function useDirected(api: StudioApi, session: ProductionSession, productionId: string, off = false) {
  const [read, setRead] = useState<DirectedRead>({ status: "loading" });
  const [problem, setProblem] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const asked = useRef(0);
  const shown = useRef(0);

  /** Shows an answer unless one asked for later has been shown already. */
  const show = useCallback(
    async (from: () => Promise<DirectorView | null>, failed = setProblem): Promise<boolean> => {
      const mine = ++asked.current;
      try {
        const view = await from();
        if (mine > shown.current) {
          shown.current = mine;
          setRead(view ? { status: "ready", view } : { status: "none" });
          setProblem(null);
          const there = session.getSnapshot();
          if (view?.revision != null && there.view && !there.busy && there.view.revision !== view.revision) void session.load();
        }
        return true;
      } catch (e) {
        setRead((r) => (r.status === "loading" ? { status: "error", message: told(e) } : r));
        if (mine > shown.current || failed !== setProblem) failed(told(e));
        return false;
      }
    },
    [session]
  );

  const working = read.status === "ready" && read.view.working;
  // A video Claude has never worked on starts with a message sent from here, so it is not asked again.
  const quiet = off || read.status === "none";
  useEffect(() => {
    if (quiet) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await show(() => readDirected(api, productionId));
      if (live) timer = setTimeout(() => void tick(), working ? WORKING_MS : QUIET_MS);
    };
    timer = setTimeout(() => void tick(), 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, productionId, quiet, show, working]);

  const send = useCallback(
    async (from: () => Promise<DirectorView | null>): Promise<boolean> => {
      setSending(true);
      setRefused(null);
      const done = await show(from, setRefused);
      setSending(false);
      return done;
    },
    [show]
  );
  const say = useCallback((text: string, context?: SaidAt) => send(() => tellDirected(api, productionId, text, context)), [api, productionId, send]);
  const work = useCallback((action: WorkAction) => send(() => workDirected(api, productionId, action)), [api, productionId, send]);
  return { read, problem: refused ?? problem, sending, say, work };
}

export type Directed = ReturnType<typeof useDirected>;
