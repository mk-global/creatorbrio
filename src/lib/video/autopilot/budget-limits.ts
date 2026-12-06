/**
 * An automatic production run's budget limits, in estimated US dollars of
 * model spend. Kept apart from the controller, which only the server loads,
 * so the Studio's form and panel use the same values the routes enforce.
 */
// A narrated run (#345) reserves each call's cap before it starts: research and its
// searches, a verification per claim, the script and its line revisions. Spend is
// usually far below this; the cap is what lets those reservations fit.
export const DEFAULT_BUDGET_USD = 8;
export const MAX_BUDGET_USD = 50;

/**
 * The largest narration cap a person may set, in characters (#348). There is
 * no default: nothing is narrated until the person chooses a cap, because
 * narration spends their provider's credits.
 */
export const MAX_NARRATION_CHARACTERS = 200_000;
