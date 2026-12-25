/**
 * What a creative director would notice with a stopwatch (#557): the pace of
 * the voice, how long it goes on without a rest, where it is quiet, how long
 * pictures stay and what the captions hold. Counted from the timeline, so a
 * review does not have to guess it from the script.
 */
import { spokenLines } from "@/lib/video/autopilot/narration";
import { narratableClaimIds } from "@/lib/video/production/claims";
import { spokenWords } from "@/lib/video/production/narration";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { Clip, Production } from "@/types/production";
import { clock } from "./digest";

/** A pause between two takes shorter than this is the rhythm of the voice, not a rest. */
const REST_S = 0.8;
const LONGEST = 5;

interface Span {
  start: number;
  end: number;
}

/** Spans joined where less than `gap` frames lie between them, in order. */
function joined(spans: readonly Span[], gap: number): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && s.start - last.end <= gap) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

export function measuresOf(doc: Production): string[] {
  const { fps } = doc.format;
  const s = (frames: number) => `${Math.round((frames / fps) * 10) / 10} s`;
  const spanOf = (c: Clip): Span => ({ start: c.start, end: c.start + c.duration });
  const at = (span: Span) => `${clock(span.start, doc)}-${clock(span.end, doc)}`;
  const track = (id: string) => doc.timeline.tracks.find((t) => t.id === id)?.clips ?? [];
  const end = Math.max(0, ...doc.timeline.tracks.flatMap((t): Clip[] => t.clips).map((c) => c.start + c.duration));
  if (end === 0) return [];
  const lines = new Map((doc.script?.sections ?? []).flatMap((x) => x.lines.map((l) => [l.id, l])));
  const scenes = doc.storyboard?.scenes ?? [];
  const out: string[] = [];

  const voice = track(STUDIO_TRACKS.narration).filter((c) => c.kind === "audio");
  if (voice.length > 0) {
    const talk = joined(voice.map(spanOf), REST_S * fps);
    out.push(`The narrator speaks for ${Math.round((talk.reduce((n, t) => n + t.end - t.start, 0) / end) * 100)}% of the video. Longest without a rest of ${REST_S} s: ${[...talk].sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 3).map((t) => `${at(t)} (${s(t.end - t.start)})`).join(", ")}.`);
    const rests = talk.slice(1).map((t, i) => ({ start: talk[i].end, end: t.start }));
    out.push(`Rests from the narrator: ${rests.length === 0 ? "none" : rests.map((r) => `${at(r)} (${s(r.end - r.start)})`).slice(0, 30).join(", ")}. After the last word: ${s(end - talk[talk.length - 1].end)}.`);
    const ok = narratableClaimIds(doc);
    const pace = scenes.flatMap((scene, i) => {
      const heard = voice.filter((c) => c.sceneId === scene.id).reduce((n, c) => n + c.duration, 0);
      const words = spokenLines(doc, scene, ok).reduce((n, line) => n + spokenWords(line.text).length, 0);
      return heard > 0 && words > 0 ? [`S${i + 1} ${Math.round((words / heard) * fps * 60)}`] : [];
    });
    if (pace.length > 0) out.push(`Pace of the voice, scene by scene, in words a minute: ${pace.join(", ")}.`);
  }

  const pictures = [...track(STUDIO_TRACKS.footage), ...track(STUDIO_TRACKS.images)].filter((c) => c.kind === "video" || c.kind === "still");
  if (pictures.length > 0) {
    const held = [...pictures].sort((a, b) => b.duration - a.duration).slice(0, LONGEST);
    out.push(`${pictures.length} pictures, ${pictures.filter((c) => c.kind === "still").length} of them stills, ${s(pictures.reduce((n, c) => n + c.duration, 0) / pictures.length)} each on average. The longest: ${held.map((c) => `${at(spanOf(c))} (${s(c.duration)}${c.kind === "still" ? ", a still" : ""})`).join(", ")}.`);
  }

  const cues = track(STUDIO_TRACKS.captions).flatMap((c) => {
    const params = c.kind === "graphics" ? (c.capability.params as { cues?: Array<{ start: number; end: number; text: string }> } | null) : null;
    return (Array.isArray(params?.cues) ? params.cues : []).map((q) => ({ start: c.start + q.start, end: c.start + q.end, text: q.text }));
  });
  if (cues.length > 0) {
    const long = cues.filter((q) => q.text.length > 84).length;
    const film = scenes.filter((x) => x.scriptLineIds.some((id) => lines.get(id)?.spoken));
    const bare = film.filter((x) => !track(STUDIO_TRACKS.captions).some((c) => c.sceneId === x.id)).length;
    out.push(`${cues.length} captions, ${Math.round(cues.reduce((n, q) => n + q.text.length, 0) / cues.length)} characters each on average${long > 0 ? `, ${long} of more than two short lines` : ""}.${bare > 0 ? ` ${bare} of ${film.length} scenes of the film's own words have no captions.` : ""}`);
  } else out.push("There are no captions.");

  if (track(STUDIO_TRACKS.music).length === 0) out.push("There is no music, and none can be added yet.");
  return out;
}
