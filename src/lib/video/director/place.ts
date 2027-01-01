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
import { framesToMs, framesToSourceSpanUs } from "@/lib/video/production/time";
import type { Clip, FrameRate, Production, Scene, ScriptLine, Track } from "@/types/production";
import { clipsOf, lengthOf } from "./describe";
import type { LaidPart } from "./parts";
import { ToolRefusal } from "./read";
import { marksOf, withChanges, type LaidAs, type SinceLaid } from "./remember";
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
  /** Gone with the words they were for. */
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
}

/** What a key names, as a person would read it. */
const said = (key: string) => key.slice(0, 120);
/** Narration and its captions: of the words, and of nothing without them. */
const ofWords = (key: string | undefined) => key !== undefined && /^(voice \d+|captions): /.test(key);
const isVoice = (key: string) => key.startsWith("voice ");


/** What is left of a clip where `busy` is not, in the clip's own frames; a clip that cannot be cut is left out whole. */
function around(clip: NewClip, busy: ReadonlyArray<{ start: number; end: number }>, fps: FrameRate): NewClip[] {
  const end = clip.start + clip.duration;
  const over = busy.filter((b) => b.start < end && clip.start < b.end).sort((a, b) => a.start - b.start);
  if (over.length === 0) return [clip];
  if (clip.kind === "graphics") return [];
  const free: Array<[number, number]> = [];
  let at = clip.start;
  for (const b of over) {
    if (b.start > at) free.push([at, b.start]);
    at = Math.max(at, b.end);
  }
  if (at < end) free.push([at, end]);
  return free.map(([from, to], i) => {
    const base = { ...clip, id: i === 0 ? clip.id : `${clip.id}-${i + 1}`, start: from, duration: to - from } as NewClip;
    if (base.kind === "still") {
      // A movement that would be cut off is left out: the picture is held.
      const { framing: _framing, ...held } = base;
      void _framing;
      return held;
    }
    if (base.kind === "graphics") return base;
    const inUs = base.source.inUs + framesToSourceSpanUs(from - clip.start, fps);
    return { ...base, source: { ...base.source, inUs, outUs: inUs + framesToSourceSpanUs(to - from, fps) } };
  });
}

/** The new lines with the ids of those already there that say the same, so whose words they are stays known. */
function linesKept(old: readonly ScriptLine[], fresh: readonly ScriptLine[], taken: ReadonlySet<string>): Array<{ line: ScriptLine; there: boolean }> {
  const same = (a: ScriptLine, b: ScriptLine) => a.speaker === b.speaker && a.text === b.text && JSON.stringify(a.spoken ?? null) === JSON.stringify(b.spoken ?? null);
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
  /** The part is written whole: what Claude had adjusted on the timeline itself is replaced with it. */
  whole?: boolean;
}

/** A clip cut at its end to this length. */
function shortened(clip: NewClip, duration: number, fps: FrameRate): NewClip {
  const until = <T extends { frame: number }>(keys: readonly T[]) => keys.filter((k) => k.frame < duration);
  if (clip.kind === "graphics") return { ...clip, duration };
  if (clip.kind === "still") return { ...clip, duration, ...(clip.framing ? { framing: until(clip.framing) } : {}) };
  const source = { ...clip.source, outUs: clip.source.inUs + framesToSourceSpanUs(duration, fps) };
  return clip.kind === "audio" ? { ...clip, duration, source, gainDb: until(clip.gainDb) } : { ...clip, duration, source, ...(clip.audio ? { audio: { ...clip.audio, gainDb: until(clip.audio.gainDb) } } : {}) };
}

