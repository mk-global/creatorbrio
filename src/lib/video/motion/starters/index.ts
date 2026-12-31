/**
 * The starter collection (#528): a few graphics to begin from, written in the
 * same format anyone's are (`types.ts`), put into the library once and then
 * the person's to change or delete. They are examples of the format, not a set
 * the assistant chooses from: it writes designs of its own. Automatic
 * production chooses from the whole library, so together they cover what
 * telling a story most often needs (#589), also where there is no film (#615).
 */
import type { MotionEditorial } from "../library-types";
import type { MotionDesign } from "../types";
import { beforeAfter } from "./comparison";
import { breathing } from "./breathing";
import { buildingList } from "./building-list";
import { characterIntro } from "./character-intro";
import { decisiveWords } from "./decisive-words";
import { lowerThird } from "./lower-third";
import { partTitle } from "./part-title";
import { question } from "./question";
import { quote } from "./quote";
import { route } from "./route";
import { statistic } from "./statistic";
import { timeJump } from "./time-jump";
import { timeline } from "./timeline";
import { twoAmounts } from "./two-amounts";
import { twoEvents } from "./two-events";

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

export const STARTERS: readonly Starter[] = [characterIntro, timeline, beforeAfter, breathing, lowerThird, quote, statistic, partTitle, question, decisiveWords, timeJump, twoEvents, twoAmounts, route, buildingList];
