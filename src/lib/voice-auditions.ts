/**
 * The Brands screen's voice auditions (#512): the voices being compared, the
 * sample they all say, and what is asked of the server for each. The
 * comparison is kept in this browser, so a reload loses nothing; the prepared
 * samples are the server's. Pure but for the storage it is given.
 */
import { defaultModelOf, type VoiceForm } from "@/lib/brand-voice";
import type { NarrationDirection, NarrationEngineName } from "@/types/production";

export const MAX_CANDIDATES = 5;

/**
 * About half a minute that needs a performance: curiosity, a dry joke, a turn
 * and a quiet last line. Original to CreatorBrio, as in
 * docs/research/video-studio/storytelling-guide.md.
 */
export const DEFAULT_SAMPLE = `[curious] Here's the strange thing about Ines Calder. She runs the best lost property office in the country, and she has never once lost an umbrella.
[dry] Colleagues call it a gift. It's mostly labels.
[curious] But look at the shelf behind her desk. One small red glove, eleven years old, and no label at all. Everyone assumes she forgot.
[reflective] She didn't. She's the only person in that building still expecting someone to come back.`;

export interface Candidate {
  engine: NarrationEngineName;
  voiceId: string;
  /** What the person knows the voice by; its id when it has no name. */
  name: string;
  model: string;
}

/** The delivery every compared voice is given: the form's own, so only the voice or the model differs. */
export interface SampleDelivery {
  rate?: number;
  energy?: NonNullable<NarrationDirection["energy"]>;
  tone?: NonNullable<NarrationDirection["tone"]>;
  pronunciations?: Record<string, string>;
}

export interface AuditionBody {
  engine: NarrationEngineName;
  voiceId: string;
  model: string;
  direction: SampleDelivery;
  text: string;
}

export const candidateKey = (c: Pick<Candidate, "engine" | "voiceId" | "model">): string => `${c.engine}/${c.voiceId}/${c.model}`;

export function deliveryOf(form: VoiceForm, pronunciations: Record<string, string> | undefined): SampleDelivery {
  const rate = Number(form.rate.trim());
  return {
    ...(form.rate.trim() !== "" && Number.isFinite(rate) ? { rate } : {}),
    ...(form.energy ? { energy: form.energy } : {}),
    ...(form.tone ? { tone: form.tone } : {}),
    ...(pronunciations && Object.keys(pronunciations).length > 0 ? { pronunciations } : {}),
  };
}

export const auditionBody = (c: Candidate, delivery: SampleDelivery, text: string): AuditionBody => ({ engine: c.engine, voiceId: c.voiceId, model: c.model, direction: delivery, text });

/** The voice in the form as one to compare, or null when it has none. */
export function candidateOf(form: VoiceForm): Candidate | null {
  const voiceId = form.voiceId.trim();
  return voiceId === "" ? null : { engine: form.engine, voiceId, name: form.voiceName?.trim() || voiceId, model: form.model.trim() || defaultModelOf(form.engine) };
}

/** The list with one more voice: unchanged when it is there already or the list is full. */
export function withCandidate(list: readonly Candidate[], added: Candidate): Candidate[] {
  return list.length >= MAX_CANDIDATES || list.some((c) => candidateKey(c) === candidateKey(added)) ? [...list] : [...list, added];
}

/** The form with a compared voice chosen. A rate or tone stays as it was; nothing is saved until the brand is. */
export function chooseCandidate(form: VoiceForm, c: Candidate): VoiceForm {
  return { ...form, engine: c.engine, voiceId: c.voiceId, voiceName: c.name === c.voiceId ? "" : c.name, model: c.model, otherModel: false };
}

export function isChosen(form: VoiceForm, c: Candidate): boolean {
  const own = candidateOf(form);
  return own !== null && candidateKey(own) === candidateKey(c);
}

const keyFor = (brandId: string) => `creatorbrio.brand-auditions.v1.${brandId}`;
const VOICE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The comparison kept in this browser for a brand; anything unreadable is left out. */
export function readComparison(brandId: string, storage: () => Storage = () => window.localStorage): { sample: string; candidates: Candidate[] } {
  const none = { sample: DEFAULT_SAMPLE, candidates: [] };
  try {
    const v = JSON.parse(storage().getItem(keyFor(brandId)) ?? "null") as { sample?: unknown; candidates?: unknown } | null;
    if (!v || typeof v !== "object") return none;
    const candidates = (Array.isArray(v.candidates) ? v.candidates : []).filter(
      (c): c is Candidate => typeof c === "object" && c !== null && (c.engine === "elevenlabs" || c.engine === "local") && VOICE.test(String(c.voiceId)) && MODEL.test(String(c.model)) && typeof c.name === "string",
    );
    return { sample: typeof v.sample === "string" && v.sample.trim() !== "" ? v.sample : DEFAULT_SAMPLE, candidates: candidates.slice(0, MAX_CANDIDATES).map(({ engine, voiceId, model, name }) => ({ engine, voiceId, model, name: name.slice(0, 80) || voiceId })) };
  } catch {
    return none;
  }
}

/** The voices compared while a brand was new become that brand's, and the next new brand starts with none (#515). */
export function moveComparison(from: string, to: string, storage: () => Storage = () => window.localStorage): void {
  try {
    const kept = storage().getItem(keyFor(from));
    if (kept === null) return;
    storage().setItem(keyFor(to), kept);
    storage().removeItem(keyFor(from));
  } catch {
    // As when writing: the comparison lasted as long as the page.
  }
}

export function writeComparison(brandId: string, value: { sample: string; candidates: readonly Candidate[] }, storage: () => Storage = () => window.localStorage): void {
  try {
    storage().setItem(keyFor(brandId), JSON.stringify(value));
  } catch {
    // Private browsing or a full store: the comparison lasts as long as the page.
  }
}
