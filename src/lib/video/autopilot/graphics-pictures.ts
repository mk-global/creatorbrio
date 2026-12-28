/**
 * The film's own pictures of its people, for a motion graphic that shows one
 * (#589). A name set beside a face says whose face it is, and a picture is
 * chosen here by what was written of it, not by looking again. So only those
 * are offered that cannot be of anybody else: the person is known, is the only
 * one in the whole moment, and is named in the note of the picture itself. In a
 * moment with others in it even the picture kept of someone's face often holds
 * another's. And two episodes of a series may each have their own "Jack": one
 * who does not recur is only taken from the film the lines are shown with. Pure.
 */
import type { ImageValue, MotionFieldValue, MotionGraphic } from "@/lib/video/motion/types";
import type { MediaUnderstanding, MomentPicture } from "@/types/understanding";
import { fit } from "./research";

export interface OfferedPicture {
  /** What it is answered by. */
  label: string;
  value: ImageValue;
  /** The one person in it. */
  who: string;
  shows: string;
}

/** The most pictures the editor is told of, and the most of one person. */
const MOST = 16;
const EACH = 4;
const SHOWS_CHARS = 140;
/** Somebody in at least this many films, and this share of them, is one person of the series and no namesake. */
const RECURS = { films: 4, share: 0.25 } as const;

const TITLES = new Set(["The", "Mrs", "Miss", "Sir", "Doctor", "Nurse", "Professor", "Father", "Sister", "Brother", "Aunt", "Uncle"]);

/** The words that tell a person by name; none for somebody who is only described, such as "the nurse" or "Ann's brother". */
const namesIn = (who: string): string[] =>
  /[,;()]|['\u2019]s\b|(?:^|\s)\p{Ll}/u.test(who) ? [] : (who.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => (word.length > 2 || !/^\p{Lu}/u.test(word)) && !TITLES.has(word));
const wordsOf = (text: string): Set<string> => new Set(text.match(/[\p{L}\p{N}]+/gu) ?? []);

/** Whom these words name: a name several share is that of the one seen most, and the others are named by all of theirs. */
function namedIn(said: ReadonlySet<string>, watched: ReadonlyArray<Pick<MediaUnderstanding, "moments">>): (who: string) => boolean {
  const seen = new Map<string, number>();
  for (const { moments } of watched) for (const { people } of moments) for (const { who } of people) seen.set(who, (seen.get(who) ?? 0) + 1);
  const owner = new Map<string, string>();
  for (const [who, times] of seen) for (const word of namesIn(who)) if (times > (seen.get(owner.get(word) ?? "") ?? 0)) owner.set(word, who);
  return (who) => {
    const own = namesIn(who);
    return own.length > 0 && (own.some((word) => said.has(word) && owner.get(word) === who) || own.every((word) => said.has(word)));
  };
}

/**
 * Whether a person is surely the same one in a film: the only film they are in, one of many, so they recur, or known by
 * more than one name. Anyone else is, as far as is known, a namesake, but in the one film `shown` that has them.
 */
function sameIn(watched: ReadonlyArray<Pick<MediaUnderstanding, "mediaId" | "moments">>, shown: ReadonlySet<string>): (who: string, mediaId: string) => boolean {
  const films = new Map<string, Set<string>>();
  for (const { mediaId, moments } of watched) for (const { people } of moments) for (const { who } of people) films.set(who, (films.get(who) ?? new Set()).add(mediaId));
  return (who, mediaId) => {
    const own = [...(films.get(who) ?? [])];
    if (own.length === 1 || own.length >= Math.max(RECURS.films, watched.length * RECURS.share) || namesIn(who).length > 1) return true;
    const here = own.filter((id) => shown.has(id));
    return here.length === 1 && here[0] === mediaId;
  };
}

/** Pictures of the people these lines name, the weightiest moments first and each from another film where there are enough. `shown`: the films the lines are shown with. */
export function picturesOffered(lines: readonly string[], watched: ReadonlyArray<Pick<MediaUnderstanding, "mediaId" | "moments">>, shown: ReadonlySet<string> = new Set()): OfferedPicture[] {
  const same = sameIn(watched, shown);
  const named = namedIn(wordsOf(lines.join(" ")), watched);
  const inNote = (note: string, who: string) => namesIn(who).some((word) => wordsOf(note).has(word));
  const byPerson = new Map<string, Array<{ mediaId: string; worth: number; picture: MomentPicture }>>();
  for (const { mediaId, moments } of watched) {
    for (const { people, told, kinds, printed, pictures, worth } of moments) {
      const [person] = people;
      if (people.length !== 1 || person.basis === "unknown" || told !== "now" || kinds.includes("titles") || !named(person.who) || !same(person.who, mediaId)) continue;
      // Words printed over it would be read with the graphic's own.
      const picture = pictures.find((p) => p.use.includes("reaction") && inNote(p.shows, person.who) && !printed.some((w) => w.startUs <= p.atUs && p.atUs < w.endUs));
      if (picture) byPerson.set(person.who, [...(byPerson.get(person.who) ?? []), { mediaId, worth, picture }]);
    }
  }
  const chosen = [...byPerson].flatMap(([who, all]) => {
    const best = all.toSorted((a, b) => b.worth - a.worth);
    const films = new Set<string>();
    const apart = best.filter(({ mediaId }) => !films.has(mediaId) && films.add(mediaId));
    return [...apart, ...best.filter((p) => !apart.includes(p))].slice(0, EACH).map((p, rank) => ({ who, rank, ...p }));
  });
  // Everybody's best before anybody's second.
  return chosen
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MOST)
    .sort((a, b) => a.who.localeCompare(b.who) || a.rank - b.rank)
    .map(({ who, mediaId, picture }, i) => ({ label: `P${i + 1}`, value: { mediaId, frameUs: picture.atUs }, who, shows: fit(picture.shows, SHOWS_CHARS) }));
}

/** The film's pictures a graphic shows, by the input each was given to, with who is in it, for the reader that checks it. */
export function picturesIn({ design, values }: Pick<MotionGraphic, "design" | "values">, watched: ReadonlyArray<Pick<MediaUnderstanding, "mediaId" | "moments">>): Array<{ input: string; who: string; shows: string }> {
  const shown = (input: string, value: MotionFieldValue | undefined) => {
    if (typeof value !== "object" || value === null) return [];
    const moment = watched.find((w) => w.mediaId === value.mediaId)?.moments.find((m) => m.pictures.some((p) => p.atUs === value.frameUs));
    const people = moment?.people.map((p) => p.who) ?? [];
    return [{ input, who: people.length === 1 ? `${people[0]}, alone` : people.join(", ") || "not known who", shows: fit(moment?.pictures.find((p) => p.atUs === value.frameUs)?.shows ?? "", SHOWS_CHARS) }];
  };
  return design.inputs.flatMap((input) => {
    const value = values[input.id];
    if (!Array.isArray(value)) return shown(input.label, value);
    return input.type === "list" ? value.flatMap((item, i) => input.item.flatMap((f) => shown(`${input.label}, item ${i + 1}`, item[f.id]))) : [];
  });
}
