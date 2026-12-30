/**
 * What a film's own subtitles make of its transcript (#600). Speech
 * recognition mishears a line and can time it two seconds out; the subtitles
 * were written by people who knew the script, and are on screen while it is
 * said. So where a subtitle and the transcript clearly are the same line, the
 * subtitle's words, its sentences and its time win, and what is heard where
 * nobody has a subtitle, such as a song, is not anything anyone says.
 *
 * The transcript itself is not changed: a production that read the subtitles
 * keeps what they changed and works with a library that has it in place
 * (`withFilmWords`), and every other one reads the library as it always did.
 * Word ids stay, so an anchor names the same place in both.
 */
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { FilmCue } from "@/lib/video/media/film-hearing";
import type { TranscriptWord } from "@/types/production";
import type { MediaAnalysis, SourceLibrary } from "@/types/source-library";

/** One word of a transcript as the subtitles have it. `text` is one word or several, and null for one that is not said. */
export interface FilmWord {
  wordId: string;
  text: string | null;
  startUs: number;
  endUs: number;
  /** It begins a sentence. */
  begins?: true;
}
/** What the subtitles changed in one video's transcript. */
export interface FilmWords {
  mediaId: string;
  words: FilmWord[];
}

const S = 1_000_000;
/** How much of what is heard a film's subtitles must hold to say what is not said: true ones hold a quarter even of a scene that is nearly all a song, and ones of another cut, or for what is foreign only, never do. */
const HOLDS_WHAT_IS_SAID = 0.25;
/** How far a word can be timed from the subtitle it is in, and how near one that is in no subtitle must be to belong to it, in microseconds. */
export const TIMED_WITHIN_US = 6 * S;
/** What a second away takes from a match, whose best is 3: little, since a slow exchange can be timed seconds early as a whole, and then a word said twice must not be taken for its second time. */
const AWAY_COSTS = 0.3;
const NEAR_US = 700_000;
/** How much of a subtitle's letters the words beside it must share, in order, to be the same line. */
const SAME_LINE = 0.55;
/** Subtitles come a little before or after what is said: words within this of theirs keep their times. */
const LOOSE_US = 200_000;
/** The least time a letter takes to say, and the usual one, in microseconds, for lines whose words were given none. */
const LEAST_LETTER_US = 30_000;
const LETTER_US = 65_000;
/** The least time a word is given, in microseconds. */
const LEAST_WORD_US = 30_000;
const SENTENCE_END = /[.?!\u2026]["'\u201d\u2019)\]]*$/u;

const letters = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The share of two texts' letters that are in both in the same order. */
export function alike(a: string, b: string): number {
  if (a.length + b.length === 0) return 0;
  let row = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const next = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) next[j] = a[i - 1] === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  return (2 * row[b.length]) / (a.length + b.length);
}

interface Token {
  text: string;
  key: string;
  cue: number;
}

/** Which word each token of the subtitles is, or -1: the best way to go through both in order, no word further from its subtitle than speech recognition is ever out. */
function matched(tokens: readonly Token[], words: readonly TranscriptWord[], cues: readonly FilmCue[]): Int32Array {
  const keys = words.map((w) => letters(w.text));
  const width = words.length + 1;
  const score = new Float64Array((tokens.length + 1) * width);
  const took = new Uint8Array((tokens.length + 1) * width);
  for (let i = 1; i <= tokens.length; i++) {
    const { key, cue } = tokens[i - 1];
    for (let j = 1; j <= words.length; j++) {
      const at = i * width + j;
      const middle = (words[j - 1].startUs + words[j - 1].endUs) / 2;
      const away = Math.max(0, cues[cue].startUs - middle, middle - cues[cue].endUs);
      let same = -Infinity;
      if (away <= TIMED_WITHIN_US && key && keys[j - 1]) {
        const like = key === keys[j - 1] ? 1 : alike(key, keys[j - 1]);
        if (like >= 0.6) same = (like === 1 ? 3 : 2 * like) - (AWAY_COSTS * away) / S;
      }
      const [pair, skipToken, skipWord] = [score[at - width - 1] + same, score[at - width], score[at - 1]];
      score[at] = Math.max(pair, skipToken, skipWord);
      took[at] = score[at] === pair && same > 0 ? 1 : score[at] === skipToken ? 2 : 3;
    }
  }
  const out = new Int32Array(tokens.length).fill(-1);
  for (let i = tokens.length, j = words.length; i > 0 && j > 0; ) {
    const by = took[i * width + j];
    if (by === 1) out[--i] = --j;
    else if (by === 2) i--;
    else j--;
  }
  return out;
}

