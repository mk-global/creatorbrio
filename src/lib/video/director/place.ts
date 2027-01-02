/**
 * Putting a part in the video, or the parts in another order (#622). A part is
 * laid as it is written, in place of what Claude had laid, and whatever comes
 * after it moves along. Everything else stays as it is: where something is in
 * the way, the change is refused and says what.
 */
import type { ProductionOp } from "@/lib/video/production/changes";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { framesToMs } from "@/lib/video/production/time";
import type { Clip, Production, Scene, ScriptLine, Track } from "@/types/production";
import { ToolRefusal } from "@/lib/claude-session/read";
import { clipsOf, lengthOf } from "./describe";
import { endOf, type Draft, type Slot } from "./draft";
import type { LaidLine } from "./parts";
import type { Written } from "./write";

export const sectionOf = (partId: string) => `${partId}-s`;

/** Tracks the clips need that the video does not have, each where the Studio draws or hears it. */
export function tracksFor(doc: Production, needed: ReadonlySet<string>): ProductionOp[] {
  const tracks = doc.timeline.tracks.map((t) => t.id);
  const ops: ProductionOp[] = [];
  const add = (track: Track, index: number) => {
    ops.push({ op: "addTrack", track, index });
    tracks.splice(index, 0, track.id);
  };
  const after = (id: string) => (tracks.includes(id) ? tracks.indexOf(id) + 1 : tracks.length);
  const T = STUDIO_TRACKS;
  for (const id of needed) {
    if (tracks.includes(id)) continue;
    const picture = { id, kind: "video" as const, hidden: false, clips: [] };
    const sound = { id, kind: "audio" as const, muted: false, clips: [] };
    const drawn = { id, kind: "graphics" as const, hidden: false, clips: [] };
    if (id === T.footage) add({ ...picture, role: "a-roll" }, 0);
    else if (id === T.images) add({ ...picture, role: "b-roll" }, tracks.includes(T.footage) ? after(T.footage) : 0);
    else if (id === T.narration) add({ ...sound, role: "voice" }, tracks.length);
    else if (id === T.music) add({ ...sound, role: "music" }, tracks.length);
    else if (id === T.sounds) add({ ...sound, role: "sfx" }, tracks.length);
    else if (id === T.room || id === T.beside) add({ ...sound, role: "ambience" }, after(T.narration));
    else if (id === T.labels) add(drawn, after(T.titles));
    else add(drawn, id === T.motion && tracks.includes(T.fade) ? tracks.indexOf(T.fade) : tracks.length);
  }
  return ops;
}

/** Tracks that do the same, where a clip that finds its own taken can lie as well. */
const ALIKE: ReadonlyArray<readonly string[]> = [
  [STUDIO_TRACKS.motion, STUDIO_TRACKS.labels],
  [STUDIO_TRACKS.room, STUDIO_TRACKS.beside, STUDIO_TRACKS.sounds],
  [STUDIO_TRACKS.music, STUDIO_TRACKS.sounds],
];

function trackFor(doc: Production, wanted: string, clip: { kind: string; start: number; duration: number }, music: boolean): string {
  const busy = (id: string) => ((doc.timeline.tracks.find((t) => t.id === id)?.clips ?? []) as Clip[]).some((c) => c.start < endOf(clip) && clip.start < endOf(c));
  if (!busy(wanted)) return wanted;
  const alike = ALIKE.find((of) => of.includes(wanted) && music === of.includes(STUDIO_TRACKS.music)) ?? [];
  return alike.find((id) => !busy(id)) ?? wanted;
}

/** The new lines with the ids of those already there that say the same. */
function linesKept(draft: Draft, old: readonly ScriptLine[], fresh: readonly ScriptLine[]): Array<{ line: ScriptLine; there: boolean; was: string }> {
  const same = (a: ScriptLine, b: ScriptLine) => a.speaker === b.speaker && a.text === b.text && JSON.stringify(a.spoken ?? null) === JSON.stringify(b.spoken ?? null);
  const used = new Set((draft.doc.script?.sections ?? []).flatMap((s) => s.lines.map((l) => l.id)));
  let next = 0;
  return fresh.map((line) => {
    const at = old.findIndex((o, i) => i >= next && same(o, line));
    if (at >= 0) {
      next = at + 1;
      return { line: old[at], there: true, was: line.id };
    }
    let { id } = line;
    for (let n = 2; used.has(id); n++) id = `${line.id}-${n}`;
    used.add(id);
    return { line: { ...line, id }, there: false, was: line.id };
  });
}

