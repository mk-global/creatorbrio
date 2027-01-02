/**
 * Whose each part of the video is (#622). After every change of Claude's it is
 * kept what the part is then, under the digest of exactly that. A part that is
 * still so is as Claude left it, wherever it was moved to as a whole; any
 * other state was made by somebody else. Nothing is guessed: what is not on
 * record is the person's. Kept beside the production, which stays the only
 * record of the video, so an undo brings back what was known of that state.
 */
import { createHash } from "node:crypto";

import { captionTexts } from "@/lib/video/production/caption-source";
import { isPlanned } from "@/lib/video/production/scene-span";
import type { Clip, Production } from "@/types/production";
import type { Desk } from "./desk";
import { clipsOf, editTouches } from "./describe";
import type { Draft, Guarded, Slot } from "./draft";
import type { LaidLine } from "./parts";

/** What Claude left a part as. */
export interface KnownPart {
  /** The beats it was written as; null for a part that is not written in beats. */
  input: unknown;
  /** As Claude called it. */
  title: string;
  /** Where its first clip begins, from the part's start, and how long the part is: it may begin and end in black. */
  offset: number;
  frames: number;
  /** A person changed something in it: from then on its clips are edited, and it is not laid again. */
  touched: boolean;
  /** Claude changed clips of it itself since it was laid. */
  adjusted: boolean;
  /** The clips in it that are the person's, each with the change set that made it so. */
  theirs: Record<string, string>;
  /** The narrator's lines, by their ids. */
  lines: Record<string, LaidLine>;
}

const linesIn = (doc: Production) => new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));

/** What a part is now: its clips, in their places beside each other, and its words; null when there is none. Who made them, and where all of it is, does not matter. */
export function partState(doc: Production, partId: string): string | null {
  const scene = doc.storyboard?.scenes.find((s) => s.id === partId);
  if (!scene) return null;
  const lines = linesIn(doc);
  const own = clipsOf(doc).filter(({ clip }) => clip.sceneId === partId && !isPlanned(clip));
  const first = Math.min(...own.map(({ clip }) => clip.start));
  const clips = own.map(({ track, clip }) => [track.id, { ...clip, start: clip.start - first, provenance: undefined }] as const).sort(([, a], [, b]) => a.start - b.start || (a.id < b.id ? -1 : 1));
  return createHash("sha256").update(JSON.stringify([clips, scene.scriptLineIds.map((id) => lines.get(id)?.text)])).digest("hex");
}

const keyOf = (doc: Production, partId: string): string | null => {
  const state = partState(doc, partId);
  return state && createHash("sha256").update(`${partId} ${state}`).digest("hex");
};

/** What is on record of the parts that are exactly as Claude left them. */
export async function knownParts(desk: Desk, doc: Production): Promise<Map<string, KnownPart>> {
  const out = new Map<string, KnownPart>();
  for (const { id } of doc.storyboard?.scenes ?? []) {
    const known = (await desk.deps.files.readPart(desk.productionId, keyOf(doc, id)!)) as KnownPart | null;
    if (known) out.set(id, known);
  }
  return out;
}

/** The parts that have another title than Claude last gave them. */
export async function renamedParts(desk: Desk, doc: Production, known: ReadonlyMap<string, KnownPart>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const { id, title } of doc.storyboard?.scenes ?? []) {
    const last = known.get(id) ?? ((await desk.deps.files.readVersions(desk.productionId, id)) as KnownPart[]).at(-1);
    if (last && last.title !== title) out.add(id);
  }
  return out;
}

const isPicture = ({ kind, ...clip }: Clip) => kind === "video" || kind === "still" || ("capability" in clip && clip.capability.id === "title.card");

/**
 * Where the parts are. One that is as Claude left it is where it was laid,
 * with the black it may begin and end in. Any other begins with its first
 * picture, whatever sound comes before, and ends with its last.
 */
export function slotsOf(doc: Production, known: ReadonlyMap<string, KnownPart>): Map<string, Slot> {
  const out = new Map<string, Slot>();
  let before = 0;
  for (const { id } of doc.storyboard?.scenes ?? []) {
    const clips = clipsOf(doc).flatMap(({ clip }) => (clip.sceneId === id ? [clip] : []));
    const part = known.get(id);
    const from = (of: readonly Clip[]) => Math.min(...of.map((c) => c.start));
    let slot: Slot;
    if (clips.length === 0) slot = { start: before, end: before + (part?.frames ?? 0) };
    else if (part) slot = { start: from(clips) - part.offset, end: from(clips) - part.offset + part.frames };
    else {
      const seen = clips.filter(isPicture);
      const of = seen.length > 0 ? seen : clips;
      slot = { start: from(of), end: Math.max(...of.map((c) => c.start + c.duration)) };
    }
    out.set(id, slot);
    before = slot.end;
  }
  return out;
}

// -- Whose a thing is --------------------------------------------------------

/** The clips that carry the person's name, and those Claude changed since as they asked (`taken`), each with their change set. */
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
 * The clips that are the person's, each with the change set that made it so.
 * In a part that is as Claude left it, those that were theirs then: when they
 * change something before it, all of it is moved and nothing of it is changed.
 * This is the only answer to whose a clip is.
 */
