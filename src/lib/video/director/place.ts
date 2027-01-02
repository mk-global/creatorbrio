/**
 * Putting parts in the video (#622): each in place of the one with its id, or
 * new, with what comes after it moved along. What a person did to a part on
 * the timeline belongs to what they did it to, not to a moment: laid again,
 * it is found by what it says or shows, and their change is made on it again.
 */
import type { ProductionOp, NewClip } from "@/lib/video/production/changes";
import { canonicalJson } from "@/lib/video/production/changes";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";
import { framesToMs } from "@/lib/video/production/time";
import type { Clip, FrameRate, Production, Scene, ScriptLine, Track } from "@/types/production";
import { clipsOf, lengthOf } from "./describe";
import type { LaidClip } from "./parts";
import { ToolRefusal } from "@/lib/claude-session/read";
import { between, lasting, marksOf, paired, shapeOf, standsNow, withChanges, type LaidAs, type LaidThing, type SinceLaid, type ThingNow } from "./remember";
import type { Written } from "./write";

const sectionOf = (partId: string) => `${partId}-s`;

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

interface Placement {
  from: number;
  to: number;
}

/** What the edit guard has to know of a person's clips that are laid again. */
export interface Theirs {
  /** Laid again with what they changed, and still theirs. */
  again: Set<string>;
  /** Gone with the words they were for, or for want of room. */
  went: Set<string>;
}

export interface Placed extends Theirs {
  ops: ProductionOp[];
  spans: Map<string, Placement>;
  /** Clips that lie over a part that changed its length, and were left where they are. */
  across: string[];
  /** What was laid differently because of something that stays, or was lost by it. */
  kept: string[];
  laidAs: Map<string, LaidAs>;
  /** What the person took out and wants back: the clips it was. */
  back: Set<string>;
}

/** What a key names, as a person would read it. */
const said = (key: string) => key.slice(0, 120);
/** Narration and its captions: of the words, and of nothing without them. */
const ofWords = (key: string | undefined) => key !== undefined && /^(voice \d+|captions): /.test(key);
const isVoice = (key: string) => key.startsWith("voice ");

/** What is left of a clip where `busy` is not. What is drawn is not cut in pieces: it has the longest stretch left, or is left out where that is less than half of it. */
function around(clip: NewClip, busy: ReadonlyArray<{ start: number; end: number }>, fps: FrameRate): NewClip[] {
  const end = clip.start + clip.duration;
  const free: Array<[number, number]> = [];
  let at = clip.start;
  for (const b of busy.filter((b) => b.start < end && clip.start < b.end).sort((a, b) => a.start - b.start)) {
    if (b.start > at) free.push([at, b.start]);
    at = Math.max(at, b.end);
  }
  if (at === clip.start) return [clip];
  if (at < end) free.push([at, end]);
  const left = clip.kind === "graphics" ? free.sort((a, b) => b[1] - b[0] - (a[1] - a[0])).slice(0, 1).filter(([from, to]) => (to - from) * 2 >= clip.duration) : free;
  return left.map(([from, to], i) => {
    const piece = between({ ...clip, id: i === 0 ? clip.id : `${clip.id}-${i + 1}` }, from - clip.start, to - clip.start, fps);
    if (piece.kind !== "still") return piece;
    // A movement that would be cut off is left out: the picture is held.
    const { framing: _framing, ...held } = piece;
    void _framing;
    return held;
  });
}

/** The new lines with the ids of those already there that say the same, so whose words they are stays known. */
function linesKept(old: readonly ScriptLine[], fresh: readonly ScriptLine[], taken: ReadonlySet<string>, theirs: { has(id: string): boolean }): Array<{ line: ScriptLine; there: boolean }> {
  // How the person wrote down what the film says stands for as long as the film says it.
  const same = (a: ScriptLine, b: ScriptLine) => a.speaker === b.speaker && (a.text === b.text || (a.spoken !== undefined && theirs.has(a.id))) && JSON.stringify(a.spoken ?? null) === JSON.stringify(b.spoken ?? null);
  const used = new Set(taken);
  let next = 0;
  const matched = fresh.map((line) => {
    const at = old.findIndex((o, i) => i >= next && same(o, line));
    if (at < 0) return null;
    next = at + 1;
    return old[at];
  });
  return fresh.map((line, i) => {
    const there = matched[i];
    if (there) return { line: there, there: true };
    let id = line.id;
    for (let n = 2; used.has(id); n++) id = `${line.id}-${n}`;
    used.add(id);
    return { line: { ...line, id }, there: false };
  });
}

