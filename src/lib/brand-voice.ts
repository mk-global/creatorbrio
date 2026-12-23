import type { BrandNarration, BrandNarrationDirection } from "@/types/brand";
import { NARRATION_ENGINES, type NarrationEngineName, type NarrationTone } from "@/types/production";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import { NARRATION_MODEL_PATTERN } from "@/lib/video/production/shape-narration";
import { ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_MODELS, ELEVENLABS_V4_MODEL, LOCAL_DEFAULT_MODEL, usesDialogue } from "@/lib/video/narration/models";

/**
 * The Brands screen's narration voice (#366): a brand's narration default as
 * the form shows it, and the narration the form saves. The server holds the
 * same rules (`pickBrandNarration`); this says what is wrong before saving and
 * never sends a voice that would not save. No provider is asked: the voice id
 * is typed, as ElevenLabs or the local speech server names it, so no key ever
 * reaches the browser. Either engine can be chosen; whether it is set up on
 * this computer is the installation's question, answered when a video is
 * narrated (#349).
 *
 * What the form does not show (pronunciations, pitch shift) is kept as the
 * brand stores it. A form that changed nothing gives back the stored
 * narration itself, so the save is no change to it and is not checked again.
 */

export type VoiceEnergy = NonNullable<BrandNarrationDirection["energy"]>;

export interface VoiceForm {
  engine: NarrationEngineName;
  voiceId: string;
  model: string;
  /** The speaking rate as typed, empty for the engine's normal pace. */
  rate: string;
  /** Empty: the engine's normal delivery. */
  energy: VoiceEnergy | "";
  /** The tone a section opens in when its script gives none; empty for the voice's own. */
  tone: NarrationTone | "";
  /** What the creator calls the voice (#512); shown, never sent. */
  voiceName?: string;
  /** A model the list does not name is being typed. */
  otherModel?: boolean;
}

export type VoiceField = "voiceId" | "model" | "rate";

/** The form's fields for a brand's stored narration default, or an empty form, which starts on the model recommended for a new voice (#510). A stored voice without a model keeps none. */
export function voiceFormOf(stored: BrandNarration | undefined): VoiceForm {
  return {
    engine: stored?.engine ?? "elevenlabs",
    voiceId: stored?.voiceId ?? "",
    model: stored ? (stored.model ?? "") : ELEVENLABS_V4_MODEL,
    rate: stored?.direction?.rate === undefined ? "" : String(stored.direction.rate),
    energy: stored?.direction?.energy ?? "",
    tone: stored?.direction?.tone ?? "",
    ...(stored?.voiceName ? { voiceName: stored.voiceName } : {}),
  };
}

/** The form on another engine: the model stored for it, else the one recommended for a new voice, since a model belongs to one engine (#510). */
export function withEngine(form: VoiceForm, engine: NarrationEngineName, stored: BrandNarration | undefined): VoiceForm {
  return { ...form, engine, model: stored?.engine === engine ? (stored.model ?? "") : engine === "elevenlabs" ? ELEVENLABS_V4_MODEL : "", otherModel: false };
}

/** Whether the form's voice is narrated by Eleven v4, which takes a tone and has no speaking rate. */
export const isV4 = (form: Pick<VoiceForm, "engine" | "model">): boolean => form.engine === "elevenlabs" && usesDialogue(form.model.trim());

/** What the model list shows as chosen: a model it names, "" for a stored voice without one, or "other" for one typed. */
export function modelChoice(form: VoiceForm): string {
  const model = form.model.trim();
  if (form.otherModel) return "other";
  return model === "" || ELEVENLABS_MODELS.some((m) => m.id === model) ? model : "other";
}

export const TONE_LABELS: Record<NarrationTone, string> = { curious: "Curious", warm: "Warm", amused: "Amused", dry: "Dry", reflective: "Reflective", serious: "Serious", tense: "Tense" };

/** Short enough for the half-width select, and true whether or not it is set up; the form says below it what the local engine needs (`BrandVoiceFields`). */
export const ENGINE_LABELS: Record<NarrationEngineName, string> = {
  elevenlabs: "ElevenLabs",
  local: "Local engine (on this computer)",
};

