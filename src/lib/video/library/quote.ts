/** Where a quotation is in a text, allowing for how it was written down. */
import { normalizeForQuote } from "@/lib/research/synthesis";

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The quote check's folding, with the one thing it does by context made the
 * same everywhere: lowercasing writes a capital sigma as "ς" at the end of a
 * word and "σ" elsewhere, so a text folded a piece at a time and a quote folded
 * whole would disagree. Both are folded to "σ".
 */
const fold = (text: string): string => normalizeForQuote(text).replace(/ς/g, "σ");

/**
 * Where a quote is in a text, by the same folding the quote check uses
 * (`normalizeForQuote`), as a range of the original text; null when it is
 * not there. Folding is applied one character with its combining marks at a
 * time, so a page that spells "é" as "e" and a combining accent is found as
 * the check finds it, and every folded unit maps back to its character.
 * A character whose folded form starts with white space (a space with a
 * combining mark, or a spacing accent such as "´") keeps that space: folded
 * alone, it would be trimmed away.
 */
export function locateQuote(text: string, quote: string): { start: number; end: number } | null {
  const needle = fold(quote);
  if (needle.length === 0) return null;
  let folded = "";
  /** For each folded unit, where its character starts and ends in `text`. */
  const origin: number[] = [];
  const ends: number[] = [];
  let space = true;
  for (const { segment, index } of GRAPHEMES.segment(text)) {
    const end = index + segment.length;
    const composed = segment.normalize("NFKC");
    const lead = /^\s+/.exec(composed)?.[0] ?? "";
    const rest = composed.slice(lead.length);
    for (const unit of `${lead ? " " : ""}${rest ? fold(rest) || rest : ""}`) {
      if (unit === " ") {
        if (!space) {
          folded += " ";
          origin.push(index);
          ends.push(end);
        }
        space = true;
        continue;
      }
      // One entry per UTF-16 unit, as `indexOf` counts them.
      for (let k = 0; k < unit.length; k++) {
        folded += unit[k];
        origin.push(index);
        ends.push(end);
      }
      space = false;
    }
  }
  const at = folded.indexOf(needle);
  if (at < 0) return null;
  return { start: origin[at], end: ends[at + needle.length - 1] };
}
