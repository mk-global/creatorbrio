/**
 * A brand's Video Playbook (#512, under #509): how a channel tells its
 * stories, kept with the brand and copied into each video's brief when the
 * video is made. Its rules are in `src/lib/video-playbook.ts`.
 */

/** The playbook's written parts, in the order they are shown and read. */
export const PLAYBOOK_KEYS = ["audience", "personality", "language", "structure", "tone", "hooks", "humor", "ending", "dialogue", "pacing", "visuals", "captions", "avoid", "examples"] as const;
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
  lessons?: PlaybookLesson[];
};

/** What the brand keeps: the playbook, and the channel it is for. */
export type BrandPlaybook = VideoPlaybook & {
  /** The channel's public name, when it is not the brand's. */
  channelName?: string;
  channelUrl?: string;
};
