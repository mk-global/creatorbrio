"use client";

/**
 * The Studio's productions as cards (#498, #507): the list, then the first
 * `count` productions' documents and runs read in parallel, so a card shows
 * its real length, status, collection and a frame of its footage. A production
 * that cannot be read is listed as such and never holds the others back.
 * Asking for more reads only the ones not read yet.
 */
import { useCallback, useEffect, useState } from "react";

import { StudioApiError, type StudioApi } from "@/lib/video/studio/api";
import { directedStates } from "@/lib/video/studio/director";
import { productionCard, type ProductionCard } from "@/lib/video/studio/production-cards";
import { sortProductions } from "@/lib/video/studio/production-ids";
import { readErrorMessage } from "@/lib/video/studio/studio-messages";
import type { DirectedState } from "@/lib/video/director/types";
import type { ProductionSummary, SourceCollectionView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";

export type CardEntry = { kind: "card"; card: ProductionCard } | { kind: "unreadable"; id: string; name: string; message: string };
export type Cards =
  | { status: "loading" }
  /** `total` counts every production; `loadingMore` while some of those asked for are still being read. */
  | { status: "ready"; entries: CardEntry[]; total: number; loadingMore: boolean }
  | { status: "error"; message: string };

interface Listing {
  list: ProductionSummary[];
  collections: SourceCollectionView[];
  /** The videos Claude works on (#622). */
  directed: Record<string, DirectedState>;
  read: Map<string, Promise<CardEntry>>;
}

async function readCard(api: StudioApi, p: ProductionSummary, { collections, directed }: Pick<Listing, "collections" | "directed">): Promise<CardEntry> {
  if (p.status !== "ok") return { kind: "unreadable", id: p.productionId, name: p.productionId, message: p.message };
  try {
    const claude = directed[p.productionId] ?? null;
    const [view, run] = await Promise.all([api.production(p.productionId), claude ? null : api.autopilot(p.productionId).catch(() => null)]);
    return { kind: "card", card: productionCard(view.production, p.updatedAt, run, collections, claude) };
  } catch {
    return { kind: "unreadable", id: p.productionId, name: p.name, message: "it could not be read just now" };
  }
}

export function useProductionCards(count: number): { cards: Cards; reload: () => void } {
  const api = useStudioApi();
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<CardEntry[] | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const [list, collections, directed] = await Promise.all([api.listProductions(), api.listCollections().catch(() => [] as SourceCollectionView[]), directedStates(api).catch(() => ({}))]);
        if (current) setListing({ list: sortProductions(list), collections, directed, read: new Map() });
      } catch (e) {
        const problem = e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page");
        if (current) setError(readErrorMessage(problem, "The productions"));
      }
    })();
    return () => {
      current = false;
    };
  }, [api, round]);

  useEffect(() => {
    if (!listing) return;
    let current = true;
    const reads = listing.list.slice(0, count).map((p) => {
      const reading = listing.read.get(p.productionId) ?? readCard(api, p, listing);
      listing.read.set(p.productionId, reading);
      return reading;
    });
    void Promise.all(reads).then((value) => current && setEntries(value));
    return () => {
      current = false;
    };
  }, [api, listing, count]);

  const reload = useCallback(() => {
    setListing(null);
    setEntries(null);
    setError(null);
    setRound((r) => r + 1);
  }, []);

  const total = listing?.list.length ?? 0;
  const cards: Cards = error !== null ? { status: "error", message: error } : !listing || !entries ? { status: "loading" } : { status: "ready", entries, total, loadingMore: entries.length < Math.min(count, total) };
  return { cards, reload };
}