export interface Placed {
  span: Slot;
  /** Clips that lie over a part that changed its length, and were left where they are. */
  across: string[];
  /** What was laid otherwise than it was asked for. */
  kept: string[];
}

/** Lays a part in place of the one with its id, or as a new one after `after`, "start" or the last. */
export function placePart(draft: Draft, { spec, laid, media }: Written, input: unknown, after?: string): Placed {
  const { doc, slots } = draft;
  const scenes = doc.storyboard?.scenes ?? [];
  const known = draft.known.get(spec.id);
  const scene = scenes.find((s) => s.id === spec.id);
  if (!scene && after !== undefined && after !== "start" && !scenes.some((s) => s.id === after)) throw new ToolRefusal(`Nothing was changed. There is no part "${after}" to come after; the parts are ${scenes.map((s) => s.id).join(", ") || "none yet"}.`);
  // A timeline begun before #622 is an edit of footage for good, which has no narrator.
  const onlyFootage = doc.workflow === "footage";
  if (onlyFootage && spec.beats.some((b) => b.kind === "say")) throw new ToolRefusal("Nothing was changed. This timeline was begun as an edit of footage alone and cannot have a narrator: tell it with film, pictures, cards and graphics, or tell the person that a new blank timeline can be narrated.");
  const first = after === "start";
  const beforeIt = first ? undefined : scene ? scenes[scenes.indexOf(scene) - 1]?.id : (after ?? scenes.at(-1)?.id);

  const end = Math.max(lengthOf(doc), ...[...slots.values()].map((s) => s.end));
  const at = first ? 0 : after === undefined ? end : (slots.get(after)?.end ?? end);
  const was = scene ? { ...slots.get(spec.id)! } : { start: at, end: at };
  const delta = laid.frames - (was.end - was.start);
  const later = (clip: Clip) => {
    const own = clip.sceneId === undefined ? undefined : slots.get(clip.sceneId);
    return own ? (scene ? own.start > was.start : own.start >= was.start) : clip.start >= was.end;
  };
  const across: string[] = [];
  for (const { clip } of clipsOf(doc).map(({ clip }) => ({ clip: structuredClone(clip) }))) {
    if (clip.sceneId === spec.id) draft.do({ op: "removeClip", clipId: clip.id, ripple: false });
    else if (later(clip)) draft.follow(...(delta === 0 ? [] : [{ op: "moveClip" as const, clipId: clip.id, start: clip.start + delta }]));
    else if (delta !== 0 && clip.start < was.end && endOf(clip) > was.end) across.push(clip.id);
  }
  for (const [id, slot] of slots) if (id !== spec.id && (scene ? slot.start > was.start : slot.start >= was.start)) Object.assign(slot, { start: slot.start + delta, end: slot.end + delta });
  slots.set(spec.id, { start: was.start, end: was.start + laid.frames });

  draft.do(...tracksFor(doc, new Set(laid.clips.map((c) => c.track))));
  const music = new Set(media.filter((m) => m.role === "music").map((m) => m.record.mediaId));
  for (const { record, role, label } of media) listMedia(draft, record.mediaId, role, label);
  if (!doc.script) draft.do({ op: "initScript", origin: onlyFootage ? "transcribed" : "written" });
  if (!doc.storyboard) draft.do({ op: "initStoryboard", storyboardId: "board" });
  const all = new Map(doc.script!.sections.flatMap((s) => s.lines).map((l) => [l.id, l]));
  const old = (scene?.scriptLineIds ?? []).flatMap((id) => all.get(id) ?? []);
  const now = linesKept(draft, old, laid.lines);
  for (const line of old) if (!now.some((n) => n.there && n.line.id === line.id)) draft.do({ op: "removeScriptLine", lineId: line.id });
  const section = sectionOf(spec.id);
  const sections = doc.script!.sections.map((s) => s.id);
  if (!sections.includes(section)) {
    draft.do({ op: "addScriptSection", section: { id: section, role: "point", lines: now.map((n) => structuredClone(n.line)) }, afterSectionId: beforeIt !== undefined && sections.includes(sectionOf(beforeIt)) ? sectionOf(beforeIt) : first ? null : (sections.at(-1) ?? null) });
  } else now.forEach(({ line, there }, j) => (there ? undefined : draft.do({ op: "insertScriptLine", sectionId: section, afterLineId: now[j - 1]?.line.id ?? null, line })));

  const kept: string[] = [];
  // A name the person gave the part is theirs.
  const named = scene && known && scene.title !== known.title ? scene.title : null;
  if (named !== null && named !== spec.title && known!.title !== spec.title) kept.push(`the part keeps the title the person gave it, "${named}"`);
  const ms = Math.round(framesToMs(laid.frames, doc.format.fps));
  const plan = { title: named ?? spec.title, scriptLineIds: now.map((n) => n.line.id), durationTargetMs: { min: ms, max: ms }, visual: { mode: "mixed" as const, description: spec.intent || spec.title, layers: [] } };
  if (scene) draft.do({ op: "editScene", sceneId: spec.id, patch: plan });
  else draft.do({ op: "addScene", scene: { id: spec.id, purpose: "point" as Scene["purpose"], audio: { sfx: [] }, captions: { emphasisWordIds: [] }, slots: [], frames: [], ...plan }, afterSceneId: first ? null : (beforeIt ?? null) });

  const ids = new Map<string, string>();
  for (const { track, clip } of laid.clips) {
    const id = draft.freeId(clip.id);
    ids.set(clip.id, id);
    const fresh = { ...clip, id, start: clip.start + was.start };
    const on = trackFor(doc, track, fresh, "source" in clip && music.has(clip.source.mediaId));
    draft.do(...tracksFor(doc, new Set([on])), { op: "insertClip", trackId: on, clip: fresh });
  }
  draft.laid.set(spec.id, { input, title: named !== null ? known!.title : spec.title });
  draft.lines.set(spec.id, Object.fromEntries(now.flatMap(({ line, was: id }): Array<[string, LaidLine]> => (laid.said[id] ? [[line.id, { ...laid.said[id], clips: laid.said[id].clips.map((c) => ids.get(c)!) }]] : []))));
  return { span: slots.get(spec.id)!, across, kept };
}

