"use client";

import { useCallback, useState } from "react";

import { ASSISTANT_LIMITS } from "@/lib/video/assistant/types";

/** The words last highlighted in a panel, in its text or in one of its fields, until they are used or cleared (#556). */
export function useHighlight() {
  const [words, setWords] = useState<string | null>(null);
  const onSelect = useCallback(() => {
    const field = document.activeElement;
    const inField = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) : "";
    const said = (inField || (document.getSelection()?.toString() ?? "")).replace(/\s+/g, " ").trim().slice(0, ASSISTANT_LIMITS.words);
    // Highlighting nothing afterwards, as a click elsewhere does, keeps what was highlighted: the person is on their way to ask.
    if (said.length > 1) setWords(said);
  }, []);
  const clear = useCallback(() => setWords(null), []);
  return { words, onSelect, clear };
}
