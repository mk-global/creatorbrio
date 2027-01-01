/**
 * How each part was written and laid (#622), and what became of it on the
 * timeline since: what a person moved, trimmed, changed or took out, and what
 * Claude adjusted there itself. Kept beside the production, which stays the
 * only record of the video: what is there now says which version of a part it
 * is, so an undo brings back how that one was written too.
 */
import { createHash } from "node:crypto";

import { canonicalJson, realizationDigest, type NewClip, type ProductionOp } from "@/lib/video/production/changes";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import type { Clip, FrameRate, JsonValue, Keyframe, Production } from "@/types/production";
import type { Desk } from "./desk";
import { clipsOf } from "./describe";
import type { LaidClip } from "./parts";

/** What of a clip can be changed by itself, each as its digest. */
export const marksOf = (clip: Clip | NewClip) => {
  const mark = (v: unknown) => createHash("sha256").update(canonicalJson(v ?? null)).digest("hex").slice(0, 12);
  const source = clip.kind === "video" || clip.kind === "audio" ? clip.source : null;
  return {
    /** Which film, picture or kind of graphic it is: what no change of a clip changes. */
    what: mark([clip.kind, source?.mediaId ?? (clip.kind === "still" ? [clip.mediaId, clip.frameUs ?? null] : clip.kind === "graphics" ? clip.capability.id : null)]),
    place: mark([clip.duration, source && [source.inUs, source.outUs], (clip.kind === "video" || clip.kind === "audio" ? clip.speed : undefined) ?? 1]),
    sound: mark(clip.kind === "video" ? (clip.audio ?? null) : clip.kind === "audio" ? [clip.gainDb, clip.fadeInFrames ?? null, clip.fadeOutFrames ?? null] : null),
    framing: mark(clip.kind === "still" ? (clip.framing ?? null) : null),
    drawn: mark(clip.kind === "graphics" ? clip.capability : null),
  };
};
type Marks = ReturnType<typeof marksOf>;

/** Who took something out of a part on the timeline, and the clip it was then. */
export interface TakenOut {
  by: "person" | "claude";
  clip: string;
}

/** One thing of a part as it was written, whatever was made of its clip since. */
export interface LaidThing {
  id: string;
  key: string;
  of: readonly [string, string];
  spec: string;
  track: string;
  /** Frames from the part's start. */
  at: number;
  duration: number;
  marks: Marks;
  /** Taken out on the timeline, and left out since. */
  gone?: TakenOut;
}

/** A clip of the person's that has less room in its part now than they gave it. */
export interface Shortened {
  /** What it was shortened to (`shapeOf`): changed since, it is as they changed it. */
  as: string;
  /** Frames from where it begins now to where it began. */
  from: number;
  /** As they made it. */
  clip: NewClip;
}

/** What a part was laid as. */
export interface LaidAs {
  title: string;
  frames: number;
  things: LaidThing[];
  /** Theirs that have less room than they gave them, by clip: they have it again when there is room. */
  shortened?: Record<string, Shortened>;
}

/** A clip whatever its place and whoever made it, as its digest. */
export const shapeOf = ({ provenance: _by, ...clip }: NewClip & { provenance?: unknown }): string => (void _by, createHash("sha256").update(canonicalJson({ ...clip, start: 0 })).digest("hex").slice(0, 16));

interface KeptPart extends LaidAs {
  input: unknown;
  /** The part on the timeline as it was laid (`realizationDigest`). */
  laid: string;
  /** Everything that was in it then, also what Claude did not lay: by this the version that is there is known. */
  clips: Record<string, Marks>;
  /** What only moved along with the whole part when they changed something before it, each with that change set of theirs: known since Claude changed the part, after which it could not be told any more. */
  along?: Record<string, string>;
}

/** One thing of a part with what became of it. */
export interface ThingNow extends LaidThing {
  /** Its clip on the timeline, or null when it was taken out. */
  now: { clip: Clip; track: string; moved: number; changed: ReadonlySet<keyof Marks>; theirs: boolean } | null;
}