/** Two words recognition of the picture ran together, where the transcript hears both one after the other. */
function apart(token: Token, cue: FilmCue, words: readonly TranscriptWord[]): Token[] {
  const near = words.filter((w) => w.endUs > cue.startUs - TIMED_WITHIN_US && w.startUs < cue.endUs + TIMED_WITHIN_US);
  const keys = near.map((w) => letters(w.text));
  if (keys.includes(token.key)) return [token];
  const at = keys.findIndex((k, i) => k && keys[i + 1] && k + keys[i + 1] === token.key);
  // Only where its letters are where they were: nothing between them, as an apostrophe or a hyphen would be.
  if (at < 0 || letters(token.text.slice(0, keys[at].length)) !== keys[at]) return [token];
  const text = [token.text.slice(0, keys[at].length), token.text.slice(keys[at].length)];
  return text.map((t) => ({ ...token, text: t, key: letters(t) }));
}

/** The texts the words of one line get: each its own token, what one word stands for joined on it, and null for a word too many. */
function texts(tokens: readonly Token[], from: number, pairs: ReadonlyArray<readonly [token: number, word: number]>, count: number): Array<string | null> {
  const out: Array<string | null> = Array(count).fill(null);
  const put = (word: number, some: readonly Token[], ahead = false) => {
    if (some.length === 0) return;
    const said = some.map((t) => t.text).join(" ");
    out[word] = out[word] === null ? said : ahead ? `${said} ${out[word]}` : `${out[word]} ${said}`;
  };
  for (const [t, w] of pairs) put(w - from, [tokens[t]]);
  const edges = [[-1, from - 1] as const, ...pairs, [tokens.length, from + count] as const];
  for (let k = 0; k + 1 < edges.length; k++) {
    const [between, room] = [tokens.slice(edges[k][0] + 1, edges[k + 1][0]), edges[k + 1][1] - edges[k][1] - 1];
    if (between.length === 0) continue;
    const first = edges[k][1] - from + 1;
    if (room === 0) {
      // Nothing was heard there: said with the word before it, or, at the start, with the one after.
      if (first > 0) put(first - 1, between);
      else put(first, between, true);
      continue;
    }
    for (let n = 0; n < Math.min(room, between.length); n++) put(first + n, n === room - 1 ? between.slice(n) : [between[n]]);
  }
  return out;
}

/** The times of a line's words, all inside its subtitle: as they were where they are there already, else moved there as they are, or, where they had none to speak of, by how long each is. */
function timesIn(cue: FilmCue, words: readonly TranscriptWord[], said: ReadonlyArray<string | null>): Array<{ startUs: number; endUs: number }> {
  const times = placedIn(cue, words, said);
  // None without any time of its own, or a stretch that begins with it would not be known to hold it.
  const least = Math.min(LEAST_WORD_US, Math.floor((cue.endUs - cue.startUs) / times.length));
  for (let i = 1; i < times.length; i++) times[i].startUs = Math.max(times[i].startUs, times[i - 1].startUs + least);
  for (let i = times.length - 1; i >= 0; i--) {
    times[i].startUs = Math.min(times[i].startUs, cue.endUs - least * (times.length - i));
    times[i].endUs = Math.min(cue.endUs, Math.max(times[i].endUs, times[i].startUs + least));
  }
  return times;
}

function placedIn(cue: FilmCue, words: readonly TranscriptWord[], said: ReadonlyArray<string | null>): Array<{ startUs: number; endUs: number }> {
  const [from, to] = [words[0].startUs, Math.max(...words.map((w) => w.endUs))];
  const size = said.reduce((sum, t) => sum + letters(t ?? "").length, 0);
  const clamp = (us: number) => Math.round(Math.min(cue.endUs, Math.max(cue.startUs, us)));
  const timeless = to - from < size * LEAST_LETTER_US || words.filter((w) => w.endUs - w.startUs < 20_000).length * 3 > words.length;
  if (timeless) {
    const each = Math.min((cue.endUs - cue.startUs) / Math.max(1, size), LETTER_US);
    let at = cue.startUs;
    return said.map((t) => {
      const startUs = at;
      at += letters(t ?? "").length * each;
      return { startUs: clamp(startUs), endUs: clamp(at) };
    });
  }
  const fits = words.map((w) => w.startUs >= cue.startUs - LOOSE_US && w.endUs <= cue.endUs + LOOSE_US);
  if (fits.filter(Boolean).length * 2 > words.length) {
    // Most are where they belong: the few that are not are said in what is left of it before and after those.
    const [first, last] = [fits.indexOf(true), fits.lastIndexOf(true)];
    const share = (a: number, b: number, some: readonly TranscriptWord[]) => some.map((_, i) => ({ startUs: clamp(a + ((b - a) * i) / some.length), endUs: clamp(a + ((b - a) * (i + 1)) / some.length) }));
    return [
      ...share(cue.startUs, clamp(words[first].startUs), words.slice(0, first)),
      ...words.slice(first, last + 1).map((w) => ({ startUs: clamp(w.startUs), endUs: clamp(w.endUs) })),
      ...share(clamp(words[last].endUs), cue.endUs, words.slice(last + 1)),
    ];
  }
  const scale = Math.min(1, (cue.endUs - cue.startUs) / (to - from));
  // Moved as little as brings it in.
  const start = Math.min(Math.max(from, cue.startUs), cue.endUs - (to - from) * scale);
  return words.map((w) => ({ startUs: clamp(start + (w.startUs - from) * scale), endUs: clamp(start + (w.endUs - from) * scale) }));
}