/** The person's changes on a part that is laid again, each on the thing they changed. Frames are the part's own. */
function theirsAgain(laid: LaidPart, was: SinceLaid, replace: ReadonlySet<string>, fps: FrameRate): { clips: Array<{ key: string; track: string; clip: NewClip; now: Clip }>; notes: string[] } {
  const notes: string[] = [];
  const clips = laid.clips
    .flatMap(({ key, clip: fresh }) => {
      const now = was.now.get(key);
      if (!now || now.clip.provenance.by !== "user" || replace.has(now.clip.id)) return [];
      const { clip, lost } = withChanges(fresh, now, "person", ofWords(key));
      if (lost.length > 0) notes.push(`${said(key)} (${now.clip.id}) keeps what the person changed of it except ${lost.join(", ")}: tell them`);
      return [{ key, track: now.track, clip: { ...clip, id: now.clip.id } as NewClip, now: now.clip }];
    })
    .sort((a, b) => a.clip.start - b.clip.start);
  const slot = was.slot!;
  const voices = laid.clips.filter((c) => isVoice(c.key));
  clips.forEach((c, i) => {
    const before = c.clip;
    // It was inside the part, and stays inside.
    if (c.now.start + c.now.duration <= slot.end && c.clip.start + c.clip.duration > laid.frames) {
      if (c.clip.duration > laid.frames) c.clip = shortened(c.clip, laid.frames, fps);
      c.clip = { ...c.clip, start: laid.frames - c.clip.duration };
    }
    if (c.now.start >= slot.start && c.clip.start < 0) c.clip = { ...c.clip, start: 0 };
    // Words are never said over others.
    const meets = (start: number) => voices.some((v) => v.key !== c.key && v.clip.start < start + c.clip.duration && start < v.clip.start + v.clip.duration);
    if (isVoice(c.key) && meets(c.clip.start)) c.clip = { ...c.clip, start: laid.clips.find((l) => l.key === c.key)!.clip.start };
    if (c.clip !== before) notes.push(`${c.clip.id}, which the person had changed, was fitted into the part as it is now: tell them`);
    const over = clips.slice(0, i).find((o) => o.track === c.track && o.clip.start < c.clip.start && o.clip.start + o.clip.duration > c.clip.start);
    if (over) {
      over.clip = shortened(over.clip, c.clip.start - over.clip.start, fps);
      notes.push(`${over.clip.id}, which the person had changed, ends sooner to make room for ${c.clip.id}: tell them`);
    }
  });
  return { clips, notes };
}

/**
 * The operations that put these parts in the video. Everything later moves by
 * what changed. What a person changed in a part is made again on the same
 * thing where it is laid now, what they took out stays out, and what Claude
 * adjusted on the timeline is carried over where the same thing is laid again.
 */
