import type { BrandNarration, BrandNarrationDirection } from "@/types/brand";
import { NARRATION_ENGINES, type NarrationEngineName } from "@/types/production";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import { NARRATION_MODEL_PATTERN } from "@/lib/video/production/shape-narration";
import { ELEVENLABS_DEFAULT_MODEL } from "@/lib/video/narration/models";

/**
 * The Brands screen's narration voice (#366): a brand's narration default as
 * the form shows it, and the narration the form saves. The server holds the
 * same rules (`pickBrandNarration`); this says what is wrong before saving and
 * never sends a voice that would not save. No provider is asked: the voice id
 * is typed, as ElevenLabs shows it, so no key ever reaches the browser.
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
}

export type VoiceField = "voiceId" | "model" | "rate";

/** The form's fields for a brand's stored narration default, or an empty form. */
export function voiceFormOf(stored: BrandNarration | undefined): VoiceForm {
  return {
    engine: stored?.engine ?? "elevenlabs",
    voiceId: stored?.voiceId ?? "",
    model: stored?.model ?? "",
    rate: stored?.direction?.rate === undefined ? "" : String(stored.direction.rate),
    energy: stored?.direction?.energy ?? "",
  };
}

export const ENGINE_LABELS: Record<NarrationEngineName, string> = {
  elevenlabs: "ElevenLabs",
  local: "Local engine (not available yet)",
};

/** The model a voice with none uses, for the engine named, or null when the engine has none. */
export function defaultModelOf(engine: NarrationEngineName): string | null {
  return engine === "elevenlabs" ? ELEVENLABS_DEFAULT_MODEL : null;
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
  if (voiceId === "" && (model !== "" || rate !== "" || form.energy !== "")) problems.voiceId = "Enter a voice ID, or clear the other narration fields.";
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
  const model = form.model.trim();
  if (model !== "") narration.model = model;
  if (stored?.pronunciations !== undefined) narration.pronunciations = stored.pronunciations;
  const direction: BrandNarrationDirection = {};
  if (form.rate.trim() !== "") direction.rate = Number(form.rate.trim());
  if (form.energy !== "") direction.energy = form.energy;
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
    a.model === b.model &&
    a.pronunciations === b.pronunciations &&
    da.rate === db.rate &&
    da.energy === db.energy &&
    da.pitchShift === db.pitchShift
  );
}
