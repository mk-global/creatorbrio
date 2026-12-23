import type { NarrationEngines } from "@/lib/video/studio/narration-choice";
import { voiceSnapshot } from "@/lib/video/narration/voice-snapshot";
import type { Brand } from "@/types/brand";
import type { VoiceSettings } from "@/types/production";

/**
 * The voice a video is narrated in, and the brand's voice when it has changed
 * since (#512). A video keeps the voice it was made with, so a voice or model
 * the provider refuses, or one the creator went off, stays with it until the
 * person moves the video to the brand's. Only a voice that can narrate on this
 * computer is offered. The pronunciations alone differing is no other voice.
 */
export function videoVoice(voice: VoiceSettings | null, brand: Pick<Brand, "narration"> | null, engines: NarrationEngines | null): { label: string; offer: { label: string; voice: VoiceSettings; paid: boolean } | null } | null {
  if (!voice) return null;
  const own = brand?.narration;
  const named = (v: VoiceSettings) => {
    const known = own?.voiceName && own.voiceId === v.voiceId ? own.voiceName : v.voiceId;
    return `${v.engine === "local" ? "Local voice" : v.engine === "elevenlabs" ? "ElevenLabs" : "Voice"} · ${known}${v.engine === "elevenlabs" && v.model ? ` · ${v.model}` : ""}`;
  };
  const next = voiceSnapshot(own);
  const same =
    next !== null &&
    next.voiceId === voice.voiceId &&
    // What the brand leaves to the application was filled in when the video's voice was fixed.
    (next.engine === undefined || next.engine === voice.engine) &&
    (next.model === undefined || next.model === voice.model) &&
    (["rate", "energy", "tone", "pitchShift"] as const).every((k) => next.defaultDirection[k] === voice.defaultDirection[k]);
  const engine = next?.engine ?? null;
  const offer = next && !same && engine && engines?.[engine].configured ? { label: named(next), voice: next, paid: engine === "elevenlabs" } : null;
  return { label: named(voice), offer };
}
