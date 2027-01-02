/**
 * A keyword index over moments, in memory (#535): BM25 over what each moment's
 * note says. Its candidates are read and chosen from by a model (`find.ts`),
 * which is why nothing heavier is kept: measured on three episodes with 24
 * requests, adding local embeddings changed the model's final choice by
 * nothing (docs/architecture/video-source-library.md#finding-moments).
 */
import type { MediaUnderstanding, Moment, MomentPicture, Told, VideoStory } from "@/types/understanding";

/** The parts of a story that say what several moments mean together. Its storylines are not among them: each is dozens of moments, and those are found by themselves. */
export const STORY_PARTS = ["links", "relationships", "themes", "statements"] as const;
/** One of them, by its place in the story. */
export interface StoryPart {
  of: (typeof STORY_PARTS)[number];
  at: number;
}

/** Something that can be found: a moment, or a part of the story with the moments it rests on. */
export interface Findable {
  mediaId: string;
  /** One, or a part's, in order. */
  moments: Moment[];
  part: StoryPart | null;
  /** Which of a single moment's pictures are offered, by their place from 1. */
  pictures: number[];
  /** What it is found by, and what the model reads. */
  text: string;
}

const COMMON = new Set("a an the and or of to in on at is are was were be been it its this that he she his her him they them their with for from as by not no who whom which one can could would has have had when where while without someone somebody moment moments scene scenes find show shows".split(" "));

/** The end a word and its own forms do not share once an ending is off: "smile" and "smiles", "worry" and "worried", "run" and "running". */
const settle = (stem: string) => (stem.length > 3 ? stem.replace(/e$/, "").replace(/y$/, "i").replace(/([bcdfghjkmnpqrtvwxz])\1$/, "$1") : stem.replace(/([^aeiou])y$/, "$1i"));

/** Lowercase words without accents, common words or an English ending, so "realising" finds "realises". */
export function terms(text: string): string[] {
  const words = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.flatMap((word) => {
    if (COMMON.has(word) || /^[a-z]$/.test(word)) return [];
    const ending = ["ing", "ed", "es", "s"].find((e) => word.endsWith(e) && word.length - e.length >= 3 && !(e === "s" && word.endsWith("ss")));
    return [settle(ending ? word.slice(0, -ending.length) : word)];
  });
}

/** How a moment is told, in words, when it is anything but the story happening. */
export const TOLD_AS: Record<Exclude<Told, "now">, string> = {
  recap: "Recap of an earlier episode, not happening now",
  remembered: "Someone's memory, not happening now",
  dreamed: "Someone's dream, not happening",
  imagined: "Imagined, not happening",
  shown: "Shown on a screen or as a clip",
  performed: "Performed, as on a stage",
};

const named = (label: string, names: readonly string[]) => names.length > 0 && `${label}: ${[...new Set(names)].join(", ")}.`;
const joined = (parts: readonly (string | false)[]) => parts.filter(Boolean).join(" ");

/** Who says something in a moment, for certain or perhaps. */
const speaking = (m: Moment, sure: boolean): string[] => m.said.flatMap((s) => (s.sure === sure && s.by !== null && s.by !== "all" && s.by !== "viewer" ? [s.by] : []));

/** Who speaks in a moment, one who may not be the speaker said to be that; empty when nobody is known to. */
export function speakersNote(m: Moment): string {
  const sure = speaking(m, true);
  return joined([named("Speaking", sure), named("Perhaps speaking, not certain", speaking(m, false).filter((who) => !sure.includes(who)))]);
}

/** The words printed over the picture, without the credits. */
const printedWords = (m: Moment): string[] => m.printed.map((p) => p.words).filter((words) => words !== "" && words !== "credits");

const pictureNote = ({ shows, use, means }: MomentPicture, n: number) => `Picture ${n}: ${shows}${use.length > 0 || means ? ` (${[...use, ...(means ? [`could mean "${means}"`] : [])].join(", ")})` : ""}.`;

/**
 * A moment as it is searched and read. What is seen may only describe someone
 * ("the bearded doctor") whom the moment names, so its people and speakers are
 * always there by name, and one who may not be the speaker is said to be that.
 */
function noteOf(title: string, m: Moment, pictures: readonly number[]): string {
  return joined([
    `${title}.`,
    m.told !== "now" && `${TOLD_AS[m.told]}.`,
    `${m.place}. ${m.seen}`,
    m.reading,
    m.feeling && `Feeling: ${m.feeling}.`,
    m.kinds.length > 0 && `${m.kinds.join(", ")}.`,
    named("With", m.people.map((p) => p.who)),
    speakersNote(m),
    named("Printed over the picture", printedWords(m)),
    ...pictures.map((n) => pictureNote(m.pictures[n - 1], n)),
  ]);
}

/** Whom words are said to, after who says them; empty when it is not known. */
export const toWhom = (to: string | null): string => (to === null ? "" : ` to ${to === "all" ? "everyone" : to === "viewer" ? "the camera" : to}`);