export interface PlaceOptions {
  /** Where a new part comes: after this one, or "start"; at the end when left out. */
  after?: string;
  /** Clips of the person's they asked to be replaced, or to have back, by id. */
  replace?: ReadonlySet<string>;
  /** What became of the parts since they were laid, by id. */
  since?: ReadonlyMap<string, SinceLaid>;
  /** The clips that are the person's (`theirClips`). */
  theirs?: { has(id: string): boolean };
  /** The lines that are (`theirLines`). */
  lines?: { has(id: string): boolean };
  /** The part is written whole: what Claude had adjusted on the timeline itself is replaced with it. */
  whole?: boolean;
}

/** A clip that is in the video when the change is done. */
interface Standing {
  track: string;
  clip: NewClip;
  /** As it is on the timeline now; null for one that is laid new. */
  was: Clip | null;
  /** It carries something the person made. */
  theirs: boolean;
  /** Of narration: where its line is said. It is never cut, and is there again when it would be said over another. */
  home?: number;
  /** Of a clip of theirs in a part that is laid: as they made it, whatever room there is. */
  whole?: { part: number; clip: NewClip };
}

const endOf = (clip: { start: number; duration: number }) => clip.start + clip.duration;
const bare = ({ provenance: _by, ...clip }: Clip): NewClip => (void _by, clip);
const tell = (theirs: boolean) => (theirs ? ", which the person made or changed," : "");
const told = (theirs: boolean) => (theirs ? ": tell them" : "");

/** Words are never said over others: where somebody moved a line into another, it is where it belongs again. */
function home(all: readonly Standing[], notes: string[]): void {
  const takes = all.filter((s) => s.home !== undefined);
  for (let again = true; again; ) {
    again = false;
    for (const v of takes) {
      if (v.clip.start === v.home || !takes.some((o) => o !== v && o.track === v.track && o.clip.start < endOf(v.clip) && v.clip.start < endOf(o.clip))) continue;
      v.clip = { ...v.clip, start: v.home! };
      notes.push(`${v.clip.id}${tell(v.theirs)} is where its line belongs again, because it would be said over another${told(v.theirs)}`);
      again = true;
    }
  }
}

/** Where the narration of a part that is not laid itself belongs, by its clips, for a part that begins at `start`. */
const homesOf = (part: SinceLaid | undefined, start: number) => new Map((part?.things ?? []).flatMap((t) => (t.now && isVoice(t.key) ? [[t.id, start + t.at] as const] : [])));

/** Makes room on each track, so that no two clips lie over each other: the earlier one ends sooner, or the later begins later, and narration is never cut for anything else. Returns what had no room left. */
function settle(all: Standing[], fps: FrameRate, notes: string[]): Set<Standing> {
  const out = new Set<Standing>();
  for (const s of all) if (s.clip.start < 0) s.clip = { ...s.clip, start: 0 };
  for (const track of new Set(all.map((s) => s.track))) {
    let before: Standing | null = null;
    const words = (o: Standing) => o.home !== undefined;
    for (const s of all.filter((o) => o.track === track).sort((a, b) => a.clip.start - b.clip.start || Number(words(b)) - Number(words(a)))) {
      if (before && endOf(before.clip) > s.clip.start) {
        if (before.clip.start < s.clip.start && !(words(before) && !words(s))) {
          before.clip = between(before.clip, 0, s.clip.start - before.clip.start, fps);
          notes.push(`${before.clip.id}${tell(before.theirs)} ends sooner to make room for ${s.clip.id}${told(before.theirs)}`);
        } else if (endOf(s.clip) > endOf(before.clip)) {
          s.clip = between(s.clip, endOf(before.clip) - s.clip.start, s.clip.duration, fps);
          notes.push(`${s.clip.id}${tell(s.theirs)} begins later to make room for ${before.clip.id}${told(s.theirs)}`);
        } else {
          out.add(s);
          notes.push(`${s.clip.id}${tell(s.theirs)} is gone: there is no room beside ${before.clip.id} any more${told(s.theirs)}`);
          continue;
        }
      }
      before = s;
    }
  }
  return out;
}