/** What became of a part since it was laid. */
export interface SinceLaid {
  things: readonly ThingNow[];
  /** Where the part was laid, whatever was moved over its edges since; null when nothing is where it was. */
  slot: { start: number; end: number } | null;
  title: string;
  /** Clips of theirs that were shortened for want of room, as they made them. */
  whole: ReadonlyMap<string, Clip>;
}

export interface RememberedPart {
  input: unknown;
  /** Somebody changed the part on the timeline since. */
  changed: boolean;
}

const inPart = (doc: Production, partId: string) => new Map(clipsOf(doc).flatMap(({ track, clip }) => (clip.sceneId === partId ? [[clip.id, { clip, track: track.id }] as const] : [])));

async function keep(desk: Desk, doc: Production, partId: string, part: Omit<KeptPart, "clips">): Promise<void> {
  const kept: KeptPart = { ...part, clips: Object.fromEntries([...inPart(doc, partId)].map(([id, { clip }]) => [id, marksOf(clip)])) };
  await desk.deps.files.writePart(desk.productionId, realizationDigest(doc, partId), kept);
  await desk.deps.files.addVersion(desk.productionId, partId, kept);
}

/** Keeps how a part was written and laid. */
export async function rememberPart(desk: Desk, doc: Production, partId: string, input: unknown, laid: LaidAs): Promise<void> {
  await keep(desk, doc, partId, { ...laid, input, laid: realizationDigest(doc, partId) });
}

/** How well what is on the timeline fits a version of its part; 0 and less is not at all. */
function fits(kept: KeptPart, there: ReturnType<typeof inPart>): number {
  const unknown = [...there.keys()].filter((id) => !(id in kept.clips)).length;
  return Object.entries(kept.clips).reduce((sum, [id, had]) => {
    const now = there.get(id);
    if (!now) return sum - 0.25;
    const marks = marksOf(now.clip);
    if (marks.what !== had.what) return sum - 0.5;
    return sum + 0.5 + (Object.keys(marks) as Array<keyof Marks>).filter((k) => marks[k] === had[k]).length / 10;
  }, unknown * -0.25);
}

/** How the part that is there now was written: this very state, or else the version it is most like, the later of two alike. */
async function keptPart(desk: Desk, doc: Production, partId: string): Promise<KeptPart | null> {
  if (!doc.storyboard?.scenes.some((s) => s.id === partId)) return null;
  const { files } = desk.deps;
  const versions = (await files.readVersions(desk.productionId, partId)) as KeptPart[];
  const last = versions.at(-1);
  /** What the last version still had was not taken out by Claude: the person did it since, also by going back to where it was out. */
  const since = (kept: KeptPart): KeptPart =>
    kept.laid === last?.laid ? last : { ...kept, things: kept.things.map((t) => (t.gone?.by === "claude" && last?.things.some((l) => l.id === t.id && !l.gone) ? { ...t, gone: { ...t.gone, by: "person" } } : t)) };
  const exact = (await files.readPart(desk.productionId, realizationDigest(doc, partId))) as KeptPart | null;
  if (exact) return since(exact);
  const there = inPart(doc, partId);
  let best: { kept: KeptPart; score: number } | null = null;
  for (const kept of [...versions].reverse()) {
    const score = fits(kept, there);
    if (score > (best?.score ?? 0)) best = { kept, score };
  }
  return best ? since(best.kept) : null;
}

/** A part's things with who took out what is not there: a person, unless Claude's own step is on record for it. */
function withGone(kept: KeptPart, there: ReturnType<typeof inPart>): LaidThing[] {
  const named = new Set(kept.things.filter((t) => !t.gone).map((t) => t.id));
  return kept.things.map(({ gone, ...thing }): LaidThing => {
    if (!gone) return there.has(thing.id) ? thing : { ...thing, gone: { by: "person", clip: thing.id } };
    // It is back when its clip is, and not when another thing of the part has that name by now.
    const back = named.has(gone.clip) ? undefined : there.get(gone.clip);
    return back && marksOf(back.clip).what === thing.marks.what ? { ...thing, id: gone.clip } : { ...thing, gone };
  });
}

