/**
 * Which voice a new video would be narrated with, and whether it can be here
 * (#498), as the server resolves it (`resolveVoice()` in
 * `src/lib/video/narration/config.ts`): the production's own voice, else the
 * brand's default voice, whose engine must be set up here. The server never
 * chooses a voice itself, so when the brand's own voice cannot narrate here
 * (it has none, or its engine is not set up) and the local speech server
 * lists its voices, the video is given one of them as its own voice, sent
 * with the start (#502): the local engine charges nothing, so this never
 * turns a paid engine on. Pure, so the creative direction screen and its
 * tests agree with the server.
 */
import { ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_MODELS } from "@/lib/video/narration/models";
import type { Brand } from "@/types/brand";
import type { NarrationEngineName } from "@/types/production";

export interface NarrationEngines {
  elevenlabs: { configured: boolean };
  /** `voices`: what the local speech server offers, when it is set up and lists them (#502). */
  local: { configured: boolean; voices?: string[] | null };
}

export interface VoiceChoice {
  engine: "elevenlabs" | "local" | null;
  /** In words: "Local voice · af_heart", "ElevenLabs · June · rachel · Eleven v4". */
  label: string;
  /** Whether that engine is set up here, so narration can be turned on. */
  available: boolean;
  /** Whether the engine bills for what it narrates. */
  paid: boolean;
  /** Why it cannot narrate, when it cannot. */
  reason: string | null;
  /** Why this video uses a local voice in place of the brand's, when it does. */
  note: string | null;
  /** The local voice this video is narrated with in place of the brand's, sent with the start (#502); null when it uses the brand's. */
  localVoice: string | null;
  /** The local voices to choose from when `localVoice` is set. */
  localVoices: readonly string[];
}

const ENGINE_NAME = { elevenlabs: "ElevenLabs", local: "Local voice" } as const;

/** A voice in words: its engine, the creator's name for it, its id and, for ElevenLabs, its model, so two saved voices never read the same (#515). */
export function voiceLabel(voice: { engine?: NarrationEngineName; voiceId: string; model?: string }, name?: string): string {
  const model = voice.model ?? ELEVENLABS_DEFAULT_MODEL;
  return [voice.engine ? ENGINE_NAME[voice.engine] : "Voice", ...(name ? [name] : []), voice.voiceId, ...(voice.engine === "elevenlabs" ? [ELEVENLABS_MODELS.find((m) => m.id === model)?.label.replace(" (recommended)", "") ?? model] : [])].join(" · ");
}

/** The brand's own voice, as the server would narrate it. */
function brandVoice(brand: Pick<Brand, "narration"> | null, engines: NarrationEngines | null): VoiceChoice {
  const none = { note: null, localVoice: null, localVoices: [] as string[] };
  const own = brand?.narration ?? null;
  if (!own) return { engine: null, label: "This brand has no voice", available: false, paid: false, reason: "This brand has no narration voice, so its video can only be silent. Set one on the Brands screen (Edit brand, then Narration voice), or choose another brand.", ...none };
  // A voice saved without its engine is narrated by the installation's, as the server does.
  const engine = own.engine ?? (engines === null ? null : engines.elevenlabs.configured ? "elevenlabs" : engines.local.configured ? "local" : null);
  if (engines === null) return { engine, label: "Checking the voices on this computer…", available: false, paid: engine === "elevenlabs", reason: null, ...none };
  if (engine === null) return { engine, label: "No voice is set up", available: false, paid: false, reason: "No narration engine is set up on this computer, so this video can only be silent.", ...none };
  const configured = engines[engine].configured;
  return {
    engine,
    label: voiceLabel({ ...own, engine }, own.voiceName),
    available: configured,
    paid: engine === "elevenlabs",
    reason: configured ? null : `This brand's voice uses ${engine === "local" ? "the local voice" : "ElevenLabs"}, which is not set up on this computer. Choose another brand, or the video will be silent.`,
    ...none,
  };
}

/** The local voices this computer offers for a video whose brand voice cannot narrate here. */
function localVoices(engines: NarrationEngines | null): readonly string[] {
  return engines?.local.configured ? (engines.local.voices ?? []) : [];
}

/**
 * The voice a new video with `brand` is narrated with: the brand's own when it can narrate here;
 * else a local voice, `preferred` when this computer offers it, else the first it lists.
 */
export function voiceFor(brand: Pick<Brand, "narration"> | null, engines: NarrationEngines | null, preferred: string | null = null): VoiceChoice {
  const own = brandVoice(brand, engines);
  const voices = localVoices(engines);
  if (own.available || voices.length === 0) return own;
  const chosen = preferred !== null && voices.includes(preferred) ? preferred : voices[0];
  return {
    engine: "local",
    label: `Local voice · ${chosen}`,
    available: true,
    paid: false,
    reason: null,
    note: brand?.narration ? "This brand's own voice is not set up on this computer, so this video uses a voice on this computer, which costs nothing." : "This brand has no narration voice, so this video uses a voice on this computer, which costs nothing.",
    localVoice: chosen,
    localVoices: voices,
  };
}

/**
 * The brand a new video starts with: the one the creator last made a video
 * with, while it exists; else the brand chosen for new work when its own
 * voice can narrate here; else the first brand whose own voice can; else, when
 * this computer offers local voices, the first brand with no voice of its own,
 * before any brand whose own voice needs an engine that is not set up here
 * (#502); else the brand chosen.
 */
export function defaultVideoBrand<B extends Pick<Brand, "narration"> & { id: string }>(brands: readonly B[], remembered: string | null, selected: string | null, engines: NarrationEngines | null): string | null {
  if (remembered && brands.some((b) => b.id === remembered)) return remembered;
  const ownWorks = (b: B) => brandVoice(b, engines).available;
  const chosen = brands.find((b) => b.id === selected) ?? null;
  if (chosen && ownWorks(chosen)) return chosen.id;
  const working = brands.find(ownWorks);
  if (working) return working.id;
  if (localVoices(engines).length > 0) {
    // Any brand with no voice of its own narrates with a local voice: the chosen one first, then the first such brand.
    if (chosen && !chosen.narration) return chosen.id;
    const voiceless = brands.find((b) => !b.narration);
    if (voiceless) return voiceless.id;
  }
  return chosen?.id ?? brands[0]?.id ?? null;
}
