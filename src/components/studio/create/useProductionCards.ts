"use client";

/**
 * The Studio home's recent productions (#498): the list, then each recent
 * production's document and run read in parallel, so a card shows its real
 * length, status, collection and a frame of its footage. A production that
 * cannot be read is listed as such; one slow read never holds the others.
 */
import { useCallback, useEffect, useState } from "react";

import { StudioApiError } from "@/lib/video/studio/api";
import { productionCard, type ProductionCard } from "@/lib/video/studio/production-cards";
import { sortProductions } from "@/lib/video/studio/production-ids";
import { readErrorMessage } from "@/lib/video/studio/studio-messages";
import type { ProductionSummary, SourceCollectionView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";

/** How many productions the home reads in full. */
const RECENT = 24;

export type CardEntry = { kind: "card"; card: ProductionCard } | { kind: "unreadable"; id: string; name: string; message: string };
export type Cards = { status: "loading" } | { status: "ready"; entries: CardEntry[]; total: number } | { status: "error"; message: string };

export function useProductionCards(): { cards: Cards; reload: () => void } {
  const api = useStudioApi();
  const [cards, setCards] = useState<Cards>({ status: "loading" });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let current = true;
    void (async () => {
      let list: ProductionSummary[];
      try {
        list = sortProductions(await api.listProductions());
      } catch (e) {
        const error = e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page");
        if (current) setCards({ status: "error", message: readErrorMessage(error, "The productions") });
        return;
      }
      const collections: SourceCollectionView[] = await api.listCollections().catch(() => []);
      const entries = await Promise.all(
        list.slice(0, RECENT).map(async (p): Promise<CardEntry> => {
          if (p.status !== "ok") return { kind: "unreadable", id: p.productionId, name: p.productionId, message: p.message };
          try {
            const [view, run] = await Promise.all([api.production(p.productionId), api.autopilot(p.productionId).catch(() => null)]);
            return { kind: "card", card: productionCard(view.production, p.updatedAt, run, collections) };
          } catch {
            return { kind: "unreadable", id: p.productionId, name: p.name, message: "it could not be read just now" };
          }
        })
      );
      if (current) setCards({ status: "ready", entries, total: list.length });
    })();
    return () => {
      current = false;
    };
  }, [api, round]);

  const reload = useCallback(() => {
    setCards({ status: "loading" });
    setRound((r) => r + 1);
  }, []);
  return { cards, reload };
}