/**
 * After Claude changed clips itself: what it took out is known as its own
 * doing. Where clips only gave way to others (`room`), nobody took them out,
 * and they are laid again with the part. `but` are parts that were written.
 */
export async function rememberAdjusted(desk: Desk, before: Production, after: Production, { room = false, but = new Set() }: { room?: boolean; but?: ReadonlySet<string> } = {}): Promise<void> {
  const stamped = await stampedClips(desk, before);
  const theirs = await theirClips(desk, before);
  for (const { id } of after.storyboard?.scenes ?? []) {
    if (but.has(id) || !before.storyboard?.scenes.some((s) => s.id === id) || realizationDigest(before, id) === realizationDigest(after, id)) continue;
    const kept = await keptPart(desk, before, id);
    if (!kept) continue;
    const [was, now] = [inPart(before, id), inPart(after, id)];
    const went = (t: LaidThing) => was.has(t.id) && !now.has(t.id) && !t.gone;
    const things = withGone(kept, was).flatMap((t): LaidThing[] => (!went(t) ? [t] : room ? [] : [{ ...t, gone: { by: "claude", clip: t.id } }]));
    const along = Object.fromEntries([...was.keys()].flatMap((c) => (stamped.has(c) && !theirs.has(c) ? [[c, stamped.get(c)!]] : [])));
    await keep(desk, after, id, { ...kept, things, along });
  }
}

// -- Whose a thing is --------------------------------------------------------

/** The clips they made or changed last, and those Claude changed since as they asked (`taken`), each with their change set. */
async function stampedClips(desk: Desk, doc: Production): Promise<Map<string, string>> {
  const { taken = {} } = await desk.record();
  return new Map(
    clipsOf(doc).flatMap(({ clip: { id, provenance } }) => {
      const by = provenance.by === "user" ? provenance.changeSetId : taken[provenance.changeSetId]?.[id];
      return by === undefined ? [] : [[id, by] as const];
    })
  );
}

/**
 * The clips that are the person's, each with the change set that made it
 * theirs: those of `stampedClips`, but not what is as Claude laid it and only
 * moved together with its whole part when they changed something before it.
 * Where anything of the part stayed, what moved was moved by them. This is the
 * only answer to whose a clip is; everything that changes the video, or lays
 * it again, asks here.
 */
export async function theirClips(desk: Desk, doc: Production): Promise<Map<string, string>> {
  const stamped = await stampedClips(desk, doc);
  const out = new Map(stamped);
  const parts = new Set(clipsOf(doc).flatMap(({ clip }) => (out.has(clip.id) && clip.sceneId !== undefined ? [clip.sceneId] : [])));
  for (const id of parts) {
    const part = await partNow(desk, doc, id, stamped);
    if (!part) continue;
    for (const clip of part.along) out.delete(clip);
    const there = part.things.filter((t) => t.now);
    // One alone may have been moved by itself: that cannot be told from its part being moved.
    if (there.length < 2 || (!part.stayed && there.some((t) => t.now!.moved !== 0))) continue;
    for (const t of there) if (t.now!.moved === 0 && t.now!.changed.size === 0) out.delete(t.id);
  }
  return out;
}

const linesIn = (doc: Production) => new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
const lineKey = (id: string) => `line ${id}`;

/** The lines that are the person's, as `theirClips`. */
export async function theirLines(desk: Desk, doc: Production): Promise<Map<string, string>> {
  const { taken = {} } = await desk.record();
  return new Map(
    [...linesIn(doc).values()].flatMap(({ id, author }) => {
      const by = !author ? undefined : author.by === "user" ? author.changeSetId : taken[author.changeSetId]?.[lineKey(id)];
      return by === undefined ? [] : [[id, by] as const];
    })
  );
}

