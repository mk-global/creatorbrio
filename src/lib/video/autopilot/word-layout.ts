/**
 * Where the shots chosen for a scene's lines go (#602): each comes in on the
 * words it was chosen for and stays until the next one does, so an act is
 * seen as it is said and a face as it is named.
 *
 * What was chosen is what is seen. When a shot runs out before the next one
 * comes in, its moment goes on; then the shot that follows comes in a little
 * early, when it has the length; then the last picture is held. Only a time
 * too long to look at one picture gets film from beside the moment, and never
 * on the last words, where the chosen picture is there again. A scene whose
 * first picture was just shown goes on in that moment: what comes later is
 * never shown before its words for want of a beginning.
 *
 * Pure and deterministic, so a scene is laid out the same way every time.
 */
import { footageCandidates, MIN_SHOT_PIECE_US } from "@/lib/video/library/composition";
import { spokenWords } from "@/lib/video/production/narration";
import { framesToSourceSpanUs, MICROSECONDS_PER_SECOND } from "@/lib/video/production/time";
import type { Clip, FrameRate, Production, Scene, SourceRange } from "@/types/production";
import type { Shot, SourceLibrary } from "@/types/source-library";
import type { ChosenMoment, LineFootage } from "./footage-choice";
import { shotRanges, type LineTime, type SceneShot } from "./picture-layout";

/** Raised when film would be laid out differently for the same words: a scene of a run laid out here is then laid out again. */
export const WORD_LAYOUT_VERSION = 2;
/** The shortest a shot can be and still be seen, in seconds. Not a rhythm: a line that lists things may cut this fast. */
const LEAST_SECONDS = 0.8;
/** How much before its words a shot may come in when the one before it has run out, in seconds. */
const EARLY_SECONDS = 1;
/** A picture stopped for less than this looks like a fault, in seconds: the next shot comes in instead, or the stop is made this long. */
const LEAST_HELD_SECONDS = 0.5;
/** How long a picture is held once its shot has run out, at most, in seconds; past it, film from beside the moment is shown between the two. */
const HELD_SECONDS = 4;
/** How long the chosen picture is there again at the end of such a time, in seconds. */
const BACK_SECONDS = 2;
/** The longest piece of film from beside a moment, in seconds. */
const BESIDE_SECONDS = 4;
/** How soon after its words the picture a shot was chosen for is reached, at most, in microseconds. */
const SOON_US = 1_000_000;
/** Kept before a cut where the film stops on its last picture: a cut's own frames may be half of the next shot. */
const BEFORE_CUT_FRAMES = 3;

/** A narrated line with the frame each of its words is said at. */
export interface WordsLine extends LineTime {
  lineId: string;
  text: string;
  words: readonly number[];
}

/** A chosen moment and the frames of its scene it is there for. */
export interface Slot {
  lineId: string;
  moment: ChosenMoment;
  from: number;
  to: number;
  /** Put there by the scene's plan. */
  pinned: boolean;
  /** What stands in for a moment whose own picture is shown elsewhere already; it fills the slot. */
  instead?: SceneShot[];
}

