"use client";

/**
 * What the footage step and Media Library read (#498, #507): the collections,
 * the media registry's view of each media (name, facts, preview files), and,
 * for the collection on screen, each media's analyses and its scene summaries.
 * It is read again while a video is being prepared or scenes are being
 * written, which the server does by itself. Nothing here starts an analysis.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CollectionScenesView, MediaAnalysisView, MediaView, SourceCollectionView } from "@/lib/video/studio/types";
import { scenesMoving } from "@/lib/video/studio/scene-summaries";
import type { SceneState } from "@/lib/video/library/scene-run";
import { useStudioApi } from "../workspace";

export type Readiness = "ready" | "preparing" | "failed" | "no-speech";

export interface MediaReadiness {
  state: Readiness;
  words: number | null;
  shots: number | null;
  scenes: number | null;
  /** Where its scene summaries are; null until they were read. */
  summary: SceneState | null;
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
  return { state, words: words > 0 ? words : null, shots: shotCount, scenes, summary: null };
}

export type Loaded<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error" };

/** How often a collection is read again while one of its videos is being prepared, or its scenes are being summarised. */
const POLL_MS = 5000;

/** A read that failed leaves what is shown; only a first read has nothing to leave. */
const kept = <T,>(shown: Loaded<T>): Loaded<T> => (shown.status === "ready" ? shown : { status: "error" });

/**
 * `singles`: with no collection open, the videos added on their own are read too, so each collection can say whether it
 * is ready. `added` changes when footage was added from a dialog closed meanwhile, so everything is read again.
 */
export function useLibrary(collectionId: string | null, { singles = false, added = 0 }: { singles?: boolean; added?: number } = {}) {
  const api = useStudioApi();
  const [collections, setCollections] = useState<Loaded<SourceCollectionView[]>>({ status: "loading" });
  const [media, setMedia] = useState<Loaded<Map<string, MediaView>>>({ status: "loading" });
  const [read, setRead] = useState<ReadonlyMap<string, MediaReadiness>>(new Map());
  const [scenesRead, setScenes] = useState<CollectionScenesView | null>(null);
  const [round, setRound] = useState(0);
  const [scenesRound, setScenesRound] = useState(0);
  // A ready video stays ready, so a series is not asked about again each time one more of its episodes is.
  const settled = useRef(new Map<string, MediaReadiness>());

  useEffect(() => {
    let current = true;
    api.listCollections().then(
      (value) => current && setCollections({ status: "ready", value }),
      () => current && setCollections(kept)
    );
    api.listMedia().then(
      (value) => current && setMedia({ status: "ready", value: new Map(value.map((m) => [m.mediaId, m])) }),
      () => current && setMedia(kept)
    );
    return () => {
      current = false;
    };
  }, [api, round, added]);

  const known = media.status === "ready" ? media.value : null;
  const ids =
    collections.status !== "ready"
      ? []
      : collectionId !== null
        ? (collections.value.find((c) => c.id === collectionId)?.mediaIds ?? [])
        : singles && known
          ? collections.value.flatMap((c) => c.mediaIds.filter((id) => known.get(id)?.inPlace === false))
          : [];
  // A sound or a still in a collection is never analysed, so there is nothing of it to wait for.
  const soundOrStill = (id: string) => (known?.get(id)?.kind ?? "video") !== "video";
  const key = `${collectionId}|${ids.join(",")}|${round}|${added}|${known !== null}`;
  useEffect(() => {
    if (ids.length === 0) return;
    let current = true;
    void (async () => {
      const entries = await Promise.all(
        ids.map(async (id) => {
          const done = settled.current.get(id);
          if (done) return [id, done] as const;
          if (soundOrStill(id)) return [id, { state: "no-speech", words: null, shots: null, scenes: null, summary: null }] as const;
          const now = readinessOf(await api.mediaAnalyses(id).catch(() => [] as MediaAnalysisView[]), null);
          if (now.state === "ready") settled.current.set(id, now);
          return [id, now] as const;
        })
      );
      if (current) setRead(new Map(entries));
    })();
    return () => {
      current = false;
    };
    // `key` names the collection, its media and the round; the list itself is derived from them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);

  const beingMade = (id: string) => ["queued", "running"].includes(known?.get(id)?.derived.state ?? "");
  const preparing = ids.some((id) => read.get(id)?.state === "preparing" || beingMade(id));
  useEffect(() => {
    if (!preparing) return;
    const timer = setTimeout(() => setRound((r) => r + 1), POLL_MS);
    return () => clearTimeout(timer);
  }, [preparing, read]);

  // Scenes come from the transcripts, so they are read once a video is ready, and again when another one is.
  const readyCount = ids.filter((id) => read.get(id)?.state === "ready").length;
  useEffect(() => {
    if (!collectionId || readyCount === 0) return;
    let current = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    api.collectionScenes(collectionId).then(
      (value) => current && setScenes(value),
      // Asked again: summaries being written would otherwise look as if they never ended.
      () => {
        if (current) again = setTimeout(() => setScenesRound((r) => r + 1), POLL_MS);
      }
    );
    return () => {
      current = false;
      clearTimeout(again);
    };
  }, [api, collectionId, readyCount, scenesRound]);
  const scenes = scenesRead?.collectionId === collectionId ? scenesRead : null;
  useEffect(() => {
    if (!scenes || !scenesMoving(scenes)) return;
    const timer = setTimeout(() => setScenesRound((r) => r + 1), POLL_MS);
    return () => clearTimeout(timer);
  }, [scenes]);

  const readiness = useMemo(() => {
    const known = new Map(scenes?.media.map((m) => [m.mediaId, m]));
    return new Map([...read].map(([id, r]) => [id, { ...r, scenes: known.get(id)?.scenes ?? null, summary: scenes?.enabled && scenes.ready ? (known.get(id)?.state ?? null) : null }]));
  }, [read, scenes]);

  const reload = useCallback(() => setRound((r) => r + 1), []);
  const reloadScenes = useCallback(() => setScenesRound((r) => r + 1), []);
  return { collections, media, readiness, scenes, reload, reloadScenes };
}
