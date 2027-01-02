"use client";

import { useCallback, useState } from "react";

import { DIRECTOR_LIMITS } from "@/lib/video/director/types";

/** The words last highlighted in the story, in its text or in one of its fields, until they are used or cleared (#556): they go along with what the person asks next. */
export function useHighlight() {
  const [words, setWords] = useState<string | null>(null);
  const onSelect = useCallback(() => {
    const field = document.activeElement;
    const inField = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) : "";
    const said = (inField || (document.getSelection()?.toString() ?? "")).replace(/\s+/g, " ").trim().slice(0, DIRECTOR_LIMITS.words);
    // Highlighting nothing afterwards, as a click elsewhere does, keeps what was highlighted: the person is on their way to ask.
    if (said.length > 1) setWords(said);
  }, []);
  const clear = useCallback(() => setWords(null), []);
  return { words, onSelect, clear };
}