/** A word as it is compared: without case or punctuation. */
const plain = (word: string): string => word.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const SENTENCE_END = /[.!?…]["'”’)\]]*$/u;
const CLAUSE_END = /[,;:–-]["'”’)\]]*$/u;

/** How many of the words a shot comes in on have to be the line's: an answer that copies on past them may slip. */
const FIRST_WORDS = 5;

/** The place of the first of some words of a line in it, from a word on, or null when it does not say them there. */
export function placeOfWords(text: string, words: string, after = 0): number | null {
  const said = spokenWords(text).map(plain);
  const wanted = spokenWords(words).map(plain).filter(Boolean).slice(0, FIRST_WORDS);
  if (wanted.length === 0) return null;
  const found = said.findIndex((_, i) => i >= after && wanted.every((w, k) => said[i + k] === w));
  return found === -1 ? null : found;
}

/**
 * The word of a line each of its shots comes in on. One whose words are not in the line, or come before those of the
 * shot in front of it, comes in where a sentence begins, or failing that a clause, as near as can be to an even share
 * of the time; with neither left it is not shown, rather than cut into the middle of a thought.
 */
function placed(line: WordsLine, moments: readonly ChosenMoment[]): Array<{ moment: ChosenMoment; word: number }> {
  const said = spokenWords(line.text);
  const wanted: Array<{ moment: ChosenMoment; word: number | null }> = [];
  let after = 0;
  for (const [i, moment] of moments.entries()) {
    const word = moment.from === undefined ? (i === 0 ? 0 : null) : placeOfWords(line.text, moment.from, after);
    if (word !== null) after = word + 1;
    wanted.push({ moment, word: word ?? (i === 0 ? 0 : null) });
    if (i === 0) after = Math.max(after, 1);
  }
  const at = (word: number) => line.words[word] ?? line.to;
  const out: Array<{ moment: ChosenMoment; word: number }> = [];
  wanted.forEach(({ moment, word }, i) => {
    if (word !== null) return void out.push({ moment, word });
    const last = out.at(-1)!.word;
    const next = wanted.slice(i).findIndex((w) => w.word !== null);
    const until = next === -1 ? said.length : wanted[i + next].word!;
    const share = (next === -1 ? wanted.length - i : next) + 1;
    const ideal = at(last) + ((until < said.length ? at(until) : line.to) - at(last)) / share;
    const starts = (ends: RegExp) => said.flatMap((_, n) => (n > last && n < until && ends.test(said[n - 1]) ? [n] : []));
    const [nearest] = [starts(SENTENCE_END), starts(CLAUSE_END)].map((all) => all.sort((a, b) => Math.abs(at(a) - ideal) - Math.abs(at(b) - ideal) || a - b)[0]).filter((n) => n !== undefined);
    if (nearest !== undefined) out.push({ moment, word: nearest });
  });
  return out;
}

/** Times too short to be seen begun a little sooner, where what is before them can spare it, or else given to it. */
function longEnough(slots: readonly Slot[], least: number): Slot[] {
  const out: Slot[] = [];
  for (const slot of slots) {
    const own = { ...slot };
    // Only the first can still be too short here: with nothing before it, what comes next begins the scene.
    const first = out.at(-1);
    if (first && first.to - first.from < least) {
      out.pop();
      own.from = first.from;
    }
    const last = out.at(-1);
    const short = least - (own.to - own.from);
    if (last && short > 0) {
      if (own.from - short - last.from < least) {
        last.to = own.to;
        continue;
      }
      own.from -= short;
      last.to = own.from;
    }
    out.push(own);
  }
  return out;
}

/**
 * When each moment chosen for a scene's lines is there, in order and without a gap: from its words to those of the next.
 * A line with none goes on with what is before it, and the first there is begins the scene. `shows` says whether a
 * moment can be shown at all; one that cannot leaves its time to the one before it.
 */
export function slotsOnWords(lines: readonly WordsLine[], chosen: readonly LineFootage[], frames: number, fps: FrameRate, shows: (m: ChosenMoment, pinned: boolean) => boolean = () => true): Slot[] {
  const own = new Map(chosen.map((l) => [l.lineId, l]));
  const starts = lines.flatMap((line) => {
    const { moments = [], pinned = false } = own.get(line.lineId) ?? {};
    return placed(line, moments).flatMap(({ moment, word }) => (shows(moment, pinned) ? [{ lineId: line.lineId, moment, pinned, from: word === 0 ? line.from : (line.words[word] ?? line.from) }] : []));
  });
  return longEnough(starts.map((s, i) => ({ ...s, from: i === 0 ? 0 : s.from, to: starts[i + 1]?.from ?? frames })), Math.ceil(LEAST_SECONDS * fps));
}

/** What a scene's film is laid out from. */
export interface WordFilm {
  library: SourceLibrary;
  fps: FrameRate;
  shotsOf: (mediaId: string) => readonly Shot[];
  /** What is never shown of a video, and what of it is not its story here and now. */
  never: (mediaId: string) => readonly SourceRange[];
  asides: (mediaId: string) => readonly SourceRange[];
  /** Every moment chosen in the video: none is shown under the words of another. */
  all: readonly ChosenMoment[];
}

/** The film a chosen picture can be shown with, in microseconds: its own shot, and how far its moment goes on after it. */
interface Playable {
  inUs: number;
  outUs: number;
  goesOnUs: number;
}

const holds = (r: { inUs: number; outUs: number }, us: number): boolean => r.inUs <= us && us < r.outUs;

/** The frames a stretch of film fills, also one whose own length was rounded from them. */
function framesIn(us: number, fps: FrameRate): number {
  const frames = Math.floor((us * fps) / MICROSECONDS_PER_SECOND);
  return framesToSourceSpanUs(frames + 1, fps) <= us ? frames + 1 : frames;
}

/** What can be shown of a moment, clear of `used` and of all that is never shown; null when its picture is not. */
export function playableOf(m: ChosenMoment, used: readonly SourceRange[], { library, shotsOf, never, asides, all }: WordFilm): Playable | null {
  const analysis = library.analysis(m.mediaId);
  if (!analysis || m.atUs >= analysis.durationUs) return null;
  const inFilm = (ranges: readonly SourceRange[]) => ranges.filter((r) => r.mediaId === m.mediaId);
  const taken = [...inFilm(used), ...never(m.mediaId)];
  if (taken.some((r) => holds(r, m.atUs))) return null;
  const shots = shotsOf(m.mediaId);
  const shotOf = (us: number) => shots.find((s) => s.startUs <= us && us < s.endUs);
  const shot = shotOf(m.atUs) ?? { startUs: m.atUs, endUs: m.atUs + 1 };
  // Two pictures chosen from one shot share it.
  const others = all.filter((o) => o.mediaId === m.mediaId && o.atUs !== m.atUs);
  const shared = others.filter((o) => shot.startUs <= o.atUs && o.atUs < shot.endUs).map((o) => Math.round((o.atUs + m.atUs) / 2));
  const inUs = Math.max(shot.startUs, ...taken.filter((r) => r.outUs <= m.atUs).map((r) => r.outUs), ...shared.filter((us) => us <= m.atUs));
  const outUs = Math.min(shot.endUs, analysis.durationUs, ...taken.filter((r) => r.inUs > m.atUs).map((r) => r.inUs), ...shared.filter((us) => us > m.atUs));
  if (outUs < Math.min(shot.endUs, analysis.durationUs)) return { inUs, outUs, goesOnUs: outUs };
  const ahead = [...taken, ...asides(m.mediaId).filter((r) => !holds(r, m.atUs)), ...others.flatMap((o) => shotOf(o.atUs) ?? []).map((s) => ({ inUs: s.startUs, outUs: s.endUs }))];
  return { inUs, outUs, goesOnUs: Math.max(outUs, Math.min(analysis.durationUs, m.outUs, ...ahead.filter((r) => r.outUs > outUs).map((r) => r.inUs))) };
}

/** The film from a picture's shot for `needUs`, or as much of it and of what follows in its moment as there is, without a flash of another shot at its end. */
function filmFor(m: ChosenMoment, p: Playable, needUs: number, shots: readonly Shot[]): { inUs: number; outUs: number } {
  if (p.outUs - p.inUs >= needUs) {
    // The picture itself is reached while its words are still being said.
    const inUs = Math.max(p.inUs, Math.min(p.outUs - needUs, m.atUs - Math.min(SOON_US, Math.round(needUs / 2))));
    return { inUs, outUs: inUs + needUs };
  }
  const outUs = Math.min(p.goesOnUs, p.inUs + needUs);
  const cut = Math.max(p.outUs, ...shots.filter((s) => s.startUs > p.inUs && s.startUs < outUs).map((s) => s.startUs));
  return { inUs: p.inUs, outUs: outUs - cut < MIN_SHOT_PIECE_US ? Math.min(outUs, cut) : outUs };
}

/** Film from beside a moment: in it where there is some, else nearest it in its scene. */
function beside(m: ChosenMoment, frames: number, used: readonly SourceRange[], { library, fps, never, asides, all, shotsOf }: WordFilm): SourceRange | null {
  const around = all.flatMap((o) => shotsOf(o.mediaId).filter((s) => s.startUs <= o.atUs && o.atUs < s.endUs).map((s) => ({ mediaId: o.mediaId, inUs: s.startUs, outUs: s.endUs })));
  try {
    const near = footageCandidates(library, { mediaId: m.mediaId, inUs: m.atUs, outUs: m.atUs + 1 }, { durationUs: framesToSourceSpanUs(frames, fps), exclude: [...used, ...never(m.mediaId), ...asides(m.mediaId).filter((r) => !holds(r, m.atUs)), ...around], limit: 10 })
      .filter((c) => c.relation !== "adjacent-scene")
      .map((c) => c.range);
    return near.find((r) => r.inUs >= m.inUs && r.outUs <= m.outUs) ?? near[0] ?? null;
  } catch {
    // A moment the library no longer holds gives no film.
    return null;
  }
}

/** The shots of a run of slots, which fill it exactly, given all the film shown already (`used`) and what of it is in this scene (`here`). */
export function layOnWords(slots: readonly Slot[], used: readonly SourceRange[], here: readonly SourceRange[], film: WordFilm): SceneShot[] {
  const { fps, shotsOf } = film;
  const [least, longest, early, still, back] = [LEAST_SECONDS, HELD_SECONDS, EARLY_SECONDS, LEAST_HELD_SECONDS, BACK_SECONDS].map((s) => Math.ceil(s * fps));
  const framesOf = (us: number) => framesIn(us, fps);
  const times = slots.map((s) => ({ ...s }));
  const shots: SceneShot[] = [];
  // One placed on purpose is shown although another scene shows it too, once in its own.
  const shownFor = (s: Slot) => [...(s.pinned ? here : used), ...shotRanges(shots)];
  for (const [i, slot] of times.entries()) {
    const { moment: m } = slot;
    const time = slot.to - slot.from;
    if (slot.instead?.reduce((sum, shot) => sum + shot.frames, 0) === time) {
      shots.push(...slot.instead);
      continue;
    }
    const hold = (frames: number, frameUs = m.atUs): SceneShot => ({ kind: "hold", frames, mediaId: m.mediaId, frameUs });
    const can = m.hold ? null : playableOf(m, shownFor(slot), film);
    const taken = can && filmFor(m, can, framesToSourceSpanUs(time, fps), shotsOf(m.mediaId));
    let plays = taken ? Math.min(time, framesOf(taken.outUs - taken.inUs)) : 0;
    let left = time - plays;
    const next = times[i + 1];
    if (left > 0 && next && !m.hold) {
      const ahead = next.moment.hold ? null : playableOf(next.moment, [...shownFor(next), ...(taken ? [{ mediaId: m.mediaId, ...taken }] : [])], film);
      const spare = next.moment.hold ? Infinity : ahead ? framesOf(ahead.outUs - ahead.inUs) - (next.to - next.from) : 0;
      // One too short to be seen moving is held instead, and keeps the time that takes.
      const most = plays < least ? Math.max(0, time - least) : left;
      const sooner = Math.min(most, left < still ? left : Math.max(0, Math.min(left, spare, early)));
      next.from -= sooner;
      left -= sooner;
    }
    if (m.hold) shots.push(hold(time));
    else if (!taken || plays < Math.min(least, plays + left)) {
      // Too short to be seen moving, so its picture stands still.
      const whole = plays + left;
      const first = Math.floor(longest / 2);
      // Between two of the same picture, film is there long enough to be seen or not at all.
      const more = whole - first - back >= least ? untilBack(m, whole - first, shownFor(slot), film, hold) : [];
      shots.push(...(more.length > 1 ? [hold(first), ...more] : [hold(whole)]));
    } else if (left === 0) shots.push({ kind: "film", frames: plays, source: { mediaId: m.mediaId, inUs: taken.inUs, outUs: taken.inUs + framesToSourceSpanUs(plays, fps) } });
    else {
      const cut = Math.max(0, Math.min(Math.max(BEFORE_CUT_FRAMES, still - left), plays - least));
      [plays, left] = [plays - cut, left + cut];
      const source = { mediaId: m.mediaId, inUs: taken.inUs, outUs: taken.inUs + framesToSourceSpanUs(plays, fps) };
      const more = left > longest ? untilBack(m, left, [...shownFor(slot), source], film, hold) : [];
      // The very picture the film stops on, so nothing jumps.
      shots.push({ kind: "film", frames: plays, source }, ...(more.length > 1 ? more : [hold(left, Math.max(source.inUs, source.outUs - framesToSourceSpanUs(1, fps)))]));
    }
  }
  return shots;
}

/** A time too long for one stopped picture: film from beside the moment, then the chosen picture again for its last words. That picture alone when there is no such film. */
function untilBack(m: ChosenMoment, frames: number, used: readonly SourceRange[], film: WordFilm, hold: (frames: number) => SceneShot): SceneShot[] {
  const time = frames - Math.ceil(BACK_SECONDS * film.fps);
  const pieces = Math.max(1, Math.ceil(time / (BESIDE_SECONDS * film.fps)));
  const shots: Array<Extract<SceneShot, { kind: "film" }>> = [];
  for (let i = 0; i < pieces; i++) {
    const length = Math.floor((time * (i + 1)) / pieces) - Math.floor((time * i) / pieces);
    const source = beside(m, length, [...used, ...shots.map((s) => s.source)], film);
    if (!source) break;
    shots.push({ kind: "film", frames: length, source });
  }
  return [...shots, hold(frames - shots.reduce((sum, s) => sum + s.frames, 0))];
}

/**
 * What a scene begins with when the picture chosen for its first words was shown just before, as by a quotation of the
 * same moment: that moment from where it stopped, held where it runs out, or else film from beside it. Null for neither.
 */
function insteadOf(m: ChosenMoment, frames: number, used: readonly SourceRange[], film: WordFilm): SceneShot[] | null {
  const { library, fps, shotsOf, never, all } = film;
  if (!library.analysis(m.mediaId)) return null;
  const frameUs = framesToSourceSpanUs(1, fps);
  const taken = [...used, ...never(m.mediaId)].filter((r) => r.mediaId === m.mediaId && r.inUs < m.outUs && m.inUs < r.outUs);
  const inUs = Math.max(m.inUs, ...taken.map((r) => r.outUs));
  const others = all.filter((o) => o.mediaId === m.mediaId && o.atUs >= inUs && o.atUs !== m.atUs).flatMap((o) => shotsOf(m.mediaId).filter((s) => s.startUs <= o.atUs && o.atUs < s.endUs));
  const outUs = Math.min(m.outUs, ...others.map((s) => s.startUs));
  const left = framesIn(outUs - inUs, fps);
  const still = Math.ceil(LEAST_HELD_SECONDS * fps);
  const plays = left >= frames ? frames : Math.min(left - BEFORE_CUT_FRAMES, frames - still);
  if (plays >= Math.ceil(LEAST_SECONDS * fps) && frames - plays <= HELD_SECONDS * fps) {
    const source = { mediaId: m.mediaId, inUs, outUs: inUs + framesToSourceSpanUs(plays, fps) };
    return [{ kind: "film", frames: plays, source }, ...(plays < frames ? [{ kind: "hold" as const, frames: frames - plays, mediaId: m.mediaId, frameUs: source.outUs - frameUs }] : [])];
  }
  const near = beside(m, frames, used, film);
  return near && [{ kind: "film", frames, source: near }];
}

/** The slots of a scene, begun with what stands `insteadOf` its first moment where the next would otherwise come in long before its words. */
function begun(slots: readonly Slot[], lines: readonly WordsLine[], chosen: readonly LineFootage[], total: number, until: number, used: readonly SourceRange[], film: WordFilm): Slot[] {
  const wanted = slotsOnWords(lines, chosen, total, film.fps);
  const [first] = slots;
  const own = wanted.find((w) => w.moment === first?.moment);
  if (!first || !own || own === wanted[0] || own.from <= EARLY_SECONDS * film.fps || own.from > until) return [...slots];
  const instead = insteadOf(wanted[0].moment, own.from, used, film);
  return instead ? [{ ...wanted[0], from: 0, to: own.from, instead }, { ...first, from: own.from }, ...slots.slice(1)] : [...slots];
}

/**
 * What a scene shows from `at` on for `frames`, one shot at a time, as `PictureLayout.film` and `fillTime` ask for it:
 * the layout of that whole time is made when its first shot is asked for. Null when none of what was chosen can be shown.
 */
export function filmOnWords(lines: readonly WordsLine[], chosen: readonly LineFootage[], total: number, film: WordFilm): (frames: number, used: readonly SourceRange[], at: number, here: readonly SourceRange[]) => Exclude<SceneShot, { kind: "card" }> | null {
  let laid: SceneShot[] = [];
  let next = -1;
  let until = -1;
  return (frames, used, at, here) => {
    if (laid.length === 0 || at !== next || at + frames !== until) {
      const slots = slotsOnWords(lines, chosen, total, film.fps, (m, pinned) => playableOf(m, pinned ? here : used, film) !== null);
      const inside = longEnough((at === 0 ? begun(slots, lines, chosen, total, frames, used, film) : slots).flatMap((s) => (s.to > at && s.from < at + frames ? [{ ...s, from: Math.max(s.from, at), to: Math.min(s.to, at + frames) }] : [])), Math.ceil(LEAST_SECONDS * film.fps));
      laid = layOnWords(inside, used, here, film);
      until = at + frames;
    }
    const shot = laid.shift();
    if (!shot || shot.kind === "card") return null;
    next = at + shot.frames;
    return shot;
  };
}

/** How long a picture placed on a line is really seen. */
export interface PictureShown {
  lineId: string;
  /** In seconds, moving and held together, and how much of that it is held. */
  seconds: number;
  heldSeconds: number;
}

/**
 * How long the film a scene's plan puts on its lines is on screen in the finished cut (#602), for whoever reviews it: a
 * moment asked for and seen for half a second was not shown. Zero for one that is not there.
 */
export function pinnedShown(doc: Production, scene: Pick<Scene, "id" | "cut">): PictureShown[] {
  const { fps } = doc.format;
  const clips = doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === scene.id));
  return (scene.cut?.footage ?? []).map(({ lineId, source }) => {
    const inIt = (mediaId: string, inUs: number, outUs: number) => (mediaId === source.mediaId ? Math.max(0, Math.min(outUs, source.outUs) - Math.max(inUs, source.inUs)) / MICROSECONDS_PER_SECOND : 0);
    const moving = clips.reduce((sum, c) => sum + (c.kind === "video" ? inIt(c.source.mediaId, c.source.inUs, c.source.outUs) : 0), 0);
    const held = clips.reduce((sum, c) => sum + (c.kind === "still" && c.frameUs !== undefined && inIt(c.mediaId, c.frameUs, c.frameUs + 1) > 0 ? c.duration / fps : 0), 0);
    const round = (seconds: number) => Math.round(seconds * 10) / 10;
    return { lineId, seconds: round(moving + held), heldSeconds: round(held) };
  });
}
