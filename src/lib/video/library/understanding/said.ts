/**
 * Who says what (#539): an answer's short strings, such as `12-14 1>2 ?`, as
 * words of the transcript with who says them and to whom. Pure.
 *
 * The answer only points: at numbered lines, at the moment's own people and,
 * where one line holds the words of two, at the words each begins with. What
 * is kept is the transcript's word ids and times, never the model's words. A
 * wrong or missing entry makes its own lines unsure and nothing else, and one
 * that cannot be read for certain never makes a line sure.
 */
import type { Said } from "@/types/understanding";
import { foldedWords } from "../names";
import type { Sentence } from "../scenes";
import { clean, listOf } from "./answer";

/** Said words with their line while a video is worked on: its number counts the video's sentences from 1. */
export type SaidLine = Said & { line: number };
/** A sentence with its number, as a part shows it. */
export type Line = Sentence & { n: number };

const WHO = 120;
/** What sets the line numbers apart from who speaks, and what is a list of lines instead, which one entry cannot be. */
const APART = /^[\s:.,;)\]|=]*/;
const LIST = /^(?:&|and\b|[,;]\s*\d+(?!\d|\s*>))/i;
/** A "?", with whatever stands in brackets with it. */
const DOUBT = /\([^()]*\?[^()]*\)|\?/g;
/** Whether a name or description says itself that it is in doubt. */
export const doubted = (text: string) => /\?|\b(?:maybe|perhaps|possibly|probably|presumably|apparently|seemingly|likely|unsure|uncertain|unknown|unclear|might|could|not sure)\b/i.test(text);

interface Entry {
  first: number;
  last: number;
  by: string | null;
  to: string | null;
  sure: boolean;
  /** How the words begin that this one says, when the line holds those of two. */
  opening: string | null;
  moment: number;
}

