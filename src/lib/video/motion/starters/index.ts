/**
 * The starter collection (#528): a few graphics to begin from, written in the
 * same format anyone's are (`types.ts`), put into the library once and then
 * the person's to change or delete. They are examples of the format, not a set
 * the assistant chooses from: it writes designs of its own.
 */
import type { MotionEditorial } from "../library-types";
import type { MotionDesign } from "../types";
import { beforeAfter } from "./comparison";
import { breathing } from "./breathing";
import { characterIntro } from "./character-intro";
import { lowerThird } from "./lower-third";
import { quote } from "./quote";
import { statistic } from "./statistic";
import { timeline } from "./timeline";

export interface Starter {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  editorial: MotionEditorial;
  design: MotionDesign;
}

/** Raised when the starters' own designs are put right, so a library that took them as they were gets them once more. */
export const STARTERS_VERSION = 2;

export const STARTERS: readonly Starter[] = [characterIntro, timeline, beforeAfter, breathing, lowerThird, quote, statistic];
