/**
 * Who is seen in a shot (#602), as far as that is written of the shot itself.
 * What a watched moment says of its people is true of all of it: a talk
 * between two names both, and most of its shots show only one of them. The
 * note of a picture is about one frame, so a shot with such a picture in it
 * is said to show the one person its note names, and nobody else. A name is
 * set over the film by that, and the person is offered as a picture. Whoever
 * checks the words afterwards reads the same notes, and still says no to one
 * that shows somebody besides. Pure.
 */
import type { MotionGraphic } from "@/lib/video/motion/types";
import type { MediaUnderstanding, Moment, MomentPicture } from "@/types/understanding";
import { namesIn, wordsOf, type AloneIn } from "./graphics-pictures";
import { shotRanges, type LineTime, type SceneShot } from "./picture-layout";
import { fit } from "./research";

type Watched = Pick<MediaUnderstanding, "mediaId" | "moments"> & Partial<Pick<MediaUnderstanding, "shots">>;
const SHOWS_CHARS = 140;
/** Words that say a picture shows somebody besides whoever it names, or shows them too far off to be told: looked at against the pictures, a wide one is the kind that has more people in it than it says. */
const OTHERS = /\b(?:wide|medium(?! close)|both|two|three|four|several|group|crowd|queue|team|staff|audience|guests|patients|amid|among|between|interviewed|others?|another|each other|together|colleagues|people|faces|men|women|man|woman|boy|girl|nurse|husband|wife|mother|father|son|daughter|dancer|from behind|back of|over (?:his|her|their|the|a) shoulder|out of focus|blurred|silhouette)\b/i;
/** What stands before the name of somebody a note is not about: "reaching towards Ada". */
const BESIDE = /\b(?:towards?|to|at|by|for|with|behind|near|beside|from|against|before|opposite|and) $/i;
/** What is seen when a note only names somebody by what is theirs: their face is them, and their coat is not. */
const THEIR_FACE = /^['’]s (?:\p{L}+,? ){0,2}(?:face|eyes|profile|expression|smile|gaze|features)\b/iu;

/** The one person a picture's note names, when the moment knows them and the note is of nobody else; null when that cannot be said. `names`: every name of the film's people. */
export function aloneIn(moment: Pick<Moment, "people" | "told" | "kinds">, { shows }: Pick<MomentPicture, "shows">, names: ReadonlySet<string>): string | null {
  if (moment.kinds.includes("titles") || OTHERS.test(shows)) return null;
  const named = [...wordsOf(shows)].filter((word) => names.has(word));
  const people = moment.people.filter((p) => p.basis !== "unknown" && namesIn(p.who).some((word) => named.includes(word)));
  if (people.length !== 1) return null;
  const own = namesIn(people[0].who);
  if (named.some((word) => !own.includes(word))) return null;
  const mentions = own.flatMap((word) => [...shows.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, "gu"))].map((m) => [shows.slice(0, m.index), shows.slice(m.index + word.length)]));
  return mentions.some(([before, after]) => !BESIDE.test(before) && (!/^['’]s /.test(after) || THEIR_FACE.test(after))) ? people[0].who : null;
}

/** Every name of the people of a film. */
export const namesOf = ({ moments }: Pick<Watched, "moments">): Set<string> => new Set(moments.flatMap((m) => m.people.flatMap((p) => namesIn(p.who))));

/** `aloneIn` for the films watched (`AloneIn`), each film's names read once. */
export function aloneAmong(watched: readonly Watched[]): AloneIn {
  const names = new Map<string, Set<string>>();
  return (moment, picture, mediaId) => {
    if (!names.has(mediaId)) names.set(mediaId, namesOf(watched.find((w) => w.mediaId === mediaId) ?? { moments: [] }));
    return aloneIn(moment, picture, names.get(mediaId)!);
  };
}

/** A shot of a scene with what is known to be seen in it. */
export interface SeenShot {
  from: number;
  to: number;
  /** Who is alone in it. */
  who: string | null;
  /** The notes of the pictures in it, or none. */
  notes: string[];
  /** What is known of the moments it is from: who is in them, and what is seen. */
  moments: Moment[];
  card?: string;
  watched: boolean;
}

/** What a scene's shots show, each by itself. */
export function shotsSeen(shots: readonly SceneShot[], watched: readonly Watched[]): SeenShot[] {
  const alone = aloneAmong(watched);
  let at = 0;
  return shots.map((shot): SeenShot => {
    const [from, to] = [at, (at += shot.frames)];
    if (shot.kind === "card") return { from, to, who: null, notes: [], moments: [], card: shot.text, watched: true };
    const [film] = shotRanges([shot]);
    const media = watched.find((w) => w.mediaId === film.mediaId);
    if (!media) return { from, to, who: null, notes: [], moments: [], watched: false };
    const moments = media.moments.filter((m) => m.startUs < film.outUs && m.endUs > film.inUs);
    // A piece of one shot shows what is written of any picture of that shot.
    const { startUs, endUs } = media.shots?.find((s) => s.startUs <= film.inUs && film.outUs <= s.endUs) ?? { startUs: film.inUs, endUs: film.outUs };
    const pictures = moments.flatMap((moment) => moment.pictures.filter((p) => p.atUs >= startUs && p.atUs < endUs).map((picture) => ({ moment, picture })));
    const who = new Set(pictures.map(({ moment, picture }) => alone(moment, picture, film.mediaId)));
    return { from, to, who: who.size === 1 ? [...who][0] : null, notes: pictures.map((p) => p.picture.shows), moments, watched: moments.length > 0 };
  });
}

/** What the shots of a scene show between two of its frames, in order, one at a time: how long each is seen, who is alone in it where that is known, and its note; else what its whole moment holds. */
export function shotsOnScreen(shots: readonly SceneShot[], from: number, to: number, watched: readonly Watched[], fps: number): string {
  return shotsSeen(shots, watched)
    .filter((s) => s.from < to && s.to > from)
    .map((s) => {
      const length = `${((s.to - s.from) / fps).toFixed(1)} s`;
      if (s.card !== undefined) return `${length}, a card that says "${s.card}"`;
      if (!s.watched) return `${length}, film nobody has described, so who is in it is not known`;
      if (s.notes.length > 0) {
        const others = [...new Set(s.moments.flatMap((m) => m.people.map((p) => p.who)))].filter((who) => who !== s.who);
        const people = s.who ? `${s.who}, alone in the shot` : `who is in the shot is not certain${others.length > 0 ? `, of ${others.join(" and ")}` : ""}`;
        return `${length}, ${people}: ${s.notes.map((n) => fit(n, SHOWS_CHARS)).join(" / ")}`;
      }
      return `${length}, a shot not described by itself, from a moment with ${[...new Set(s.moments.flatMap((m) => m.people.map((p) => p.who)))].join(" and ") || "nobody known"}: ${s.moments.map((m) => fit(m.seen, SHOWS_CHARS)).join(" / ")}`;
    })
    .join("; then ");
}

/** The times of a scene in which one person is seen alone, shots that follow each other joined. */
export function timesAlone(shots: readonly SeenShot[]): Array<LineTime & { who: string }> {
  const out: Array<LineTime & { who: string }> = [];
  for (const { from, to, who } of shots) {
    if (who === null) continue;
    const last = out.at(-1);
    if (last && last.who === who && last.to === from) last.to = to;
    else out.push({ from, to, who });
  }
  return out;
}

/** Whom a label over the film names: the first of its texts, when that is the name of one of these people. */
export function namedBy({ design, values }: Pick<MotionGraphic, "design" | "values">, people: readonly string[]): string[] {
  const input = design.inputs.find((i) => i.type === "text");
  const text = input && values[input.id];
  if (typeof text !== "string") return [];
  const words = new Set([...wordsOf(text)].filter((word) => /^\p{Lu}/u.test(word)));
  return people.filter((who) => {
    const own = namesIn(who);
    return own.length > 0 && own.some((word) => words.has(word));
  });
}
