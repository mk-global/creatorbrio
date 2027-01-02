/**
 * A production as the Studio home's recent videos show it (#498): its name,
 * length, status, last change, the collection it was made from and a frame of
 * its own footage for a thumbnail. Pure, from what the page already reads.
 */
import type { Production } from "@/types/production";
import { autopilotStatus } from "./autopilot-status";
import { directedStatus } from "./director";
import { draftRendered } from "./generation-stages";
import { timelineEndFrame } from "./frames";
import type { AutopilotRunView, SourceCollectionView } from "./types";
import type { Finding } from "@/lib/video/autopilot/types";
import type { DirectedState } from "@/lib/video/director/types";

/**
 * Whether approving the script settles an editorial finding (#498): one about
 * its lines or chapters does, one about a title on screen (the finding's
 * `title`) never does, since only retitling its scenes can.
 */
export function settledByApproval(f: Pick<Finding, "code" | "title">): boolean {
  return (f.code === "editorial_open" || f.code === "editorial_on_your_line") && f.title === undefined;
}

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

/**
 * Whether every decision the run reports is the editorial review's note on a line of a script the person approved:
 * they decided by approving it, so the notes stay notes and the video waits on nothing (#498).
 */
function onlyAcceptedNotes(production: Production, run: AutopilotRunView): boolean {
  if (production.script?.status !== "approved") return false;
  const material = (run.report?.findings ?? []).filter((f) => f.severity === "material");
  return material.length > 0 && material.every(settledByApproval);
}

/**
 * The run as the editor's panel shows it (#499): when its only decisions are notes on a script the person approved, they
 * are notes, so its state, its controls and its report all say it waits on nothing, as its card and its progress do.
 */
export function withAcceptedNotes(production: Production, run: AutopilotRunView): AutopilotRunView {
  if (!run.report || !onlyAcceptedNotes(production, run)) return run;
  return { ...run, report: { ...run.report, findings: run.report.findings.map((f) => (f.severity === "material" ? { ...f, severity: "info" as const } : f)) } };
}

/** The status a card shows: what a run is doing, or Draft for a production made by hand. */
export function cardStatus(production: Production, run: AutopilotRunView | null): ProductionCard["status"] {
  if (!run) return { label: "Draft", tone: "neutral" };
  const status = autopilotStatus(run);
  if (status.label === "Working") return { label: "Generating", tone: "working" };
  if (status.tone === "decision" && !onlyAcceptedNotes(production, run)) return { label: "Needs your decision", tone: "decision" };
  if (status.tone === "attention") return { label: status.label, tone: "attention" };
  if (run.state === "idle" && !run.renderDue && draftRendered(run)) return { label: production.stage === "review" ? "Ready to review" : "Draft ready", tone: "ready" };
  return { label: status.label, tone: "neutral" };
}

export function productionCard(production: Production, updatedAt: string, run: AutopilotRunView | null, collections: readonly SourceCollectionView[], directed: DirectedState | null = null): ProductionCard {
  const end = timelineEndFrame(production);
  const collectionId = directed?.collectionId ?? run?.source?.collectionId ?? null;
  return {
    id: production.id,
    name: production.name,
    updatedAt,
    durationUs: end > 0 ? Math.round((end / production.format.fps) * 1_000_000) : null,
    status: directed ? directedStatus(directed, production.revision) : cardStatus(production, run),
    collectionTitle: collectionId ? (collections.find((c) => c.id === collectionId)?.title ?? null) : null,
    thumbnail: thumbnailOf(production),
    landscape: production.format.width >= production.format.height,
  };
}
