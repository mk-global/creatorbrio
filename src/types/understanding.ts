/**
 * What the library understands of a video (#534): its moments, watched with
 * their dialogue, and the whole video's people, stories and connections.
 *
 * Three things are kept apart all the way through. `seen` is what the frames
 * show and the words say. `reading` is what an editor would say it means, an
 * interpretation. And a person carries how the name is known: from this
 * part's own words or writing (`named`), from what was established elsewhere
 * (`context`), or not at all (`unknown`, a description). Nothing here is
 * evidence for a narrated claim by itself.
 */
import type { AnalyserIdentity } from "./source-library";

export const MOMENT_KINDS = ["action", "reaction", "exchange", "reveal", "discovery", "decision", "confrontation", "humour", "silence", "procedure", "montage", "establishing", "titles"] as const;
export type MomentKind = (typeof MOMENT_KINDS)[number];

export const PERSON_BASES = ["named", "context", "unknown"] as const;
export type PersonBasis = (typeof PERSON_BASES)[number];

export interface MomentPerson {
  /** A name the footage gives, or a description. */
  who: string;
  basis: PersonBasis;
}

/** One thing happening: a run of consecutive shots, so its times are the shots'. Moments tile the video. */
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
  seen: string;
  people: MomentPerson[];
  kinds: MomentKind[];
  /** An interpretation; empty when there is nothing to say. */
  reading: string;
  feeling: string;
  /** The best single picture in it. */
  still: { atUs: number; shows: string };
  /** The shots in it with credits, a title or a caption printed over the picture, as times. Not writing in the scene itself. */
  printed: Array<{ startUs: number; endUs: number }>;
  /** How it looks and what it could carry as footage under narration. */
  picture: string;
  /** 3 a moment to build on, 2 strong, 1 useful, 0 nothing an editor would want. */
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
}

export const LINK_KINDS = ["payoff", "contradiction", "overturned", "mirror", "change", "echo"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** The whole video; every list of moments holds moment ids, in order. */
export interface VideoStory {
  synopsis: string;
  people: StoryPerson[];
  threads: Array<{ title: string; story: string; moments: string[] }>;
  /** Moments that mean more together than alone, and why. */
  links: Array<{ kind: LinkKind; moments: string[]; why: string }>;
  relationships: Array<{ between: string[]; what: string; moments: string[] }>;
  themes: Array<{ theme: string; note: string; moments: string[] }>;
}

export interface MediaUnderstanding {
  mediaId: string;
  by: AnalyserIdentity;
  moments: Moment[];
  story: VideoStory;
}
