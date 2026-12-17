/**
 * How the library folds character names (#440): case and accents.
 * `searchCharacter` compares a searched name with a scene's characters by
 * `foldName`, and the scene summaries' answer check (`scenesFromAnswer`) folds
 * a name and the dialogue by the same function before it decides whether the
 * dialogue holds the name. Only the folding is shared: the rule for keeping a
 * name is applied once, when an answer is written, never when stored scenes
 * are read.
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

/**
 * The scripts a text is written in without a space between words: Han,
 * Hiragana, Katakana, Thai, Lao, Khmer, Myanmar and Tibetan. The script
 * extensions property counts the characters the scripts share with others, as
 * the prolonged sound mark that ends many Japanese names.
 */
const UNSPACED_LETTER = /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}\p{scx=Tibetan}]$/u;

/**
 * Whether a name is written in a script that does not separate its words: it
 * holds a letter, and every letter of it is of those scripts. A name with a
 * letter of any other script, as "Tom", is compared as whole words.
 */
export function writtenWithoutSpaces(name: string): boolean {
  const letters = foldName(name).match(/\p{L}/gu);
  return !!letters && letters.every((letter) => UNSPACED_LETTER.test(letter));
}
