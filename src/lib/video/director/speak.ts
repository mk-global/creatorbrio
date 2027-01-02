/**
 * The narrator's lines on the timeline (#622): said again in place, in another
 * voice or other words, or said new. A line said again takes the time it
 * takes, and everything else goes along with the moment it was at, so nothing
 * has to be laid again for it, whoever cut it.
 */
import { CAPTIONS } from "@/lib/video/autopilot/materialize";
import { DEFAULT_ACCENT } from "@/lib/video/capabilities/emit";
import { brandStyle } from "@/lib/video/motion/brand";
import { wordsOf } from "@/lib/video/narration/transcripts";
import { captionTexts } from "@/lib/video/production/caption-source";
import type { NewClip } from "@/lib/video/production/changes";
import { playedWords, type TakeWord, type TimedWord } from "@/lib/video/production/narration";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { DEFAULT_BRAND } from "@/types/brand";
import type { AudioClip, Clip, FrameRate, GraphicsClip, JsonValue, Keyframe } from "@/types/production";
import { ToolRefusal } from "@/lib/claude-session/read";
import type { Desk } from "./desk";
import { clipsOf } from "./describe";
import { endOf, type Draft } from "./draft";
import { captionsOf, playedFrom, type LaidLine } from "./parts";
import { listMedia, sectionOf, tracksFor } from "./place";
import { captionsSaying, heardIn, laidLines } from "./remember";
import { between, goAlong, inOrder, shift, TimeMap, type MomentPair } from "./timemap";
import { narrationLabel } from "@/lib/video/autopilot/narration";
import { estimatedLine, type Spoken } from "./voice";

/** A line to be said again. */
export interface Again {
  part: string;
  line: string;
  /** What is to be heard. */
  text: string;
  beat: LaidLine["beat"];
  spoken: Spoken;
  /** What it says is changed by Claude, and not only how it sounds: then it may not be over what a person made. */
  changes?: boolean;
  /** The level its beat names was asked for now, and is not only what it had. */
  level?: boolean;
}

/** One stretch of the timeline that gets another length, with what is laid in it. */
interface Stretch {
  from: number;
  to: number;
  length: number;
  inner: readonly MomentPair[];
  lay: (start: number) => void;
}

const bare = <T extends Clip>({ provenance: _by, ...clip }: T) => (void _by, structuredClone(clip) as unknown as NewClip);
const isCaption = (clip: Clip): clip is GraphicsClip => clip.kind === "graphics" && captionTexts(clip) !== null;
const plainWords = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).join(" ");
const shownIn = (clip: GraphicsClip) => plainWords((captionTexts(clip) ?? []).join(" "));
/** Whether captions show these words, or some of them that follow each other. */
const shows = (clip: GraphicsClip, text: string) => shownIn(clip) !== "" && ` ${plainWords(text)} `.includes(` ${shownIn(clip)} `);
const textOf = (clip: GraphicsClip) => captionTexts(clip)!.join(" ");
/** Of captions that hold a line, those that show it as it was laid: whole, or in the pieces a cut left. */
function laidCaptions(clips: readonly GraphicsClip[], line: string): Set<string> {
  const pieces = clips.filter((clip) => shows(clip, line) && line.includes(textOf(clip)));
  const shown = new Set(pieces.flatMap((clip) => shownIn(clip).split(" ")));
  return new Set(plainWords(line).split(" ").every((word) => shown.has(word)) ? pieces.map((clip) => clip.id) : []);
}
const ofNarrator = (clip: GraphicsClip) => (clip.capability.params as { voice?: unknown } | null)?.voice !== "film";

/** The sound of a clip on another one in its place: its level over time, and its fades. */
function soundOf(was: AudioClip, duration: number): Pick<AudioClip, "gainDb" | "fadeInFrames" | "fadeOutFrames"> {
  const gainDb = was.gainDb.reduce<Keyframe<number>[]>((out, k) => {
    const frame = Math.round((k.frame * duration) / was.duration);
    return out.length > 0 && frame <= out[out.length - 1].frame ? out : [...out, { ...k, frame }];
  }, []);
  const fade = (frames: number | undefined) => Math.min(frames ?? 0, Math.floor(duration / 2));
  return { gainDb, ...(was.fadeInFrames ? { fadeInFrames: fade(was.fadeInFrames) } : {}), ...(was.fadeOutFrames ? { fadeOutFrames: fade(was.fadeOutFrames) } : {}) };
}

