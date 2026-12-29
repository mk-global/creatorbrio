/**
 * An automatic production run's budget limits, in estimated US dollars of
 * model spend. Kept apart from the controller, which only the server loads,
 * so the Studio's form and panel use the same values the routes enforce.
 */
// A narrated run (#345) reserves each call's cap before it starts: research and its
// searches, a verification per claim, the script and its line revisions. Spend is
// usually far below this; the cap is what lets those reservations fit.
export const DEFAULT_BUDGET_USD = 8;
export const MAX_BUDGET_USD = 100;

/**
 * The largest narration cap a person may set, in characters (#348). Through
 * the API a run without a cap is silent; `narration: true` without a figure
 * takes `defaultNarrationCharacters` for its length (#498), which the Studio
 * sends when narration is on and states before a paid voice is used.
 */
export const MAX_NARRATION_CHARACTERS = 200_000;

/**
 * The speaking pace the narration allowance assumes, in words per minute: the
 * pipeline's own default (`DEFAULT_WPM` in `scene-length.ts`, which only the
 * server loads; a test keeps the two equal).
 */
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

/** The pictures of a finished video a look at it was measured with: a video of about eight minutes. */
const PICTURES_MEASURED = 325;

/**
 * What a look at a finished video may cost (#601), from what one of the usual length may (`capUsd`): it reads a picture
 * every second or two, so its cost follows how many it is shown, and a longer video looked at under the same limit would
 * be read half-way. Never less than the limit it grows from.
 */
export function lookCapUsd(capUsd: number, pictures: number): number {
  return Math.round(capUsd * Math.max(1, pictures / PICTURES_MEASURED) * 100) / 100;
}
