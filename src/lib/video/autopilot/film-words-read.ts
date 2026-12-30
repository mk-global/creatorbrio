/**
 * Reads the films' own subtitles for one production (#600), where the moments
 * its treatment chose are, before anything is researched there: what is
 * quoted, cited, captioned and cut afterwards then says what was said. What
 * they change is kept once for the run, so a restart, or a drive that is away
 * later, reads the same words, and the library itself never changes.
 */
import { wordsFromCues, withFilmWords, isFilmWords, unreadCue, TIMED_WITHIN_US, type FilmWords } from "@/lib/video/library/film-words";
import type { FilmCue, FilmHearing } from "@/lib/video/media/film-hearing";
import type { SourceRange } from "@/types/production";
import type { MediaAnalysis, SourceLibrary } from "@/types/source-library";
import { fingerprint } from "./fingerprint";
import type { Ledger } from "./ledger";

/** Around a moment in no scene, in microseconds: as much as research reads around one, and more. */
const AROUND_US = 45_000_000;
/** No scenes are joined into a longer stretch than this, in microseconds: one is read in one go, in the time a drive is given. */
const LONGEST_JOINED_US = 5 * 60_000_000;
/** How many stretches are read at once. */
const AT_ONCE = 3;

/** What the subtitles are kept under: one reading for the life of a run. */
export const filmWordsFingerprint = (productionId: string) => fingerprint({ kind: "find-footage", unit: productionId, inputs: { part: "subtitles", version: "film-words@1" } });

/** What was read for a production, or null when nothing was read yet. */
export async function keptFilmWords(ledger: Pick<Ledger, "readStep">, productionId: string): Promise<FilmWords[] | null> {
  const kept = await ledger.readStep(filmWordsFingerprint(productionId).fingerprint);
  return kept?.status === "succeeded" && isFilmWords(kept.proposal) ? kept.proposal : null;
}

/** The library as a run reads it: with what the subtitles changed for this production in place. */
export async function libraryOf(run: { source?: { craft?: true } }, library: SourceLibrary, ledger: Pick<Ledger, "readStep">, productionId: string): Promise<SourceLibrary> {
  if (!run.source?.craft) return library;
  return withFilmWords(library, (await keptFilmWords(ledger, productionId)) ?? []);
}

/** The stretches research can read for some places in films: each the whole scenes it is in, joined where they meet as long as that is short enough to read in one go. */
export function stretchesToRead(analysisOf: (mediaId: string) => MediaAnalysis | null, places: ReadonlyArray<{ mediaId: string; startUs: number; endUs: number }>): SourceRange[] {
  const wanted = places.flatMap(({ mediaId, startUs, endUs }): SourceRange[] => {
    const analysis = analysisOf(mediaId);
    if (!analysis) return [];
    const scenes = analysis.scenes.filter((s) => s.startUs < endUs && startUs < s.endUs);
    const [from, to] = scenes.length > 0 ? [Math.min(...scenes.map((s) => s.startUs)), Math.max(...scenes.map((s) => s.endUs))] : [startUs - AROUND_US, endUs + AROUND_US];
    return [{ mediaId, inUs: Math.max(0, Math.min(from, startUs)), outUs: Math.min(analysis.durationUs, Math.max(to, endUs)) }];
  });
  const out: SourceRange[] = [];
  for (const r of wanted.sort((a, b) => a.mediaId.localeCompare(b.mediaId) || a.inUs - b.inUs)) {
    const last = out.at(-1);
    const meets = last?.mediaId === r.mediaId && r.inUs <= last.outUs;
    if (meets && r.outUs <= last.outUs) continue;
    if (meets && r.outUs - last.inUs <= LONGEST_JOINED_US) last.outUs = r.outUs;
    else out.push({ ...r, inUs: meets ? last.outUs : r.inUs });
  }
  return out;
}

/** The parts of a stretch whose subtitles were read: what is said around a line that could not be is left as it was heard, and all the rest is not. */
function readableIn(range: SourceRange, cues: readonly FilmCue[] | null): SourceRange[] {
  if (cues === null) return [];
  const out: SourceRange[] = [];
  let inUs = range.inUs;
  for (const c of cues.filter(unreadCue).sort((a, b) => a.startUs - b.startUs)) {
    if (c.startUs - TIMED_WITHIN_US > inUs) out.push({ ...range, inUs, outUs: Math.min(range.outUs, c.startUs - TIMED_WITHIN_US) });
    inUs = Math.max(inUs, c.endUs + TIMED_WITHIN_US);
  }
  return inUs < range.outUs ? [...out, { ...range, inUs }] : out;
}

/** Reads the subtitles of some stretches: what they change, and how many of the films have any that could not be read here, or that hold too little of what is said to go by. */
export async function readFilmWords(hearing: FilmHearing, library: SourceLibrary, stretches: readonly SourceRange[], signal?: AbortSignal): Promise<{ changed: FilmWords[]; films: number; unread: number }> {
  const read: Array<{ range: SourceRange; cues: FilmCue[] | null }> = [];
  let at = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, stretches.length) }, async () => {
      while (at < stretches.length) {
        const range = stretches[at++];
        read.push({ range, cues: await hearing.cues(range, signal) });
      }
    })
  );
  const films = [...new Set(stretches.map((s) => s.mediaId))];
  let unread = 0;
  const changed = films.flatMap((mediaId) => {
    const its = read.filter((r) => r.range.mediaId === mediaId);
    const analysis = library.analysis(mediaId);
    // A line across the cut between two stretches is in both; two lines shown from the same moment on are two.
    const cues = [...new Map(its.flatMap((r) => r.cues ?? []).filter((c) => !unreadCue(c)).sort((a, b) => a.endUs - b.endUs).map((c) => [`${c.startUs} ${c.text}`, c])).values()];
    const ranges = its.flatMap((r) => readableIn(r.range, r.cues)).sort((a, b) => a.inUs - b.inUs);
    const words = analysis && ranges.length > 0 ? wordsFromCues(analysis, cues, ranges) : null;
    if (words?.complete === false || its.some((r) => r.cues === null || r.cues.some(unreadCue))) unread++;
    return words && words.words.length > 0 ? [{ mediaId, words: words.words }] : [];
  });
  return { changed, films: films.length, unread };
}
