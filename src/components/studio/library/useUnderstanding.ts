"use client";

/** How far a collection's videos are understood (#534), read again while they are being watched. */
import { useCallback, useEffect, useState } from "react";

import type { CollectionUnderstandingView } from "@/lib/video/studio/types";
import { understandingMoving } from "@/lib/video/studio/understanding-view";
import { useStudioApi } from "../workspace";

/** Part of a video takes a minute or two, so this is asked less often than indexing is. */
const POLL_MS = 10_000;

/** Nothing is read for no collection. `readyCount` changes when another video can be watched, so a finished collection is read again. */
export function useUnderstanding(collectionId: string | null, readyCount: number) {
  const api = useStudioApi();
  const [read, setRead] = useState<CollectionUnderstandingView | null>(null);
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((r) => r + 1), []);

  useEffect(() => {
    if (collectionId === null) return;
    let current = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    api.collectionUnderstanding(collectionId).then(
      (value) => {
        if (!current) return;
        setRead(value);
        if (understandingMoving(value)) again = setTimeout(reload, POLL_MS);
      },
      () => {
        if (current) again = setTimeout(reload, POLL_MS);
      }
    );
    return () => {
      current = false;
      clearTimeout(again);
    };
  }, [api, collectionId, readyCount, round, reload]);

  return { understanding: read && read.collectionId === collectionId ? read : null, reload };
}
