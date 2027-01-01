/**
 * How each part was written and laid (#622), and what became of it on the
 * timeline since: what a person moved, trimmed, changed or took out, and what
 * Claude adjusted there itself. Kept beside the production, which stays the
 * only record of the video: what is there now says which version of a part it
 * is, so an undo brings back how that one was written too.
 */
import { createHash } from "node:crypto";

import { canonicalJson, realizationDigest, type NewClip } from "@/lib/video/production/changes";
import type { Clip, JsonValue, Keyframe, Production } from "@/types/production";
import type { Desk } from "./desk";
import { clipsOf } from "./describe";

/** What of a clip can be changed by itself, each as its digest. */
export const marksOf = (clip: Clip | NewClip) => {
  const mark = (v: unknown) => createHash("sha256").update(canonicalJson(v ?? null)).digest("hex").slice(0, 12);
  const source = clip.kind === "video" || clip.kind === "audio" ? clip.source : null;
  return {
    /** Which film, picture or kind of graphic it is: what no change of a clip changes. */
    what: mark([clip.kind, source?.mediaId ?? (clip.kind === "still" ? [clip.mediaId, clip.frameUs ?? null] : clip.kind === "graphics" ? clip.capability.id : null)]),
    place: mark([clip.duration, source && [source.inUs, source.outUs]]),
    sound: mark(clip.kind === "video" ? (clip.audio ?? null) : clip.kind === "audio" ? [clip.gainDb, clip.fadeInFrames ?? null, clip.fadeOutFrames ?? null] : null),
    framing: mark(clip.kind === "still" ? (clip.framing ?? null) : null),
    drawn: mark(clip.kind === "graphics" ? clip.capability : null),
  };
};
type Marks = ReturnType<typeof marksOf>;

/** Something a part was written with that was taken out on the timeline, and by whom. */
export interface Gone {
  key: string;
  id: string;
  by: "person" | "claude";
}

/** What a part was laid as. `at` and `marks` are those of the clip as it was written, whatever was made of it. */
export interface LaidAs {
  title: string;
  frames: number;
  clips: Array<{ id: string; key: string; spec: string; at: number; marks: Marks }>;
  gone: Gone[];
}

interface KeptPart extends LaidAs {
  input: unknown;
  /** The part on the timeline as it was laid (`realizationDigest`). */
  laid: string;
}

export interface ClipSince {
  clip: Clip;
  track: string;
  spec: string;
  /** Frames it was moved by. */
  moved: number;
  /** What else is different from how it was laid. */
  changed: ReadonlySet<keyof Marks>;
}

/** What became of a part since it was laid. */
export interface SinceLaid {
  now: ReadonlyMap<string, ClipSince>;
  /** By the id each has on the timeline. */
  keys: ReadonlyMap<string, string>;
  gone: ReadonlyMap<string, Gone>;
  /** Claude's own clips that were put in beside those it was laid as. */
  added: ReadonlySet<string>;
  /** Where each thing was laid, from the part's start. */
  at: ReadonlyMap<string, number>;
  /** Where the part was laid, whatever was moved over its edges since; null when nothing is where it was. */
  slot: { start: number; end: number } | null;
  title: string;
}

export interface RememberedPart {
  input: unknown;
  /** Somebody changed the part on the timeline since. */
  changed: boolean;
}

const inPart = (doc: Production, partId: string) => new Map(clipsOf(doc).flatMap(({ track, clip }) => (clip.sceneId === partId ? [[clip.id, { clip, track: track.id }] as const] : [])));

async function keep(desk: Desk, doc: Production, partId: string, kept: KeptPart): Promise<void> {
  await desk.deps.files.writePart(desk.productionId, realizationDigest(doc, partId), kept);
  await desk.deps.files.addVersion(desk.productionId, partId, kept);
}

/** Keeps how a part was written and laid. */
export async function rememberPart(desk: Desk, doc: Production, partId: string, input: unknown, laid: LaidAs): Promise<void> {
  await keep(desk, doc, partId, { ...laid, input, laid: realizationDigest(doc, partId) });
}

/** How well what is on the timeline fits a version of its part; 0 and less is not at all. */
function fits(kept: KeptPart, there: ReturnType<typeof inPart>): number {
  return kept.clips.reduce((sum, c) => {
    const now = there.get(c.id);
    if (!now) return sum - 0.25;
    const marks = marksOf(now.clip);
    if (marks.what !== c.marks.what) return sum - 0.5;
    return sum + 0.5 + (Object.keys(marks) as Array<keyof Marks>).filter((k) => marks[k] === c.marks[k]).length / 10;
  }, 0);
}

