/**
 * Where a media came from, for the usage report (#514), from what the
 * registry and the production record and nothing else:
 *
 * - `source`: it is in a source library collection; or, in a video made about footage,
 *   a script line quotes it. An on-camera line of a `footage` production is
 *   the person's own recording, so quoting alone does not make it a source.
 * - `narration`: a narration take, or a media the production uses as its narration.
 * - `graphic`: the background made from the brand's own material.
 * - `own`: any other file whose importer answers for it (`person-supplied`).
 *   A film imported without a collection is counted here, because nothing
 *   recorded says otherwise.
 * - `unknown`: everything else, and said as unknown.
 */
import type { MediaRecord } from "@/lib/video/media/registry";
import { NARRATION_GENERATOR_ID } from "@/lib/video/production/narration";
import type { Production } from "@/types/production";
import type { UsageOrigin } from "./types";

const BACKGROUND_GENERATOR_ID = "creatorbrio.brand-background";

export function originOf(record: Pick<MediaRecord, "mediaId" | "provenance" | "collection"> | undefined, production: Pick<Production, "media" | "script" | "workflow">): UsageOrigin {
  if (!record) return "unknown";
  const { origin, rights } = record.provenance;
  if (origin.kind === "generated") {
    if (origin.generator === NARRATION_GENERATOR_ID) return "narration";
    return origin.generator === BACKGROUND_GENERATOR_ID ? "graphic" : "unknown";
  }
  if (record.collection) return "source";
  const ref = production.media.find((m) => m.mediaId === record.mediaId);
  if (production.workflow === "hybrid" && production.script?.sections.some((s) => s.lines.some((l) => l.spoken?.mediaId === record.mediaId))) return "source";
  if (ref?.role === "narration") return "narration";
  return rights.status === "usable" && rights.basis === "person-supplied" ? "own" : "unknown";
}