/** Which new line of a part stands for each of these that went: the one that says most of the same, or else the one in its place while there are as many. */
function reworded(gone: readonly string[], prior: readonly string[], now: readonly string[], old: ReturnType<typeof linesIn>, after: ReturnType<typeof linesIn>): Map<string, string> {
  const wordsOf = (text = "") => new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
  const fresh = new Set(now.filter((id) => !old.has(id)));
  const out = new Map<string, string>();
  const pair = (from: string, to: string | undefined) => {
    if (to === undefined || !fresh.delete(to)) return;
    out.set(from, to);
  };
  for (const id of gone) {
    const said = wordsOf(old.get(id)?.text);
    const alike = [...fresh].map((f) => {
      const says = wordsOf(after.get(f)?.text);
      return { f, share: [...said].filter((w) => says.has(w)).length / Math.max(1, Math.min(said.size, says.size)) };
    });
    pair(id, alike.filter((a) => a.share >= 0.4).sort((a, b) => b.share - a.share)[0]?.f);
  }
  if (prior.length === now.length) for (const id of gone) if (!out.has(id)) pair(id, now[prior.indexOf(id)]);
  return out;
}

/** So many of Claude's changes of what is a person's are remembered beside those the video is made of now, for an undo to come back to. */
const TAKEN_KEPT = 200;

/**
 * Keeps whose the things are that this change of Claude's took over: clips and
 * lines of the person's it changed as they asked, or laid again, stay theirs,
 * and so does each piece of one it cut. It is kept under the change set they
 * now name as their own, so an undo needs nothing. `released` are those that
 * went or were replaced: what has their id now is another thing.
 */
export async function rememberTaken(desk: Desk, before: Production, after: Production, ops: readonly ProductionOp[], changeSetId: string, released: ReadonlySet<string>): Promise<void> {
  /** The clip each half that is new was cut from. */
  const cutFrom = new Map<string, string>();
  for (const op of ops) if (op.op === "splitClip") cutFrom.set(op.newClipId, cutFrom.get(op.clipId) ?? op.clipId);
  const clips = await theirClips(desk, before);
  const mine: Record<string, string> = {};
  for (const { clip } of clipsOf(after)) {
    const by = released.has(clip.id) ? undefined : clips.get(cutFrom.get(clip.id) ?? clip.id);
    if (by !== undefined && clip.provenance.by !== "user" && clip.provenance.changeSetId === changeSetId) mine[clip.id] = by;
  }
  const [old, now] = [linesIn(before), linesIn(after)];
  const lines = await theirLines(desk, before);
  for (const [id, by] of lines) if (now.get(id)?.author?.changeSetId === changeSetId) mine[lineKey(id)] = by;
  for (const scene of after.storyboard?.scenes ?? []) {
    const prior = before.storyboard?.scenes.find((s) => s.id === scene.id)?.scriptLineIds ?? [];
    for (const [was, is] of reworded(prior.filter((id) => lines.has(id) && !now.has(id)), prior, scene.scriptLineIds, old, now)) mine[lineKey(is)] = lines.get(was)!;
  }
  if (Object.keys(mine).length === 0) return;
  const inUse = new Set([...clipsOf(after).map(({ clip }) => clip.provenance.changeSetId), ...[...now.values()].flatMap((l) => l.author?.changeSetId ?? [])]);
  await desk.deps.files.update(desk.productionId, (r) => {
    const all = Object.entries({ ...r.taken, [changeSetId]: mine });
    r.taken = Object.fromEntries(all.filter(([id], i) => inUse.has(id) || i >= all.length - TAKEN_KEPT));
  });
}

type ThingThere = LaidThing & { now: Omit<NonNullable<ThingNow["now"]>, "theirs"> | null };

interface PartNow extends Omit<SinceLaid, "things"> {
  things: ThingThere[];
  /** Whether something of it is where nobody but Claude put it. */
  stayed: boolean;
  /** Known to have only moved along with it. */
  along: ReadonlySet<string>;
}

