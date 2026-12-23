/**
 * The usage report (#514): a pure function of the compiled plan and what the
 * server knows of its media, so an edit changes the numbers without buying
 * narration or rendering anything. See `docs/architecture/video-usage-report.md`.
 */
import { MIX_SECONDS, narrationSeconds } from "@/lib/video-playbook";
import type { PlaybookMix } from "@/types/playbook";
import type { Production } from "@/types/production";
import { measure, type PlanSlice } from "./measure";
import { excerptsOf, passagesOf } from "./passages";
import { suggestionsFor } from "./suggest";
import { PICTURE_USE_KEYS, SOUND_KEYS, type Measure, type UsageMedia, type UsageReport, type UsageTargets } from "./types";

/** A flash of something else shorter than this does not end a passage on screen, nor a pause this long a quotation. */
const PICTURE_GAP_S = 0.5;
const QUOTE_GAP_S = 2;

/** What a video's playbook aims for. A video with no footage to play has no use for a mix of it, as when it was written. */
export function targetsOf(production: Pick<Production, "brief" | "workflow">, media: ReadonlyMap<string, UsageMedia>): UsageTargets | null {
  const mix = production.brief.playbook?.mix;
  if (!mix || (production.workflow !== "hybrid" && ![...media.values()].some((m) => m.origin === "source"))) return null;
  return targetsFrom(mix);
}

function targetsFrom(mix: PlaybookMix): UsageTargets {
  const percent = (seconds: number) => Math.round((seconds * 100) / MIX_SECONDS);
  return {
    sound: { narrator: percent(narrationSeconds(mix)), dialogue: percent(mix.dialogueSeconds), withoutSpeech: percent(mix.breathingSeconds) },
    ...(mix.pictures ? { pictures: mix.pictures } : {}),
  };
}

export function usageReport(plan: PlanSlice, media: ReadonlyMap<string, UsageMedia>, targets: UsageTargets | null = null): UsageReport {
  const { fps } = plan.canvas;
  const measured = measure(plan, media);
  const pictures = passagesOf(measured.sourceRuns, fps, Math.floor(PICTURE_GAP_S * fps));
  const quotes = passagesOf(measured.quoteRuns, fps, Math.floor(QUOTE_GAP_S * fps));
  const sound = tally(SOUND_KEYS, measured.sound, measured.estimatedSound);
  const picture = tally(PICTURE_USE_KEYS, measured.picture, measured.estimatedPicture);
  const labels = (ids: ReadonlySet<string>) => [...new Set([...ids].map((id) => media.get(id)?.label ?? "Media"))];
  const notes: UsageReport["notes"] = [
    { kind: "no_transcript" as const, labels: labels(measured.noTranscript) },
    { kind: "subtitle_times" as const, labels: labels(measured.subtitleTimes) },
    { kind: "own_sound" as const, labels: labels(measured.ownSound) },
    { kind: "see_through" as const, labels: labels(measured.seeThrough) },
    { kind: "unknown_origin" as const, labels: labels(measured.unknown) },
  ].filter((n) => n.labels.length > 0);
  return {
    fps,
    durationFrames: plan.durationFrames,
    sound,
    withoutSpeech: { frames: plan.durationFrames - sound.narrator.frames - sound.dialogue.frames, basis: measured.ownSound.size > 0 ? "estimated" : together(sound.narrator, sound.dialogue) },
    overlapFrames: measured.overlapFrames,
    picture,
    sourcePicture: {
      frames: picture.dialogue.frames + picture.moving.frames + picture.stills.frames,
      // Which kind of film it is does not change that it is film; only a see-through picture over it does.
      basis: measured.seeThrough.size > 0 ? "estimated" : "measured",
    },
    excerpts: excerptsOf(pictures, fps),
    quotes: excerptsOf(quotes, fps),
    targets,
    suggestions: suggestionsFor({ measured, pictures, quotes, media, targets, fps, durationFrames: plan.durationFrames }),
    notes,
  };
}

const together = (...parts: Measure[]): Measure["basis"] => (parts.some((p) => p.basis === "estimated") ? "estimated" : "measured");

function tally<K extends string>(keys: readonly K[], frames: readonly K[], estimated: ReadonlySet<K>): Record<K, Measure> {
  const counts = Object.fromEntries(keys.map((k) => [k, { frames: 0, basis: estimated.has(k) ? "estimated" : "measured" }])) as Record<K, Measure>;
  for (const key of frames) counts[key].frames++;
  return counts;
}