/** When the same words are said, before and now. */
const sameWords = (was: readonly TimedWord[], now: readonly TimedWord[], from: number): MomentPair[] =>
  was.length === now.length && was.every((w, i) => w.text === now[i].text) ? was.map((w, i) => [w.frame - from, now[i].frame] as const) : [];

/** The moments of a take in another take of the same words, or null when they do not have the same. */
function takeToTake(was: readonly TakeWord[], now: readonly TakeWord[], lastsWas: number, lastsNow: number): MomentPair[] | null {
  if (was.length !== now.length || was.some((w, i) => w.text !== now[i].text)) return null;
  return inOrder([[0, 0], ...was.flatMap((w, i) => [[w.startUs, now[i].startUs] as const, ...(was[i + 1]?.startUs === w.endUs ? [] : [[w.endUs, now[i].endUs] as const])]), [lastsWas, lastsNow]]);
}

/** How many words come before each piece of a take. */
const wordsBefore = (pieces: ReadonlyArray<{ inUs: number }>, words: readonly TakeWord[]) => pieces.map((p) => words.filter((w) => w.startUs < p.inUs).length);

/** What a cut piece of a take is in another take: about the same stretch of it, in whole frames that play the words it played and no other. */
function sameStretch(clip: AudioClip, words: readonly TakeWord[], now: readonly TakeWord[], pairs: readonly MomentPair[], fps: FrameRate): { inUs: number; duration: number } {
  const speed = clip.speed ?? 1;
  const inUs = Math.max(0, Math.round(between(pairs, clip.source.inUs)));
  const exact = ((between(pairs, clip.source.outUs) - inUs) * fps) / (1_000_000 * speed);
  const before = (us: number, of: readonly TakeWord[]) => of.filter((w) => w.startUs < us).length;
  const [first, next] = [before(clip.source.inUs, words), before(clip.source.outUs, words)];
  const lengths = [Math.round(exact), Math.floor(exact), Math.ceil(exact)].map((f) => Math.max(1, f));
  for (const duration of lengths) {
    const span = framesToSourceSpanUs(duration, fps, speed);
    // A frame longer than what is left before the next word begins a little earlier.
    for (const from of [inUs, Math.min(inUs, (now[next]?.startUs ?? Infinity) - span)]) if (from >= 0 && before(from, now) === first && before(from + span, now) === next) return { inUs: from, duration };
  }
  return { inUs, duration: lengths[0] };
}

const asLaid = (had: ReadonlyArray<{ clip: AudioClip }>, { pieces }: LaidLine) =>
  had.length === pieces.length && had.every(({ clip }, i) => clip.start - had[0].clip.start === pieces[i].at - pieces[0].at && clip.duration === pieces[i].duration && clip.source.inUs === pieces[i].inUs && clip.source.outUs === pieces[i].outUs && (clip.speed ?? 1) === 1);