/** A part as it was laid, with what is there of it now; null when it is not known how it was laid. */
async function partNow(desk: Desk, doc: Production, id: string, stamped: ReadonlyMap<string, string>): Promise<PartNow | null> {
  const kept = await keptPart(desk, doc, id);
  if (!kept) return null;
  const whole = new Map<string, Clip>();
  for (const { clip } of clipsOf(doc)) {
    const short = kept.shortened?.[clip.id];
    if (short && shapeOf(clip) === short.as) whole.set(clip.id, { ...short.clip, start: clip.start + short.from, provenance: clip.provenance } as Clip);
  }
  const clips = new Map([...inPart(doc, id)].map(([clipId, there]) => [clipId, { ...there, clip: whole.get(clipId) ?? there.clip }] as const));
  const along = new Set(Object.entries(kept.along ?? {}).flatMap(([clip, by]) => (stamped.get(clip) === by ? [clip] : [])));
  // Where most of them still are is where the part begins: of those the person did not move, if there are any.
  const there = kept.things.filter((t) => clips.has(t.id));
  const still = there.filter((t) => !stamped.has(t.id) || along.has(t.id));
  const voting = still.length > 0 ? still : there;
  const originOf = (t: LaidThing) => clips.get(t.id)!.clip.start - t.at;
  const most = (of: readonly LaidThing[]) => (origin: number) => of.filter((t) => originOf(t) === origin).length;
  // Where all was moved, and not alike, what comes first counts first: a held frame moves only what is after it.
  const first = still.length > 0 ? [] : there.filter((t) => t.at === Math.min(...there.map((o) => o.at)));
  const start = [...new Set(voting.map(originOf))].sort((a, b) => most(first)(b) - most(first)(a) || most(voting)(b) - most(voting)(a))[0];
  return {
    things: withGone(kept, clips).map((t): ThingThere => {
      const there = clips.get(t.id);
      if (!there || start === undefined) return { ...t, now: null };
      const marks = marksOf(there.clip);
      const changed = new Set((Object.keys(marks) as Array<keyof Marks>).filter((k) => marks[k] !== t.marks[k]));
      return { ...t, now: { ...there, moved: there.clip.start - t.at - start, changed } };
    }),
    slot: start === undefined ? null : { start, end: start + kept.frames },
    title: kept.title,
    whole,
    stayed: still.length > 0,
    along,
  };
}

/** What was done to the video's parts on the timeline since they were laid. */
export async function sinceLaid(desk: Desk, doc: Production): Promise<Map<string, SinceLaid>> {
  const out = new Map<string, SinceLaid>();
  const stamped = await stampedClips(desk, doc);
  const theirs = await theirClips(desk, doc);
  for (const { id } of doc.storyboard?.scenes ?? []) {
    const part = await partNow(desk, doc, id, stamped);
    if (part) out.set(id, { slot: part.slot, title: part.title, whole: part.whole, things: part.things.map((t) => ({ ...t, now: t.now && { ...t.now, theirs: theirs.has(t.id) } })) });
  }
  return out;
}

/**
 * Which of the things a part was laid as each of those it is laid as now is:
 * the same by what it says or shows, and where that is there more than once,
 * the one in the same beat; where some are gone, one somebody changed rather
 * than one nobody did.
 */