/** Whether a subtitle is there and could not be read: one that only marks music says nothing, and was read. */
export const unreadCue = (c: FilmCue): boolean => c.text === null && c.kind === undefined;

/**
 * What some subtitles make of a video's transcript in the stretches they were
 * read for, or null when one of them could not be read. A line is only changed where
 * the two clearly are the same one; anything else is left as it was heard.
 * What is in no line is taken for nothing anyone says only where the subtitles
 * hold what is said (`complete`): a few lines, or lines of another cut of the
 * film, would otherwise empty its scenes.
 */
export function wordsFromCues(analysis: MediaAnalysis, cues: readonly FilmCue[], read: ReadonlyArray<{ inUs: number; outUs: number }>): (FilmWords & { complete: boolean }) | null {
  // With one that could not be read, nobody knows what is in no line.
  if (cues.some(unreadCue)) return null;
  const lines = cues.filter((c): c is FilmCue & { text: string } => c.kind === undefined && c.text !== null).sort((a, b) => a.startUs - b.startUs);
  const all = analysis.transcript.words;
  const out = new Map<string, FilmWord>();
  const unsaid: FilmWord[] = [];
  let [heard, held] = [0, 0];
  const reach = read.map((r) => ({ from: r.inUs, to: r.outUs })).sort((a, b) => a.from - b.from);
  for (const { from, to } of reach) {
    const here = lines.filter((c) => c.startUs < to && c.endUs > from);
    const [opens, closes] = [Math.min(from, here[0]?.startUs ?? from), Math.max(to, here[here.length - 1]?.endUs ?? to)];
    const words = all.filter((w) => w.kind !== "breath" && w.startUs < closes + NEAR_US && w.endUs > opens - NEAR_US);
    if (words.length === 0) continue;
    const tokens = here.flatMap((c, cue) => c.text.split(/\s+/).filter((t) => letters(t)).flatMap((text) => apart({ text, key: letters(text), cue }, c, words)));
    const word = matched(tokens, words, here);
    const sung = cues.filter((c) => c.kind === "sung");
    heard += words.length;
    const own = new Set(word);
    held += words.filter((w, i) => own.has(i) || sung.some((c) => c.startUs < w.endUs && w.startUs < c.endUs)).length;
    // Which line each word is in, or -1 for one in none.
    const line = new Int32Array(words.length).fill(-1);
    word.forEach((w, t) => w >= 0 && (line[w] = tokens[t].cue));
    for (let i = 0, last = -1; i < words.length; i++) {
      if (line[i] >= 0) {
        last = line[i];
        continue;
      }
      const next = line.slice(i).find((c) => c >= 0) ?? here.length;
      const middle = (words[i].startUs + words[i].endUs) / 2;
      const away = (c: number) => Math.max(0, here[c].startUs - middle, middle - here[c].endUs);
      if (last === next) line[i] = last;
      else {
        const [near] = Array.from({ length: Math.min(next, here.length - 1) - Math.max(last, 0) + 1 }, (_, k) => Math.max(last, 0) + k).sort((a, b) => away(a) - away(b) || a - b);
        if (near !== undefined && away(near) <= NEAR_US) line[i] = near;
      }
      if (line[i] >= 0) last = line[i];
    }
    let ended = true;
    here.forEach((cue, c) => {
      const mine = words.flatMap((_, i) => (line[i] === c ? [i] : []));
      const own = tokens.filter((t) => t.cue === c);
      if (mine.length === 0 || own.length === 0) return;
      const first = tokens.indexOf(own[0]);
      const said = mine.map((i) => words[i]);
      if (alike(own.map((t) => t.key).join(""), said.map((w) => letters(w.text)).join("")) < SAME_LINE || mine[mine.length - 1] - mine[0] + 1 !== mine.length) {
        ended = true;
        return;
      }
      const pairs = own.flatMap((_, k) => (word[first + k] >= 0 && line[word[first + k]] === c ? [[k, word[first + k]] as const] : []));
      // Recognition of the picture takes a small k for a capital: inside a sentence it is as it was heard.
      const small = new Set(pairs.flatMap(([k, w]) => (/^K\p{Ll}/u.test(own[k].text) && /^k/.test(words[w].text) && letters(words[w].text) === own[k].key && !(k > 0 ? SENTENCE_END.test(own[k - 1].text) : ended) ? [k] : [])));
      const text = texts(own.map((t, k) => (small.has(k) ? { ...t, text: `k${t.text.slice(1)}` } : t)), mine[0], pairs, mine.length);
      const times = timesIn(cue, said, text);
      said.forEach((w, k) => {
        const begins = text[k] !== null && ended;
        out.set(w.id, { wordId: w.id, text: text[k], ...times[k], ...(begins ? { begins: true as const } : {}) });
        if (text[k] !== null) ended = SENTENCE_END.test(text[k]!);
      });
    });
    // Heard inside what was read, and in no line of it: sung, or nothing anyone said.
    words.forEach((w, i) => {
      if (line[i] < 0 && !out.has(w.id) && w.startUs >= from && w.endUs <= to) unsaid.push({ wordId: w.id, text: null, startUs: w.startUs, endUs: w.endUs });
    });
  }
  const complete = held >= heard * HOLDS_WHAT_IS_SAID;
  if (complete) for (const w of unsaid) if (!out.has(w.wordId)) out.set(w.wordId, w);
  return { mediaId: analysis.mediaId, words: all.flatMap((w) => out.get(w.id) ?? []), complete };
}

