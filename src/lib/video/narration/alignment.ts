/**
 * Word timings for a take whose engine gives none (#349): the words whisper.cpp
 * heard, with when it heard them, aligned to the section's known words, so the
 * timings name exactly the words of the text sent, in order, and never a word
 * that was heard instead.
 *
 * The alignment is a minimum-cost edit alignment over words compared by their
 * letters and digits (case, punctuation and apostrophes ignored, a script
 * word by its written and its respelled form, the closer counting). Besides a
 * pair of one word each, one script word may pair with up to three heard
 * words (a compound or a respelling heard as several words) and up to three
 * script words with one heard word (words heard run together), only when
 * their letters all but match, and a numeral pairs with the number words it
 * is heard as (or number words with a numeral). A script word whisper did not
 * hear is timed
 * between its neighbours, by its length; a heard word the script does not
 * have is passed over. Timings are refused, never guessed, when fewer than
 * half of the script's spoken words pair closely with what was heard: the
 * audio may not say the text.
 *
 * Pure: whisper's words are data here, bounded and sanitised, never trusted.
 */
import { NarrationError, type WordTiming } from "./types";
import { wordTimings, type SpokenText } from "./words";

/** Lowercase letters and digits, one word per whitespace or hyphen; apostrophes are dropped. */
export function comparableWords(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

/** A word's letters and digits run together. */
const letters = (text: string) => comparableWords(text).join("");
/**
 * The most characters of a word that are compared, counted after NFKC, which
 * can make one character eighteen: enough to tell any two words apart, and a
 * bound on what comparing two words costs.
 */
const MAX_KEY = 64;
/** What alignment compares of a word: its first MAX_KEY letters and digits. */
const capped = (k: string) => (k.length <= MAX_KEY ? k : [...k].slice(0, MAX_KEY).join(""));

/** A word whisper heard, with when, in milliseconds into the take. */
export interface HeardWord {
  text: string;
  startMs: number;
  endMs: number;
}

/** A script word as written, and as the engine was sent it (its respelling, when it has one). */
export interface ScriptWord {
  word: string;
  spoken: string;
}

/** The most script words, or heard words, on one side of one pair. */
const MAX_GROUP = 3;
/** A script word whisper did not hear. */
const MISS = 1;
/** A heard word the script does not have: cheaper than a miss, since whisper adds fillers and splits words. */
const EXTRA = 0.6;
/** Each word beyond one in a pair, so a pair of single words is preferred when it fits as well. */
const GROUP_PENALTY = 0.15;
/**
 * The most a pair with several words on one side may differ: words heard run
 * together, or one heard as several, keep all their letters. A short word
 * whisper missed beside a long one it heard ("in April" heard as "april") is
 * a miss, timed in the gap before, not a pair.
 */
const GROUP_MAX_DISTANCE = 0.2;
/** A numeral heard as number words, or number words heard as a numeral. */
const NUMERAL = 0.25;
/** A pair this close or closer anchors its script words. */
const CLOSE = 0.5;
/** The share of a section's spoken words that must pair closely, or its timings are refused. */
export const MIN_ALIGNED_SHARE = 0.5;
/** The most alignment cells (script words by heard words) one section may need: far beyond any section an engine accepts. */
export const MAX_ALIGNMENT_CELLS = 4_000_000;
/**
 * The most letters one alignment may compare, script letters by the heard
 * letters each script word is compared with: several times what a section of
 * LOCAL_MAX_INPUT_CHARS needs, so only whisper.cpp output far longer than the
 * section reaches it, and the alignment never holds the server for long.
 */
export const MAX_ALIGNMENT_WORK = 50_000_000;
/** How long an unheard word is taken to last, per letter, when no heard word gives the pace. */
const FALLBACK_MS_PER_CHAR = 65;
/** The least time per word an unheard word is fitted into before its heard neighbours share theirs. */
const MIN_FIT_MS = 30;

export const NUMBER_WORDS: ReadonlySet<string> = new Set(
  (
    "zero oh nought one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen " +
    "twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion trillion point percent " +
    "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth " +
    "twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth hundredth thousandth millionth"
  ).split(" ")
);

const hasDigit = (k: string) => /\p{N}/u.test(k);
const numberish = (k: string) => hasDigit(k) || NUMBER_WORDS.has(k);

/** One row of the edit distance, reused: words are short, and a longer one grows it. */
let row = new Int32Array(64);

/**
 * Levenshtein distance as a share of the longer word: 0 the same, 1 nothing in
 * common. Counted in UTF-16 units, which for letters and digits are code
 * points but for a few rare scripts. Past `limit` it may return any value
 * above it, so a pair that cannot be made is not measured in full: only the
 * edits within the limit of the diagonal are counted, and the measure ends at
 * the first row already past it.
 */
function distance(a: string, b: string, limit = 1): number {
  if (a === b) return 0;
  const longer = Math.max(a.length, b.length);
  if (a.length === 0 || b.length === 0) return 1;
  // The most edits within the limit (with a margin for rounding, so a distance exactly at it is measured).
  const most = Math.floor(limit * longer + 1e-9);
  if (Math.abs(a.length - b.length) > most) return 1;
  if (row.length <= b.length) row = new Int32Array(b.length + 1);
  // A cell further than `most` from the diagonal needs more edits than that; it holds a value past the limit instead.
  const past = most + 1;
  for (let j = 0; j <= b.length; j++) row[j] = Math.min(j, past);
  for (let i = 1; i <= a.length; i++) {
    const from = Math.max(1, i - most);
    const to = Math.min(b.length, i + most);
    let diagonal = row[from - 1];
    row[from - 1] = from === 1 ? Math.min(i, past) : past;
    const c = a.charCodeAt(i - 1);
    let least = row[from - 1];
    for (let j = from; j <= to; j++) {
      const above = j <= i - 1 + most ? row[j] : past;
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + (c === b.charCodeAt(j - 1) ? 0 : 1), past);
      diagonal = above;
      if (row[j] < least) least = row[j];
    }
    if (to < b.length) row[to + 1] = past;
    if (least > most) return past / longer;
  }
  return row[b.length] / longer;
}

