/**
 * An engine's declared capabilities (#349) as what it sends of a direction and
 * what it names as not applied, for the engines without a rule of their own
 * (the local engine and the stand-in). ElevenLabs keeps its own
 * (`elevenLabsDelivery`), which maps the energy to its stability.
 */
import type { NarrationCapabilities, SectionDirection } from "./types";

/** The rate an engine is sent: the direction's, held to the speeds it accepts. */
export function speedSent(capabilities: Readonly<NarrationCapabilities>, rate: number): number {
  return Math.min(capabilities.speed.max, Math.max(capabilities.speed.min, rate));
}

/** What an engine is sent of a direction's delivery: the rate within its speeds, and each other part only when it applies it. */
export function deliveryApplied(capabilities: Readonly<NarrationCapabilities>, direction: SectionDirection): Record<string, unknown> {
  return {
    speed: speedSent(capabilities, direction.rate),
    ...(capabilities.energy && direction.energy ? { energy: direction.energy } : {}),
    ...(capabilities.pitchShift && direction.pitchShift ? { pitchShift: direction.pitchShift } : {}),
    ...(capabilities.pauses && direction.pausesMs?.length ? { pausesMs: direction.pausesMs } : {}),
    ...(capabilities.emphasis && direction.emphasis?.length ? { emphasis: direction.emphasis } : {}),
  };
}

/** The direction an engine cannot apply, as a take's provenance names it; an energy of neutral is what an engine without energy gives anyway. */
export function notAppliedBy(capabilities: Readonly<NarrationCapabilities>, direction: SectionDirection, engineLabel: string): string[] {
  const speed = speedSent(capabilities, direction.rate);
  return [
    ...(direction.pitchShift && !capabilities.pitchShift ? ["pitch shift"] : []),
    ...(direction.pausesMs?.length && !capabilities.pauses ? ["pauses"] : []),
    ...(direction.emphasis?.length && !capabilities.emphasis ? ["emphasis"] : []),
    ...(direction.energy && direction.energy !== "neutral" && !capabilities.energy ? ["energy"] : []),
    ...((direction.tone || direction.tones?.length) && !capabilities.tone ? ["tone"] : []),
    ...(speed !== direction.rate ? [`rate ${direction.rate} (${engineLabel} allows ${capabilities.speed.min} to ${capabilities.speed.max}; sent ${speed})`] : []),
  ];
}