export function listMedia(draft: Draft, mediaId: string, role: Written["media"][number]["role"], label: string): void {
  if (!draft.doc.media.some((m) => m.mediaId === mediaId)) draft.do({ op: "addMedia", media: { mediaId, role, label: [...label].slice(0, 110).join("") } });
}

/**
 * The video's parts in another order, without those left out. Each takes along
 * all the time up to where the next one began, and what lies wholly inside
 * that without belonging to a part. What reaches over several stays where it
 * is, and is returned.
 */
export function arrangeParts(draft: Draft, order: readonly string[], renamed: ReadonlySet<string>): string[] {
  const { doc } = draft;
  const scenes = [...(doc.storyboard?.scenes ?? [])];
  const unknown = order.filter((id) => !scenes.some((s) => s.id === id));
  if (unknown.length > 0 || new Set(order).size !== order.length) throw new ToolRefusal(`Nothing was changed. ${unknown.length > 0 ? `There is no part ${unknown.join(", ")}` : "A part is named twice"}; the parts are ${scenes.map((s) => s.id).join(", ")}.`);
  const byStart = [...draft.slots].sort(([, a], [, b]) => a.start - b.start || a.end - b.end);
  const slots = new Map(byStart.map(([id, { start, end }], i) => [id, { start, end: byStart[i + 1]?.[1].start ?? end }]));
  const starts = new Map<string, number>();
  let at = byStart[0]?.[1].start ?? 0;
  for (const id of order) {
    const { start, end } = slots.get(id)!;
    starts.set(id, at);
    at += end - start;
  }
  const left: string[] = [];
  for (const { clip } of clipsOf(doc).map(({ clip }) => ({ clip: structuredClone(clip) }))) {
    const part = clip.sceneId !== undefined && slots.has(clip.sceneId) ? clip.sceneId : [...slots].find(([, s]) => clip.start >= s.start && endOf(clip) <= s.end)?.[0];
    if (part === undefined) left.push(clip.id);
    else if (!starts.has(part)) draft.do({ op: "removeClip", clipId: clip.id, ripple: false });
    else {
      const to = clip.start + starts.get(part)! - slots.get(part)!.start;
      if (to !== clip.start) draft.follow({ op: "moveClip", clipId: clip.id, start: to });
    }
  }
  for (const scene of scenes.filter((s) => !order.includes(s.id))) {
    if (renamed.has(scene.id)) draft.guarded.push({ what: `the name of the part "${scene.title}"`, of: (d) => d.storyboard?.scenes.find((s) => s.id === scene.id)?.title });
    draft.do({ op: "removeScene", sceneId: scene.id }, ...scene.scriptLineIds.map((lineId): ProductionOp => ({ op: "removeScriptLine", lineId })));
    draft.slots.delete(scene.id);
  }
  if (order.length > 0) draft.do({ op: "reorderScenes", sceneIds: [...order] });
  for (const [id, start] of starts) {
    const slot = draft.slots.get(id)!;
    Object.assign(slot, { start, end: start + slot.end - slot.start });
  }
  return left;
}