/** Lays these lines as they are said now. Returns what is worth knowing of it, and which nobody says any more. */
export async function sayAgain(desk: Desk, draft: Draft, all: readonly Again[], theirs: ReadonlyMap<string, string>): Promise<{ notes: string[]; unsaid: Set<string> }> {
  const { doc } = draft;
  const { fps } = doc.format;
  const media = await desk.media();
  const lasts = (mediaId: string) => media.get(mediaId)?.facts.durationUs;
  const notes: string[] = [];
  const unsaid = new Set<string>();
  const stretches: Stretch[] = [];
  /** What is taken out and laid anew, and so does not go along. */
  const replaced = new Set<string>();
  const loudness = new Map<string, Array<readonly [number, number]>>();
  const inserts: Array<{ track: string; clip: NewClip }> = [];
  const voices = clipsOf(doc)
    .filter(({ track }) => track.kind === "audio" && track.role === "voice")
    .sort((a, b) => a.clip.start - b.clip.start);

  const placed: Array<{ a: Again; was: LaidLine; lines: Record<string, LaidLine>; had: ReturnType<typeof heardIn>; from: number; shownFrom: number; shownTo: number }> = [];
  for (const a of all) {
    const lines = draft.lines.get(a.part) ?? { ...(await laidLines(desk, draft.from, a.part, draft.known.get(a.part))) };
    draft.lines.set(a.part, lines);
    const was = lines[a.line];
    const had = heardIn(doc, a.line, lines, a.part);
    const whole = draft.known.get(a.part);
    const old = captionsSaying(doc, a.part, was.beat.text);
    // Or what it says now, where a person wrote both.
    const saying = old.length > 0 ? old : captionsSaying(doc, a.part, a.text);
    const silent = saying[0]?.start ?? (whole && !whole.adjusted ? draft.slots.get(a.part)!.start + was.at : null);
    if (had.length === 0 && (was.mediaId !== null || silent === null)) {
      notes.push(`nobody says "${was.beat.text.slice(0, 80)}" in "${a.part}", because ${was.mediaId !== null ? "its recording was taken out" : "it is not known where it belongs"}, and that stays so`);
      unsaid.add(a.line);
      continue;
    }
    const shownFrom = had[0]?.clip.start ?? silent!;
    let from = shownFrom;
    // Never begun while another line is said, where its captions were moved to one.
    if (had.length === 0) for (const { clip } of voices) if (clip.start <= from && endOf(clip) > from) from = endOf(clip);
    if (from > shownFrom) notes.push(`"${a.text.slice(0, 80)}" in "${a.part}" begins after the line that is said where its captions are`);
    placed.push({ a, was, lines, had, from, shownFrom, shownTo: Math.max(0, ...(had.length > 0 ? had.map(({ clip }) => clip) : saying).map(endOf)) });
  }

  for (const { a, was, lines, had, from, shownFrom, shownTo } of placed) {
    if (was.mediaId && a.spoken.mediaId) {
      const [old, now] = [await desk.deps.service.loudness(was.mediaId), a.spoken.lufs];
      if (old !== null && now !== null) loudness.set(a.part, [...(loudness.get(a.part) ?? []), [old, now]]);
    }
    const transcript = was.mediaId && (await desk.deps.service.readTranscript(desk.productionId, was.mediaId));
    const words = transcript ? wordsOf(transcript) : [];
    const rewords = a.text !== was.beat.text;
    const { mediaId } = a.spoken;
    if (mediaId) listMedia(draft, mediaId, "narration", narrationLabel(a.text));
    const change = a.changes ? draft.do.bind(draft) : draft.follow.bind(draft);

    const level = a.level ? { gainDb: [{ frame: 0, value: a.beat.voiceDb }] } : {};
    if (had.length > 0 && mediaId === null) notes.push(`"${a.text.slice(0, 80)}" in "${a.part}" is silent now, because no voice for drafts is set up; record_final_voice speaks it`);

    const own = new Set(had.map(({ clip }) => clip.id));
    const until = Math.max(from, ...had.map(({ clip }) => endOf(clip)));
    const fresh = playedFrom(a.spoken, 0, fps);
    /** Another line is said in a pause of this one. */
    const around = voices.some(({ track, clip }) => track.id === had[0]?.track && !own.has(clip.id) && clip.start > from && clip.start < until);
    const byHand = had.length > 0 && !asLaid(had, was);
    /** Claude asks for other pauses in the same words. */
    const repaces = JSON.stringify([a.beat.pauses, a.beat.pauseAfter]) !== JSON.stringify([was.beat.pauses, was.beat.pauseAfter]);
    const begins = wordsBefore(fresh.pieces, a.spoken.words);
    /** The pauses it has are not all in the quiet of this voice. */
    const unquiet = had.length > 1 && !repaces && wordsBefore(had.map(({ clip }) => clip.source), words).some((n) => !begins.includes(n));
    const pairs = had.length > 0 && !rewords && (byHand || around || unquiet) ? takeToTake(words, a.spoken.words, lasts(was.mediaId!) ?? 0, mediaId ? (lasts(mediaId) ?? 0) : 0) : null;
    if (pairs && mediaId) {
      // It lies in pieces that stay: each says the same words in the new take.
      if (byHand) notes.push(`"${a.text.slice(0, 80)}" in "${a.part}" was cut by hand, and is cut at the same words in this voice: listen to it`);
      else if (unquiet) notes.push(`"${a.text.slice(0, 80)}" in "${a.part}" has a pause where this voice leaves no quiet, so it is cut between two words there: listen to it`);
      if (repaces) notes.push(`the pauses asked for in "${a.text.slice(0, 80)}" were not made, because ${byHand ? "it was cut by hand" : "another line is said in its pause"}: move or cut its clips instead`);
      for (const { track, clip } of had) {
        const speed = clip.speed ?? 1;
        const { inUs, duration } = sameStretch(clip, words, a.spoken.words, pairs, fps);
        const source = { mediaId, inUs, outUs: Math.min(lasts(mediaId) ?? Infinity, inUs + framesToSourceSpanUs(duration, fps, speed)) };
        const inner = speed === 1 ? sameWords(playedWords(clip, words, fps), playedWords({ start: 0, source }, a.spoken.words, fps), clip.start) : [];
        replaced.add(clip.id);
        change({ op: "removeClip", clipId: clip.id, ripple: false });
        stretches.push({ from: clip.start, to: endOf(clip), length: duration, inner, lay: (start) => inserts.push({ track, clip: { ...bare(clip), start, duration, source, ...soundOf(clip, duration), ...level } as NewClip }) });
      }
      lines[a.line] = { beat: { ...a.beat, pauses: was.beat.pauses, pauseAfter: was.beat.pauseAfter }, mediaId, clips: had.map(({ clip }) => clip.id), pieces: fresh.pieces, at: was.at, frames: fresh.frames };
      continue;
    }

    const fullTo = had.length === 0 || asLaid(had, was) ? from + was.frames : until + was.frames - Math.max(...was.pieces.map((p) => p.at + p.duration));
    // Up to whatever is said next, also by a line nobody has spoken yet.
    const next = Math.min(...voices.flatMap(({ track, clip }) => (!own.has(clip.id) && (clip.start >= until || (clip.start > from && track.id === had[0]?.track)) ? [clip.start] : [])), ...placed.flatMap((p) => (p.from > from ? [p.from] : [])));
    const to = Math.max(from + 1, Math.min(fullTo, next));
    const length = Math.max(...fresh.pieces.map((p) => p.at + p.duration), fresh.frames - (fullTo - to));
    const captions = clipsOf(doc).flatMap(({ track, clip }) => (clip.sceneId === a.part && isCaption(clip) && ofNarrator(clip) && clip.start < Math.max(shownTo, from + 1) && endOf(clip) > shownFrom ? [{ track: track.id, clip }] : []));
    // Captions as they were laid are made again, also when somebody moved or cut them. What a person wrote goes along, and is only told when its words are not said any more.
    const old = captions.filter(({ clip }) => shows(clip, was.beat.text));
    const laid = laidCaptions(captions.map(({ clip }) => clip), was.beat.text);
    const gives = (c: (typeof captions)[number]) => (rewords ? laid.has(c.clip.id) || !theirs.has(c.clip.id) || (a.changes && !shows(c.clip, a.text)) : captions.length === 1 && !theirs.has(c.clip.id) && c.clip.start === from && c.clip.duration === was.frames);
    const anew = (rewords ? old : captions).filter(gives).sort((x, y) => x.clip.start - y.clip.start);
    const others = doc.script!.sections.flatMap((s) => s.lines).filter((l) => l.id !== a.line).map((l) => l.text);
    if (rewords) for (const { clip } of captions) if (theirs.has(clip.id) && !shows(clip, a.text) && !others.some((text) => shows(clip, text)) && !anew.some((c) => c.clip.id === clip.id)) notes.push(`"${clip.id}", captions of the person's, show words the line "${a.text.slice(0, 80)}" does not say: tell them`);
    // Captions somebody moved away from their line, or it from them.
    const over = new Set(captions.map(({ clip }) => clip.id));
    const away = rewords ? clipsOf(doc).flatMap(({ clip }) => (clip.sceneId === a.part && isCaption(clip) && ofNarrator(clip) && !over.has(clip.id) ? [clip] : [])) : [];
    const stray = laidCaptions(away, was.beat.text);
    for (const clip of away) if (stray.has(clip.id)) notes.push(`"${clip.id}", captions away from the line "${a.text.slice(0, 80)}", show what it said before: change them or take them out`);
    if (fresh.pieces.length < had.length) for (const { clip } of had.slice(fresh.pieces.length)) if (theirs.has(clip.id)) notes.push(`"${clip.id}", a piece of "${was.beat.text.slice(0, 80)}" the person changed, went with the words it said: tell them`);
    for (const id of [...own, ...anew.map((c) => c.clip.id)]) {
      replaced.add(id);
      change({ op: "removeClip", clipId: id, ripple: false });
    }
    const ids = mediaId === null ? [] : fresh.pieces.map((_, j) => had[j]?.clip.id ?? null);
    const line: LaidLine = { beat: a.beat, mediaId, clips: [], pieces: fresh.pieces, at: 0, frames: length };
    lines[a.line] = line;
    stretches.push({
      from,
      to,
      length,
      inner: rewords ? [] : sameWords(had.length > 0 ? had.flatMap(({ clip }) => playedWords(clip, words, fps)) : playedFrom(estimatedLine(was.beat), from, fps).words, fresh.words, from),
      lay: (start) => {
        line.at = start - draft.slots.get(a.part)!.start;
        if (mediaId !== null) {
          fresh.pieces.forEach((p, j) => {
            const like = had[j]?.clip ?? had[0]?.clip;
            const id = ids[j] ?? draft.freeId(`${a.line}-v${j + 1}`);
            line.clips.push(id);
            inserts.push({ track: had[0]?.track ?? STUDIO_TRACKS.narration, clip: { id, kind: "audio", sceneId: a.part, start: start + p.at, duration: p.duration, source: { mediaId, inUs: p.inUs, outUs: p.outUs }, ...(like ? soundOf(like, p.duration) : { gainDb: [{ frame: 0, value: a.beat.voiceDb }] }), ...level } });
          });
        }
        if (anew.length === 0) return;
        const { track, clip } = anew[0];
        // Not over others, which somebody may have put there.
        const beside = clipsOf(draft.doc).flatMap((o) => (o.track.id === track && endOf(o.clip) > start ? [{ from: o.clip.start - start, to: endOf(o.clip) - start }] : []));
        const first = Math.max(0, ...beside.flatMap((o) => (o.from <= 0 ? [o.to] : [])));
        const last = Math.min(length, ...beside.flatMap((o) => (o.from > 0 ? [o.from] : [])));
        const shown = fresh.words.filter((w) => w.frame >= first && w.frame < last);
        const made = last <= first ? null : (captionsOf(shown, first, last, "narrator", "", fps) as { cues: JsonValue } | null);
        if (!made) return void notes.push(`"${a.text.slice(0, 80)}" cannot be captioned whole, so it has no captions`);
        if (shown.length < fresh.words.length) notes.push(`the captions "${clip.id}" have no room for all of their words any more`);
        inserts.push({ track, clip: { ...bare(clip), start: start + first, duration: last - first, capability: { ...clip.capability, params: { ...(clip.capability.params as object), cues: made.cues } as JsonValue } } as NewClip });
      },
    });
  }
  if (stretches.length === 0) return { notes, unsaid };

  const time = new TimeMap();
  let before = 0;
  for (const s of stretches.sort((a, b) => a.from - b.from)) {
    // One after the other, whatever lay over what.
    s.from = Math.max(s.from, before);
    before = s.to = Math.max(s.to, s.from + 1);
    time.stretch(s.from, s.to, s.length, s.inner);
  }
  time.keepApart([...stretches.map((s) => s.from), ...clipsOf(draft.from).flatMap(({ clip }) => [clip.start, endOf(clip)])]);
  const starts = stretches.map((s) => time.at(s.from));
  goAlong(draft, time, { except: replaced, lastsUs: lasts, notes });
  stretches.forEach((s, i) => s.lay(starts[i]));
  draft.follow(...tracksFor(draft.doc, new Set(inserts.map((i) => i.track))));
  for (const { track, clip } of inserts) draft.follow({ op: "insertClip", trackId: track, clip });
  besideTheVoice(draft, loudness, theirs);
  return { notes, unsaid };
}