/** Whether an engine applies a delivery's energy, as its declared capabilities say (`NARRATION_CAPABILITIES` on the server, #349). */
export const APPLIES_ENERGY: Record<NarrationEngineName, boolean> = { elevenlabs: true, local: false };

const DEFAULT_MODELS: Record<NarrationEngineName, string> = { elevenlabs: ELEVENLABS_DEFAULT_MODEL, local: LOCAL_DEFAULT_MODEL };

/** The model a voice with none uses, for the engine named (`DEFAULT_NARRATION_MODELS` on the server). */
export function defaultModelOf(engine: NarrationEngineName): string {
  return DEFAULT_MODELS[engine];
}

export const RATE_RANGE = { min: 0.8, max: 1.25 } as const;

/** What is wrong with each field the person typed, in words to show beside it; empty when the form can be saved. */
export function voiceProblems(form: VoiceForm): Partial<Record<VoiceField, string>> {
  const problems: Partial<Record<VoiceField, string>> = {};
  const voiceId = form.voiceId.trim();
  const model = form.model.trim();
  const rate = form.rate.trim();
  if (voiceId !== "" && !ID_PATTERN.test(voiceId)) problems.voiceId = "Use the voice ID as your provider shows it: letters, digits, - or _, at most 64 characters.";
  if (model !== "" && !NARRATION_MODEL_PATTERN.test(model)) problems.model = "Use a model name of letters, digits, '.', '-' or '_', at most 64 characters.";
  if (rate !== "") {
    const n = Number(rate);
    if (!Number.isFinite(n) || n < RATE_RANGE.min || n > RATE_RANGE.max) problems.rate = `Use a rate from ${RATE_RANGE.min} to ${RATE_RANGE.max}; 1 is the voice's normal pace.`;
  }
  // A model chosen from the list is not a voice being entered: the list has no empty choice, so clearing the voice ID alone removes the voice.
  const typedModel = model !== "" && !(form.engine === "elevenlabs" && ELEVENLABS_MODELS.some((m) => m.id === model));
  if (voiceId === "" && (typedModel || rate !== "" || form.energy !== "" || form.tone !== "")) problems.voiceId = "Enter a voice ID, or clear the other narration fields.";
  return problems;
}

/**
 * The narration to save: undefined when the brand stores none and the form is
 * empty (nothing to change), null to remove the stored one, or the voice. The
 * stored narration itself when the form changed none of its fields. Not ok
 * when a field is wrong (see `voiceProblems`).
 */
export function narrationFromForm(form: VoiceForm, stored: BrandNarration | undefined): { ok: true; narration: BrandNarration | null | undefined } | { ok: false } {
  if (Object.keys(voiceProblems(form)).length > 0 || !NARRATION_ENGINES.includes(form.engine)) return { ok: false };
  const voiceId = form.voiceId.trim();
  if (voiceId === "") return { ok: true, narration: stored === undefined ? undefined : null };
  const narration: BrandNarration = { engine: form.engine, voiceId };
  const voiceName = form.voiceName?.trim() ?? "";
  if (voiceName !== "") narration.voiceName = voiceName;
  const model = form.model.trim();
  if (model !== "") narration.model = model;
  if (stored?.pronunciations !== undefined) narration.pronunciations = stored.pronunciations;
  const direction: BrandNarrationDirection = {};
  if (form.rate.trim() !== "") direction.rate = Number(form.rate.trim());
  if (form.energy !== "") direction.energy = form.energy;
  if (form.tone !== "") direction.tone = form.tone;
  if (stored?.direction?.pitchShift !== undefined) direction.pitchShift = stored.direction.pitchShift;
  if (Object.keys(direction).length > 0) narration.direction = direction;
  return { ok: true, narration: stored !== undefined && sameNarration(narration, stored) ? stored : narration };
}

function sameNarration(a: BrandNarration, b: BrandNarration): boolean {
  const da = a.direction ?? {};
  const db = b.direction ?? {};
  return (
    a.engine === b.engine &&
    a.voiceId === b.voiceId &&
    a.voiceName === b.voiceName &&
    a.model === b.model &&
    a.pronunciations === b.pronunciations &&
    da.rate === db.rate &&
    da.energy === db.energy &&
    da.tone === db.tone &&
    da.pitchShift === db.pitchShift
  );
}
