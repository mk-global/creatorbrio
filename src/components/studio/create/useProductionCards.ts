"use client";

/**
 * The Studio home's productions (#498): the list, then each recent
 * production's document and run read in parallel, so a card shows its real
 * length, status, collection and a frame of its footage. The grid shows once
 * every recent read has answered; a production that cannot be read is listed
 * as such and never holds the others back. Older productions are listed from
 * the list alone, by name and last change, so every production can be opened.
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
/** A production past the recent ones: its name and last change from the list, or why the list could not read it. */
export type OlderEntry = { id: string; name: string; updatedAt: string | null; problem: string | null };
export type Cards = { status: "loading" } | { status: "ready"; entries: CardEntry[]; older: OlderEntry[] } | { status: "error"; message: string };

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
      const older = list.slice(RECENT).map((p): OlderEntry => (p.status === "ok" ? { id: p.productionId, name: p.name, updatedAt: p.updatedAt, problem: null } : { id: p.productionId, name: p.productionId, updatedAt: null, problem: p.message }));
      if (current) setCards({ status: "ready", entries, older });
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
