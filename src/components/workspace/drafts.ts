/** Words a person wrote and did not send or save yet, for as long as the tab is open. */
const draftKey = (key: string) => `creatorbrio:draft:${key}`;
export const readDraft = (key: string): string => {
  try {
    return window.sessionStorage.getItem(draftKey(key)) ?? "";
  } catch {
    return "";
  }
};
export const writeDraft = (key: string, text: string): void => {
  try {
    if (text) window.sessionStorage.setItem(draftKey(key), text);
    else window.sessionStorage.removeItem(draftKey(key));
  } catch {
    // Storage may be unavailable; the words then last for this page only.
  }
};