/** How the part that is there now was written: this very state, or else the version it is most like, the later of two alike. */
async function keptPart(desk: Desk, doc: Production, partId: string): Promise<KeptPart | null> {
  if (!doc.storyboard?.scenes.some((s) => s.id === partId)) return null;
  const { files } = desk.deps;
  const exact = (await files.readPart(desk.productionId, realizationDigest(doc, partId))) as KeptPart | null;
  if (exact) return exact;
  const there = inPart(doc, partId);
  let best: { kept: KeptPart; score: number } | null = null;
  for (const kept of ((await files.readVersions(desk.productionId, partId)) as KeptPart[]).reverse()) {
    const score = fits(kept, there);
    if (score > (best?.score ?? 0)) best = { kept, score };
  }
  return best?.kept ?? null;
}

/** What is gone of a part's clips, and who took it out: a person, unless Claude's own step is on record for it. */
const goneFrom = (kept: KeptPart, there: ReturnType<typeof inPart>): Gone[] => {
  const known = new Set(kept.gone.map((g) => g.key));
  const present = new Set(kept.clips.filter((c) => there.has(c.id)).map((c) => c.key));
  return [...kept.gone.filter((g) => !present.has(g.key)), ...kept.clips.filter((c) => !there.has(c.id) && !known.has(c.key)).map((c) => ({ key: c.key, id: c.id, by: "person" as const }))];
};

/** After Claude changed clips itself: what it took out is known as its own doing. */
export async function rememberAdjusted(desk: Desk, before: Production, after: Production): Promise<void> {
  for (const { id } of after.storyboard?.scenes ?? []) {
    if (!before.storyboard?.scenes.some((s) => s.id === id) || realizationDigest(before, id) === realizationDigest(after, id)) continue;
    const kept = await keptPart(desk, before, id);
    if (!kept) continue;
    const [was, now] = [inPart(before, id), inPart(after, id)];
    await keep(desk, after, id, { ...kept, gone: [...goneFrom(kept, was), ...kept.clips.filter((c) => was.has(c.id) && !now.has(c.id)).map((c) => ({ key: c.key, id: c.id, by: "claude" as const }))] });
  }
}

/** What was done to these parts on the timeline since they were laid. */
export async function sinceLaid(desk: Desk, doc: Production, partIds: readonly string[]): Promise<Map<string, SinceLaid>> {
  const out = new Map<string, SinceLaid>();
  for (const id of partIds) {
    const kept = await keptPart(desk, doc, id);
    if (!kept) continue;
    const clips = inPart(doc, id);
    const there = kept.clips.flatMap((c) => (clips.has(c.id) ? [{ laid: c, ...clips.get(c.id)! }] : []));
    // Where most of them still are is where the part begins.
    const origins = new Map<number, number>();
    for (const { laid, clip } of there) origins.set(clip.start - laid.at, (origins.get(clip.start - laid.at) ?? 0) + 1);
    const start = [...origins].sort((a, b) => b[1] - a[1])[0]?.[0];
    const known = new Set(kept.clips.map((c) => c.id));
    out.set(id, {
      now: new Map(
        there.map(({ laid, clip, track }) => {
          const marks = marksOf(clip);
          return [laid.key, { clip, track, spec: laid.spec, moved: clip.start - laid.at - start!, changed: new Set((Object.keys(marks) as Array<keyof Marks>).filter((k) => marks[k] !== laid.marks[k])) }];
        })
      ),
      keys: new Map(there.map(({ laid }) => [laid.id, laid.key])),
      gone: new Map(goneFrom(kept, clips).map((g) => [g.key, g])),
      added: new Set([...clips.values()].filter(({ clip }) => clip.provenance.by !== "user" && !known.has(clip.id)).map(({ clip }) => clip.id)),
      at: new Map(kept.clips.map((c) => [c.key, c.at])),
      slot: start === undefined ? null : { start, end: start + kept.frames },
      title: kept.title,
    });
  }
  return out;
}

