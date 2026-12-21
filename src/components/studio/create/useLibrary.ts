"use client";

/**
 * What the library screen reads (#498): the collections, the media registry's
 * view of each media (name, facts, preview files), and, for the collection on
 * screen, each media's analyses and scene count. Everything comes from routes
 * that already exist; nothing here starts an analysis.
 */
import { useCallback, useEffect, useState } from "react";

import type { CollectionScenesView, MediaAnalysisView, MediaView, SourceCollectionView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";

export type Readiness = "ready" | "preparing" | "failed" | "no-speech";

export interface MediaReadiness {
  state: Readiness;
  words: number | null;
  shots: number | null;
  scenes: number | null;
}

const TRANSCRIPT = /^creatorbrio\.(subtitles|speech)@/;
const SHOTS = /^creatorbrio\.shots@/;

/** Whether a media can be used: a transcript with words and its shots, from its analyses as the route lists them. */
export function readinessOf(analyses: readonly MediaAnalysisView[], scenes: number | null): MediaReadiness {
  const transcripts = analyses.filter((a) => TRANSCRIPT.test(a.analyser));
  const shots = analyses.find((a) => SHOTS.test(a.analyser));
  const words = transcripts.reduce((most, a) => Math.max(most, a.counts?.words ?? 0), 0);
  const pending = [...transcripts, ...(shots ? [shots] : [])].some((a) => a.state === "queued" || a.state === "running");
  const failed = [...transcripts, ...(shots ? [shots] : [])].some((a) => a.state === "failed");
  const shotCount = shots?.state === "succeeded" ? (shots.counts?.shots ?? null) : null;
  let state: Readiness;
  if (words > 0 && shotCount !== null) state = "ready";
  else if (pending || analyses.length === 0) state = "preparing";
  else if (failed) state = "failed";
  else state = "no-speech";
  return { state, words: words > 0 ? words : null, shots: shotCount, scenes };
}

export type Loaded<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error" };

export function useLibrary(collectionId: string | null) {
  const api = useStudioApi();
  const [collections, setCollections] = useState<Loaded<SourceCollectionView[]>>({ status: "loading" });
  const [media, setMedia] = useState<Loaded<Map<string, MediaView>>>({ status: "loading" });
  const [readiness, setReadiness] = useState<Map<string, MediaReadiness>>(new Map());
  const [round, setRound] = useState(0);

  useEffect(() => {
    let current = true;
    api.listCollections().then(
      (value) => current && setCollections({ status: "ready", value }),
      () => current && setCollections({ status: "error" })
    );
    api.listMedia().then(
      (value) => current && setMedia({ status: "ready", value: new Map(value.map((m) => [m.mediaId, m])) }),
      () => current && setMedia({ status: "error" })
    );
    return () => {
      current = false;
    };
  }, [api, round]);

  const ids = collections.status === "ready" ? (collections.value.find((c) => c.id === collectionId)?.mediaIds ?? []) : [];
  const key = `${collectionId}|${ids.join(",")}|${round}`;
  useEffect(() => {
    if (!collectionId || ids.length === 0) return;
    let current = true;
    void (async () => {
      const scenes: CollectionScenesView | null = await api.collectionScenes(collectionId).catch(() => null);
      const entries = await Promise.all(
        ids.map(async (id) => {
          const analyses = await api.mediaAnalyses(id).catch(() => [] as MediaAnalysisView[]);
          const count = scenes?.media.find((m) => m.mediaId === id)?.scenes ?? null;
          return [id, readinessOf(analyses, count)] as const;
        })
      );
      if (current) setReadiness(new Map(entries));
    })();
    return () => {
      current = false;
    };
    // `key` names the collection, its media and the round; the list itself is derived from them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);

  const reload = useCallback(() => setRound((r) => r + 1), []);
  return { collections, media, readiness, reload };
}
