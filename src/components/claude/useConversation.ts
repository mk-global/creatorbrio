"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { AskFailed } from "@/lib/workspace/client";
import { claudeApi } from "@/lib/workspace/projects/client";
import type { ProjectView } from "@/lib/workspace/projects/types";

const WORKING_MS = 600;
const RESTING_MS = 6_000;

export type ConversationRead = { status: "loading" } | { status: "ready"; view: ProjectView; /** The view as it was answered, to tell whether another says anything new. */ answer: string; offline: boolean } | { status: "missing" } | { status: "error"; message: string };

/** A conversation as it stands, asked for often while Claude works and seldom while it rests; not at all while the page is hidden. */
export function useConversation(id: string) {
  const [read, setRead] = useState<ConversationRead>({ status: "loading" });
  const again = useRef<() => void>(() => {});

  const show = useCallback((view: ProjectView) => {
    const answer = JSON.stringify(view);
    // The same answer draws nothing again. Compared with what is in the state itself: two answers can come before either is drawn.
    setRead((r) => (r.status === "ready" && !r.offline && r.answer === answer ? r : { status: "ready", view, answer, offline: false }));
  }, []);

  useEffect(() => {
    const ended = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let turn = 0;
    const ask = async () => {
      clearTimeout(timer);
      const mine = ++turn;
      let wait = RESTING_MS;
      try {
        const view = await claudeApi.read(id, ended.signal);
        if (mine !== turn) return;
        show(view);
        if (view.working) wait = WORKING_MS;
      } catch (error) {
        if (ended.signal.aborted || mine !== turn) return;
        if (error instanceof AskFailed && error.code === "not_found") return setRead({ status: "missing" });
        // What was read stays on the page while the app is away.
        setRead((r) => (r.status === "ready" ? { ...r, offline: true } : { status: "error", message: error instanceof Error ? error.message : "It could not be read." }));
      }
      if (!ended.signal.aborted && !document.hidden) timer = setTimeout(() => void ask(), wait);
    };
    const seen = () => {
      if (!document.hidden) void ask();
    };
    again.current = () => void ask();
    void ask();
    document.addEventListener("visibilitychange", seen);
    return () => {
      ended.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [id, show]);

  /** After the person did something: what it answered is shown at once, and asked for again. */
  const did = useCallback(
    (view: ProjectView) => {
      show(view);
      again.current();
    },
    [show]
  );
  return { read, did, retry: useCallback(() => again.current(), []) };
}
