/**
 * The narration default a brand may hold (#342), or why a value is not one.
 * The one set of rules for the save routes (`pickBrandNarration`) and a brand
 * file (`src/lib/brand-file.ts`, #522), with no server imports, so the Brands
 * screen checks a file exactly as the save will.
 */
import type { BrandNarration, BrandNarrationDirection } from "@/types/brand";
import { NARRATION_ENGINES, NARRATION_TONES } from "@/types/production";
import { isBoundedText } from "@/lib/creative-brief";
import { LIMITS } from "@/lib/video/production/limits";
import { ID_PATTERN, Issues } from "@/lib/video/production/primitives";
import { checkNarrationDirection, isSafePronunciationKey, isSafePronunciationText, NARRATION_MODEL_PATTERN, pronunciationSaidRefusal, pronunciationWordRefusal } from "@/lib/video/production/shape-narration";

/** The longest name a creator gives a voice (#512). */
export const VOICE_NAME_MAX = 80;
export const BRAND_PRONUNCIATIONS_MAX = LIMITS.count.pronunciations;

export function readBrandNarration(value: unknown): { ok: true; narration: BrandNarration } | { ok: false; error: string } {
  const n = (value !== null && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const keys = Object.keys(n);
  if (value === null || typeof value !== "object" || Array.isArray(value) || keys.some((k) => !["engine", "voiceId", "voiceName", "model", "pronunciations", "direction"].includes(k))) {
    return { ok: false, error: "narration must be { engine, voiceId, voiceName?, model?, pronunciations?, direction? }" };
  }
  // One of the production's own engines.
  const engine = NARRATION_ENGINES.find((e) => e === n.engine);
  if (!engine) return { ok: false, error: `narration.engine must be ${NARRATION_ENGINES.join(" or ")}` };
  // The production's own rules, so a brand default can always become a production's voice.
  if (typeof n.voiceId !== "string" || !ID_PATTERN.test(n.voiceId)) return { ok: false, error: "narration.voiceId must be a voice identifier of letters, digits, '-' or '_' (at most 64 characters)" };
  const narration: BrandNarration = { engine, voiceId: n.voiceId };
  if (n.voiceName !== undefined) {
    if (!isBoundedText(n.voiceName, VOICE_NAME_MAX) || /[\t\n]/.test(n.voiceName)) return { ok: false, error: `narration.voiceName is one line of at most ${VOICE_NAME_MAX} characters` };
    narration.voiceName = n.voiceName.trim();
  }
  if (n.model !== undefined) {
    if (typeof n.model !== "string" || !NARRATION_MODEL_PATTERN.test(n.model)) return { ok: false, error: "narration.model must be a model name of letters, digits, '.', '-' or '_' (at most 64 characters)" };
    narration.model = n.model;
  }
  if (n.pronunciations !== undefined) {
    const p = n.pronunciations;
    if (p === null || typeof p !== "object" || Array.isArray(p)) return { ok: false, error: "narration.pronunciations must map words to how they are said" };
    const entries = Object.entries(p as Record<string, unknown>);
    if (entries.length > BRAND_PRONUNCIATIONS_MAX) return { ok: false, error: `narration.pronunciations has at most ${BRAND_PRONUNCIATIONS_MAX} words` };
    for (const [word, said] of entries) {
      if (!isSafePronunciationKey(word, LIMITS.text.short)) return { ok: false, error: `narration.pronunciations: ${pronunciationWordRefusal(word)}` };
      if (!isSafePronunciationText(said, LIMITS.text.pronunciation)) return { ok: false, error: `narration.pronunciations: ${pronunciationSaidRefusal(word)}` };
    }
    if (entries.length > 0) narration.pronunciations = Object.fromEntries(entries) as Record<string, string>;
  }
  if (n.direction !== undefined) {
    const direction = pickBrandDirection(n.direction);
    if (!direction.ok) return direction;
    if (Object.keys(direction.direction).length > 0) narration.direction = direction.direction;
  }
  return { ok: true, narration };
}

/**
 * A brand's default delivery (#347): rate, energy and pitch shift only, held
 * to the production's own direction rule, so a brand default always becomes a
 * valid voice and the two rules cannot drift apart.
 */
function pickBrandDirection(value: unknown): { ok: true; direction: BrandNarrationDirection } | { ok: false; error: string } {
  const allowed = ["rate", "energy", "tone", "pitchShift"];
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((k) => !allowed.includes(k))) {
    return { ok: false, error: "narration.direction must be { rate?, energy?, tone?, pitchShift? }" };
  }
  const d = value as Record<string, unknown>;
  const issues = new Issues();
  checkNarrationDirection(issues, { rate: 1, ...d }, "narration.direction");
  if (issues.list.length > 0) {
    return { ok: false, error: `narration.direction needs a rate from 0.8 to 1.25, an energy of calm, neutral or energetic, a tone of ${NARRATION_TONES.join(", ")}, and a pitch shift from -12 to 12 semitones` };
  }
  const direction: BrandNarrationDirection = {};
  if (d.rate !== undefined) direction.rate = d.rate as number;
  if (d.energy !== undefined) direction.energy = d.energy as BrandNarrationDirection["energy"];
  if (d.tone !== undefined) direction.tone = d.tone as BrandNarrationDirection["tone"];
  if (d.pitchShift !== undefined) direction.pitchShift = d.pitchShift as number;
  return { ok: true, direction };
}
