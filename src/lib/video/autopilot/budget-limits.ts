/**
 * An automatic production run's budget limits, in estimated US dollars of
 * model spend. Kept apart from the controller, which only the server loads,
 * so the Studio's form and panel use the same values the routes enforce.
 */
export const DEFAULT_BUDGET_USD = 2;
export const MAX_BUDGET_USD = 50;
