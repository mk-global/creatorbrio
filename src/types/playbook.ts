/**
 * A brand's Video Playbook (#512, under #509): how a channel tells its
 * stories, kept with the brand and copied into each video's brief when the
 * video is made. Its rules are in `src/lib/video-playbook.ts`.
 */

import { CATEGORIES, type MotionCategory } from "@/lib/video/motion/library-types";

/** The playbook's written parts, in the order they are shown and read. */
export const PLAYBOOK_KEYS = ["audience", "personality", "language", "structure", "tone", "hooks", "humor", "ending", "dialogue", "pacing", "visuals", "editing", "captions", "avoid", "examples"] as const;
export type PlaybookKey = (typeof PLAYBOOK_KEYS)[number];

/** The kinds of picture a video made from footage shares its time between (#514), in the order they are shown. */
export const PICTURE_KEYS = ["dialogue", "moving", "stills", "graphics", "other"] as const;
export type PictureKey = (typeof PICTURE_KEYS)[number];

/** How a video shares its pictures (#514), as a preference: whole percents of its length that make 100 together. */
export type PlaybookPictures = Record<PictureKey, number>;

/** How a five-minute video divides its time, as a preference: the rest is narration. Scaled to a video's own length. */
export interface PlaybookMix {
  dialogueSeconds: number;
  breathingSeconds: number;
  /** What is on screen meanwhile (#514); absent when the creator has not said. */
  pictures?: PlaybookPictures;
}

/** Music the creator brought and keeps for the brand's videos (#559): a file of the media library, by its content. */
export interface PlaybookMusic {
  mediaId: string;
  /** The file's name, as it was when it was chosen. */
  name: string;
  level: "quiet" | "present";
}

/** The kinds of motion graphic that can be chosen for a video by itself: never a transition. */
export type GraphicKind = Exclude<MotionCategory, "transition" | "effect">;
export const GRAPHIC_KINDS = CATEGORIES.filter((c): c is GraphicKind => c !== "transition" && c !== "effect");
export const GRAPHIC_ENERGIES = ["calm", "medium", "high", "any"] as const;
export const GRAPHIC_PACES = ["slower", "as-designed", "faster"] as const;
export const GRAPHIC_SIZES = ["smaller", "as-designed", "larger"] as const;

/** How a brand likes the motion graphics chosen for its videos (#531): between what a video sets itself and what a graphic was designed with. */
export interface PlaybookGraphics {
  /** Advice to whoever chooses; `any` is none, said so that nothing learned is offered again. */
  energy?: (typeof GRAPHIC_ENERGIES)[number];
  /** How fast they move. */
  pace?: (typeof GRAPHIC_PACES)[number];
  /** How large those that leave the film in view are. */
  size?: (typeof GRAPHIC_SIZES)[number];
  /** A kind that is not named is allowed. */
  kinds?: Partial<Record<GraphicKind, "never" | "allowed">>;
}

/** What two of a brand's videos teach about its motion graphics (#531, `src/lib/video/motion/learned.ts`), with their names, the newer first. */
export type LearnedPreference = { from: [string, string] } & (
  | { setting: "pace"; value: NonNullable<PlaybookGraphics["pace"]> }
  | { setting: "size"; value: NonNullable<PlaybookGraphics["size"]> }
  | { setting: "kinds"; kind: GraphicKind; value: "never" }
  /** From the videos graphics were learned from. Only ever offered: it says what the person looks at, not what they do in their own videos. */
  | { setting: "energy"; value: "calm" | "medium" | "high" }
);

/** What a lesson says, without the record of when it was kept. */
export interface LessonNote {
  text: string;
  /** Words that show it done well. */
  example?: string;
}

/** Something the creator chose to keep from one video for the brand's next ones. */
export interface PlaybookLesson extends LessonNote {
  id: string;
  at: string;
}

/** What a video is made with: a copy taken when it is created, so changing the brand never changes it. */
export type VideoPlaybook = Partial<Record<PlaybookKey, string>> & {
  mix?: PlaybookMix;
  music?: PlaybookMusic;
  graphics?: PlaybookGraphics;
  lessons?: PlaybookLesson[];
};

/** What the brand keeps: the playbook, and the channel it is for. */
export type BrandPlaybook = VideoPlaybook & {
  /** The channel's public name, when it is not the brand's. */
  channelName?: string;
  channelUrl?: string;
};
