/**
 * How the library compares character names (#440): case and accents folded.
 * `searchCharacter` compares a searched name with a scene's characters by
 * this folding, and reading a scene's characters from the dialogue keeps a
 * name only by the same folding, so a name the library can find is a name
 * the dialogue holds.
 */

/** Case and accents folded, for character names. */
export const foldName = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** A name's or a speech's words as the library compares them: folded, and cut at everything that is not a letter or a number. */
export const foldedWords = (text: string): string[] => foldName(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