/** Film and sounds of a part stay as loud beside the narrator as they were; where a person set a level, it stays as it is. */
function besideTheVoice(draft: Draft, loudness: ReadonlyMap<string, ReadonlyArray<readonly [number, number]>>, theirs: ReadonlyMap<string, string>): void {
  for (const [part, pairs] of loudness) {
    const by = Math.round((pairs.reduce((sum, [was, now]) => sum + now - was, 0) / pairs.length) * 10) / 10;
    if (Math.abs(by) < 0.5) continue;
    for (const { track, clip } of clipsOf(draft.doc).filter(({ clip }) => clip.sceneId === part && !theirs.has(clip.id))) {
      const levels = clip.kind === "video" ? clip.audio?.gainDb : clip.kind === "audio" && !(track.kind === "audio" && track.role === "voice") ? clip.gainDb : undefined;
      if (!levels?.some((k) => k.value > -60)) continue;
      draft.follow({ op: "setClipKeyframes", clipId: clip.id, property: "gainDb", keyframes: levels.map((k) => (k.value > -60 ? { ...k, value: Math.round(Math.min(24, Math.max(-59, k.value + by)) * 10) / 10 } : { ...k })) });
    }
  }
}

/** A line said at a moment of the video in a part, which makes room for itself when asked to. */
export async function sayNew(desk: Desk, draft: Draft, { part, at, room, beat, spoken }: { part: string; at: number; room: boolean; beat: LaidLine["beat"]; spoken: Spoken }): Promise<string> {
  const { doc } = draft;
  const fps: FrameRate = doc.format.fps;
  const scene = doc.storyboard?.scenes.find((s) => s.id === part);
  if (!scene) throw new ToolRefusal(`Nothing was changed. There is no part "${part}" to say a line in.`);
  if (doc.workflow === "footage") throw new ToolRefusal("Nothing was changed. This timeline was begun as an edit of footage alone and cannot have a narrator.");
  const lines = draft.lines.get(part) ?? { ...(await laidLines(desk, draft.from, part, draft.known.get(part))) };
  draft.lines.set(part, lines);
  const { pieces, words, frames } = playedFrom(spoken, 0, fps);
  if (room) shift(draft, at, frames);
  const slot = draft.slots.get(part)!;
  slot.end = Math.max(slot.end, at + frames);

  const id = draft.freeId(`${part}-l`);
  const before = scene.scriptLineIds.filter((l) => lines[l] && heardIn(doc, l, lines, part).some(({ clip }) => clip.start < at)).at(-1);
  const place = before === undefined ? (at > slot.start && !scene.scriptLineIds.some((l) => lines[l]) ? scene.scriptLineIds.length : 0) : scene.scriptLineIds.indexOf(before) + 1;
  const section = doc.script?.sections.find((s) => s.lines.some((l) => scene.scriptLineIds.includes(l.id)));
  const line = { id, speaker: "narrator" as const, text: beat.text, claimIds: [] };
  if (!doc.script) draft.do({ op: "initScript", origin: "written" });
  if (section) draft.do({ op: "insertScriptLine", sectionId: section.id, afterLineId: scene.scriptLineIds.slice(0, place).findLast((l) => section.lines.some((x) => x.id === l)) ?? null, line });
  else if (doc.script!.sections.some((s) => s.id === sectionOf(part))) draft.do({ op: "insertScriptLine", sectionId: sectionOf(part), afterLineId: null, line });
  else draft.do({ op: "addScriptSection", section: { id: sectionOf(part), role: "point", lines: [line] }, afterSectionId: doc.script!.sections.at(-1)?.id ?? null });
  draft.do({ op: "editScene", sceneId: part, patch: { scriptLineIds: scene.scriptLineIds.toSpliced(place, 0, id) } });

  const { mediaId } = spoken;
  draft.do(...tracksFor(doc, new Set([STUDIO_TRACKS.narration, ...(beat.captions ? [STUDIO_TRACKS.captions] : [])])));
  const ids: string[] = [];
  if (mediaId !== null) {
    listMedia(draft, mediaId, "narration", narrationLabel(beat.text));
    for (const [j, p] of pieces.entries()) {
      ids.push(draft.freeId(`${id}-v${j + 1}`));
      draft.do({ op: "insertClip", trackId: STUDIO_TRACKS.narration, clip: { id: ids[j], kind: "audio", sceneId: part, start: at + p.at, duration: p.duration, source: { mediaId, inUs: p.inUs, outUs: p.outUs }, gainDb: [{ frame: 0, value: beat.voiceDb }] } });
    }
  }
  if (beat.captions) {
    const brand = await desk.deps.brand(doc.brandId);
    const params = captionsOf(words, 0, frames, "narrator", brand && JSON.stringify(brand.colors) !== JSON.stringify(DEFAULT_BRAND.colors) ? brandStyle(brand).palette.accent : DEFAULT_ACCENT, fps);
    if (params) draft.do({ op: "insertClip", trackId: STUDIO_TRACKS.captions, clip: { id: draft.freeId(`${id}-c`), kind: "graphics", sceneId: part, start: at, duration: frames, layer: "front", capability: { ...CAPTIONS, params } } });
  }
  lines[id] = { beat, mediaId, clips: ids, pieces, at: at - slot.start, frames };
  return `"${beat.text.slice(0, 80)}" is ${id} and is said at ${(at / fps).toFixed(2)}-${((at + frames) / fps).toFixed(2)} s (frames ${at}-${at + frames})${mediaId === null ? ", silent: no voice is set up" : ""}`;
}

