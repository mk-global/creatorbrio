/**
 * Which voice a new video would be narrated with, and whether it can be here
 * (#498), as the server resolves it (`resolveVoice()` in
 * `src/lib/video/narration/config.ts`): the brand's own default voice, whose
 * engine must be set up here. A brand without a voice cannot narrate: the
 * server refuses it rather than choose a voice for it. Pure, so the creative
 * direction screen and its tests agree with the server.
 */
import type { Brand } from "@/types/brand";

export interface NarrationEngines {
  elevenlabs: { configured: boolean };
  local: { configured: boolean };
}

export interface VoiceChoice {
  engine: "elevenlabs" | "local" | null;
  /** In words: "Local voice on this computer", "ElevenLabs voice rachel". */
  label: string;
  /** Whether that engine is set up here, so narration can be turned on. */
  available: boolean;
  /** Whether the engine bills for what it narrates. */
  paid: boolean;
  /** Why it cannot narrate, when it cannot. */
  reason: string | null;
}

export function voiceFor(brand: Pick<Brand, "narration"> | null, engines: NarrationEngines | null): VoiceChoice {
  const own = brand?.narration ?? null;
  if (!own) return { engine: null, label: "This brand has no voice", available: false, paid: false, reason: "This brand has no narration voice, so its video can only be silent. Set one on the Brands screen (Edit brand, then Narration voice), or choose another brand." };
  // A voice saved without its engine is narrated by the installation's, as the server does.
  const engine = own.engine ?? (engines === null ? null : engines.elevenlabs.configured ? "elevenlabs" : engines.local.configured ? "local" : null);
  if (engines === null) return { engine, label: "Checking the voices on this computer…", available: false, paid: engine === "elevenlabs", reason: null };
  if (engine === null) return { engine, label: "No voice is set up", available: false, paid: false, reason: "No narration engine is set up on this computer, so this video can only be silent." };
  const configured = engines[engine].configured;
  const name = engine === "elevenlabs" ? "ElevenLabs" : "Local voice";
  return {
    engine,
    label: `${name} · ${own.voiceId}`,
    available: configured,
    paid: engine === "elevenlabs",
    reason: configured ? null : `This brand's voice uses ${engine === "local" ? "the local voice" : "ElevenLabs"}, which is not set up on this computer. Choose another brand, or the video will be silent.`,
  };
}

/**
 * The brand a new video starts with: the one the creator last made a video
 * with, while it exists; else the brand chosen for new work when its voice can
 * narrate here; else the first brand whose voice can; else the brand chosen.
 */
export function defaultVideoBrand<B extends Pick<Brand, "narration"> & { id: string }>(brands: readonly B[], remembered: string | null, selected: string | null, engines: NarrationEngines | null): string | null {
  if (remembered && brands.some((b) => b.id === remembered)) return remembered;
  const chosen = brands.find((b) => b.id === selected) ?? null;
  if (chosen && voiceFor(chosen, engines).available) return chosen.id;
  return brands.find((b) => voiceFor(b, engines).available)?.id ?? chosen?.id ?? brands[0]?.id ?? null;
}
