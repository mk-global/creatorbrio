/** How other screens hand something to a conversation with Claude (#634). */

/** Where a conversation about something begins, by its id in the workspace. */
export const withClaude = (id: string): string => `/claude?item=${encodeURIComponent(id)}`;

/** The draft of a conversation that has not begun. */
export const NEW_DRAFT = "new";