interface Spoken {
  /** The script word's index. */
  index: number;
  /** Its written and its respelled form, compared. */
  keys: [written: string, said: string];
  /** The length of what is said, for sharing time between words. */
  weight: number;
  /** Whether it is a numeral, and whether it could be part of a number said in words. */
  numeral: boolean;
  numberish: boolean;
}

interface Heard {
  key: string;
  startMs: number;
  endMs: number;
  numeral: boolean;
  numberish: boolean;
}

/**
 * How far apart script words `spoken[i - ks, i)` and heard words `said[j - kh,
 * j)` are (each one word, or one of them several), 0 the same: Infinity for
 * several words that are not all but the same letters, or the same number.
 */
function pairDistance(spoken: readonly Spoken[], i: number, ks: number, said: readonly Heard[], j: number, kh: number): number {
  const group = ks > 1 || kh > 1;
  let heard = said[j - kh].key;
  for (let k = j - kh + 1; k < j; k++) heard += said[k].key;
  let written = spoken[i - ks].keys[0];
  let sent = spoken[i - ks].keys[1];
  for (let k = i - ks + 1; k < i; k++) {
    written += spoken[k].keys[0];
    sent += spoken[k].keys[1];
  }
  const limit = group ? GROUP_MAX_DISTANCE : 1;
  let cost = distance(written, heard, limit);
  if (sent !== written && cost > 0) cost = Math.min(cost, distance(sent, heard, limit));
  if (group && cost > GROUP_MAX_DISTANCE) cost = Infinity;
  // Digits on one side and number words on the other say the same number, as far as timing goes.
  if (cost > NUMERAL) {
    let numeral = false;
    if (ks === 1 && spoken[i - 1].numeral) {
      numeral = true;
      for (let k = j - kh; k < j; k++) numeral &&= said[k].numberish;
    } else if (kh === 1 && said[j - 1].numeral) {
      numeral = true;
      for (let k = i - ks; k < i; k++) numeral &&= spoken[k].numberish;
    }
    if (numeral) cost = NUMERAL;
  }
  return cost;
}

