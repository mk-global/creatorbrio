/**
 * The video in words (#622), as its editor reads it: part by part, what is
 * heard and seen and when, and what is different between two states of it.
 * Read from the timeline alone, so it is true whoever changed it last.
 */
import { captionTexts } from "@/lib/video/production/caption-source";
import { sceneSpan } from "@/lib/video/production/scene-span";
import type { PictureEdit } from "@/types/picture";
import type { Clip, Production, Track } from "@/types/production";

const seconds = (frames: number, doc: Pick<Production, "format">) => (frames / doc.format.fps).toFixed(2);
export const clipsOf = (doc: Pick<Production, "timeline">): Array<{ track: Track; clip: Clip }> => doc.timeline.tracks.flatMap((track) => (track.clips as Clip[]).map((clip) => ({ track, clip })));
export const lengthOf = (doc: Pick<Production, "timeline">): number => Math.max(0, ...clipsOf(doc).map(({ clip }) => clip.start + clip.duration));

const time = (us: number) => `${Math.floor(us / 60_000_000)}:${((us / 1_000_000) % 60).toFixed(2).padStart(5, "0")}`;
/** What a clip shows or plays, without where it is. */
export function clipInWords(clip: Clip, theirs = clip.provenance.by === "user"): string {
  const by = theirs ? ", made by the person" : "";
  if (clip.kind === "video" || clip.kind === "audio") {
    const heard = clip.kind === "video" ? clip.audio : clip;
    const levels = [...new Set((heard?.gainDb ?? []).map((k) => k.value))];
    const fades = [heard?.fadeInFrames ? `in over ${heard.fadeInFrames}` : "", heard?.fadeOutFrames ? `out over ${heard.fadeOutFrames}` : ""].filter(Boolean).join(" and ");
    const sound = levels.length === 0 ? "" : levels.every((v) => v <= -90) ? ", silent" : `, ${levels.slice(0, 6).join(" to ")} dB${fades ? `, fades ${fades} frames` : ""}`;
    return `${clip.kind} ${clip.source.mediaId.slice(0, 8)} ${time(clip.source.inUs)}-${time(clip.source.outUs)}${sound}${by}`;
  }
  if (clip.kind === "still") return `still ${clip.mediaId.slice(0, 8)}${clip.frameUs === undefined ? "" : ` at ${time(clip.frameUs)}`}${clip.framing?.length ? ", moving" : ""}${by}`;
  const params = clip.capability.params as Record<string, unknown> | null;
  const captions = captionTexts(clip);
  if (captions) return `captions "${captions.join(" ").slice(0, 120)}"${by}`;
  const from = params?.from as { name?: unknown } | undefined;
  return `${clip.capability.id}${typeof from?.name === "string" ? ` "${from.name}"` : typeof params?.title === "string" ? ` "${params.title}"` : ""}${by}`;
}

const placeOf = (e: PictureEdit): string => {
  if (e.kind === "transition") return "clip" in e.into ? `into the clip ${e.into.clip.clipId}` : `into ${e.into.scene}`;
  return "video" in e.over ? "over all of it" : "clip" in e.over ? `over the clip ${e.over.clip.clipId}` : `over ${e.over.scenes.from === e.over.scenes.to ? e.over.scenes.from : `${e.over.scenes.from} to ${e.over.scenes.to}`}`;
};

/** Whether a transition or an effect is seen in a part. */
export function editTouches(doc: Production, e: PictureEdit, partId: string): boolean {
  const place = e.kind === "transition" ? e.into : e.over;
  if ("video" in place) return true;
  if ("clip" in place) return clipsOf(doc).find(({ clip }) => clip.id === place.clip.clipId)?.clip.sceneId === partId;
  if ("scene" in place) return place.scene === partId;
  const order = (doc.storyboard?.scenes ?? []).map((s) => s.id);
  const at = order.indexOf(partId);
  return at >= order.indexOf(place.scenes.from) && at <= order.indexOf(place.scenes.to);
}