export async function theirClips(desk: Desk, doc: Production, known?: ReadonlyMap<string, KnownPart>): Promise<Map<string, string>> {
  const out = await stampedClips(desk, doc);
  for (const [id, part] of known ?? (await knownParts(desk, doc))) {
    for (const { clip } of clipsOf(doc)) {
      if (clip.sceneId !== id) continue;
      if (clip.id in part.theirs) out.set(clip.id, part.theirs[clip.id]);
      else out.delete(clip.id);
    }
  }
  return out;
}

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

/**
 * What makes a part no longer Claude's to lay again, as something to ask the
 * person about: they changed it, laid something of theirs in it or treated one
 * of its pictures, or nobody wrote it in beats. Null while it is Claude's.
 */
export function keptByPerson(doc: Production, partId: string, known: ReadonlyMap<string, KnownPart>, slots: ReadonlyMap<string, Slot>, theirs: ReadonlyMap<string, string>): Guarded | null {
  const part = known.get(partId);
  const { start, end } = slots.get(partId)!;
  const parts = new Set((doc.storyboard?.scenes ?? []).map((s) => s.id));
  const inIt = new Set(clipsOf(doc).flatMap(({ clip }) => (theirs.has(clip.id) && !parts.has(clip.sceneId ?? "") && clip.start >= start && clip.start + clip.duration <= end ? [clip.id] : [])));
  const looks = (d: Production) => (d.timeline.picture ?? []).filter((e) => e.by === "user" && "clip" in (e.kind === "transition" ? e.into : e.over) && editTouches(d, e, partId));
  if (part && !part.touched && part.input !== null && inIt.size === 0 && looks(doc).length === 0) return null;
  return { what: `the part "${partId}"`, of: (d) => [partState(d, partId), clipsOf(d).flatMap(({ clip: { provenance: _by, ...clip } }) => (void _by, inIt.has(clip.id) ? [clip] : [])), looks(d)] };
}

// -- The narrator's lines ----------------------------------------------------

/** How the narrator's lines of a part were laid, also where the person changed the part since: for each, the last way of which something is still there. */
export async function laidLines(desk: Desk, doc: Production, partId: string, known?: KnownPart): Promise<Record<string, LaidLine>> {
  if (known) return known.lines;
  const versions = ((await desk.deps.files.readVersions(desk.productionId, partId)) as KnownPart[]).reverse();
  // Another part may say the same in another voice, as after an undo.
  const heard = new Set(clipsOf(doc).flatMap(({ clip }) => (clip.kind === "audio" && clip.sceneId === partId ? [clip.source.mediaId] : [])));
  const ids = doc.storyboard?.scenes.find((s) => s.id === partId)?.scriptLineIds ?? [];
  return Object.fromEntries(
    ids.flatMap((id) => {
      const of = versions.flatMap((v) => v.lines[id] ?? []);
      const line = of.find((l) => l.mediaId !== null && heard.has(l.mediaId)) ?? of[0];
      return line ? [[id, line] as const] : [];
    })
  );
}

/** The clips a line is heard in, in order. Where two lines say the same, a piece that is new belongs to the one before it. */
export function heardIn(doc: Production, lineId: string, lines: Readonly<Record<string, LaidLine>>, partId: string): Array<{ track: string; clip: Clip & { kind: "audio" } }> {
  const { mediaId } = lines[lineId];
  if (mediaId === null) return [];
  const all = clipsOf(doc)
    .flatMap(({ track, clip }) => (clip.kind === "audio" && clip.source.mediaId === mediaId && clip.sceneId === partId ? [{ track: track.id, clip }] : []))
    .sort((a, b) => a.clip.start - b.clip.start);
  const same = Object.entries(lines).filter(([, l]) => l.mediaId === mediaId);
  if (same.length === 1) return all;
  const named = (id: string) => same.find(([, l]) => l.clips.includes(id))?.[0];
  let last = all.map(({ clip }) => named(clip.id)).find(Boolean) ?? same[0][0];
  return all.filter(({ clip }) => (last = named(clip.id) ?? last) === lineId);
}

/** The captions of a part that say exactly this, in order: one clip, or the pieces a cut left of it, which meet. */
export function captionsSaying(doc: Production, partId: string, text: string): Clip[] {
  const plain = (t: string) => t.replace(/\s+/g, " ").trim();
  const [line, words] = [plain(text), plain(text).split(" ")];
  const captions = clipsOf(doc)
    .flatMap(({ track, clip }) => (clip.sceneId === partId && clip.kind === "graphics" && captionTexts(clip) ? [{ track: track.id, clip, says: plain(captionTexts(clip)!.join(" ")) }] : []))
    .sort((a, b) => a.clip.start - b.clip.start);
  const piece = (c: (typeof captions)[number]) => c.says !== "" && line.includes(c.says);
  for (const first of captions.filter(piece)) {
    const run = [first];
    for (const c of captions) {
      const last = run.at(-1)!.clip;
      if (c.track === first.track && piece(c) && c.clip.start === last.start + last.duration) run.push(c);
    }
    const shown = new Set(run.flatMap((c) => c.says.split(" ")));
    if (words.every((w) => shown.has(w))) {
      // The same line said twice in a part, one after the other, is two.
      const once = (doc.script?.sections ?? []).flatMap((s) => s.lines).filter((l) => plain(l.text) === line && doc.storyboard?.scenes.find((s) => s.id === partId)?.scriptLineIds.includes(l.id)).length < 2;
      return (once ? run : run.slice(0, 1)).map((c) => c.clip);
    }
  }
  return [];
}

