/**
 * A creator's rules for their videos (#622): what must hold, what they prefer
 * and what is only an idea, in their own words, each with a figure where the
 * video can be measured against one. They live with the brand
 * (`playbook.rules`) and a video may have its own beside them. None is built
 * in: a brand without rules has none.
 *
 * Pure and for the page too.
 */
import type { UsageReport } from "@/lib/video/usage/types";
import { RULE_MEASURES, RULE_STRENGTHS, type DirectionRule, type RuleMeasure, type RuleStrength } from "@/types/playbook";

export const RULE_LIMITS = { rules: 40, text: 400 } as const;

export const STRENGTH_LABELS: Record<RuleStrength, string> = { must: "Must", prefer: "Prefer", idea: "Idea" };
export const MEASURE_LABELS: Record<RuleMeasure, string> = {
  narration: "The narrator speaks",
  dialogue: "The film's own dialogue",
  narration_of_speech: "The narrator's share of what is said",
  no_speech: "Nobody speaks",
  stills: "Still pictures on screen",
  graphics: "Motion graphics on screen",
};

/** What nobody can see in a text. The joiners U+200C and U+200D are not among them: Persian, Hindi and many emoji are written with them. */
const UNSEEN = /[\u0000-\u0009\u000b-\u001f\u007f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069]/;
const percent = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;

/** What is wrong with a list of rules, in words, or null. */
export function rulesProblem(value: unknown): string | null {
  if (!Array.isArray(value) || value.length > RULE_LIMITS.rules) return `rules must be a list of at most ${RULE_LIMITS.rules}`;
  const ids = new Set<string>();
  for (const [i, r] of value.entries()) {
    const which = `rule ${i + 1}`;
    if (typeof r !== "object" || r === null || Array.isArray(r)) return `${which} must be an object`;
    const { id, text, strength, measure, ...rest } = r as Record<string, unknown>;
    if (Object.keys(rest).length > 0) return `${which} has a field that is not known: ${Object.keys(rest)[0]}`;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) return `${which} needs an id of its own`;
    ids.add(id);
    if (typeof text !== "string" || text.trim() === "" || [...text].length > RULE_LIMITS.text) return `${which} must be 1 to ${RULE_LIMITS.text} characters`;
    if (UNSEEN.test(text)) return `${which} holds a character that cannot be seen, which often comes with pasted text: type it again`;
    if (!(RULE_STRENGTHS as readonly unknown[]).includes(strength)) return `${which} must be one of: ${RULE_STRENGTHS.join(", ")}`;
    if (measure === undefined) continue;
    if (typeof measure !== "object" || measure === null || Array.isArray(measure)) return `${which} has a measure that cannot be read`;
    const { what, min, max, ...more } = measure as Record<string, unknown>;
    if (Object.keys(more).length > 0 || !(RULE_MEASURES as readonly unknown[]).includes(what)) return `${which} measures something that is not known`;
    if ((min === undefined && max === undefined) || (min !== undefined && !percent(min)) || (max !== undefined && !percent(max)) || (min !== undefined && max !== undefined && (min as number) > (max as number))) {
      return `${which} needs a lowest or a highest share, in whole percents`;
    }
  }
  return null;
}

/** A rule's figure in words: "90% or more". */
export function measureInWords({ what, min, max }: NonNullable<DirectionRule["measure"]>): string {
  const range = min !== undefined && max !== undefined ? `${min}% to ${max}%` : min !== undefined ? `${min}% or more` : `${max}% at most`;
  return `${MEASURE_LABELS[what]}: ${range}`;
}

/** The shares a rule can be about, in percents of the video as it is measured. */
export function sharesOf(report: Pick<UsageReport, "durationFrames" | "sound" | "withoutSpeech" | "picture">): Record<RuleMeasure, number> {
  const of = (frames: number, all = report.durationFrames) => (all > 0 ? (100 * frames) / all : 0);
  const { narrator, dialogue } = report.sound;
  return {
    narration: of(narrator.frames),
    dialogue: of(dialogue.frames),
    narration_of_speech: of(narrator.frames, narrator.frames + dialogue.frames),
    no_speech: of(report.withoutSpeech.frames),
    stills: of(report.picture.stills.frames),
    graphics: of(report.picture.graphics.frames),
  };
}

/** Whether a measured share keeps to a rule; half a percent is nothing anybody set. */
export const keepsTo = ({ min, max }: { min?: number; max?: number }, share: number): boolean => share >= (min ?? 0) - 0.5 && share <= (max ?? 100) + 0.5;
