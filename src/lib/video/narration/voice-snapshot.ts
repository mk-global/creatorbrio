import type { BrandNarration } from "@/types/brand";
import type { VoiceSettings } from "@/types/production";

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
