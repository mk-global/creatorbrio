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