/** What brings the timeline's clips to where they stand, the removals first. */
function standingOps(doc: Production, standing: readonly Standing[], guard: Theirs): ProductionOp[] {
  const stays = new Map(standing.flatMap((s) => (s.was ? [[s.was.id, s] as const] : [])));
  const [out, moved, laid]: ProductionOp[][] = [[], [], []];
  for (const { clip } of clipsOf(doc)) {
    const s = stays.get(clip.id);
    if (s && canonicalJson({ ...bare(clip), start: 0 }) === canonicalJson({ ...s.clip, start: 0 })) {
      if (s.clip.start !== clip.start) moved.push({ op: "moveClip", clipId: clip.id, start: s.clip.start });
      continue;
    }
    out.push({ op: "removeClip", clipId: clip.id, ripple: false });
    if (!s) continue;
    if (s.theirs) guard.again.add(clip.id);
    laid.push({ op: "insertClip", trackId: s.track, clip: s.clip, ...(clip.provenance.by === "user" ? { theirs: true as const } : {}) });
  }
  for (const s of standing) if (!s.was) laid.push({ op: "insertClip", trackId: s.track, clip: s.clip });
  return [...out, ...moved, ...laid];
}

/** Where each part is: as it was laid, whatever its sound or a clip of somebody's reaches over, and never into the next. */
function slotsOf(doc: Production, since: ReadonlyMap<string, SinceLaid> | undefined): Map<string, { start: number; end: number }> {
  const slots = (doc.storyboard?.scenes ?? []).flatMap(({ id }) => {
    const laid = since?.get(id)?.slot;
    const span = laid ?? sceneSpan(doc, id);
    return span ? [{ id, start: span.start, end: span.end, laid: !!laid }] : [];
  });
  return new Map(slots.map(({ id, start, end }) => [id, { start, end: Math.min(end, ...slots.filter((s) => s.laid && s.start > start).map((s) => s.start)) }]));
}

/**
 * The operations that put these parts in the video. Everything later moves by
 * what changed. What a person changed in a part is made again on the same
 * thing where it is laid now, what they took out stays out, and what Claude
 * adjusted on the timeline is carried over where the same thing is laid again.
 */