/** A video's analysis with what its subtitles changed in place. */
export function correctedAnalysis(analysis: MediaAnalysis, { words: changed }: FilmWords): MediaAnalysis {
  const { transcript } = analysis;
  const of = new Map(changed.map((w) => [w.wordId, w]));
  const words = transcript.words.map((w): TranscriptWord => {
    const c = of.get(w.id);
    return c ? { ...w, startUs: c.startUs, endUs: c.endUs, ...(c.text === null ? { kind: "breath" as const } : {}) } : w;
  });
  // In order and inside the film, as a transcript is, whatever was moved beside what was not: a last subtitle can stay longer than its film.
  let at = 0;
  for (const [i, w] of words.entries()) {
    const startUs = Math.min(analysis.durationUs, Math.max(at, w.startUs));
    const endUs = Math.min(analysis.durationUs, Math.max(startUs, w.endUs));
    if (startUs !== w.startUs || endUs !== w.endUs) words[i] = { ...w, startUs, endUs };
    at = startUs;
  }
  const home = new Map(transcript.utterances.flatMap((u) => u.wordIds.map((id) => [id, u.id] as const)));
  const utterances: Array<{ id: string; wordIds: string[] }> = [];
  let sentence: string | undefined;
  for (const w of words) {
    const was = home.get(w.id);
    if (was === undefined) {
      sentence = undefined;
      continue;
    }
    const c = of.get(w.id);
    const begins = c ? c.begins === true : was !== sentence;
    if (begins || utterances.length === 0 || sentence === undefined) utterances.push({ id: utterances.some((u) => u.id === was) ? `${was}-${w.id}`.slice(0, 128) : was, wordIds: [] });
    utterances[utterances.length - 1].wordIds.push(w.id);
    sentence = was;
  }
  const texts = new Map(transcript.corrections.map((c) => [c.wordId, c.text]));
  for (const { wordId, text } of changed) if (text !== null) texts.set(wordId, text);
  return { ...analysis, transcript: { ...transcript, words, utterances, corrections: [...texts].flatMap(([wordId, text]) => (words.find((w) => w.id === wordId) ? [{ wordId, text }] : [])) } };
}

/** The library with what the subtitles changed in some of its videos in place, for one production: searched, quoted and read as any other. */
export function withFilmWords(library: SourceLibrary, changed: readonly FilmWords[]): SourceLibrary {
  const of = new Map(changed.map((c) => [c.mediaId, c]));
  if (of.size === 0) return library;
  const collections = library.collections();
  const analyses = collections.flatMap((c) => c.mediaIds).flatMap((id) => {
    const analysis = library.analysis(id);
    const words = of.get(id);
    return analysis ? [words ? correctedAnalysis(analysis, words) : analysis] : [];
  });
  return createSourceLibrary({ collections, analyses });
}

const isWord = (v: unknown): v is FilmWord => {
  const w = v as FilmWord | null;
  return typeof w === "object" && w !== null && typeof w.wordId === "string" && (w.text === null || (typeof w.text === "string" && /^\S+(?: \S+)*$/u.test(w.text))) && Number.isSafeInteger(w.startUs) && Number.isSafeInteger(w.endUs) && w.startUs >= 0 && w.endUs >= w.startUs;
};
/** Whether something read from a file is what subtitles changed. */
export const isFilmWords = (value: unknown): value is FilmWords[] =>
  Array.isArray(value) && value.every((v: FilmWords | null) => typeof v === "object" && v !== null && typeof v.mediaId === "string" && Array.isArray(v.words) && v.words.every(isWord));
