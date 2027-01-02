/** What is read of the Creative Library for a video (#615): the transitions and effects that can be drawn, and the editing techniques it knows. What cannot be made here is never offered. */
import { looksOf, type Looks } from "@/lib/video/picture/catalogue";
import type { LibraryTechnique } from "../motion/library-types";

export interface CreativeLibrary {
  looks: Looks;
  /** Decisions of an editor that can be made with the changes there are, each with how. */
  techniques: ReadonlyArray<{ name: string; summary: string; how: string; useWhen: string; avoidWhen: string }>;
}

export function creativeLibraryOf(all: readonly LibraryTechnique[]): CreativeLibrary {
  return {
    looks: looksOf(all),
    techniques: [...all].sort((a, b) => Number(b.favourite) - Number(a.favourite)).flatMap((t) => (t.works?.how ? [{ name: t.name, summary: t.summary, how: t.works.how, useWhen: t.use.useWhen, avoidWhen: t.use.avoidWhen }] : [])),
  };
}
