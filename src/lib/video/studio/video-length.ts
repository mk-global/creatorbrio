/**
 * How long a video is (#558): the quick choices each platform offers (#345),
 * a length typed in minutes and seconds, and the shortest and longest it may
 * run in place of the usual spread. What was chosen is read in one place, for
 * the panel, the estimate and the start request alike, and a length that
 * cannot be used is refused with the platform's range in words, never
 * replaced by another.
 */
import { aimedSeconds, durationRange, leastRangeWidth, rangeProblem, targetForDuration, type SecondsRange } from "@/lib/video/production/new-production";
import type { VideoFormat } from "./creation-prefs";

/** The quick choices per format, in seconds, shortest first, inside the range the server accepts (#345). */
export const LENGTHS: Record<VideoFormat, ReadonlyArray<{ seconds: number; label: string }>> = {
  youtube: [
    { seconds: 60, label: "About 1 minute" },
    { seconds: 180, label: "About 3 minutes" },
    { seconds: 300, label: "About 5 minutes" },
    { seconds: 600, label: "About 10 minutes" },
    { seconds: 900, label: "About 15 minutes" },
    { seconds: 1_200, label: "About 20 minutes" },
    { seconds: 1_800, label: "About 30 minutes" },
  ],
  "instagram-reel": [
    { seconds: 30, label: "About 30 seconds" },
    { seconds: 60, label: "About 60 seconds" },
    { seconds: 90, label: "About 90 seconds" },
  ],
};

/** The length each format starts on. */
export const DEFAULT_LENGTH: Record<VideoFormat, number> = { youtube: 600, "instagram-reel": 60 };

/** Minutes and seconds as typed; an empty one counts as none. */
export interface TypedTime {
  minutes: string;
  seconds: string;
}

export interface LengthChoice {
  /** The length is left to Claude (#622); what else is chosen here then counts for nothing. */
  open?: boolean;
  /** The quick choice or the length remembered; null is the format's default. */
  seconds: number | null;
  /** The length typed instead of a quick choice. */
  typedLength?: TypedTime | null;
  /** The shortest and longest length typed instead of the usual spread. */
  typedRange?: { atLeast: TypedTime; atMost: TypedTime } | null;
}

/**
 * The length asked for, the shortest and longest it may run, and `aim`, the
 * length the script is written to, which the estimate and the balance follow
 * (`aimedSeconds`); or what is wrong with it, with the length when only its
 * range cannot be used.
 */
export type ChosenLength =
  | { problem: null; seconds: number; range: SecondsRange; aim: number }
  | { problem: { on: "length" | "range"; message: string }; seconds: number | null; range: null; aim: null };

/** A length in words: "45 seconds", "1 minute", "7 minutes 30 seconds". */
export function durationWords(total: number): string {
  if (total < 120 && total !== 60) return `${total} ${total === 1 ? "second" : "seconds"}`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const words = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return seconds === 0 ? words : `${words} ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}

/** Two lengths in words: "15 to 90 seconds", "30 seconds to 30 minutes". */
export function rangeWords({ min, max }: SecondsRange): string {
  return max < 120 && max !== 60 ? `${min} to ${max} seconds` : `${durationWords(min)} to ${durationWords(max)}`;
}

const formatRule = (format: VideoFormat) => `${format === "youtube" ? "A YouTube video" : "An Instagram Reel"} can be ${rangeWords(durationRange(format))} long.`;

export function typedTime(total: number): TypedTime {
  return { minutes: String(Math.floor(total / 60)), seconds: String(total % 60) };
}

/** The whole seconds typed, or null when nothing was, or something other than whole numbers. */
export function readTime({ minutes, seconds }: TypedTime): number | null {
  const parts = [minutes.trim(), seconds.trim()];
  if (parts.every((p) => p === "") || !parts.every((p) => /^\d{0,5}$/.test(p))) return null;
  return Number(parts[0]) * 60 + Number(parts[1]);
}

/** What was chosen, or what is wrong with it in the creator's words. */
export function chosenLength(format: VideoFormat, choice: LengthChoice): ChosenLength {
  const refuse = (on: "length" | "range", message: string, seconds: number | null = null): ChosenLength => ({ seconds, range: null, aim: null, problem: { on, message } });
  const seconds = choice.typedLength ? readTime(choice.typedLength) : (choice.seconds ?? DEFAULT_LENGTH[format]);
  if (seconds === null) return refuse("length", `Type the length in whole minutes and seconds. ${formatRule(format)}`);
  const ask = durationRange(format);
  if (seconds < ask.min || seconds > ask.max) return refuse("length", `${durationWords(seconds)} is too ${seconds < ask.min ? "short" : "long"}. ${formatRule(format)}`);
  if (!choice.typedRange) {
    const usual = targetForDuration(format, seconds);
    return { seconds, range: { min: usual.min / 1000, max: usual.max / 1000 }, aim: seconds, problem: null };
  }
  const min = readTime(choice.typedRange.atLeast);
  const max = readTime(choice.typedRange.atMost);
  if (min === null || max === null) return refuse("range", "Type the shortest and the longest in whole minutes and seconds, or use the usual range.", seconds);
  switch (rangeProblem(format, seconds, { min, max })) {
    case "format":
      return refuse("range", `The shortest and the longest have to fit too. ${formatRule(format)}`, seconds);
    case "length":
      return refuse("range", `The length you chose, ${durationWords(seconds)}, has to be between the shortest and the longest.`, seconds);
    case "narrow":
      return refuse("range", `Leave at least ${durationWords(leastRangeWidth(seconds))} between the shortest and the longest, so the script can be written to fit.`, seconds);
    default:
      return { seconds, range: { min, max }, aim: aimedSeconds(seconds, { min, max }), problem: null };
  }
}