/** Heard words with a word in them, in order, each inside the take and none starting before the one before it ended. */
function sanitised(heard: readonly HeardWord[], durationMs: number): Heard[] {
  const out: Heard[] = [];
  let last = 0;
  for (const h of heard) {
    // An annotation ("[BLANK_AUDIO]", "(music)") is not a word that was said.
    if (/^\s*[[(*][\s\S]*[\])*]\s*$/u.test(h.text)) continue;
    const k = capped(letters(h.text));
    if (k === "" || !Number.isFinite(h.startMs) || !Number.isFinite(h.endMs)) continue;
    const startMs = Math.min(Math.max(h.startMs, last), durationMs);
    const endMs = Math.min(Math.max(h.endMs, startMs), durationMs);
    out.push({ key: k, startMs, endMs, numeral: hasDigit(k), numberish: numberish(k) });
    last = endMs;
  }
  return out;
}

const unreliable = (why: string) => new NarrationError("permanent", "alignment_unreliable", `whisper.cpp did not hear enough of this section in its narration to time its words (${why}), so the speech server may not have said the section's text`);

/**
 * Each script word's span in the take, in milliseconds: a word with no letter
 * or digit is given no time, where the word before it ends. Spans are in
 * order, never overlapping, and within the take. Throws `alignment_unreliable`
 * when fewer than MIN_ALIGNED_SHARE of the spoken words pair closely.
 */
export function alignWords(script: readonly ScriptWord[], heard: readonly HeardWord[], durationMs: number): Array<{ startMs: number; endMs: number }> {
  const spoken: Spoken[] = [];
  script.forEach((w, index) => {
    const written = letters(w.word);
    const said = letters(w.spoken);
    if (written === "" && said === "") return;
    const keys: Spoken["keys"] = [capped(written || said), capped(said || written)];
    spoken.push({ index, keys, weight: [...(said || written)].length, numeral: hasDigit(keys[0]), numberish: keys.some(numberish) });
  });
  const said = sanitised(heard, durationMs);
  const n = spoken.length;
  const m = said.length;
  const spans: Array<{ startMs: number; endMs: number } | null> = spoken.map(() => null);
  if (n > 0) {
    if (m === 0) throw unreliable("it heard no words");
    if ((n + 1) * (m + 1) > MAX_ALIGNMENT_CELLS) throw new NarrationError("permanent", "alignment_too_long", "This section is too long to time its words; split it into shorter sections");
    const close = alignPairs(spoken, said, spans);
    if (close < n * MIN_ALIGNED_SHARE) throw unreliable(`${close} of its ${n} spoken words`);
    // A word heard with no duration (whisper.cpp gives a run of words one moment) is timed as one not heard, between the words
    // around it, unless no word heard has a duration.
    if (spans.some((s) => s && s.endMs > s.startMs)) spans.forEach((s, i) => s && s.endMs <= s.startMs && (spans[i] = null));
    fillUnheard(spoken, spans, durationMs);
  }
  // Every script word, spoken or not, in order and within the take.
  const out: Array<{ startMs: number; endMs: number }> = [];
  const at = new Map(spoken.map((w, i) => [w.index, spans[i]!]));
  let last = 0;
  for (let i = 0; i < script.length; i++) {
    const span = at.get(i) ?? { startMs: last, endMs: last };
    const startMs = Math.min(Math.max(Math.round(span.startMs), last), durationMs);
    const endMs = Math.min(Math.max(Math.round(span.endMs), startMs), durationMs);
    out.push({ startMs, endMs });
    last = endMs;
  }
  return out;
}

