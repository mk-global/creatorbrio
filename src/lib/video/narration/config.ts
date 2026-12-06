/**
 * Where a production's narration comes from (#347, architecture section 9):
 *
 * - the installation: which engines are set up, from the server environment
 *   (the ElevenLabs key; the local engine's loopback address, #349);
 * - the brand: its default voice, engine, model and pronunciations;
 * - the production: a snapshot of the brand's default taken when it is
 *   created, then fixed, so narrating it again is reproducible.
 *
 * A production's own voice wins, then the brand's; an engine left unnamed (a
 * voice set before narration existed) is the one the installation has set
 * up, ElevenLabs first. Only whether an engine is set up ever leaves the
 * server, never the key or the address.
 */
import type { BrandNarration } from "@/types/brand";
import type { NarrationDirection, NarrationEngineName, VoiceSettings } from "@/types/production";
import { ElevenLabsEngine, ELEVENLABS_ADAPTER_VERSION, ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_KEY_ENV, ELEVENLABS_SPEED, elevenLabsDelivery, type ElevenLabsDeps } from "./elevenlabs";
import { NarrationError, type NarrationEngine } from "./types";

/** Each engine's adapter version (#348), named in every narration fingerprint so a new adapter narrates again. */
export const NARRATION_ENGINE_VERSIONS: Readonly<Record<NarrationEngineName, string>> = { elevenlabs: ELEVENLABS_ADAPTER_VERSION, local: "0" };

/**
 * The delivery an engine actually sends for a direction (#348), which a take's
 * fingerprint names, so two directions that make the same request are the
 * same take and nothing is bought again for a change the engine never sends.
 * ElevenLabs sends the clamped rate and the energy as its voice settings, and
 * the pronunciations in the text; never pitch shift, pauses or emphasis. An
 * engine without a rule of its own (the local engine, #349) names it all.
 */
export function deliverySent(engine: NarrationEngineName, direction: NarrationDirection): Record<string, unknown> {
  if (engine !== "elevenlabs") return { ...direction };
  return { ...elevenLabsDelivery(direction), ...(direction.pronunciations && Object.keys(direction.pronunciations).length > 0 ? { pronunciations: direction.pronunciations } : {}) };
}

/** What a person can change so an engine is sent another request (#348): for ElevenLabs only what `deliverySent` sends of a delivery. */
export function requestChanges(engine: NarrationEngineName): string {
  return engine === "elevenlabs" ? `the scene's lines, its rate (within ${ELEVENLABS_SPEED.min} to ${ELEVENLABS_SPEED.max}) or energy, or the voice` : "the scene's lines, its delivery or the voice";
}

/**
 * The model an engine uses when a voice names none (#348). Automatic
 * production writes it into the production's voice before its first take, so
 * a release that changes an engine's default never changes the model of a
 * production already narrated. The local engine (#349) has none yet.
 */
export const DEFAULT_NARRATION_MODELS: Readonly<Record<NarrationEngineName, string | null>> = { elevenlabs: ELEVENLABS_DEFAULT_MODEL, local: null };

/** The local engine's address (#349): an http URL on this computer. */
export const LOCAL_ENGINE_ENV = "CREATORBRIO_LOCAL_NARRATION_URL";

type Env = Readonly<Record<string, string | undefined>>;

function loopbackUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
    return url.protocol === "http:" && loopback && url.username === "" && url.password === "" ? url : null;
  } catch {
    return null;
  }
}

export interface NarrationInstallation {
  elevenlabs: { configured: boolean };
  local: { configured: boolean };
}

export function narrationInstallation(env: Env = process.env): NarrationInstallation {
  return {
    elevenlabs: { configured: (env[ELEVENLABS_KEY_ENV]?.trim() ?? "") !== "" },
    local: { configured: loopbackUrl(env[LOCAL_ENGINE_ENV]) !== null },
  };
}

/** The installation's default engine: ElevenLabs when its key is set, else the local engine, else none. */
export function defaultEngine(installation: NarrationInstallation): NarrationEngineName | null {
  if (installation.elevenlabs.configured) return "elevenlabs";
  if (installation.local.configured) return "local";
  return null;
}

/** A brand's narration default as a production's voice: taken once, when the production is created. */
export function voiceSnapshot(narration: BrandNarration | undefined): VoiceSettings | null {
  if (!narration) return null;
  return {
    voiceId: narration.voiceId,
    engine: narration.engine,
    ...(narration.model ? { model: narration.model } : {}),
    lexiconId: null,
    defaultDirection: {
      rate: narration.direction?.rate ?? 1,
      ...(narration.direction?.energy ? { energy: narration.direction.energy } : {}),
      ...(narration.direction?.pitchShift !== undefined ? { pitchShift: narration.direction.pitchShift } : {}),
      ...(narration.pronunciations && Object.keys(narration.pronunciations).length > 0 ? { pronunciations: { ...narration.pronunciations } } : {}),
    },
  };
}

export interface ResolvedVoice {
  engine: NarrationEngineName;
  voice: VoiceSettings;
  source: "production" | "brand";
}

/** The voice a production is narrated with: its own, else its brand's; refused in words a person can act on. */
export function resolveVoice(production: { voice: VoiceSettings | null }, brand: BrandNarration | undefined, installation: NarrationInstallation): ResolvedVoice {
  const voice = production.voice ?? voiceSnapshot(brand);
  if (!voice) throw new NarrationError("user-correctable", "no_voice", "No narration voice is chosen. Set the brand's narration voice in its narration settings (the brands API, PUT /api/brands/<id>; the Brands screen has no control for it yet), or give the production a voice, then make the video again");
  const engine = voice.engine ?? defaultEngine(installation);
  if (!engine) throw new NarrationError("configuration", "engine_not_configured", `No narration engine is set up. Add ${ELEVENLABS_KEY_ENV} to .env.local, or set up a local engine, and restart CreatorBrio`);
  if (!installation[engine].configured) {
    throw new NarrationError("configuration", "engine_not_configured", engine === "elevenlabs" ? `This voice uses ElevenLabs, which is not set up: add ${ELEVENLABS_KEY_ENV} to .env.local and restart CreatorBrio` : `This voice uses a local engine, which is not set up: set ${LOCAL_ENGINE_ENV} and restart CreatorBrio`);
  }
  return { engine, voice, source: production.voice ? "production" : "brand" };
}

/** The engine for a resolved voice, built from the server environment. */
export function engineFor(engine: NarrationEngineName, env: Env = process.env, deps: Omit<ElevenLabsDeps, "key"> = {}): NarrationEngine {
  if (engine === "elevenlabs") return new ElevenLabsEngine({ ...deps, key: env[ELEVENLABS_KEY_ENV]?.trim() ?? "" });
  throw new NarrationError("configuration", "engine_unavailable", "The local narration engine is not available in this version of CreatorBrio yet");
}