export function placeOps(doc: Production, written: readonly Written[], { after, replace = new Set(), since, whole = false }: PlaceOptions = {}): Placed {
  const { fps } = doc.format;
  const scenes = doc.storyboard?.scenes ?? [];
  if (after !== undefined && after !== "start" && !scenes.some((s) => s.id === after)) throw new ToolRefusal(`Nothing was changed. There is no part "${after}" to come after; the parts are ${scenes.map((s) => s.id).join(", ") || "none yet"}.`);
  const ops: ProductionOp[] = [];
  const spans = new Map<string, Placement>();
  const laidAs = new Map<string, LaidAs>();
  const own = clipsOf(doc);
  const end = lengthOf(doc);
  const replaced = new Map(written.map((w, i) => [w.spec.id, i]));
  const partOf = (clip: Clip) => (clip.sceneId === undefined ? undefined : replaced.get(clip.sceneId));
  for (const id of replace) {
    const theirs = own.some(({ clip }) => clip.id === id && partOf(clip) !== undefined && clip.provenance.by === "user");
    if (!theirs && !written.some((w) => [...(since?.get(w.spec.id)?.gone.values() ?? [])].some((g) => g.id === id))) throw new ToolRefusal(`Nothing was changed. "${id}" is no clip the person made, changed or took out in this part; read_video with the part names them.`);
  }
  /** Where each was, or where it comes in. */
  const places = written.map(({ spec, laid }) => {
    const scene = scenes.find((s) => s.id === spec.id);
    let was: { start: number; end: number } | null = scene ? (since?.get(scene.id)?.slot ?? sceneSpan(doc, scene.id)) : null;
    if (!was) {
      const before = scene ? scenes[scenes.indexOf(scene) - 1]?.id : after;
      const at = before === "start" ? 0 : before === undefined ? end : (sceneSpan(doc, before)?.end ?? end);
      was = { start: at, end: at };
    }
    return { scene, was, delta: laid.frames - (was.end - was.start) };
  });
  /** How far something that begins at `frame` moves. */
  const shift = (frame: number, self = -1) => places.reduce((sum, p, i) => (i !== self && p.was.end <= frame && (p.was.start < frame || i < self || self < 0) ? sum + p.delta : sum), 0);
  // A part is later than another when it ends later: one of its clips may begin under the part before it.
  const late = ({ start, end: to }: { start: number; end: number }) => (to > start ? to - 1 : start);
  const starts = places.map(({ was }, i) => was.start + shift(late(was), i));
  const standing = new Map(scenes.flatMap((s) => (sceneSpan(doc, s.id) ? [[s.id, late(sceneSpan(doc, s.id)!)] as const] : [])));
  /** How far something in a part moves that is not itself laid again: with what it stood beside. */
  const beside = (part: number, frame: number): number => {
    const was = since?.get(written[part].spec.id);
    const rel = frame - places[part].was.start;
    const fresh = new Map(written[part].laid.clips.map((c) => [c.key, c.clip.start]));
    let anchor: { at: number; to: number } | null = null;
    for (const [key, at] of was?.at ?? []) if (fresh.has(key) && at <= rel && at >= (anchor?.at ?? 0)) anchor = { at, to: fresh.get(key)! };
    return starts[part] - places[part].was.start + (anchor ? anchor.to - anchor.at : 0);
  };

  ops.push(...tracksFor(doc, new Set(written.flatMap((w) => w.laid.clips.map((c) => c.track)))));
  const listed = new Set(doc.media.map((m) => m.mediaId));
  for (const { record, role, label } of written.flatMap((w) => w.media)) {
    if (listed.has(record.mediaId)) continue;
    listed.add(record.mediaId);
    ops.push({ op: "addMedia", media: { mediaId: record.mediaId, role, label: [...label].slice(0, 110).join("") } });
  }
  const across: string[] = [];
  const kept: string[] = [];
  const again = new Set<string>();
  const went = new Set<string>();
  const staying: Array<{ track: string; id: string; start: number; end: number; theirs: boolean }> = [];
  const take = (track: string, clip: { id: string; start: number; duration: number }, theirs: boolean) => staying.push({ track, id: clip.id, start: clip.start, end: clip.start + clip.duration, theirs });
  const remade = written.map(({ spec, laid }) => {
    const was = since?.get(spec.id);
    return was?.slot ? theirsAgain(laid, was, replace, fps) : { clips: [], notes: [] };
  });
  for (const r of remade) kept.push(...r.notes);
  for (const { track, clip } of own) {
    const part = partOf(clip);
    const theirs = clip.provenance.by === "user";
    const remove = () => ops.push({ op: "removeClip", clipId: clip.id, ripple: false });
    if (part === undefined) {
      const by = shift((clip.sceneId === undefined ? undefined : standing.get(clip.sceneId)) ?? clip.start);
      if (by !== 0) ops.push({ op: "moveClip", clipId: clip.id, start: clip.start + by });
      take(track.id, { ...clip, start: clip.start + by }, theirs);
      if (places.some((p) => p.delta !== 0 && clip.start < p.was.end && clip.start + clip.duration > p.was.end)) across.push(clip.id);
      continue;
    }
    const was = since?.get(clip.sceneId!);
    const key = was?.keys.get(clip.id);
    const inside = (start: number) => start >= starts[part] && start + clip.duration <= starts[part] + written[part].laid.frames;
    if (!theirs || replace.has(clip.id)) {
      // Something Claude put in beside what the part was laid as.
      const added = !theirs && !whole && was?.added.has(clip.id) === true;
      const start = clip.start + beside(part, clip.start);
      if (added && inside(start)) {
        if (start !== clip.start) ops.push({ op: "moveClip", clipId: clip.id, start });
        take(track.id, { ...clip, start }, false);
        continue;
      }
      if (added) kept.push(`${clip.id}, which you had added with edit_timeline, does not fit in the part any more and is gone`);
      remove();
      continue;
    }
    const mine = remade[part].clips.find((c) => c.clip.id === clip.id);
    if (mine) {
      const clipNow = { ...mine.clip, start: mine.clip.start + starts[part] } as NewClip;
      const { provenance: _by, ...before } = clip;
      void _by;
      if (canonicalJson({ ...before, start: 0 }) === canonicalJson({ ...clipNow, start: 0 })) {
        if (clipNow.start !== clip.start) ops.push({ op: "moveClip", clipId: clip.id, start: clipNow.start });
      } else {
        again.add(clip.id);
        remove();
        ops.push({ op: "insertClip", trackId: track.id, clip: clipNow, theirs: true });
      }
      take(track.id, clipNow, true);
      continue;
    }
    // A piece they cut from a take that is laid anew says words that take says too.
    const cut = track.id === STUDIO_TRACKS.narration && clip.kind === "audio" && key === undefined && [...(was?.now ?? [])].some(([k, c]) => isVoice(k) && c.clip.kind === "audio" && c.clip.source.mediaId === clip.source.mediaId);
    if (ofWords(key) || cut) {
      went.add(clip.id);
      remove();
      kept.push(`${clip.id}, which the person had changed, is gone ${cut ? "because the take it was cut from is laid anew: a pause in the line does the same" : `with the words it was for (${said(key!)})`}: tell them`);
      continue;
    }
    // What they made themselves, or changed of something the part no longer has.
    let start = clip.start + beside(part, clip.start);
    const to = starts[part] + written[part].laid.frames;
    if (clip.start + clip.duration <= places[part].was.end && start + clip.duration > to) {
      if (clip.duration > written[part].laid.frames) throw new ToolRefusal(`Nothing was changed. The person made the clip "${clip.id}" in part "${clip.sceneId}", which lasts ${(clip.duration / fps).toFixed(1)} s, and the part would be ${(written[part].laid.frames / fps).toFixed(1)} s. Make room for it, or name it in replace with they_asked if they asked for it to go.`);
      start = to - clip.duration;
    }
    if (start !== clip.start) ops.push({ op: "moveClip", clipId: clip.id, start });
    take(track.id, { ...clip, start }, true);
  }

  // A timeline begun before #622 is an edit of footage for good, which has no narrator.
  const onlyFootage = doc.workflow === "footage";
  if (onlyFootage && written.some(({ spec }) => spec.beats.some((b) => b.kind === "say"))) throw new ToolRefusal("Nothing was changed. This timeline was begun as an edit of footage alone and cannot have a narrator: tell it with film, pictures, cards and graphics, or tell the person that a new blank timeline can be narrated.");
  if (!doc.script) ops.push({ op: "initScript", origin: onlyFootage ? "transcribed" : "written" });
  if (!doc.storyboard) ops.push({ op: "initStoryboard", storyboardId: "board" });
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const sections = (doc.script?.sections ?? []).map((s) => s.id);
  const takenClips = new Set(staying.map((c) => c.id));
  written.forEach(({ spec, laid }, i) => {
    const { scene } = places[i];
    const from = starts[i];
    spans.set(spec.id, { from, to: from + laid.frames });
    const old = (scene?.scriptLineIds ?? []).flatMap((id) => lines.get(id) ?? []);
    const now = linesKept(old, laid.lines, new Set(lines.keys()));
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
    const named = scene && was && scene.title !== was.title && scene.title !== spec.title ? scene.title : null;
    if (named !== null && was!.title !== spec.title) kept.push(`the part keeps the title the person gave it, "${named}"`);
    const ms = Math.round(framesToMs(laid.frames, fps));
    const plan = { title: named ?? spec.title, scriptLineIds: now.map((n) => n.line.id), durationTargetMs: { min: ms, max: ms }, visual: { mode: "mixed" as const, description: spec.intent || spec.title, layers: [] } };
    if (scene) ops.push({ op: "editScene", sceneId: spec.id, patch: plan });
    else {
      const fresh = { id: spec.id, purpose: "point" as Scene["purpose"], audio: { sfx: [] }, captions: { emphasisWordIds: [] }, slots: [], frames: [], ...plan };
      ops.push({ op: "addScene", scene: fresh, afterSceneId: after === "start" ? null : (before ?? null) });
    }
    const as: LaidAs = { title: named !== null ? was!.title : spec.title, frames: laid.frames, clips: [], gone: [] };
    laidAs.set(spec.id, as);
    for (const { track, clip: fresh, key, spec: how } of laid.clips) {
      const base = { key, spec: how, at: fresh.start, marks: marksOf(fresh) };
      const gone = was?.gone.get(key);
      if (gone && !replace.has(gone.id) && !(whole && gone.by === "claude")) {
        as.gone.push({ ...gone, id: fresh.id });
        kept.push(`${said(key)} was taken out on the timeline by ${gone.by === "person" ? "the person" : "you"} and stays out (${fresh.id})`);
        continue;
      }
      const theirs = remade[i].clips.find((c) => c.key === key);
      if (theirs) {
        as.clips.push({ ...base, id: theirs.clip.id });
        kept.push(`${said(key)} keeps what the person changed of it (${theirs.clip.id})`);
        continue;
      }
      const there = was?.now.get(key);
      const adjusted = there && !whole && there.clip.provenance.by !== "user" && (there.moved !== 0 || there.changed.size > 0) ? there : null;
      // Asked for differently now, it is as it is asked for.
      const { clip, lost } = !adjusted ? { clip: fresh, lost: [] } : adjusted.spec === how ? withChanges(fresh, adjusted, "claude", ofWords(key)) : { clip: fresh, lost: ["all of it, because the part asks for this differently now"] };
      if (lost.length > 0) kept.push(`${said(key)} (${fresh.id}) is laid anew, and what you had adjusted with edit_timeline is lost: ${lost.join(", ")}. Make it again if it is still wanted`);
      const busy = staying.filter((c) => c.track === track);
      const placed = around({ ...clip, start: clip.start + from }, busy, fps);
      if (placed.length !== 1 || placed[0].duration !== clip.duration) {
        const by = busy.filter((b) => b.start < clip.start + from + clip.duration && clip.start + from < b.end);
        kept.push(`${clip.id} gave way to ${by.map((b) => `${b.id}${b.theirs ? " (the person's)" : ""}`).join(", ")}`);
      }
      for (const [n, piece] of placed.entries()) {
        let { id } = piece;
        for (let more = 2; takenClips.has(id); more++) id = `${piece.id}-n${more}`;
        takenClips.add(id);
        // A piece is known as it was cut; a whole one as it was written, so that what was adjusted stays known.
        as.clips.push(placed.length === 1 && piece.duration === clip.duration ? { ...base, id } : { id, key: n === 0 ? key : `${key} /${n + 1}`, spec: how, at: piece.start - from, marks: marksOf(piece) });
        ops.push({ op: "insertClip", trackId: track, clip: { ...piece, id } });
      }
    }
  });
  return { ops, spans, across, kept, laidAs, again, went };
}