/** What a part of the story says, in one line; empty when it is not there. */
export function partNote(story: VideoStory, { of, at }: StoryPart): string {
  switch (of) {
    case "links":
      return story.links[at]?.why ?? "";
    case "relationships": {
      const r = story.relationships[at];
      return r ? `${r.between.join(" and ")}: ${r.what}` : "";
    }
    case "themes": {
      const t = story.themes[at];
      return t ? `${t.theme}${t.note && `: ${t.note}`}` : "";
    }
    case "statements": {
      const s = story.statements[at];
      if (!s) return "";
      return `${s.sure ? s.who : `Perhaps ${s.who}, which is not certain,`}${toWhom(s.to)}: ${s.says}${s.serious ? "" : " (not meant seriously)"}`;
    }
  }
}

/** What kind of part it is. */
export const partKind = (story: VideoStory, { of, at }: StoryPart): string => (of === "links" ? `Connection, ${story.links[at].kind}` : of === "relationships" ? "What passes between people" : of === "themes" ? "Theme" : `Statement, ${story.statements[at].kind === "past" ? "about the past" : story.statements[at].kind}`);

/** Nothing but titles, a logo or credits. A scene that plays under its credits is more. */
export const onlyTitles = (m: Moment) => m.kinds.length > 0 && m.kinds.every((kind) => kind === "titles");
/** Whether a film prints words of its own over its picture, its credits included, during a stretch of it. */
export const printedDuring = (moments: ReadonlyArray<Pick<Moment, "printed">>, { inUs, outUs }: { inUs: number; outUs: number }): boolean => moments.some((m) => m.printed.some((p) => p.startUs < outUs && p.endUs > inUs));

/** Whether words are printed over the film where a picture of a moment is. */
export const wordsOver = (m: Moment, { atUs }: MomentPicture) => m.printed.some((p) => atUs >= p.startUs && atUs < p.endUs);

/**
 * What of a video can be found: its moments, whatever their weight in the
 * story, and the parts of its story that rest on them. Titles and logos, and
 * pictures with words printed over them, are there only for a request that asks
 * for `printed` words.
 */
export function findablesOf({ mediaId, moments, story }: MediaUnderstanding, title: string, printed: boolean): Findable[] {
  const offered = moments.filter((m) => printed || !onlyTitles(m));
  const byId = new Map(offered.map((m) => [m.id, m]));
  const single = offered.map((m): Findable => {
    const pictures = m.pictures.flatMap((p, i) => (p.shows !== "" && (printed || !wordsOver(m, p)) ? [i + 1] : []));
    return { mediaId, moments: [m], part: null, pictures, text: noteOf(title, m, pictures) };
  });
  const parts = STORY_PARTS.flatMap((of) =>
    story[of].flatMap((entry, at): Findable[] => {
      const its = entry.moments.flatMap((id) => byId.get(id) ?? []);
      if (its.length === 0) return [];
      const people = its.flatMap((m) => m.people.flatMap((p) => (p.basis === "unknown" ? [] : [p.who])));
      return [{ mediaId, moments: its, part: { of, at }, pictures: [], text: joined([`${title}. ${partKind(story, { of, at })}.`, partNote(story, { of, at }), named("With", people)]) }];
    })
  );
  return [...single, ...parts];
}

export class MomentIndex<T extends { text: string } = Findable> {
  private readonly postings = new Map<string, { at: number; count: number }[]>();
  private readonly lengths: number[] = [];
  private readonly average: number;

  constructor(readonly items: readonly T[]) {
    items.forEach((item, at) => {
      const words = terms(item.text);
      this.lengths.push(words.length);
      const counts = new Map<string, number>();
      for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
      for (const [w, count] of counts) {
        const list = this.postings.get(w);
        if (list) list.push({ at, count });
        else this.postings.set(w, [{ at, count }]);
      }
    });
    this.average = this.lengths.reduce((a, b) => a + b, 0) / Math.max(1, items.length);
  }

  /** The items that share the most telling words with `query`, best first. `typing`: its last word may be only the beginning of one. */
  search(query: string, limit: number, typing = false): T[] {
    const scores = new Map<number, number>();
    const wanted = new Map<string, number>();
    for (const w of terms(query)) wanted.set(w, (wanted.get(w) ?? 0) + 1);
    const begun = typing ? query.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]{2,}$/u)?.[0] : undefined;
    if (begun) for (const w of this.postings.keys()) if (w.startsWith(begun) && !wanted.has(w)) wanted.set(w, 1);
    for (const [w, times] of wanted) {
      const list = this.postings.get(w);
      if (!list) continue;
      const rarity = Math.log(1 + (this.items.length - list.length + 0.5) / (list.length + 0.5));
      for (const { at, count } of list) {
        const weight = (count * 2.2) / (count + 1.2 * (0.25 + (0.75 * this.lengths[at]) / this.average));
        scores.set(at, (scores.get(at) ?? 0) + times * rarity * weight);
      }
    }
    return [...scores]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, limit)
      .map(([at]) => this.items[at]);
  }
}
