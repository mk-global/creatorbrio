/**
 * The narrated script's limits (#345), apart from the script step so the
 * Studio's Outline can use them without loading server code.
 */
export const SCRIPT_LIMITS = {
  chaptersMin: 2,
  chaptersMax: 8,
  sectionsPerChapter: 4,
  linesPerSection: 8,
  line: 300,
  claimsPerLine: 6,
  chapterTitle: 60,
  hooks: 3,
} as const;

/** How many chapters a script may have, and sections in each. */
export interface ScriptShape {
  chapters: number;
  sections: number;
}

/** The longest target written in the shape every script had before #586, so the words worked out for those videos, and what was bought with them, stay as they were. */
const USUAL_SHAPE_MS = 600_000;
/** Room for a scene about every fifteen seconds of the longest video that can be asked for. */
export const LONG_SHAPE: ScriptShape = { chapters: 16, sections: 8 };

/** The shape of a script for a target that ends at `maxMs` (#586): a longer video has more scenes, not longer ones. */
export const scriptShape = (maxMs: number): ScriptShape => (maxMs > USUAL_SHAPE_MS ? LONG_SHAPE : { chapters: SCRIPT_LIMITS.chaptersMax, sections: SCRIPT_LIMITS.sectionsPerChapter });