/** The minimum-cost alignment, writing each paired script word's span; returns how many script words paired closely. */
function alignPairs(spoken: readonly Spoken[], said: readonly Heard[], spans: Array<{ startMs: number; endMs: number } | null>): number {
  const n = spoken.length;
  const m = said.length;
  const width = m + 1;
  const cost = new Float64Array((n + 1) * width).fill(Infinity);
  // The move into each cell: 0 a miss, 1 an extra heard word, else 2 + (script words - 1) * MAX_GROUP + (heard words - 1).
  const move = new Uint8Array((n + 1) * width);
  // Both sequences run in time, so the path keeps near the diagonal; the band holds several sentences missed or added
  // anywhere, and as many words as one side has more than the other at either end, and is never narrower than one
  // script word's share of the heard words, so a path from end to end always exists.
  const band = Math.max(64, Math.ceil(0.15 * Math.max(n, m)) + Math.abs(n - m), Math.ceil(m / n) + MAX_GROUP);
  // Comparing two words costs their lengths multiplied: counted before anything is compared.
  const lettersBefore = new Float64Array(m + 1);
  said.forEach((h, j) => (lettersBefore[j + 1] = lettersBefore[j] + h.key.length));
  let work = 0;
  for (let i = 1; i <= n; i++) {
    const centre = Math.round((i * m) / n);
    const [written, sent] = spoken[i - 1].keys;
    work += (written.length + (sent === written ? 0 : sent.length)) * (lettersBefore[Math.min(m, centre + band)] - lettersBefore[Math.max(0, centre - band - 1)]);
  }
  if (work > MAX_ALIGNMENT_WORK) throw unreliable("it heard far more than the section has");
  cost[0] = 0;
  for (let i = 0; i <= n; i++) {
    const centre = Math.round((i * m) / Math.max(1, n));
    for (let j = Math.max(0, centre - band); j <= Math.min(m, centre + band); j++) {
      if (i === 0 && j === 0) continue;
      let best = Infinity;
      let how = 0;
      if (i > 0 && cost[(i - 1) * width + j] + MISS < best) [best, how] = [cost[(i - 1) * width + j] + MISS, 0];
      if (j > 0 && cost[i * width + j - 1] + EXTRA < best) [best, how] = [cost[i * width + j - 1] + EXTRA, 1];
      for (let ks = 1; ks <= Math.min(MAX_GROUP, i); ks++) {
        for (let kh = 1; kh <= Math.min(MAX_GROUP, j); kh++) {
          if (ks > 1 && kh > 1) continue;
          const before = cost[(i - ks) * width + j - kh];
          if (!(before < best)) continue;
          // A pair that may not be made costs Infinity, and is never taken; each word beyond one costs a little, so single words pair first.
          const c = before + pairDistance(spoken, i, ks, said, j, kh) + GROUP_PENALTY * (Math.max(ks, kh) - 1);
          if (c < best) [best, how] = [c, 2 + (ks - 1) * MAX_GROUP + (kh - 1)];
        }
      }
      cost[i * width + j] = best;
      move[i * width + j] = how;
    }
  }
  if (!Number.isFinite(cost[n * width + m])) throw unreliable("its words could not be aligned");
  let close = 0;
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const how = move[i * width + j];
    if (how === 0) i -= 1;
    else if (how === 1) j -= 1;
    else {
      const ks = Math.floor((how - 2) / MAX_GROUP) + 1;
      const kh = ((how - 2) % MAX_GROUP) + 1;
      const group = spoken.slice(i - ks, i);
      const heard = said.slice(j - kh, j);
      if (pairDistance(spoken, i, ks, said, j, kh) <= CLOSE) close += ks;
      // Several script words heard as one share its time by their length.
      const total = group.reduce((sum, w) => sum + w.weight, 0);
      const startMs = heard[0].startMs;
      const span = heard[heard.length - 1].endMs - startMs;
      let at = 0;
      group.forEach((w, g) => {
        spans[i - ks + g] = { startMs: startMs + (span * at) / total, endMs: startMs + (span * (at + w.weight)) / total };
        at += w.weight;
      });
      i -= ks;
      j -= kh;
    }
  }
  return close;
}

