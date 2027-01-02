/**
 * A production as the Studio home's recent videos show it (#498): its name,
 * length, status, last change, the collection it was made from and a frame of
 * its own footage for a thumbnail. Pure, from what the page already reads.
 */
import type { Production } from "@/types/production";
import { directedStatus } from "./director";
import { timelineEndFrame } from "./frames";
import type { SourceCollectionView } from "./types";
import type { DirectedState } from "@/lib/video/director/types";

export type CardTone = "working" | "ready" | "decision" | "attention" | "neutral";

export interface ProductionCard {
  id: string;
  name: string;
  updatedAt: string;
  /** The timeline's length; null while it is empty. */
  durationUs: number | null;
  status: { label: string; tone: CardTone };
  collectionTitle: string | null;
  /** A frame of the production's first footage clip, from that media's derived files; null when it has none. */
  thumbnail: { mediaId: string; atUs: number } | null;
  /** Whether it is 16:9 (else 9:16, as Reels are). */
  landscape: boolean;
}

/** The first video clip on the timeline, earliest first, and a frame a little into it. */
export function thumbnailOf(production: Production): ProductionCard["thumbnail"] {
  let first: { start: number; mediaId: string; inUs: number; outUs: number } | null = null;
  for (const track of production.timeline.tracks) {
    if (track.kind !== "video" || track.hidden) continue;
    for (const clip of track.clips) {
      if (clip.kind !== "video") continue;
      if (!first || clip.start < first.start) first = { start: clip.start, mediaId: clip.source.mediaId, inUs: clip.source.inUs, outUs: clip.source.outUs };
    }
  }
  if (!first) return null;
  // A third of the way in, so the frame is not a cut's first frame.
  return { mediaId: first.mediaId, atUs: Math.round(first.inUs + (first.outUs - first.inUs) / 3) };
}

export function productionCard(production: Production, updatedAt: string, collections: readonly SourceCollectionView[], directed: DirectedState | null = null): ProductionCard {
  const end = timelineEndFrame(production);
  const collectionId = directed?.collectionId ?? null;
  return {
    id: production.id,
    name: production.name,
    updatedAt,
    durationUs: end > 0 ? Math.round((end / production.format.fps) * 1_000_000) : null,
    status: directed ? directedStatus(directed, production.revision) : { label: "Draft", tone: "neutral" },
    collectionTitle: collectionId ? (collections.find((c) => c.id === collectionId)?.title ?? null) : null,
    thumbnail: thumbnailOf(production),
    landscape: production.format.width >= production.format.height,
  };
}
