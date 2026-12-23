/**
 * What a video's story is, as its writer decided it before writing (#515):
 * one rule set for the writer's answer and the production's admission. Pure.
 */
import { BEAT_LINKS, PICTURE_KINDS, type StoryPlan } from "@/types/production";

export const STORY_PLAN_LIMITS = { text: 300, beatsMin: 2, beats: 12, pictures: 6 } as const;

const CONTROL = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).every((k) => keys.includes(k));
const said = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= STORY_PLAN_LIMITS.text && !CONTROL.test(v);

/** What is wrong with a stored story plan, or null when it is one. */
export function storyPlanProblem(value: unknown): string | null {
  if (!isRecord(value) || !only(value, ["question", "angle", "beats", "ending", "pictures"])) return "a story plan is { question, angle, beats, ending, pictures? }";
  if (!said(value.question) || !said(value.angle) || !said(value.ending)) return `a story plan's question, angle and ending are each 1 to ${STORY_PLAN_LIMITS.text} characters`;
  const { beats, pictures } = value;
  if (!Array.isArray(beats) || beats.length < STORY_PLAN_LIMITS.beatsMin || beats.length > STORY_PLAN_LIMITS.beats) return `a story plan has ${STORY_PLAN_LIMITS.beatsMin} to ${STORY_PLAN_LIMITS.beats} beats`;
  if (!beats.every((b) => isRecord(b) && only(b, ["beat", "link"]) && said(b.beat) && (BEAT_LINKS as readonly unknown[]).includes(b.link))) return "a beat is { beat, link }";
  if (pictures === undefined) return null;
  if (!Array.isArray(pictures) || pictures.length < 1 || pictures.length > STORY_PLAN_LIMITS.pictures) return `a story plan names 1 to ${STORY_PLAN_LIMITS.pictures} pictures, or none`;
  return pictures.every((p) => isRecord(p) && only(p, ["kind", "shows"]) && said(p.shows) && (PICTURE_KINDS as readonly unknown[]).includes(p.kind)) ? null : "a picture is { kind, shows }";
}

/**
 * The plan in a writer's answer, trimmed, or null when it is missing or not
 * one: a script is never refused for its plan, which says what the script is
 * about and changes none of it.
 */
export function storyPlanFrom(value: unknown): StoryPlan | null {
  if (!isRecord(value)) return null;
  const trim = (v: unknown) => (typeof v === "string" ? v.trim() : v);
  const list = (v: unknown, key: string) => (Array.isArray(v) ? v.map((x) => (isRecord(x) ? { ...x, [key]: trim(x[key]) } : x)) : v);
  const pictures = list(value.pictures, "shows");
  const plan = {
    question: trim(value.question),
    angle: trim(value.angle),
    beats: list(value.beats, "beat"),
    ending: trim(value.ending),
    ...(Array.isArray(pictures) && pictures.length > 0 ? { pictures } : {}),
  };
  return storyPlanProblem(plan) === null ? (plan as StoryPlan) : null;
}

/** The plan as a model is asked for it. */
export const STORY_PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["question", "angle", "beats", "ending"],
  properties: {
    question: { type: "string", maxLength: STORY_PLAN_LIMITS.text },
    angle: { type: "string", maxLength: STORY_PLAN_LIMITS.text },
    beats: {
      type: "array",
      minItems: STORY_PLAN_LIMITS.beatsMin,
      maxItems: STORY_PLAN_LIMITS.beats,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["beat", "link"],
        properties: { beat: { type: "string", maxLength: STORY_PLAN_LIMITS.text }, link: { type: "string", enum: [...BEAT_LINKS] } },
      },
    },
    ending: { type: "string", maxLength: STORY_PLAN_LIMITS.text },
    pictures: {
      type: "array",
      maxItems: STORY_PLAN_LIMITS.pictures,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "shows"],
        properties: { kind: { type: "string", enum: [...PICTURE_KINDS] }, shows: { type: "string", maxLength: STORY_PLAN_LIMITS.text } },
      },
    },
  },
} as const;