export function paired(things: readonly ThingNow[], laid: readonly LaidClip[]): Map<LaidClip, ThingNow> {
  const plain = (key: string) => key.replace(/ #\d+$/, "");
  const out = new Map<LaidClip, ThingNow>();
  for (const key of new Set(laid.map((l) => plain(l.key)))) {
    let fresh = laid.filter((l) => plain(l.key) === key);
    let old = things.filter((t) => plain(t.key) === key);
    const touched = (t: ThingNow) => t.now === null || t.now.theirs || t.now.moved !== 0 || t.now.changed.size > 0;
    const match = (same: (l: LaidClip, t: ThingNow) => boolean) => {
      for (const l of fresh) {
        const t = old.find((o) => same(l, o));
        if (!t) continue;
        out.set(l, t);
        old = old.filter((o) => o !== t);
      }
      fresh = fresh.filter((l) => !out.has(l));
    };
    match((l, t) => l.of[0] === t.of[0]);
    match((l, t) => l.of[1] === t.of[1]);
    if (fresh.length < old.length) match((_, t) => touched(t));
    match(() => true);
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

/** Captions over another length: each stays as far into the line as it was. */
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

const sounding = (clip: NewClip) => clip.kind === "video" || clip.kind === "audio";
/** The captions of a clip that fall between these of its frames, counted from the first. */
function cuesBetween(params: JsonValue, from: number, to: number): JsonValue {
  const { cues } = params as { cues?: Array<{ start: number; end: number }> };
  if (!Array.isArray(cues)) return params;
  return { ...(params as object), cues: cues.filter((c) => c.start < to && c.end > from).map((c) => ({ ...c, start: Math.max(c.start, from) - from, end: Math.min(c.end, to) - from })) } as unknown as JsonValue;
}

/** What is left of a clip between these of its frames. What is set along film and sound stays at its moment; how a still moves is over what is left. */
export function between(clip: NewClip, from: number, to: number, fps: FrameRate): NewClip {
  const duration = to - from;
  const at = { ...clip, start: clip.start + from, duration } as NewClip;
  if (at.kind === "graphics") return { ...at, capability: { ...at.capability, params: cuesBetween(at.capability.params, from, to) } };
  if (at.kind === "still") return at.framing ? { ...at, framing: stretched(at.framing, clip.duration, duration) ?? at.framing.slice(0, 1).map((k) => ({ ...k, frame: 0 })) } : at;
  const keys = (all: readonly Keyframe<number>[]) => {
    const before = all.filter((k) => k.frame <= from).at(-1) ?? all[0];
    return [...(before ? [{ ...before, frame: 0 }] : []), ...all.filter((k) => k.frame > from && k.frame < to && k !== before).map((k) => ({ ...k, frame: k.frame - from }))];
  };
  const fades = <T extends { fadeInFrames?: number; fadeOutFrames?: number }>(of: T): T => ({ ...of, ...(of.fadeInFrames === undefined ? {} : { fadeInFrames: Math.min(of.fadeInFrames, Math.floor(duration / 2)) }), ...(of.fadeOutFrames === undefined ? {} : { fadeOutFrames: Math.min(of.fadeOutFrames, Math.floor(duration / 2)) }) });
  const inUs = at.source.inUs + framesToSourceSpanUs(from, fps, at.speed);
  const outUs = inUs + framesToSourceSpanUs(duration, fps, at.speed);
  // A piece never ends after what it was cut from, which may be all there is of its media.
  const source = { ...at.source, inUs, outUs: to > clip.duration ? outUs : Math.min(outUs, at.source.outUs) };
  if (at.kind === "audio") return fades({ ...at, source, gainDb: keys(at.gainDb) });
  return { ...at, source, ...(at.framing ? { framing: stretched(at.framing, clip.duration, duration) ?? at.framing.slice(0, 1).map((k) => ({ ...k, frame: 0 })) } : {}), ...(at.audio ? { audio: fades({ ...at.audio, gainDb: keys(at.audio.gainDb) }) } : {}) };
}

/** A clip over this length from its beginning; film goes on no further than is known of it. */
export function lasting(clip: NewClip, duration: number, fps: FrameRate, knownUs = 0): NewClip {
  if (duration === clip.duration) return clip;
  const most = sounding(clip) && "source" in clip ? Math.floor(((Math.max(knownUs, clip.source.outUs) - clip.source.inUs) * fps) / (1_000_000 * (clip.speed ?? 1)) + 0.01) : duration;
  return between(clip, 0, Math.max(1, Math.min(duration, most)), fps);
}

/**
 * Where a clip cut from `thing`, or put in its place, is when that is laid at
 * `fresh`: an edge nobody touched goes where the thing's own edge is now, and
 * one somebody set stays as far into it as they set it, and inside it where it
 * was inside. `from` is where the thing was laid. Null when nothing is left.
 */
export function standsNow(clip: { start: number; duration: number }, thing: { from: number; duration: number }, fresh: { start: number; duration: number }): { start: number; duration: number } | null {
  const start = fresh.start + clip.start - thing.from;
  if (clip.duration === thing.duration) return { start, duration: fresh.duration };
  const [end, was, now] = [clip.start + clip.duration, thing.from + thing.duration, fresh.start + fresh.duration];
  const duration = end === was ? now - start : clip.start >= thing.from && end < was ? Math.min(clip.duration, now - start) : clip.duration;
  return duration < 1 ? null : { start, duration };
}

/**
 * A clip laid again with what was changed on the one before it, and what could
 * not be taken over. A person's change is always made again where the same
 * thing is there; how Claude cut or timed something itself is laid anew, and
 * so is where anybody cut the narration or its captions, which are their words.
 */
export function withChanges(fresh: NewClip, thing: ThingNow, slotStart: number, fps: FrameRate, spoken: boolean): { clip: NewClip; lost: string[] } {
  const { clip: was, moved, changed, theirs } = thing.now!;
  const lost: string[] = [];
  // They put something else in its place: that is what is shown, for as long.
  if (theirs && changed.has("what")) {
    const { provenance: _by, ...other } = was;
    void _by;
    const stands = spoken ? { start: fresh.start + moved, duration: was.duration } : standsNow(was, { from: slotStart + thing.at, duration: thing.duration }, fresh);
    if (stands) return { clip: { ...lasting(other, stands.duration, fps), start: stands.start }, lost };
    return { clip: { ...other, start: fresh.start, duration: Math.min(was.duration, fresh.duration) } as NewClip, lost: ["where it begins and ends"] };
  }
  let clip = fresh;
  const cut = changed.has("place");
  if (theirs && !spoken && (cut || moved !== 0)) {
    const stands = standsNow(was, { from: slotStart + thing.at, duration: thing.duration }, fresh);
    if (!stands) lost.push("where it begins and ends");
    else if (!cut) clip = { ...fresh, start: stands.start };
    else if ("source" in was && "source" in fresh) {
      const inUs = was.source.inUs;
      const { speed: _own, ...rest } = fresh;
      void _own;
      const from = { ...rest, ...(was.speed === undefined ? {} : { speed: was.speed }), start: stands.start, duration: was.duration, source: { ...fresh.source, inUs, outUs: was.source.outUs } } as NewClip;
      // What the part says of its sound was for another length: fades and levels are kept within this one.
      const most = lasting(from, stands.duration, fps, fresh.source.outUs);
      clip = between(most, 0, most.duration, fps);
      if (clip.duration < stands.duration) lost.push("its end, past which its film is not known to go on");
    } else clip = { ...between(fresh, 0, stands.duration, fps), start: stands.start };
  } else if (cut) lost.push(spoken ? "where it was cut (a pause in the line does that)" : "where it begins or ends");
  else if (moved !== 0 && theirs) clip = { ...clip, start: clip.start + moved };
  else if (moved !== 0) lost.push("where it is");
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
  if (changed.has("framing") && clip.kind === "still") {
    const framing = was.kind === "still" ? stretched(was.framing, was.duration, over) : null;
    const { framing: _asked, ...held } = clip;
    void _asked;
    if (framing === null) lost.push("how it moves");
    else clip = framing.length > 0 ? { ...clip, framing } : held;
  }
  if (changed.has("drawn")) {
    const same = was.kind === "graphics" && clip.kind === "graphics" && was.capability.id === clip.capability.id ? was.capability : null;
    // Captions that were cut hold some of the line's words, and Claude's own are timed by the words as they are heard now.
    if (same && clip.kind === "graphics" && (theirs ? !(spoken && cut) : same.id === "graphics.motion")) clip = { ...clip, capability: { ...same, params: retimed(same.params, was.duration, over) } };
    else if (theirs || !spoken || !cut) lost.push("what it shows");
  }
  return { clip, lost };
}

const defined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
