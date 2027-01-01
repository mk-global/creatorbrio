"use client";

/** What the Thumbnails section reads (#609): the library, and how far the collections being studied are. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useApp } from "@/components/app/AppContext";
import { thumbnailCalls, type ThumbnailCalls } from "@/lib/video/studio/thumbnails";
import type { Source, ThumbnailLibraryView } from "@/lib/video/thumbnails/types";
import { problemOf } from "../motion/useMotion";
import { useStudioApi } from "../workspace";

const POLL_MS = 1500;

export interface Thumbnails {
  calls: ThumbnailCalls;
  library: ThumbnailLibraryView | null;
  error: string | null;
  reload(): Promise<void>;
  /** Does what the person asked and shows what came of it; answers whether it was done. */
  act(work: (calls: ThumbnailCalls) => Promise<unknown>, done?: string): Promise<boolean>;
}

/** What of a source changes what the library holds. */
const progressOf = (s: Source) => `${s.status} ${s.stage === "patterns"} ${s.found} ${s.studied} ${s.newPatterns} ${s.metPatterns} ${s.lessons}`;

export function useThumbnails(): Thumbnails {
  const api = useStudioApi();
  const { toast } = useApp();
  const calls = useMemo(() => thumbnailCalls(api), [api]);
  const [library, setLibrary] = useState<ThumbnailLibraryView | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Only the newest reading is shown, so a slow old one never undoes what the person just did.
  const newest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++newest.current;
    try {
      const read = await calls.library();
      if (mine !== newest.current) return;
      setLibrary(read);
      setError(null);
    } catch (e) {
      if (mine === newest.current) setError(problemOf(e));
    }
  }, [calls]);
  useEffect(() => {
    // Nothing is set before the answer.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  const running = library?.sources.some((s) => s.status === "running") ?? false;
  const seen = useRef(new Map<string, string>());
  useEffect(() => {
    for (const s of library?.sources ?? []) seen.current.set(s.id, progressOf(s));
  }, [library]);
  useEffect(() => {
    if (!running) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const at = newest.current;
      const sources = await calls.sources().catch(() => null);
      if (!current) return;
      if (sources && at === newest.current) {
        const changed = sources.filter((s) => seen.current.get(s.id) !== progressOf(s));
        for (const s of changed) if (s.status === "done" && (s.found > 0 || !!s.lessons)) toast(s.unstudied ? `${s.name}: studied, but for ${s.unstudied}.` : `${s.name}: studied.`);
        if (changed.length > 0) await reload();
        else setLibrary((l) => l && { ...l, sources });
      }
      if (current) timer = setTimeout(() => void ask(), POLL_MS);
    };
    timer = setTimeout(() => void ask(), POLL_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [running, calls, reload, toast]);

  const act = useCallback<Thumbnails["act"]>(
    async (work, done) => {
      try {
        await work(calls);
        await reload();
        if (done) toast(done);
        return true;
      } catch (e) {
        toast(problemOf(e));
        return false;
      }
    },
    [calls, reload, toast]
  );
  return { calls, library, error, reload, act };
}
