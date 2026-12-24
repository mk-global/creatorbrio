/**
 * What the library understands of a video (#534, #539): its moments, watched
 * with their dialogue, and the whole video's people, stories and connections.
 *
 * Three things are kept apart all the way through. `seen` is what the pictures
 * show and the words say. `reading` is what an editor would say it means, an
 * interpretation. And a person carries how the name is known: from this
 * part's own words or writing (`named`), from what was established elsewhere
 * (`context`), or not at all (`unknown`, a description). Nothing here is
 * evidence for a narrated claim by itself.
 */
import type { AnalyserIdentity, Shot } from "./source-library";

export const MOMENT_KINDS = ["action", "reaction", "exchange", "reveal", "discovery", "decision", "confrontation", "humour", "silence", "procedure", "montage", "establishing", "titles"] as const;
export type MomentKind = (typeof MOMENT_KINDS)[number];

export const PERSON_BASES = ["named", "context", "unknown"] as const;
export type PersonBasis = (typeof PERSON_BASES)[number];

/** How a moment is told: `now` as it happens, the others anything but an event of the story here and now. */
export const TOLD = ["now", "recap", "remembered", "dreamed", "imagined", "shown", "performed"] as const;
export type Told = (typeof TOLD)[number];

/** What a picture is good for, taken out of its moment. */
export const PICTURE_USES = ["reaction", "hook", "symbol", "cutaway", "freeze", "transition", "establishing"] as const;
export type PictureUse = (typeof PICTURE_USES)[number];

export interface MomentPerson {
  /** A name the footage gives, or a description. */
  who: string;
  basis: PersonBasis;
}

/** Words of the transcript, by id and by time: an understanding outlives its transcript, whose ids may then name other words. */
export interface SpokenWords {
  wordIds: string[];
  startUs: number;
  endUs: number;
}

/** Who says some words, to whom. The words are the transcript's, never the model's. */
export interface Said extends SpokenWords {
  /** A name or a description, as in the moment's people; null when nobody could tell. */
  by: string | null;
  /** The same, or "all" for a group and "viewer" for an interviewer or the camera; null when it is not known. */
  to: string | null;
  /** False when who speaks is in doubt: such words are never quoted under a name. */
  sure: boolean;
}

/** One picture of a moment that works alone. */
export interface MomentPicture {
  atUs: number;
  /** Empty for one the server chose, when the answer named none. */
  shows: string;
  use: PictureUse[];
  /** What a reaction, a hook or a symbol could stand for elsewhere; else empty. */
  means: string;
}

/** One thing happening: a run of consecutive shots of the viewing's own (`MediaUnderstanding.shots`), so its times are the shots'. Moments tile the video. */
export interface Moment {
  /** "m0001" and so on, in order. */
  id: string;
  startUs: number;
  endUs: number;
  firstShotId: string;
  lastShotId: string;
  /** Whether it starts in another place or time from the moment before. */
  newScene: boolean;
  place: string;
  told: Told;
  seen: string;
  people: MomentPerson[];
  /** Everything said in it, in order. */
  said: Said[];
  kinds: MomentKind[];
  /** An interpretation; empty when there is nothing to say. */
  reading: string;
  feeling: string;
  /** One to six, the best first. */
  pictures: MomentPicture[];
  /** The shots in it with words printed over the picture, as times, and the words: a title, a caption, a name, or "credits". Not writing in the scene itself. */
  printed: Array<{ startUs: number; endUs: number; words: string }>;
  /** Its weight in the story, whatever its pictures are: 3 it could not be left out, 2 it changes or shows something that matters, 1 it carries the story along, 0 nothing happens. */
  worth: 0 | 1 | 2 | 3;
}

export interface StoryPerson {
  name: string;
  /** Whether the footage gives the name, or it is a description. */
  named: boolean;
  /** The words that give the name, or where it is known from. */
  evidence: string;
  look: string;
  role: string;
  arc: string;
  /** Someone who appears as themselves, as in a documentary: not a character. */
  self: boolean;
  /** The picture that shows their face best; null when none does. */
  faceUs: number | null;
}

export const LINK_KINDS = ["payoff", "contradiction", "overturned", "mirror", "change", "echo"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export const STATEMENT_KINDS = ["belief", "promise", "refusal", "lie", "admission", "secret", "decision", "past"] as const;
export type StatementKind = (typeof STATEMENT_KINDS)[number];

/** Something someone states that matters later. */
export interface Statement {
  kind: StatementKind;
  who: string;
  /** As in `Said`. */
  to: string | null;
  /** What it says, in a few words of the model's. */
  says: string;
  /** False for a joke, sarcasm or a pretence. */
  serious: boolean;
  /** False when it rests on a line whose speaker is in doubt, or is not the one given here. */
  sure: boolean;
  lines: SpokenWords[];
  moments: string[];
}

/** The whole video; every list of moments holds moment ids, in order. */
export interface VideoStory {
  synopsis: string;
  people: StoryPerson[];
  threads: Array<{ title: string; story: string; moments: string[] }>;
  /** Moments that mean more together than alone, and why. */
  links: Array<{ kind: LinkKind; moments: string[]; why: string }>;
  relationships: Array<{ between: string[]; what: string; moments: string[] }>;
  themes: Array<{ theme: string; note: string; moments: string[] }>;
  statements: Statement[];
}

export interface MediaUnderstanding {
  mediaId: string;
  by: AnalyserIdentity;
  /** The transcript it was made from: the word ids are that one's. */
  transcript: AnalyserIdentity;
  /** The shots its moments are runs of: the stored ones, cut again where the viewing found more cuts. */
  shots: Shot[];
  moments: Moment[];
  story: VideoStory;
}