/**
 * Times each run of script words nothing was heard for: between the heard
 * words around it, by length, at the pace of what was heard; when there is
 * too little time between them, the run shares the time of its heard
 * neighbours too.
 */
function fillUnheard(spoken: readonly Spoken[], spans: Array<{ startMs: number; endMs: number } | null>, durationMs: number): void {
  let heardMs = 0;
  let heardWeight = 0;
  spoken.forEach((w, i) => {
    if (spans[i]) {
      heardMs += spans[i]!.endMs - spans[i]!.startMs;
      heardWeight += w.weight;
    }
  });
  const pace = heardMs > 0 ? heardMs / heardWeight : FALLBACK_MS_PER_CHAR;
  const share = (from: number, to: number, startMs: number, endMs: number) => {
    const total = spoken.slice(from, to + 1).reduce((sum, w) => sum + w.weight, 0);
    let at = 0;
    for (let k = from; k <= to; k++) {
      spans[k] = { startMs: startMs + ((endMs - startMs) * at) / total, endMs: startMs + ((endMs - startMs) * (at + spoken[k].weight)) / total };
      at += spoken[k].weight;
    }
  };
  for (let a = 0; a < spoken.length; a++) {
    if (spans[a]) continue;
    let b = a;
    while (b + 1 < spoken.length && !spans[b + 1]) b++;
    const left = a > 0 ? spans[a - 1]! : null;
    const right = b + 1 < spoken.length ? spans[b + 1]! : null;
    const expected = spoken.slice(a, b + 1).reduce((sum, w) => sum + w.weight, 0) * pace;
    const lo = left ? left.endMs : Math.max(0, right!.startMs - expected);
    const hi = right ? right.startMs : Math.min(durationMs, left!.endMs + expected);
    if (hi - lo >= MIN_FIT_MS * (b - a + 1)) share(a, b, lo, hi);
    else share(left ? a - 1 : a, right ? b + 1 : b, left ? left.startMs : lo, right ? right.endMs : hi);
    a = b;
  }
}

/**
 * One timing per word of the text sent, from what whisper.cpp heard: each
 * word of `spoken` aligned by its written and its respelled form, then held
 * to the engine contract's timing rules (`wordTimings`), so a take timed by
 * alignment is refused exactly where one with an engine's own timings is.
 */
export function alignedWordTimings(spoken: SpokenText, heard: readonly HeardWord[], durationMs: number): WordTiming[] {
  const sent = [...spoken.text];
  const spans = alignWords(
    spoken.words.map((w) => ({ word: w.word, spoken: sent.slice(w.start, w.end).join("") })),
    heard,
    durationMs
  );
  // As per-character timings of the text sent: each word's characters carry its span, the spaces between the end of the word before.
  const startsSeconds = new Array<number>(sent.length).fill(0);
  const endsSeconds = new Array<number>(sent.length).fill(0);
  let next = 0;
  let last = 0;
  spoken.words.forEach((w, i) => {
    for (; next < w.start; next++) startsSeconds[next] = endsSeconds[next] = last / 1000;
    for (; next < w.end; next++) {
      startsSeconds[next] = spans[i].startMs / 1000;
      endsSeconds[next] = spans[i].endMs / 1000;
    }
    last = spans[i].endMs;
  });
  for (; next < sent.length; next++) startsSeconds[next] = endsSeconds[next] = last / 1000;
  return wordTimings(spoken, { characters: sent, startsSeconds, endsSeconds }, durationMs);
}