/** A part as it was written, while its narrator still says those words; else null, and it is read from the timeline. */
export async function rememberedPart(desk: Desk, doc: Production, partId: string): Promise<RememberedPart | null> {
  const kept = await keptPart(desk, doc, partId);
  if (!kept) return null;
  const scene = doc.storyboard!.scenes.find((s) => s.id === partId)!;
  const beats = (kept.input as { beats?: Array<{ say?: unknown }> }).beats ?? [];
  const narrated = beats.flatMap((b) => (typeof b?.say === "string" ? [b.say.replace(/\s+/g, " ").trim()] : []));
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const now = scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []).filter((l) => l.speaker === "narrator").map((l) => l.text);
  if (narrated.length !== now.length || !narrated.every((t, i) => t === now[i])) return null;
  return { input: kept.input, changed: kept.laid !== realizationDigest(doc, partId) };
}

// -- Changes made again on a clip that is laid anew --------------------------

/** Keys of a clip over another length, or null when they would fall on one another. */
function stretched<T>(keys: readonly Keyframe<T>[] | undefined, from: number, to: number): Keyframe<T>[] | null {
  const moved = (keys ?? []).map((k) => ({ ...k, frame: Math.round((k.frame * to) / from) }));
  return moved.every((k, i) => i === 0 || k.frame > moved[i - 1].frame) ? moved : null;
}

/** Captions somebody corrected, over another length: each stays as far into the line as it was. */
function retimed(params: JsonValue, from: number, to: number): JsonValue {
  const { cues } = params as { cues?: Array<{ start: number; end: number }> };
  if (!Array.isArray(cues) || from === to) return params;
  const at = (frame: number) => Math.round((frame * to) / from);
  let free = 0;
  const moved = cues.map((c) => {
    const start = Math.max(free, at(c.start));
    free = Math.max(start + 1, at(c.end));
    return { ...c, start, end: free };
  });
  return { ...(params as object), cues: moved.filter((c) => c.end <= to) } as unknown as JsonValue;
}

/**
 * A clip laid again with what was changed on the one before it, and what could
 * not be taken over. A person's change is always made again where the same
 * thing is there; how Claude cut or timed something itself is laid anew.
 */
export function withChanges(fresh: NewClip, { clip: was, moved, changed }: ClipSince, whose: "person" | "claude", spoken: boolean): { clip: NewClip; lost: string[] } {
  let clip = fresh;
  const lost: string[] = [];
  const theirs = whose === "person";
  if (theirs && moved !== 0) clip = { ...clip, start: clip.start + moved };
  if (changed.has("place") || (!theirs && moved !== 0)) {
    // A narrator's take of other words or another voice is not cut where the one before it was.
    const same = marksOf(fresh).what === marksOf(was).what && !spoken;
    if (!theirs || !same) lost.push(spoken ? "where the take was cut (a pause in the line does that)" : "where it begins or ends");
    else clip = { ...clip, duration: was.duration, ...("source" in was ? { source: was.source } : {}) } as NewClip;
  }
  const over = clip.duration;
  const short = (frames: number) => Math.min(frames, Math.floor(over / 2));
  if (changed.has("sound")) {
    const sound = was.kind === "video" ? was.audio : was.kind === "audio" ? was : undefined;
    const gainDb = stretched(sound?.gainDb, was.duration, over);
    const fades = { fadeInFrames: undefined, fadeOutFrames: undefined, ...(sound?.fadeInFrames === undefined ? {} : { fadeInFrames: short(sound.fadeInFrames) }), ...(sound?.fadeOutFrames === undefined ? {} : { fadeOutFrames: short(sound.fadeOutFrames) }) };
    if (!gainDb || gainDb.length === 0) lost.push("its level");
    else if (clip.kind === "video" && clip.audio) clip = { ...clip, audio: defined({ ...clip.audio, gainDb, ...fades }) };
    else if (clip.kind === "audio") clip = defined({ ...clip, gainDb, ...fades });
    else lost.push("its level");
  }
  if (clip.kind === "still") {
    // How it moves is over its own length, whoever set that.
    const framing = changed.has("framing") ? (was.kind === "still" ? stretched(was.framing, was.duration, over) : null) : stretched(clip.framing, fresh.duration, over);
    if (framing === null) lost.push("how it moves");
    else if (framing.length > 0) clip = { ...clip, framing };
    else {
      const { framing: _held, ...held } = clip;
      void _held;
      clip = held;
    }
  }
  if (changed.has("drawn")) {
    const params = was.kind === "graphics" && clip.kind === "graphics" && was.capability.id === clip.capability.id ? was.capability : null;
    if (params && clip.kind === "graphics" && (theirs || params.id === "graphics.motion")) clip = { ...clip, capability: { ...params, params: retimed(params.params, was.duration, over) } };
    // Captions are timed by the words as they are heard now.
    else lost.push("what it shows");
  }
  return { clip, lost };
}

const defined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
