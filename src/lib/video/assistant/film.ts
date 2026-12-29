/**
 * What the assistant finds in a video's own source (#556): a moment of film
 * for some words, a stretch of it that can play by itself, and the exact
 * place some words are said. Only the library the video is made from is
 * looked through, and only stored moments and transcribed words are returned.
 */
import type { SourceLibrary } from "@/types/source-library";
import type { SourceRange } from "@/types/production";
import type { MediaUnderstanding, Moment } from "@/types/understanding";
import { wholeWords } from "../autopilot/source-research";
import { DIALOGUE_LIMITS } from "../autopilot/script";
import { quotedFilm, stretchHolding, wordlessAround } from "../autopilot/scene-cut";
import { captionFits, changesMeaning } from "../autopilot/caption-words";
import type { FilmHearing } from "../media/film-hearing";
import { comparableWords } from "../narration/alignment";
import { roomLeft, sentencesIn } from "./delivered";
import { MAX_SEARCH_LIMIT } from "../library/source-library";
import { FIND_MOST_USD, FindFailed, type MomentFinder } from "../library/understanding/find";
import { keptClear, type FilmLooks } from "../media/blank-picture";
import { onlyTitles, wordsOver } from "../library/understanding/moment-index";
import { SECONDS, type Finder, type FoundFilm } from "./changes";

/** The most moments one search offers to choose from. */
const OFFERED = 8;
/** How often another stretch is looked for when one ran into film without a picture (#581). */
const STRETCHES_TRIED = 6;

/** How far from the film a scene shows its own words can be said, in microseconds: the same scene of the film, or beside it (#603). */
const SAME_SCENE_US = 120_000_000;
/** The most sentences that are told of what is said somewhere. */
const TOLD = 24;
/** How far around the film a scene shows what is said is told, in microseconds. */
const TOLD_AROUND_US = 30_000_000;

export interface FilmDeps {
  finder: Pick<MomentFinder, "find" | "understood">;
  /** The library the video is made from, read once and only when film must be measured or words found. */
  library(): Promise<SourceLibrary>;
  /** The videos the run was given, or all of its collection. */
  mediaIds(): Promise<string[]>;
  collectionId: string;
  /** Finds where film has no picture in it (#581). */
  looks: Pick<FilmLooks, "blankIn">;
  /** A stretch always has the picture it was found for in it, or there is none (#600). */
  holding?: boolean;
  /** Listens to the film and reads its subtitles, where this computer can (#603). */
  hearing?: Pick<FilmHearing, "heard" | "cues">;
}

