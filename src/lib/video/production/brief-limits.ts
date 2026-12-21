/**
 * The longest instruction a video production's brief stores as its objective
 * (#498): a creative direction with its line breaks, the story, the hook, the
 * audience, the tone and what to use and avoid. Every stage of automatic
 * production reads it whole. A carousel's brief keeps its own limits
 * (`BRIEF_LIMITS` in `src/lib/creative-brief.ts`), as do the video brief's
 * other values.
 */
export const VIDEO_INSTRUCTION_MAX = 10_000;

/**
 * The instruction as a video production's brief stores it (#498): a creative direction keeps its line breaks, so its
 * paragraphs reach every stage as written; each line's runs of spaces and tabs become one space, its ends are trimmed,
 * and more than one empty line in a row becomes one. The server stores exactly this, and the Studio page counts it, so
 * the characters the page says are left are the ones the server accepts.
 */
export function normalizeVideoInstruction(raw: string): string {
  return raw
    .replace(/\r\n?|\u2028|\u2029/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
