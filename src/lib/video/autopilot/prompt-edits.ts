/**
 * A prompt made from another by exact replacements (#601). A video made before
 * the new rules is asked in exactly the words it always was, so those words
 * stay where they are, and what is asked differently reads as a list of
 * changes to them. Pure.
 */

/** `prompt` with each passage replaced, in order. One that is not there exactly once is a mistake in the code, found as the module loads and not in what a model is told. */
export function edited(prompt: string, changes: ReadonlyArray<readonly [from: string, to: string]>): string {
  return changes.reduce((text, [from, to]) => {
    const at = text.indexOf(from);
    if (from === "" || at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`a prompt no longer holds this passage exactly once: ${from.slice(0, 80)}`);
    return text.slice(0, at) + to + text.slice(at + from.length);
  }, prompt);
}
