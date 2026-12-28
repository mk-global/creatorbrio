/**
 * The film a source script shows, settled once before the script is committed
 * (#513, #581). A held picture shows the clearest of a few moments around its
 * words. Nothing plays or holds a stretch without a picture: a held frame in
 * one gives way to another, or to moving film; a moment of film keeps its
 * longest part clear of it, or is left out; and the film kept after a
 * quotation ends where it begins. Quoted words are never cut, so film without
 * a picture under them, or before them, is left for the finished video's
 * check to report.
 */
import { without } from "@/lib/video/media/blank-picture";
import type { SourceRange } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import { momentsOf } from "./held-frames";
import { afterWordsMs, DEFAULT_ROOM, quotedFilm } from "./scene-cut";
import { dialogueSceneMs } from "./scene-length";
import { isPictureRange } from "./seen";
import { SPACE_LIMITS, type LinePicture, type ScriptLineProposal, type ScriptProposal, type ScriptSectionProposal } from "./script";

export interface FilmSettling {
  /** The stretches without a picture some film shows any of; null when it could not be measured. */
  blankIn: (film: SourceRange) => Promise<SourceRange[] | null>;
  /** The clearest of some moments of a video. */
  clearest: (momentsUs: readonly number[], mediaId: string) => Promise<number>;
  /** Runs `work` on every item, a few at once. */
  each: <T>(items: readonly T[], work: (item: T) => Promise<void>) => Promise<unknown>;
  fps: number;
  /** How long the last picture of the video stays after its last word, in milliseconds. */
  holdMs: number;
}

export interface SettledFilm {
  proposal: ScriptProposal;
  /** How many pictures the script held, how much of its film ran into a stretch without a picture, and how much could not be measured. */
  held: number;
  moved: number;
  unmeasured: number;
}

type Hold = Extract<LinePicture, { kind: "hold" }>;

export async function settleFilm(proposal: ScriptProposal, library: SourceLibrary, { blankIn, clearest, each, fps, holdMs }: FilmSettling): Promise<SettledFilm> {
  const sections = proposal.chapters.flatMap((c) => c.sections);
  const holds = sections.flatMap((s) => s.lines).flatMap((l) => (l.picture?.kind === "hold" ? [l.picture] : []));
  let moved = 0;
  let unmeasured = 0;
  const measured = async (film: SourceRange): Promise<SourceRange[]> => {
    const blank = await blankIn(film);
    if (blank === null) unmeasured++;
    return blank ?? [];
  };

  /** The frame each held picture shows; null for one with no picture anywhere near its words. */
  const frames = new Map<LinePicture, number | null>();
  const settleHold = async (picture: Hold) => {
    const { source, frameUs } = picture;
    const analysis = library.analysis(source.mediaId);
    // A moment's picture was chosen by looking at it (#537): sharpness does not move it.
    const chosen = !analysis || isPictureRange(source);
    const moments = chosen ? [frameUs] : momentsOf(analysis, source);
    const blank = await measured({ mediaId: source.mediaId, inUs: Math.min(...moments), outUs: Math.max(...moments) + 1 });
    const clear = moments.filter((at) => !blank.some((r) => r.inUs <= at && at < r.outUs));
    if (clear.length === 0) frames.set(picture, null);
    else frames.set(picture, chosen ? frameUs : await clearest(clear, source.mediaId));
    if (!clear.includes(moments[0])) moved++;
  };

  /** What each moment and dialogue section becomes, where that is not what it was; null for a moment that is left out. */
  const settled = new Map<ScriptSectionProposal, ScriptSectionProposal | null>();
  const settleMoment = async (section: ScriptSectionProposal) => {
    const { source } = section.moment!;
    const blank = await measured(source);
    if (blank.length === 0) return;
    const [longest] = without(source, blank).sort((a, b) => b.outUs - b.inUs - (a.outUs - a.inUs));
    settled.set(section, longest && longest.outUs - longest.inUs >= SPACE_LIMITS.momentMs.min * 1000 ? { ...section, moment: { ...section.moment!, source: longest } } : null);
    moved++;
  };
  const settleDialogue = async (section: ScriptSectionProposal) => {
    const film = playedBy(section, library);
    if (!film) return;
    const wordsEnd = film.outUs - film.afterMs * 1000;
    // Only what follows the last word can go.
    const [first] = (await measured({ mediaId: film.mediaId, inUs: film.inUs, outUs: film.outUs })).filter((r) => r.outUs > wordsEnd).sort((a, b) => a.inUs - b.inUs);
    if (!first) return;
    settled.set(section, { ...section, roomMs: Math.min(section.roomMs ?? DEFAULT_ROOM.afterMs, Math.max(0, Math.floor((first.inUs - wordsEnd) / 1000))) });
    moved++;
  };

  const work = [...holds.map((h) => () => settleHold(h)), ...sections.flatMap((s) => (s.moment ? [() => settleMoment(s)] : s.kind === "dialogue" ? [() => settleDialogue(s)] : []))];
  await each(work, (settle) => settle());

  const line = (l: ScriptLineProposal): ScriptLineProposal => {
    const frameUs = l.picture && frames.get(l.picture);
    if (l.picture?.kind !== "hold" || frameUs === undefined) return l;
    if (frameUs !== null) return { ...l, picture: { ...l.picture, frameUs } };
    const moving = { ...l };
    delete moving.picture;
    return moving;
  };
  const cut = proposal.chapters.map((c) => ({ ...c, sections: c.sections.flatMap((s) => settled.get(s) ?? (settled.has(s) ? [] : [{ ...s, lines: s.lines.map(line) }])) }));
  // A dialogue section whose room changed plays for another length; so does one that ends the video now that a moment after it is gone, by the hold.
  const recut = new Set([...settled.values()]);
  const last = cut.at(-1)!.sections.at(-1)!;
  if (settled.get(sections.at(-1)!) === null) recut.add(last);
  const counted = (section: ScriptSectionProposal): ScriptSectionProposal => {
    const film = section.kind === "dialogue" && recut.has(section) ? playedBy(section, library) : null;
    return film ? { ...section, playsMs: dialogueSceneMs([{ range: film }], fps) + (section === last ? Math.max(0, holdMs - film.afterMs) : 0) } : section;
  };
  return { proposal: { ...proposal, chapters: cut.map((c) => ({ ...c, sections: c.sections.map(counted) })) }, held: holds.length, moved, unmeasured };
}

/** The film a dialogue section plays, and how much of it follows its last word, in milliseconds; null where the library cannot place it now. */
function playedBy({ lines, roomMs }: ScriptSectionProposal, library: SourceLibrary): (SourceRange & { afterMs: number }) | null {
  try {
    const ranges = lines.map((l) => l.quote!.range);
    const film = quotedFilm(library, { ...ranges[0], outUs: ranges[ranges.length - 1].outUs }, { ...DEFAULT_ROOM, ...(roomMs !== undefined ? { afterMs: roomMs } : {}) });
    const analysis = library.analysis(film.mediaId);
    return analysis && { ...film, afterMs: afterWordsMs(analysis, film) ?? 0 };
  } catch {
    return null;
  }
}
