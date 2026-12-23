/**
 * Where a production's narration comes from (#347, architecture section 9):
 *
 * - the installation: which engines are set up, from the server environment
 *   (the ElevenLabs key; the local engine's loopback address and whisper.cpp
 *   to time its words, #349);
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
import type { NarrationEngineName, VoiceSettings } from "@/types/production";
import { deliveryApplied } from "./capabilities";
import { cuedText, tonesOf } from "./dialogue";
import { dialogueDelivery, ElevenLabsEngine, ELEVENLABS_ADAPTER_VERSION, ELEVENLABS_CAPABILITIES, ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_DIALOGUE_VERSION, ELEVENLABS_KEY_ENV, ELEVENLABS_SPEED, ELEVENLABS_V4_CAPABILITIES, elevenLabsDelivery, type ElevenLabsDeps } from "./elevenlabs";
import { LOCAL_ADAPTER_VERSION, LOCAL_CAPABILITIES, LOCAL_DEFAULT_MODEL, LOCAL_ENGINE_ENV, listLocalVoices, localAddress, LocalNarrationEngine, type LocalDeps } from "./local";
import { usesDialogue } from "./models";
import { NarrationError, type NarrationCapabilities, type NarrationEngine, type SectionDirection } from "./types";
import { whisperTranscriber, type WordTranscriber } from "./whisper";
import type { SpokenText } from "./words";

export { LOCAL_ENGINE_ENV } from "./local";

/** Each engine's adapter version (#348), named in every narration fingerprint so a new adapter narrates again. */
export const NARRATION_ENGINE_VERSIONS: Readonly<Record<NarrationEngineName, string>> = { elevenlabs: ELEVENLABS_ADAPTER_VERSION, local: LOCAL_ADAPTER_VERSION };

/** The adapter version a voice's takes are named by (#510): Eleven v4's own, else its engine's. */
export function narrationAdapterVersion(engine: NarrationEngineName, model: string | null | undefined): string {
  return engine === "elevenlabs" && usesDialogue(model) ? ELEVENLABS_DIALOGUE_VERSION : NARRATION_ENGINE_VERSIONS[engine];
}

/** What each engine applies of a direction and where its timings come from (#349), known before an engine is built. */
export const NARRATION_CAPABILITIES: Readonly<Record<NarrationEngineName, Readonly<NarrationCapabilities>>> = { elevenlabs: ELEVENLABS_CAPABILITIES, local: LOCAL_CAPABILITIES };

/** What a voice applies of a direction (#510): Eleven v4's own capabilities, else its engine's. */
export function narrationCapabilities(engine: NarrationEngineName, model: string | null | undefined): Readonly<NarrationCapabilities> {
  return engine === "elevenlabs" && usesDialogue(model) ? ELEVENLABS_V4_CAPABILITIES : NARRATION_CAPABILITIES[engine];
}

/**
 * Whether an engine's takes may be charged: ElevenLabs bills the characters
 * sent; the local engine (#349) charges nothing. Automatic production reserves
 * a take's expected characters against the cap only for an engine that may
 * charge, so a take the server stopped during is never counted as possibly
 * charged (#366) when nothing could have been.
 */
export const NARRATION_ENGINE_CHARGES: Readonly<Record<NarrationEngineName, boolean>> = { elevenlabs: true, local: false };

/**
 * The delivery an engine actually sends for a direction (#348), which a take's
 * fingerprint names, so two directions that make the same request are the
 * same take and nothing is bought again for a change the engine never sends.
 * ElevenLabs sends the clamped rate and the energy as its voice settings, and
 * the pronunciations in the text; never pitch shift, pauses or emphasis.
 * Another engine sends what its capabilities say it applies (#349): the local
 * engine only the rate within its speeds, and the pronunciations. Eleven v4
 * (#510) sends the energy and the tones, never the rate.
 */
export function deliverySent(engine: NarrationEngineName, direction: SectionDirection, model?: string | null): Record<string, unknown> {
  const pronunciations = direction.pronunciations && Object.keys(direction.pronunciations).length > 0 ? { pronunciations: direction.pronunciations } : {};
  if (engine !== "elevenlabs") return { ...deliveryApplied(NARRATION_CAPABILITIES[engine], direction), ...pronunciations };
  return { ...(usesDialogue(model) ? dialogueDelivery(direction) : elevenLabsDelivery(direction)), ...pronunciations };
}

/** The text a voice's engine is sent for a section already respelled: for Eleven v4 with its tones' cues (#510), which may be charged as characters. */
export function sentWithCues(engine: NarrationEngineName, model: string | null | undefined, spoken: SpokenText, direction: SectionDirection): string {
  return engine === "elevenlabs" && usesDialogue(model) ? cuedText(spoken, tonesOf(direction)) : spoken.text;
}

/** What a person can change so an engine is sent another request (#348): only what `deliverySent` sends of a delivery. */
export function requestChanges(engine: NarrationEngineName, model?: string | null): string {
  if (engine === "elevenlabs" && usesDialogue(model)) return "the scene's lines, its tone or energy, or the voice";
  if (engine === "elevenlabs") return `the scene's lines, its rate (within ${ELEVENLABS_SPEED.min} to ${ELEVENLABS_SPEED.max}) or energy, or the voice`;
  const { speed, energy } = NARRATION_CAPABILITIES[engine];
  return `the scene's lines, its rate (within ${speed.min} to ${speed.max})${energy ? " or energy" : ""}, or the voice`;
}

/**
 * The model an engine uses when a voice names none (#348). Automatic
 * production writes it into the production's voice before its first take, so
 * a release that changes an engine's default never changes the model of a
 * production already narrated.
 */