export function filmFinder({ finder, library, mediaIds, collectionId, looks, holding = false, hearing }: FilmDeps): Finder {
  let read: Promise<SourceLibrary> | null = null;
  const books = () => (read ??= library());
  let usd = 0;
  let known = true;
  const unsure = new Set<SourceRange>();
  return {
    spent: () => ({ usd, known }),
    async film(find) {
      const { found, costUsd, kept } = await finder.find(find, await mediaIds()).catch((error: unknown) => {
        if (error instanceof FindFailed) {
          usd += error.costUsd ?? FIND_MOST_USD;
          known &&= error.costUsd !== null;
        }
        throw error;
      });
      // An answer kept from an earlier search cost nothing now.
      if (!kept) usd += costUsd;
      if (found.length === 0) return [];
      const moments = new Map((await finder.understood(found.map((f) => f.mediaId))).map((u: MediaUnderstanding) => [u.mediaId, new Map(u.moments.map((m): [string, Moment] => [m.id, m]))]));
      const lib = await books();
      const out = new Map<string, FoundFilm>();
      for (const { mediaId, momentIds, picture, why } of found) {
        for (const id of momentIds) {
          const m = moments.get(mediaId)?.get(id);
          // A video whose drive is away can be known by its notes, but its film cannot be shown.
          if (!m || onlyTitles(m) || !lib.analysis(mediaId)) continue;
          const best = momentIds.length === 1 && picture !== null ? m.pictures[picture - 1] : undefined;
          const chosen = [...(best ? [best] : []), ...m.pictures.filter((p) => p !== best)].find((p) => !wordsOver(m, p));
          if (chosen && !out.has(`${mediaId} ${id}`)) out.set(`${mediaId} ${id}`, { source: { mediaId, inUs: m.startUs, outUs: m.endUs }, atUs: chosen.atUs, shows: chosen.shows || m.seen, why });
        }
      }
      return [...out.values()].slice(0, OFFERED);
    },
    async wordless({ source, atUs }: FoundFilm, ms, avoid) {
      const analysis = (await books()).analysis(source.mediaId);
      if (!analysis) return null;
      const taken = avoid.filter((r: SourceRange) => r.mediaId === source.mediaId);
      for (let tried = 0; tried < STRETCHES_TRIED; tried++) {
        const args = [analysis, source, atUs, ms * 1000, SECONDS.moment.min * 1_000_000, taken] as const;
        const stretch = holding ? stretchHolding(...args).source : wordlessAround(...args);
        const blank = stretch && (await looks.blankIn(stretch));
        if (stretch && !blank) unsure.add(stretch);
        if (!blank?.length) return stretch;
        taken.push(...blank.map(keptClear));
      }
      return null;
    },
    unsure: (source) => unsure.has(source),
    async room(quoted, asked) {
      const lib = await books();
      const spans = quoted.flatMap((anchor) => lib.spanOf(anchor)?.range ?? []);
      const analysis = spans[0] && lib.analysis(spans[0].mediaId);
      if (!analysis || spans.some((r) => r.mediaId !== spans[0].mediaId)) return null;
      const said = { mediaId: spans[0].mediaId, inUs: Math.min(...spans.map((r) => r.inUs)), outUs: Math.max(...spans.map((r) => r.outUs)) };
      return roomLeft(analysis, quotedFilm(lib, said, asked), said);
    },
    heard: async (source) => (await hearing?.heard(source).catch(() => null)) ?? null,
    async misheard(spoken, text) {
      const span = (await books()).spanOf(spoken);
      if (!span) return "its words are not where they were in the source video";
      // The film's own subtitles know better than any ear, and say when the transcript was right.
      const cues = (await hearing?.cues(span.range).catch(() => null))?.flatMap((c) => c.text ?? []) ?? [];
      const printed = ` ${comparableWords(cues.join(" ")).join(" ")} `;
      const says = (words: string) => comparableWords(words).length > 0 && printed.includes(` ${comparableWords(words).join(" ")} `);
      if (says(span.text) && !says(text)) return "the film's own subtitles say what its caption says";
      if (!captionFits(span.text, text)) return "that is not close enough to the sound of what was heard there";
      return changesMeaning(span.text, text) && !says(text) ? "that would say the opposite of what was heard, or another number, and the film's own subtitles do not say so" : null;
    },
    async saidThere(film) {
      const around = film.map((r) => ({ ...r, inUs: r.inUs - TOLD_AROUND_US, outUs: r.outUs + TOLD_AROUND_US }));
      return around.length === 0 ? [] : sentencesIn(await books(), new Map(), around, null).slice(0, TOLD);
    },
    async words(said, near, there) {
      if (said.trim().split(/\s+/).length < DIALOGUE_LIMITS.minWords) return null;
      const hits = (await books()).searchText(said, { collectionId, limit: MAX_SEARCH_LIMIT }).filter((hit) => wholeWords(said, hit.text));
      const away = (h: { range: SourceRange }) => Math.min(Infinity, ...(there?.film ?? []).filter((r) => r.mediaId === h.range.mediaId).map((r) => Math.max(0, r.inUs - h.range.outUs, h.range.inUs - r.outUs)));
      const beside = hits.map((h) => ({ h, us: away(h) })).filter((x) => x.us <= SAME_SCENE_US).sort((a, b) => a.us - b.us)[0]?.h;
      // Then the videos quoted already: a creator who names words means those they have been hearing.
      const hit = beside ?? (there?.only ? undefined : (hits.find((h) => near.includes(h.mediaId)) ?? hits[0]));
      return hit ? { text: hit.text, spoken: hit.anchor, range: hit.range } : null;
    },
  };
}