export function placeOps(doc: Production, written: readonly Written[], { after, replace = new Set(), since, theirs: owned = new Set(), lines: ownLines = new Set(), whole = false }: PlaceOptions = {}): Placed {
  const { fps } = doc.format;
  const scenes = doc.storyboard?.scenes ?? [];
  if (after !== undefined && after !== "start" && !scenes.some((s) => s.id === after)) throw new ToolRefusal(`Nothing was changed. There is no part "${after}" to come after; the parts are ${scenes.map((s) => s.id).join(", ") || "none yet"}.`);
  const ops: ProductionOp[] = [];
  const spans = new Map<string, Placement>();
  const laidAs = new Map<string, LaidAs>();
  const own = clipsOf(doc);
  const actual = new Map(own.map(({ clip }) => [clip.id, clip]));
  const end = lengthOf(doc);
  const slots = slotsOf(doc, since);
  const replaced = new Map(written.map((w, i) => [w.spec.id, i]));
  const kept: string[] = [];
  const guard: Theirs = { again: new Set(), went: new Set() };
  const back = new Set<string>();
  /** Where each was, or where it comes in. */
  const places = written.map(({ spec, laid }) => {
    const scene = scenes.find((s) => s.id === spec.id);
    let was = slots.get(spec.id) ?? null;
    if (!was) {
      const before = scene ? scenes[scenes.indexOf(scene) - 1]?.id : after;
      const at = before === "start" ? 0 : before === undefined ? end : (slots.get(before)?.end ?? end);
      was = { start: at, end: at };
    }
    return { scene, was, delta: laid.frames - (was.end - was.start) };
  });
  /** How far something that begins at `frame` moves. */
  const shift = (frame: number, self = -1) => places.reduce((sum, p, i) => (i !== self && p.was.end <= frame && (p.was.start < frame || i < self || self < 0) ? sum + p.delta : sum), 0);
  // A part is later than another when it ends later.
  const late = ({ start, end: to }: { start: number; end: number }) => (to > start ? to - 1 : start);
  const starts = places.map(({ was }, i) => was.start + shift(late(was), i));
  const partOf = (clip: Clip) => (clip.sceneId === undefined ? undefined : replaced.get(clip.sceneId));
  /** The part something that belongs to none stands in, where it goes along with what it stands beside. */
  const standsIn = (clip: Clip) => {
    const i = clip.sceneId === undefined ? places.findIndex(({ was }) => clip.start >= was.start && clip.start < was.end) : -1;
    return i >= 0 && (owned.has(clip.id) || endOf(clip) <= places[i].was.end) ? i : undefined;
  };
  for (const id of replace) {
    const theirs = own.some(({ clip }) => clip.id === id && (partOf(clip) ?? standsIn(clip)) !== undefined && owned.has(id));
    const gone = written.flatMap((w) => since?.get(w.spec.id)?.things ?? []).find((t) => t.gone && t.id === id);
    if (gone?.gone!.by === "person") back.add(gone.gone!.clip);
    if (!theirs && !gone) throw new ToolRefusal(`Nothing was changed. "${id}" is no clip the person made, changed or took out in this part; read_video with the part names them.`);
  }

  ops.push(...tracksFor(doc, new Set(written.flatMap((w) => w.laid.clips.map((c) => c.track)))));
  const listed = new Set(doc.media.map((m) => m.mediaId));
  for (const { record, role, label } of written.flatMap((w) => w.media)) {
    if (listed.has(record.mediaId)) continue;
    listed.add(record.mediaId);
    ops.push({ op: "addMedia", media: { mediaId: record.mediaId, role, label: [...label].slice(0, 110).join("") } });
  }
  /** Of each part: which of the things it was laid as each of those now is, and back. */
  const pairs = written.map(({ spec, laid }) => {
    const was = since?.get(spec.id);
    const of = was?.slot ? paired(was.things, laid.clips) : new Map<LaidClip, ThingNow>();
    return { of, back: new Map([...of].map(([l, t]) => [t, l] as const)) };
  });
  /** Kept inside the part where it was inside. */
  const inside = (part: number, was: Clip, clip: NewClip): NewClip => {
    const { start, end: to } = places[part].was;
    const { frames } = written[part].laid;
    let now = clip;
    if (was.start >= start && endOf(was) <= to && endOf(now) > starts[part] + frames) now = { ...lasting(now, Math.min(now.duration, frames), fps), start: starts[part] + frames - Math.min(now.duration, frames) };
    return was.start >= start && now.start < starts[part] ? { ...now, start: starts[part] } : now;
  };
  /** Something in a part that is not laid again itself: cut from a thing or put in its place, it goes by that; else it goes along with the words that are said then, or with what last began. */
  const along = (part: number, track: string, clip: Clip): NewClip | null => {
    const things = [...pairs[part].back.keys()];
    const rel = clip.start - places[part].was.start;
    const now = things.filter((t) => t.at <= rel && rel < t.at + t.duration);
    const fresh = (t: ThingNow) => pairs[part].back.get(t)!.clip;
    const same = now.find((t) => t.track === track);
    if (same) {
      const { start, duration } = fresh(same);
      const stands = standsNow(clip, { from: places[part].was.start + same.at, duration: same.duration }, { start: start + starts[part], duration });
      if (!stands) return null;
      const film = fresh(same);
      const known = "source" in film && "source" in clip && film.source.mediaId === clip.source.mediaId ? film.source.outUs : 0;
      return { ...lasting(bare(clip), stands.duration, fps, known), start: stands.start };
    }
    const beside = now.find((t) => isVoice(t.key)) ?? things.filter((t) => t.at <= rel).sort((a, b) => b.at - a.at)[0];
    return { ...bare(clip), start: clip.start + starts[part] - places[part].was.start + (beside ? fresh(beside).start - beside.at : 0) };
  };

  const standing: Standing[] = [];
  /** Spoken things somebody cut in pieces: they are laid whole. */
  const cutUp = new Set<ThingNow>();
  const homes = new Map(scenes.filter((s) => !replaced.has(s.id)).flatMap(({ id }) => (slots.has(id) ? [...homesOf(since?.get(id), slots.get(id)!.start + shift(late(slots.get(id)!)))] : [])));
  for (const { track, clip } of own) {
    const was = since?.get(clip.sceneId ?? "");
    const theirs = owned.has(clip.id);
    const part = partOf(clip);
    const on = part ?? standsIn(clip);
    if (on === undefined) {
      const slot = clip.sceneId === undefined ? undefined : slots.get(clip.sceneId);
      standing.push({ track: track.id, clip: { ...bare(clip), start: clip.start + shift(slot ? late(slot) : clip.start) }, was: clip, theirs, ...(homes.has(clip.id) ? { home: homes.get(clip.id)! } : {}) });
      continue;
    }
    if (replace.has(clip.id)) continue;
    if (part !== undefined) {
      const thing = was?.things.find((t) => t.now && t.id === clip.id);
      // A thing that is laid again comes with the part, with what the person changed of it.
      if (thing && (pairs[on].back.has(thing) || !theirs)) continue;
      if (!theirs && (whole || !was)) continue;
      const what = marksOf(clip).what;
      // A piece of a recording is known by it wherever it is, or its words would be heard twice.
      const cut = thing ? undefined : was?.things.find((t) => ofWords(t.key) && t.track === track.id && t.marks.what === what && pairs[on].back.has(t) && (isVoice(t.key) || (clip.start >= places[on].was.start + t.at && clip.start < places[on].was.start + t.at + t.duration)));
      if (cut) cutUp.add(cut);
      if (cut || (thing && ofWords(thing.key))) {
        if (theirs) guard.went.add(clip.id);
        kept.push(`${clip.id}${tell(theirs)} is gone ${cut ? `because what it was cut from is laid anew and whole (${said(cut.key)}): a pause in the line does the same` : `with the words it was for (${said(thing!.key)})`}${told(theirs)}`);
        continue;
      }
    }
    const made = (theirs && since?.get(written[on].spec.id)?.whole.get(clip.id)) || clip;
    const now = along(on, track.id, made);
    if (now) standing.push({ track: track.id, clip: inside(on, made, now), was: clip, theirs, ...(theirs ? { whole: { part: on, clip: now } } : {}) });
    else {
      if (theirs) guard.went.add(clip.id);
      kept.push(`${clip.id}${tell(theirs)} is gone with what it stood in${told(theirs)}`);
    }
  }

  /** The ids in use when the part is laid. */
  const takenClips = new Set(standing.map((s) => s.clip.id));
  for (const p of pairs) for (const t of p.back.keys()) if (t.now?.theirs && !replace.has(t.id)) takenClips.add(t.id);
  const idFor = (wanted: string) => {
    let id = wanted;
    for (let more = 2; takenClips.has(id); more++) id = `${wanted}-n${more}`;
    takenClips.add(id);
    return id;
  };
  /** What is laid around what stands: everything of Claude's but the narration. */
  const loose: Array<{ part: number; track: string; clip: NewClip; thing: LaidThing }> = [];
  /** What stays out, named when everything that is there has its name. */
  const outs: Array<{ part: string; thing: LaidThing; gone: NonNullable<LaidThing["gone"]> }> = [];
  written.forEach(({ spec, laid }, i) => {
    const as: LaidAs = { title: spec.title, frames: laid.frames, things: [] };
    laidAs.set(spec.id, as);
    for (const l of laid.clips) {
      const { track, clip: fresh, key, spec: how, of } = l;
      const thing: LaidThing = { id: fresh.id, key, of, spec: how, track, at: fresh.start, duration: fresh.duration, marks: marksOf(fresh) };
      const old = pairs[i].of.get(l);
      const gone = old?.gone;
      if (gone && !replace.has(old.id) && !(whole && gone.by === "claude") && !cutUp.has(old)) {
        outs.push({ part: spec.id, thing, gone });
        continue;
      }
      const now = old?.now && !replace.has(old.id) ? old.now : null;
      const changed = now !== null && (now.moved !== 0 || now.changed.size > 0);
      if (now?.theirs) {
        const { clip, lost } = withChanges(fresh, old!, places[i].was.start, fps, ofWords(key));
        kept.push(`${said(key)} keeps what the person changed of it${lost.length > 0 ? ` except ${lost.join(", ")}: tell them` : ""} (${old!.id})`);
        const at = { ...clip, id: old!.id, start: clip.start + starts[i] } as NewClip;
        standing.push({ track: now.track, clip: inside(i, now.clip, at), was: actual.get(old!.id)!, theirs: true, whole: { part: i, clip: at }, ...(isVoice(key) ? { home: fresh.start + starts[i] } : {}) });
        as.things.push({ ...thing, id: old!.id });
        continue;
      }
      // Asked for differently now, it is as it is asked for.
      const { clip, lost } = !changed || whole ? { clip: fresh, lost: [] } : old!.spec === how ? withChanges(fresh, old!, places[i].was.start, fps, ofWords(key)) : { clip: fresh, lost: ["all of it, because the part asks for this differently now"] };
      if (lost.length > 0) kept.push(`${said(key)} (${fresh.id}) is laid anew, and what you had adjusted with edit_timeline is lost: ${lost.join(", ")}. Make it again if it is still wanted`);
      const at = { ...clip, start: clip.start + starts[i] } as NewClip;
      if (!isVoice(key)) {
        loose.push({ part: i, track, clip: at, thing });
        continue;
      }
      const id = idFor(fresh.id);
      standing.push({ track, clip: { ...at, id }, was: null, theirs: false, home: fresh.start + starts[i] });
      as.things.push({ ...thing, id });
    }
  });
  home(standing, kept);
  for (const s of standing) if (s.whole && s.clip.duration < s.whole.clip.duration && s.clip.duration !== s.was!.duration) kept.push(`${s.clip.id}${tell(true)} is shorter for as long as its part is: tell them`);
  const out = settle(standing, fps, kept);
  for (const s of out) if (s.theirs && s.was) guard.went.add(s.was.id);
  // Nobody took out what had no room: it is laid again with its part.
  const noRoom = new Set([...out].map((s) => s.clip.id));
  for (const as of laidAs.values()) as.things = as.things.filter((t) => !noRoom.has(t.id));
  const stays = standing.filter((s) => !out.has(s));
  for (const { clip, whole: made } of stays) {
    if (!made || clip.duration >= made.clip.duration) continue;
    (laidAs.get(written[made.part].spec.id)!.shortened ??= {})[clip.id] = { as: shapeOf(clip), from: made.clip.start - clip.start, clip: { ...made.clip, start: 0 } };
  }
  for (const { part, track, clip, thing } of loose) {
    const busy = stays.filter((s) => s.track === track).map((s) => ({ id: s.clip.id, start: s.clip.start, end: endOf(s.clip), theirs: s.theirs }));
    const placed = around(clip, busy, fps);
    const cut = placed.length !== 1 || placed[0].duration !== clip.duration;
    if (cut) kept.push(`${clip.id} gave way to ${busy.filter((b) => b.start < endOf(clip) && clip.start < b.end).map((b) => `${b.id}${b.theirs ? " (the person's)" : ""}`).join(", ")}${placed.length === 0 ? " and is not seen" : ""}`);
    const { things } = laidAs.get(written[part].spec.id)!;
    // A piece is known as it was cut; a whole one as it was written, so that what was adjusted stays known.
    placed.forEach((piece, n) => {
      const id = idFor(piece.id);
      things.push(cut ? { ...thing, id, key: n === 0 ? thing.key : `${thing.key} /${n + 1}`, at: piece.start - starts[part], duration: piece.duration, marks: marksOf(piece) } : { ...thing, id });
      stays.push({ track, clip: { ...piece, id }, was: null, theirs: false });
    });
  }
  for (const { part, thing, gone } of outs) {
    const id = idFor(thing.id);
    laidAs.get(part)!.things.push({ ...thing, id, gone });
    kept.push(`${said(thing.key)} was taken out on the timeline by ${gone.by === "person" ? "the person" : "you"} and stays out (${id})`);
  }
  const clipOps = standingOps(doc, stays, guard);
  const across = own.filter(({ clip }) => stays.some((s) => s.was === clip && s.clip.start === clip.start) && places.some((p) => p.delta !== 0 && clip.start < p.was.end && endOf(clip) > p.was.end)).map(({ clip }) => clip.id);

  // A timeline begun before #622 is an edit of footage for good, which has no narrator.
  const onlyFootage = doc.workflow === "footage";
  if (onlyFootage && written.some(({ spec }) => spec.beats.some((b) => b.kind === "say"))) throw new ToolRefusal("Nothing was changed. This timeline was begun as an edit of footage alone and cannot have a narrator: tell it with film, pictures, cards and graphics, or tell the person that a new blank timeline can be narrated.");
  if (!doc.script) ops.push({ op: "initScript", origin: onlyFootage ? "transcribed" : "written" });
  if (!doc.storyboard) ops.push({ op: "initStoryboard", storyboardId: "board" });
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const sections = (doc.script?.sections ?? []).map((s) => s.id);
  written.forEach(({ spec, laid }, i) => {
    const { scene } = places[i];
    const from = starts[i];
    spans.set(spec.id, { from, to: from + laid.frames });
    const old = (scene?.scriptLineIds ?? []).flatMap((id) => lines.get(id) ?? []);
    const now = linesKept(old, laid.lines, new Set(lines.keys()), ownLines);
    for (const line of old) if (!now.some((n) => n.there && n.line.id === line.id)) ops.push({ op: "removeScriptLine", lineId: line.id });
    const section = sectionOf(spec.id);
    const before = after === "start" ? undefined : scene ? scenes[scenes.indexOf(scene) - 1]?.id : (after ?? scenes.at(-1)?.id);
    if (sections.includes(section)) now.forEach(({ line, there }, j) => (there ? undefined : ops.push({ op: "insertScriptLine", sectionId: section, afterLineId: now[j - 1]?.line.id ?? null, line })));
    else {
      ops.push({ op: "addScriptSection", section: { id: section, role: "point", lines: now.map((n) => n.line) }, afterSectionId: before !== undefined && sections.includes(sectionOf(before)) ? sectionOf(before) : after === "start" ? null : (sections.at(-1) ?? null) });
      sections.push(section);
    }
    const was = since?.get(spec.id);
    // A name the person gave the part is theirs.
    const named = scene && scene.title !== was?.title ? scene.title : null;
    if (named !== null && named !== spec.title && was?.title !== spec.title) kept.push(`the part keeps the title the person gave it, "${named}"`);
    const ms = Math.round(framesToMs(laid.frames, fps));
    const plan = { title: named ?? spec.title, scriptLineIds: now.map((n) => n.line.id), durationTargetMs: { min: ms, max: ms }, visual: { mode: "mixed" as const, description: spec.intent || spec.title, layers: [] } };
    if (scene) ops.push({ op: "editScene", sceneId: spec.id, patch: plan });
    else {
      const fresh = { id: spec.id, purpose: "point" as Scene["purpose"], audio: { sfx: [] }, captions: { emphasisWordIds: [] }, slots: [], frames: [], ...plan };
      ops.push({ op: "addScene", scene: fresh, afterSceneId: after === "start" ? null : (before ?? null) });
    }
    if (named !== null) laidAs.get(spec.id)!.title = was?.title ?? "";
  });
  ops.push(...clipOps);
  return { ops, spans, across, kept, laidAs, back, ...guard };
}

