/** The most one video may use, and what its narration is expected to. Free of server imports: the Studio states the same values the routes enforce. */

export const MAX_BUDGET_USD = 100;

/**
 * The largest narration cap a person may set, in characters (#348). Through
 * the API a run without a cap is silent; `narration: true` without a figure
 * takes `defaultNarrationCharacters` for its length (#498), which the Studio
 * sends when narration is on and states before a paid voice is used.
 */
export const MAX_NARRATION_CHARACTERS = 200_000;

/** The speaking pace the narration allowance assumes, in words per minute. */
export const ALLOWANCE_WPM = 150;

/** Characters per narrated word, counting the space after it. */
const CHARACTERS_PER_WORD = 6;

/** Full narrations of the target length the allowance holds, so revised lines can be narrated again (#498). */
const NARRATIONS_ALLOWED = 3;

/** The characters one full narration of a video `seconds` long is expected to use, rounded up to a hundred. */
export function narrationEstimate(seconds: number): number {
  return Math.ceil((seconds * (ALLOWANCE_WPM / 60) * CHARACTERS_PER_WORD) / 100) * 100;
}

/**
 * The narration cap a run takes when the person turns narration on without
 * choosing a figure (#498): room for three full narrations of the target
 * length. A local engine charges nothing, so for it the cap only switches
 * narration on; a paid engine is held to it as to any cap the person sets.
 */
export function defaultNarrationCharacters(seconds: number): number {
  return Math.min(MAX_NARRATION_CHARACTERS, narrationEstimate(seconds) * NARRATIONS_ALLOWED);
}
