/**
 * Which voice a new video would be narrated with, and whether it can be here
 * (#498), as the server resolves it (`src/lib/video/narration/config.ts`): a
 * brand's own default voice and its engine, or, for a brand without one, the
 * installation's engine, ElevenLabs first. Pure, so the creative direction
 * screen and its tests agree with the server.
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
  if (engines === null) return { engine: own?.engine ?? null, label: "Checking the voices on this computer…", available: false, paid: own?.engine === "elevenlabs", reason: null };
  const engine = own ? own.engine : engines.elevenlabs.configured ? "elevenlabs" : engines.local.configured ? "local" : null;
  if (engine === null) return { engine, label: "No voice is set up", available: false, paid: false, reason: "No narration voice is set up on this computer, so this video can only be silent." };
  const configured = engines[engine].configured;
  const name = engine === "elevenlabs" ? "ElevenLabs" : "Local voice";
  const label = own ? `${name} · ${own.voiceId}` : engine === "local" ? "Local voice on this computer" : "ElevenLabs";
  return {
    engine,
    label,
    available: configured,
    paid: engine === "elevenlabs",
    reason: configured ? null : `This brand's voice uses ${name === "Local voice" ? "the local voice" : "ElevenLabs"}, which is not set up on this computer. Choose another brand, or the video will be silent.`,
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