/** The video's parts in another order, without those left out, back to back. What lies wholly inside a part's time without belonging to it goes with it; what reaches over several stays where it is, and is named. */
export function arrangeOps(doc: Production, order: readonly string[]): { ops: ProductionOp[]; left: string[] } {
  const scenes = doc.storyboard?.scenes ?? [];
  const unknown = order.filter((id) => !scenes.some((s) => s.id === id));
  if (unknown.length > 0 || new Set(order).size !== order.length) throw new ToolRefusal(`Nothing was changed. ${unknown.length > 0 ? `There is no part ${unknown.join(", ")}` : "A part is named twice"}; the parts are ${scenes.map((s) => s.id).join(", ")}.`);
  const spans = new Map(scenes.flatMap((s) => (sceneSpan(doc, s.id) ? [[s.id, sceneSpan(doc, s.id)!] as const] : [])));
  const starts = new Map<string, number>();
  let at = Math.min(...[...spans.values()].map((s) => s.start), Number.MAX_SAFE_INTEGER);
  for (const id of order) {
    const span = spans.get(id);
    if (!span) continue;
    starts.set(id, at);
    at += span.end - span.start;
  }
  const ops: ProductionOp[] = [];
  const left: string[] = [];
  const ids = new Set(scenes.map((s) => s.id));
  for (const { clip } of clipsOf(doc)) {
    const part = clip.sceneId !== undefined && ids.has(clip.sceneId) ? clip.sceneId : [...spans].find(([, s]) => clip.start >= s.start && clip.start + clip.duration <= s.end)?.[0];
    if (part === undefined) {
      left.push(clip.id);
      continue;
    }
    const start = starts.get(part);
    if (start === undefined) ops.push({ op: "removeClip", clipId: clip.id, ripple: false });
    else if (start !== spans.get(part)!.start) ops.push({ op: "moveClip", clipId: clip.id, start: clip.start + start - spans.get(part)!.start });
  }
  for (const scene of scenes.filter((s) => !order.includes(s.id))) {
    ops.push({ op: "removeScene", sceneId: scene.id });
    for (const id of scene.scriptLineIds) ops.push({ op: "removeScriptLine", lineId: id });
  }
  if (order.length > 0) ops.push({ op: "reorderScenes", sceneIds: [...order] });
  return { ops, left };
}