/** Each part with all the room it takes: where its pictures or sounds were moved later, as by a held frame, that counts, up to where the next begins. */
function roomOf(slots: ReadonlyMap<string, { start: number; end: number }>, since: ReadonlyMap<string, SinceLaid> | undefined): Map<string, { start: number; end: number }> {
  return new Map(
    [...slots].map(([id, { start, end }]) => {
      const later = (since?.get(id)?.things ?? []).flatMap((t) => (t.now && t.now.moved > 0 && t.now.clip.kind !== "graphics" ? [endOf(t.now.clip)] : []));
      const next = Math.min(...[...slots.values()].filter((s) => s.start > start).map((s) => s.start));
      return [id, { start, end: Math.max(end, Math.min(next, Math.max(end, ...later))) }];
    })
  );
}

export interface Arranged extends Theirs {
  ops: ProductionOp[];
  /** What reaches over several parts and stays where it is. */
  left: string[];
  kept: string[];
  /** Parts that go and have a name the person gave them. */
  named: Set<string>;
}

/** The video's parts in another order, without those left out, back to back. What lies wholly inside a part's time without belonging to it goes with it; what reaches over several stays where it is, and is named. */
export function arrangeOps(doc: Production, order: readonly string[], since?: ReadonlyMap<string, SinceLaid>, owned: { has(id: string): boolean } = new Set()): Arranged {
  const scenes = doc.storyboard?.scenes ?? [];
  const unknown = order.filter((id) => !scenes.some((s) => s.id === id));
  if (unknown.length > 0 || new Set(order).size !== order.length) throw new ToolRefusal(`Nothing was changed. ${unknown.length > 0 ? `There is no part ${unknown.join(", ")}` : "A part is named twice"}; the parts are ${scenes.map((s) => s.id).join(", ")}.`);
  const { fps } = doc.format;
  const slots = roomOf(slotsOf(doc, since), since);
  const starts = new Map<string, number>();
  let at = Math.min(...[...slots.values()].map((s) => s.start), Number.MAX_SAFE_INTEGER);
  for (const id of order) {
    const slot = slots.get(id);
    if (!slot) continue;
    starts.set(id, at);
    at += slot.end - slot.start;
  }
  const left: string[] = [];
  const kept: string[] = [];
  const guard: Theirs = { again: new Set(), went: new Set() };
  const standing: Standing[] = [];
  const ids = new Set(scenes.map((s) => s.id));
  const homes = new Map([...starts].flatMap(([id, start]) => [...homesOf(since?.get(id), start)]));
  for (const { track, clip } of clipsOf(doc)) {
    const part = clip.sceneId !== undefined && ids.has(clip.sceneId) ? clip.sceneId : [...slots].find(([, s]) => clip.start >= s.start && endOf(clip) <= s.end)?.[0];
    const theirs = owned.has(clip.id);
    if (part === undefined) {
      left.push(clip.id);
      standing.push({ track: track.id, clip: bare(clip), was: clip, theirs });
      continue;
    }
    const start = starts.get(part);
    if (start === undefined) continue;
    const to = clip.start + start - slots.get(part)!.start;
    const at = homes.get(clip.id);
    if (to < 0 && at !== undefined) {
      kept.push(`${clip.id}${tell(theirs)} is where its line belongs again, because its part comes first now${told(theirs)}`);
      standing.push({ track: track.id, clip: { ...bare(clip), start: at }, was: clip, theirs, home: at });
      continue;
    }
    // What began under the part before has nothing to begin under when its part comes first.
    if (endOf(clip) + to - clip.start <= 0) {
      if (theirs) guard.went.add(clip.id);
      kept.push(`${clip.id}${tell(theirs)} is gone: it was before its part, which comes first now${told(theirs)}`);
      continue;
    }
    if (to < 0) kept.push(`${clip.id}${tell(theirs)} begins later: it began before its part, which comes first now${told(theirs)}`);
    standing.push({ track: track.id, clip: to < 0 ? { ...between(bare(clip), -to, clip.duration, fps), start: 0 } : { ...bare(clip), start: to }, was: clip, theirs, ...(at !== undefined ? { home: at } : {}) });
  }
  home(standing, kept);
  const out = settle(standing, fps, kept);
  for (const s of out) if (s.theirs && s.was) guard.went.add(s.was.id);
  const ops = standingOps(doc, standing.filter((s) => !out.has(s)), guard);
  for (const scene of scenes.filter((s) => !order.includes(s.id))) {
    ops.push({ op: "removeScene", sceneId: scene.id });
    for (const id of scene.scriptLineIds) ops.push({ op: "removeScriptLine", lineId: id });
  }
  if (order.length > 0) ops.push({ op: "reorderScenes", sceneIds: [...order] });
  const named = new Set(scenes.filter((s) => !order.includes(s.id) && since?.has(s.id) && since.get(s.id)!.title !== s.title).map((s) => s.id));
  return { ops, left, kept, named, ...guard };
}