export const DEFAULT_NARRATION_MODELS: Readonly<Record<NarrationEngineName, string | null>> = { elevenlabs: ELEVENLABS_DEFAULT_MODEL, local: LOCAL_DEFAULT_MODEL };

type Env = Readonly<Record<string, string | undefined>>;

export interface NarrationInstallation {
  elevenlabs: { configured: boolean };
  /** `reason` says what is missing when it is not set up, naming settings and tools, never the address or a path. */
  local: { configured: boolean; reason?: string };
}

/** Whether the local engine can run here (#349): a loopback address, and whisper.cpp, its model and FFmpeg to time its words. */
function localSetup(env: Env, alignment: Pick<WordTranscriber, "readiness">): { ok: true; url: string } | { ok: false; reason: string } {
  const address = localAddress(env[LOCAL_ENGINE_ENV]);
  if (!address.ok) return address;
  const ready = alignment.readiness();
  if (!ready.ok) return { ok: false, reason: `${ready.reason}; the local engine needs whisper.cpp, its model and FFmpeg to time its words` };
  return { ok: true, url: address.url.href };
}

/**
 * Which engines are set up. `alignment` is what times the local engine's
 * words (whisper.cpp by default); `engineFor` asks the same question, so the
 * status, the default engine and the engine built always agree.
 */
export function narrationInstallation(env: Env = process.env, alignment: Pick<WordTranscriber, "readiness"> = whisperTranscriber(env)): NarrationInstallation {
  const local = localSetup(env, alignment);
  return {
    elevenlabs: { configured: (env[ELEVENLABS_KEY_ENV]?.trim() ?? "") !== "" },
    local: local.ok ? { configured: true } : { configured: false, reason: local.reason },
  };
}

/** How long a voice list is kept: a minute when the server gave one, ten seconds when it gave none, so a server started later is seen soon. */
const VOICES_KEPT_MS = 60_000;
const NO_VOICES_KEPT_MS = 10_000;
let voicesKept: { url: string; at: number; voices: string[] | null } | null = null;

/**
 * The local speech server's voices for the Studio's settings panel (#502), when the local engine is
 * set up here, read at most once a minute (`listLocalVoices`); null when it is not set up or offers
 * no list. Never the address.
 */
export async function localVoiceList(env: Env = process.env, installation: NarrationInstallation = narrationInstallation(env), deps: { now?: () => number; list?: typeof listLocalVoices } = {}): Promise<string[] | null> {
  if (!installation.local.configured) return null;
  const url = env[LOCAL_ENGINE_ENV]?.trim() ?? "";
  const now = (deps.now ?? Date.now)();
  if (voicesKept && voicesKept.url === url && now - voicesKept.at < (voicesKept.voices ? VOICES_KEPT_MS : NO_VOICES_KEPT_MS)) return voicesKept.voices;
  const voices = await (deps.list ?? listLocalVoices)({ url });
  voicesKept = { url, at: now, voices };
  return voices;
}

/** Forgets the kept voice list, for tests. */
export function forgetLocalVoices(): void {
  voicesKept = null;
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
      ...(narration.direction?.tone ? { tone: narration.direction.tone } : {}),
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
  if (!voice) throw new NarrationError("user-correctable", "no_voice", "No narration voice is chosen. Set the brand's narration voice on the Brands screen (Edit brand, then Narration voice), or give the production a voice, then make the video again");
  const engine = voice.engine ?? defaultEngine(installation);
  if (!engine) throw new NarrationError("configuration", "engine_not_configured", `No narration engine is set up. Add ${ELEVENLABS_KEY_ENV} to .env.local, or set up a local engine, and restart CreatorBrio`);
  if (!installation[engine].configured) {
    throw new NarrationError(
      "configuration",
      "engine_not_configured",
      engine === "elevenlabs" ? `This voice uses ElevenLabs, which is not set up: add ${ELEVENLABS_KEY_ENV} to .env.local and restart CreatorBrio` : `This voice uses a local engine, which is not set up: ${installation.local.reason ?? `set ${LOCAL_ENGINE_ENV} and restart CreatorBrio`}`
    );
  }
  return { engine, voice, source: production.voice ? "production" : "brand" };
}

/** What an engine is built with besides the environment, for tests: ElevenLabs' and the local engine's own, and what times the local engine's words. */
export type EngineDeps = Omit<ElevenLabsDeps, "key"> & Pick<LocalDeps, "lookup"> & { transcriber?: WordTranscriber };

/** The engine for a resolved voice, built from the server environment; the local engine only when `narrationInstallation` says it is set up. */
export function engineFor(engine: NarrationEngineName, env: Env = process.env, deps: EngineDeps = {}): NarrationEngine {
  const { transcriber, lookup, ...shared } = deps;
  if (engine === "elevenlabs") return new ElevenLabsEngine({ ...shared, key: env[ELEVENLABS_KEY_ENV]?.trim() ?? "" });
  const alignment = transcriber ?? whisperTranscriber(env);
  const local = localSetup(env, alignment);
  if (!local.ok) throw new NarrationError("configuration", "engine_not_configured", `The local narration engine is not set up: ${local.reason}`);
  return new LocalNarrationEngine({ url: local.url, transcriber: alignment, ...(shared.timeoutMs ? { timeoutMs: shared.timeoutMs } : {}), ...(shared.limits?.answerBytes ? { limits: { answerBytes: shared.limits.answerBytes } } : {}), ...(lookup ? { lookup } : {}) });
}
