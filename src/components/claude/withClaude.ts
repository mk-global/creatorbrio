/** How other screens hand something to a conversation with Claude (#634), and the words that were not sent yet. */

/** Where a conversation about something begins, by its id in the workspace. */
export const withClaude = (id: string): string => `/claude?item=${encodeURIComponent(id)}`;

/** The draft of a conversation that has not begun. */
export const NEW_DRAFT = "new";

const draftKey = (key: string) => `creatorbrio:claude-draft:${key}`;
export const readDraft = (key: string): string => {
  try {
    return window.sessionStorage.getItem(draftKey(key)) ?? "";
  } catch {
    return "";
  }
};
/** Keeps words that were not sent yet, for as long as the tab is open. */
export const writeDraft = (key: string, text: string): void => {
  try {
    if (text) window.sessionStorage.setItem(draftKey(key), text);
    else window.sessionStorage.removeItem(draftKey(key));
  } catch {
    // Storage may be unavailable; the words then last for this page only.
  }
};
