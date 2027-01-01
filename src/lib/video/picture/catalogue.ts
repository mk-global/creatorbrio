/**
 * The transitions and effects a video can use (#615): those every library
 * begins with, and the learned techniques that were written as a recipe. What
 * a model reads of them is short and bounded however large the library grows:
 * the ones whose words answer what is asked, those the person starred, and of
 * the rest some of every kind, because what is wanted is often said in other
 * words than the library's.
 */
import type { PictureRecipe } from "@/types/picture";
import { shortlisted } from "@/lib/video/shortlist";
import { STARTERS } from "./starters";

export interface Look {
  id: string;
  name: string;
  summary: string;
  useWhen: string;
  avoidWhen: string;
  mood: readonly string[];
  energy: string;
  recipe: PictureRecipe;
  /** Learned from a video, and not one the library began with. */
  learned?: true;
  favourite?: true;
}
export type Looks = ReadonlyMap<string, Look>;

/** What a learned technique must have to be a look. */
export interface LearnedLook {
  id: string;
  name: string;
  summary: string;
  use: { useWhen: string; avoidWhen: string; mood: readonly string[]; energy: string };
  favourite: boolean;
  works?: { recipe?: PictureRecipe };
}

export function looksOf(learned: readonly LearnedLook[] = []): Looks {
  const own = learned.flatMap((t): Look[] => (t.works?.recipe ? [{ id: t.id, name: t.name, summary: t.summary, useWhen: t.use.useWhen, avoidWhen: t.use.avoidWhen, mood: t.use.mood, energy: t.use.energy, recipe: t.works.recipe, learned: true, ...(t.favourite ? { favourite: true as const } : {}) }] : []));
  return new Map([...STARTERS.map((s): Look => ({ ...s, name: s.recipe.name })), ...own].map((l) => [l.id, l]));
}

/** The most looks one request reads. */
export const LOOKS_READ = 56;

/** The looks to read for some words, at most `most`; `keep` are read whatever they are. */
export function shortlist(looks: Looks, words: string, { most = LOOKS_READ, keep = new Set<string>() }: { most?: number; keep?: ReadonlySet<string> } = {}): Look[] {
  return shortlisted([...looks.values()], words, {
    most,
    says: (l) => [l.name, l.summary, l.useWhen, l.mood.join(" ")].join(" "),
    kind: ({ recipe, energy }) => [recipe.kind, recipe.kind === "transition" ? recipe.mix.shape : recipe.region ? "region" : "whole", energy].join(" "),
    worth: (l) => (keep.has(l.id) ? Infinity : l.favourite ? 2 : 0),
  });
}

const line = (text: string) => text.replace(/\s+/g, " ").trim();

/** Whether an effect is about one place in the picture, which must then be found in it. */
export const wantsPlace = (recipe: PictureRecipe): boolean => recipe.kind === "effect" && (recipe.region !== undefined || ["zoom", "x", "y"].some((c) => c in recipe.layer.channels));
/** Whether it means nothing without that place. */
export const needsPlace = (recipe: PictureRecipe): boolean => recipe.kind === "effect" && recipe.region !== undefined;

/** The looks as a model reads them, one line each. */
export function looksInWords(looks: readonly Look[]): string {
  const of = (kind: PictureRecipe["kind"]) =>
    looks
      .filter((l) => l.recipe.kind === kind)
      .map((l) => `- ${l.id}: ${line(l.name)}${l.recipe.kind === "transition" ? ` (${l.recipe.seconds} s, ${l.energy})` : ` (${l.energy}${needsPlace(l.recipe) ? '; needs "at"' : ""})`}. ${line(l.summary)} For: ${line(l.useWhen)} Not: ${line(l.avoidWhen)}`)
      .join("\n");
  return `TRANSITIONS\n${of("transition")}\nEFFECTS ON THE FILM\n${of("effect")}`;
}