/** The parts in order with their times and lines; `id` reads one of them, or the clips of none, in full. */
export function videoInWords(doc: Production, only?: { part?: string; loose?: boolean } | null, theirs?: { clips: { has(id: string): boolean }; lines: { has(id: string): boolean } }): string {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const scenes = doc.storyboard?.scenes ?? [];
  const known = new Set(scenes.map((s) => s.id));
  const out: string[] = [`"${doc.name}", ${seconds(lengthOf(doc), doc)} s, ${doc.format.width}x${doc.format.height} at ${doc.format.fps} fps, revision ${doc.revision}.`];
  const clipLines = (own: ReturnType<typeof clipsOf>) =>
    [...own].sort((a, b) => a.clip.start - b.clip.start).map(({ track, clip }) => `  ${seconds(clip.start, doc)}-${seconds(clip.start + clip.duration, doc)} (${clip.start}-${clip.start + clip.duration}) [${track.id}] ${clip.id}: ${clipInWords(clip, theirs?.clips.has(clip.id))}`);
  for (const scene of scenes) {
    if (only && only.part !== scene.id) continue;
    const span = sceneSpan(doc, scene.id);
    out.push(`\n## ${scene.id}: ${scene.title} (${span ? `${seconds(span.start, doc)}-${seconds(span.end, doc)}` : "nothing laid"})${scene.visual.description ? `\n  For: ${scene.visual.description}` : ""}`);
    for (const id of scene.scriptLineIds) {
      const line = lines.get(id);
      if (line) out.push(`  ${line.speaker === "narrator" ? "NARRATOR" : "FILM"}${only ? ` (${line.id})` : ""}: ${line.text}${(theirs ? theirs.lines.has(line.id) : line.author?.by === "user") ? " [the person's own words]" : ""}`);
    }
    if (only) out.push(...clipLines(clipsOf(doc).filter(({ clip }) => clip.sceneId === scene.id)));
  }
  const loose = clipsOf(doc).filter(({ clip }) => clip.sceneId === undefined || !known.has(clip.sceneId));
  if (loose.length > 0 && (!only || only.loose)) out.push(`\n## On the timeline outside any part`, ...clipLines(loose));
  const edits = (doc.timeline.picture ?? []).filter((e) => !only || (only.part !== undefined && editTouches(doc, e, only.part)));
  if (edits.length > 0) out.push("\nTransitions and effects:", ...edits.map((e) => `  ${e.id}: ${e.kind} "${e.recipe.name}" ${placeOf(e)}${e.by === "user" ? ", made by the person" : ""}`));
  if (!only && doc.timeline.markers.length > 0) out.push("\nMarkers:", ...doc.timeline.markers.map((m) => `  ${m.id} at ${seconds(m.fromFrame, doc)}: ${m.note}${m.by === "user" ? " (the person's)" : ""}`));
  return out.join("\n");
}

/** What is different in the later video, a line each, the most telling first. */
export function changesBetween(before: Production, after: Production): string[] {
  const out: string[] = [];
  const [was, now] = [before, after].map((d) => new Map((d.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l.text])));
  for (const [id, text] of now) if (was.has(id) && was.get(id) !== text) out.push(`the line "${was.get(id)!.slice(0, 120)}" now reads "${text.slice(0, 300)}"`);
  for (const [id, text] of was) if (!now.has(id)) out.push(`the line "${text.slice(0, 160)}" was taken out`);
  const [old, fresh] = [before, after].map((d) => new Map(clipsOf(d).map((c) => [c.clip.id, c])));
  // The same clip moved, or taken over, is not new content.
  const content = (clip: Clip) => JSON.stringify({ ...clip, provenance: null, start: 0 });
  for (const [id, { clip, track }] of fresh) {
    const prior = old.get(id);
    if (!prior) out.push(`added on ${track.id} at ${seconds(clip.start, after)} s: ${clipInWords(clip)}`);
    else if (content(prior.clip) !== content(clip)) out.push(`changed at ${seconds(clip.start, after)} s: ${id}, ${clipInWords(clip)}`);
    else if (prior.clip.start !== clip.start && clip.provenance.by === "user") out.push(`moved to ${seconds(clip.start, after)} s: ${id}, ${clipInWords(clip)}`);
  }
  for (const [id, { clip }] of old) if (!fresh.has(id)) out.push(`removed from ${seconds(clip.start, before)} s: ${id}, ${clipInWords(clip)}`);
  if (JSON.stringify(before.timeline.picture ?? []) !== JSON.stringify(after.timeline.picture ?? [])) out.push("transitions or effects were changed");
  const titles = new Map((before.storyboard?.scenes ?? []).map((s) => [s.id, s.title]));
  for (const { id, title } of after.storyboard?.scenes ?? []) if (titles.has(id) && titles.get(id) !== title) out.push(`the part "${id}" is now called "${title}"`);
  const marks = (d: Production) => new Map(d.timeline.markers.map((m) => [m.id, `the marker "${m.id}" at ${seconds(m.fromFrame, d)} s: ${m.note}`]));
  const [marked, marking] = [marks(before), marks(after)];
  for (const [id, text] of marking) if (marked.get(id) !== text) out.push(`${marked.has(id) ? "changed" : "added"} ${text}`);
  for (const [id, text] of marked) if (!marking.has(id)) out.push(`removed ${text}`);
  if (before.name !== after.name) out.push(`it is now called "${after.name}"`);
  return out.length > 40 ? [...out.slice(0, 40), `and ${out.length - 40} more; read_video shows it as it is`] : out;
}