/** One entry, or null when it names no lines. The numbers of people are those of `listed`, the moment's people as the answer has them. */
function entryOf(value: unknown, listed: unknown, moment: number): Entry | null {
  if (typeof value !== "string") return null;
  const quoted = /["\u201c]([^"\u201d]*)["\u201d]/.exec(value);
  const parts = /^\s*(?:lines?\s*)?(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?\s*(.*)$/i.exec(quoted ? value.replace(quoted[0], " ") : value);
  if (!parts) return null;
  const first = Number(parts[1]);
  const last = parts[2] ? Number(parts[2]) : first;
  if (last < first || LIST.test(parts[3])) return null;
  const [by, to = "", ...more] = parts[3].replace(APART, "").split(">");
  const who = (text: string): string | null => {
    const name = text.replace(DOUBT, " ").trim();
    if (/^(all|viewer)$/i.test(name)) return name.toLowerCase();
    // A name or a description begins with a letter; "P1" is the first person, as "1" is.
    if (/^\p{L}/u.test(name) && !/^P\d/i.test(name)) return clean(name, WHO) || null;
    // One of the moment's people by number; several at once are nobody in particular.
    const number = /^[P#]?(\d+)$/i.exec(name)?.[1];
    const person = number && Array.isArray(listed) ? listOf([listed[Number(number) - 1]])[0] : undefined;
    return clean(person?.who, WHO) || null;
  };
  const speaker = who(by);
  // A "?" that stands alone for the listener says only that nobody could tell who that is; any other doubt is about the whole.
  const alone = to.match(DOUBT)?.length === 1 && to.replace(DOUBT, "").trim() === "";
  const sure = speaker !== null && more.length === 0 && !doubted(by) && (alone || !doubted(to));
  return { first, last, by: speaker, to: who(to), sure, opening: quoted ? quoted[1] : null, moment };
}

const bare = (text: string) => foldedWords(text).join("");

/** Where in the line each opening starts, one after another; null unless every one is the line's own words. */
function startsOf(openings: readonly string[], line: Line): number[] | null {
  const have = line.words.map((w) => bare(w.text));
  const starts: number[] = [];
  let at = 0;
  for (const opening of openings) {
    const want = opening.split(/\s+/).map(bare).filter(Boolean);
    while (at + want.length <= have.length && !want.every((w, i) => have[at + i] === w)) at++;
    if (want.length === 0 || at + want.length > have.length) return null;
    starts.push(at++);
  }
  return starts;
}

/**
 * What is said in each of these moments, from the entries the answer gives
 * them: every line shown, once. A line belongs to the moment it is heard in or
 * to the one before or after, since talk often starts before the cut to its
 * own scene; elsewhere, or given to nobody, it is unsure and stays where it is
 * heard. Two different answers for one line are unsure too, unless both say
 * how their words begin: then it is split there.
 */
export function saidIn(moments: readonly { startUs: number; endUs: number }[], answers: readonly { said?: unknown; people?: unknown }[], shown: readonly Line[]): SaidLine[][] {
  const out: SaidLine[][] = moments.map(() => []);
  // Asked of each line that was shown, never counted through: an entry may name any numbers.
  const entries = answers.flatMap(({ said, people }, i) => (Array.isArray(said) ? said : []).flatMap((value) => entryOf(value, people, i) ?? []));
  for (const line of shown) {
    const heard = moments.flatMap((m, i) => (line.startUs < m.endUs && line.endUs > m.startUs ? [i] : []));
    const home = heard[0] ?? 0;
    const given = entries.filter((e) => e.first <= line.n && line.n <= e.last && e.moment >= home - 1 && e.moment <= (heard.at(-1) ?? 0) + 1);
    const piece = (from: number, to: number, entry: Omit<Entry, "first" | "last" | "opening" | "moment">): SaidLine => {
      const words = line.words.slice(from, to);
      return { line: line.n, wordIds: words.map((w) => w.id), startUs: words[0].startUs, endUs: words[words.length - 1].endUs, by: entry.by, to: entry.to, sure: entry.sure };
    };
    const all = line.words.length;
    const nobody = { by: null, to: null, sure: false };
    const place = out[given[0]?.moment ?? home];
    const openings = given.flatMap((e) => (e.opening === null ? [] : [e.opening]));
    const starts = given.length > 0 && openings.length === given.length ? startsOf(openings, line) : null;
    if (starts) {
      if (starts[0] > 0) place.push(piece(0, starts[0], nobody));
      given.forEach((e, i) => place.push(piece(starts[i], starts[i + 1] ?? all, e)));
    } else {
      const agreed = openings.length < given.length && given.every((e) => e.by === given[0].by && e.sure);
      place.push(piece(0, all, given.length === 0 ? nobody : { ...given[0], sure: agreed }));
    }
  }
  return out;
}

/** A line that crosses the cut between two parts is answered in both: the surer answer stands, and is no longer sure when both are and name different speakers. Everything said in a moment is then in order. */
export function oneAnswerEach<M extends { said: SaidLine[] }>(moments: readonly M[]): M[] {
  const best = new Map<number, { moment: M; score: number; by: string; disputed: boolean }>();
  for (const moment of moments) {
    for (const line of new Set(moment.said.map((s) => s.line))) {
      const pieces = moment.said.filter((s) => s.line === line);
      const score = pieces.some((s) => s.sure) ? 2 : pieces.some((s) => s.by !== null) ? 1 : 0;
      const by = JSON.stringify(pieces.map((s) => s.by));
      const other = best.get(line);
      if (score > (other?.score ?? -1)) best.set(line, { moment, score, by, disputed: false });
      else if (other && score === 2 && by !== other.by) other.disputed = true;
    }
  }
  const kept = (m: M) => m.said.filter((s) => best.get(s.line)!.moment === m).map((s) => ({ ...s, sure: s.sure && !best.get(s.line)!.disputed }));
  return moments.map((m) => ({ ...m, said: kept(m).sort((a, b) => a.startUs - b.startUs) }));
}

/** Reads said words out of a transcript, as corrected: by their ids when they are this transcript's, else those whose middle is heard in its time: another transcript's times are never quite the same. */
export function wordsSaid(sentences: readonly Sentence[], sameTranscript: boolean): (said: Said) => string {
  const words = sentences.flatMap((s) => s.words);
  const byId = new Map(words.map((w) => [w.id, w.text]));
  return ({ wordIds, startUs, endUs }) => (sameTranscript ? wordIds.flatMap((id) => byId.get(id) ?? []) : words.filter((w) => w.startUs + w.endUs >= 2 * startUs && w.startUs + w.endUs <= 2 * endUs).map((w) => w.text)).join(" ");
}
