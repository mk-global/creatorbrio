"use client";

/**
 * The folders being indexed (#505): read when the screen opens and every few
 * seconds while one has a video in hand or to summarise. When another video is ready, `onReady` has
 * the library read again, so the video can be chosen at once.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { FolderIndexView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";

const POLL_MS = 3000;

/** What changes when the library has something new to show: a video registered, or one ready. */
const shown = (list: readonly FolderIndexView[]) => list.map((f) => `${f.id}:${f.ready}:${f.scenes.done}:${f.failed.length}:${f.current && f.current.step !== "reading" ? f.current.name : ""}`).join("|");

/** `added` changes when footage was added from a dialog closed meanwhile, so the folders are read again. */
export function useFolders(onReady: () => void, added = 0) {
  const api = useStudioApi();
  const [list, setList] = useState<FolderIndexView[]>([]);
  const last = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await api.listFolders().catch(() => null);
    // A read that failed leaves what is shown; the next one follows while a folder is running.
    if (!next) return;
    setList(next);
    const now = shown(next);
    if (last.current !== null && last.current !== now) onReady();
    last.current = now;
  }, [api, onReady]);

  // A paused folder still finishes the video in hand, so it is read until that one is done.
  // So is one whose videos are still being summarised, unless the person paused that too.
  const running = list.some((f) => f.state === "running" || f.current !== null || (f.scenes.left > 0 && !(f.state === "paused" && !f.message)));
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const timer = running ? setInterval(() => void refresh(), POLL_MS) : null;
    return () => {
      clearTimeout(first);
      if (timer) clearInterval(timer);
    };
  }, [refresh, running, added]);

  return { list, refresh: useCallback(() => void refresh(), [refresh]) };
}