/** Takes a line out of a part: what is said, heard and captioned of it. The time it took stays. */
export async function unsay(desk: Desk, draft: Draft, lineId: string): Promise<void> {
  const { doc } = draft;
  const scene = doc.storyboard?.scenes.find((s) => s.scriptLineIds.includes(lineId));
  if (!scene) throw new ToolRefusal(`Nothing was changed. There is no line "${lineId}"; read_video with its part names the lines.`);
  const lines = draft.lines.get(scene.id) ?? { ...(await laidLines(desk, draft.from, scene.id, draft.known.get(scene.id))) };
  draft.lines.set(scene.id, lines);
  const text = doc.script!.sections.flatMap((s) => s.lines).find((l) => l.id === lineId)!.text;
  const had = lines[lineId] ? heardIn(doc, lineId, lines, scene.id) : [];
  const captions = clipsOf(doc).filter(({ clip }) => clip.sceneId === scene.id && isCaption(clip) && ofNarrator(clip) && had.some((h) => clip.start < endOf(h.clip) && endOf(clip) > h.clip.start));
  const silent = had.length === 0 ? captionsSaying(doc, scene.id, text) : [];
  for (const id of new Set([...had.map(({ clip }) => clip.id), ...captions.map(({ clip }) => clip.id), ...silent.map((clip) => clip.id)])) draft.do({ op: "removeClip", clipId: id, ripple: false });
  draft.do({ op: "editScene", sceneId: scene.id, patch: { scriptLineIds: scene.scriptLineIds.filter((l) => l !== lineId) } }, { op: "removeScriptLine", lineId });
  delete lines[lineId];
}