// -- Keeping it --------------------------------------------------------------

/** Which new line of a part stands for each of the person's that went: the one that says most of the same, or else the one in its place while there are as many. */
function reworded(gone: readonly string[], prior: readonly string[], now: readonly string[], old: ReturnType<typeof linesIn>, after: ReturnType<typeof linesIn>): Map<string, string> {
  const wordsOf = (text = "") => new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
  const fresh = new Set(now.filter((id) => !old.has(id)));
  const out = new Map<string, string>();
  const pair = (from: string, to: string | undefined) => void (to !== undefined && fresh.delete(to) && out.set(from, to));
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
 * Keeps what has to be known of a change of Claude's, before the change itself
 * is kept: clips and lines of the person's it changed as they asked stay
 * theirs, and so does each piece of one it cut; and every part it changed is
 * on record as it is then.
 */
export async function rememberChange(desk: Desk, draft: Draft, after: Production, changeSetId: string): Promise<void> {
  const { from: before, ops, laid, slots } = draft;
  /** The clip each half that is new was cut from. */
  const cutFrom = new Map<string, string>();
  for (const op of ops) if (op.op === "splitClip") cutFrom.set(op.newClipId, cutFrom.get(op.clipId) ?? op.clipId);
  const theirs = await theirClips(desk, before, draft.known);
  // What is laid anew under a name of theirs is another thing.
  const whose = (clip: Clip) => (laid.has(clip.sceneId ?? "") ? undefined : theirs.get(cutFrom.get(clip.id) ?? clip.id));
  const mine: Record<string, string> = {};
  for (const { clip } of clipsOf(after)) {
    const by = whose(clip);
    if (by !== undefined && clip.provenance.by !== "user" && clip.provenance.changeSetId === changeSetId) mine[clip.id] = by;
  }
  const [old, now] = [linesIn(before), linesIn(after)];
  const lines = await theirLines(desk, before);
  for (const [id, by] of lines) if (now.get(id)?.author?.changeSetId === changeSetId) mine[lineKey(id)] = by;
  for (const scene of after.storyboard?.scenes ?? []) {
    const prior = before.storyboard?.scenes.find((s) => s.id === scene.id)?.scriptLineIds ?? [];
    for (const [was, is] of reworded(prior.filter((id) => lines.has(id) && !now.has(id)), prior, scene.scriptLineIds, old, now)) mine[lineKey(is)] = lines.get(was)!;
  }
  if (Object.keys(mine).length > 0) {
    const inUse = new Set([...clipsOf(after).map(({ clip }) => clip.provenance.changeSetId), ...[...now.values()].flatMap((l) => l.author?.changeSetId ?? [])]);
    await desk.deps.files.update(desk.productionId, (r) => {
      const all = Object.entries({ ...r.taken, [changeSetId]: mine });
      r.taken = Object.fromEntries(all.filter(([id], i) => inUse.has(id) || i >= all.length - TAKEN_KEPT));
    });
  }

  for (const { id, title, scriptLineIds } of after.storyboard?.scenes ?? []) {
    const fresh = laid.get(id);
    const key = keyOf(after, id)!;
    if (!fresh && !draft.lines.has(id) && key === keyOf(before, id)) continue;
    const clips = clipsOf(after).flatMap(({ clip }) => (clip.sceneId === id ? [clip] : []));
    const was = draft.known.get(id);
    const held = Object.fromEntries(clips.flatMap((c) => (whose(c) === undefined ? [] : [[c.id, whose(c)!] as const])));
    const at = slots.get(id) ?? { start: 0, end: 0 };
    const seen = clips.filter(isPicture);
    const slot = { start: Math.min(at.start, ...seen.map((c) => c.start)), end: Math.max(at.end, ...seen.map((c) => c.start + c.duration)) };
    const said = draft.lines.get(id) ?? (await laidLines(desk, before, id, was));
    const touched = !fresh && (!was || was.touched || Object.keys(held).length > 0);
    const part: KnownPart = {
      input: fresh ? fresh.input : touched ? null : was!.input,
      title: fresh?.title ?? was?.title ?? title,
      offset: clips.length === 0 ? 0 : Math.min(...clips.map((c) => c.start)) - slot.start,
      frames: slot.end - slot.start,
      touched,
      adjusted: !fresh && (!was || was.adjusted || draft.adjusts),
      theirs: held,
      lines: Object.fromEntries(Object.entries(said).filter(([line]) => scriptLineIds.includes(line))),
    };
    await desk.deps.files.writePart(desk.productionId, key, part);
    await desk.deps.files.addVersion(desk.productionId, id, part);
  }
}
