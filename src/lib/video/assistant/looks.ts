/**
 * What the assistant and automatic direction read of the Creative Library
 * (#615): the transitions and effects that can be drawn, a shortlist of them,
 * and the editing techniques the library knows, which are made with the
 * ordinary changes. What cannot be made here is never offered.
 */
import { looksInWords, looksOf, shortlist, type Looks } from "@/lib/video/picture/catalogue";
import { listTechniques } from "../motion/technique-store";
import type { LibraryTechnique } from "../motion/library-types";
import { flat } from "./draft";

export interface CreativeLibrary {
  looks: Looks;
  /** Decisions of an editor that can be made with the changes there are, each with how. */
  techniques: ReadonlyArray<{ name: string; summary: string; how: string; useWhen: string; avoidWhen: string }>;
}

const TECHNIQUES_READ = 16;

export function creativeLibraryOf(all: readonly LibraryTechnique[]): CreativeLibrary {
  return {
    looks: looksOf(all),
    techniques: [...all].sort((a, b) => Number(b.favourite) - Number(a.favourite)).flatMap((t) => (t.works?.how ? [{ name: t.name, summary: t.summary, how: t.works.how, useWhen: t.use.useWhen, avoidWhen: t.use.avoidWhen }] : [])),
  };
}

export const readCreativeLibrary = async (): Promise<CreativeLibrary> => creativeLibraryOf(await listTechniques().catch(() => []));

/** The library as it is read for some words; `used` are the looks the video has, read whatever they are. */
export function libraryInWords({ looks, techniques }: CreativeLibrary, about: string, used: ReadonlySet<string> = new Set()): string {
  const editing = techniques.slice(0, TECHNIQUES_READ).map((t) => `- ${flat(t.name)}: ${flat(t.summary)} How: ${flat(t.how)} For: ${flat(t.useWhen)} Not: ${flat(t.avoidWhen)}`);
  return `${looksInWords(shortlist(looks, about, { keep: used }))}${editing.length > 0 ? `\nEDITING TECHNIQUES LEARNED, made with the other changes\n${editing.join("\n")}` : ""}`;
}
