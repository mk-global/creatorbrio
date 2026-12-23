/**
 * The voice an existing video is narrated in, and moving it to its brand's
 * voice when that changed since (#512): never by itself, only when that voice
 * can narrate here, and as one ordinary edit the person makes.
 */
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { voiceSnapshot } from "@/lib/video/narration/voice-snapshot";
import { applyChangeSet } from "@/lib/video/production/changes";
import { videoVoice } from "@/lib/video/studio/video-voice";
import type { BrandNarration } from "@/types/brand";
import type { VoiceSettings } from "@/types/production";
import { handBuiltProduction } from "./helpers/production-fixtures";

const world = vi.hoisted(() => ({ brands: [] as unknown[], production: null as unknown, applied: [] as Array<{ label: string; ops: unknown[] }>, engines: null as unknown }));
vi.mock("@/components/app/AppContext", () => ({ useApp: () => ({ brands: world.brands }) }));
vi.mock("@/components/app/useAppStatus", () => ({ useAppStatus: () => (world.engines ? { narration: { engines: world.engines } } : null) }));
vi.mock("@/components/studio/workspace", () => ({
  useWorkspace: () => ({ state: { busy: false, view: { production: world.production } }, session: { apply: async (label: string, ops: unknown[]) => void world.applied.push({ label, ops }) } }),
}));
const { VideoVoice } = await import("@/components/studio/VideoVoice");

const BOTH = { elevenlabs: { configured: true }, local: { configured: true } };
const V4: BrandNarration = { engine: "elevenlabs", voiceId: "voice-one", model: "eleven_v4" };
const LOCAL: BrandNarration = { engine: "local", voiceId: "af_heart" };
const fixed = (narration: BrandNarration, over: Partial<VoiceSettings> = {}): VoiceSettings => ({ ...voiceSnapshot(narration)!, ...over });

describe("which voice a video has, and when its brand's is offered", () => {
  it("offers the brand's voice once it differs in voice, engine, model or delivery, and says which is paid", () => {
    expect(videoVoice(fixed(V4), { narration: V4 }, BOTH)).toEqual({ label: "ElevenLabs · voice-one · Eleven v4", offer: null });
    for (const next of [{ ...V4, voiceId: "voice-two" }, { ...V4, model: "eleven_multilingual_v2" }, { ...V4, direction: { tone: "dry" as const } }]) {
      expect(videoVoice(fixed(V4), { narration: next }, BOTH)!.offer).toMatchObject({ paid: true, voice: voiceSnapshot(next) });
    }
    expect(videoVoice(fixed(V4), { narration: LOCAL }, BOTH)!.offer).toMatchObject({ label: "Local voice · af_heart", paid: false });
    expect(videoVoice(fixed(V4), { narration: { ...V4, voiceName: "June" } }, BOTH)!.label).toBe("ElevenLabs · June · voice-one · Eleven v4");
  });

  it("does not call a voice changed for what the application filled in, or for its pronunciations", () => {
    expect(videoVoice(fixed(LOCAL, { model: "kokoro" }), { narration: LOCAL }, BOTH)!.offer).toBeNull();
    expect(videoVoice(fixed(V4), { narration: { ...V4, pronunciations: { Theo: "THEE-oh" } } }, BOTH)!.offer).toBeNull();
  });

  it("offers nothing that cannot narrate here, is not known yet, or does not exist", () => {
    const other = { narration: { ...V4, voiceId: "voice-two" } };
    expect(videoVoice(fixed(V4), other, { ...BOTH, elevenlabs: { configured: false } })!.offer).toBeNull();
    expect(videoVoice(fixed(V4), other, null)!.offer).toBeNull();
    expect(videoVoice(fixed(V4), {}, BOTH)!.offer).toBeNull();
    expect(videoVoice(fixed(V4), null, BOTH)!.offer).toBeNull();
    expect(videoVoice(null, other, BOTH)).toBeNull();
  });
});

describe("the video's voice in the run panel", () => {
  const buttonOf = (node: ReactNode): { onClick(): void; disabled?: boolean } | null => {
    if (Array.isArray(node)) return node.map(buttonOf).find(Boolean) ?? null;
    if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) return null;
    return node.props.onClick ? (node.props as { onClick(): void }) : buttonOf(node.props.children);
  };
  beforeEach(() => {
    world.applied = [];
    world.engines = BOTH;
    world.brands = [{ id: "default", name: "Signal", narration: { ...V4, voiceId: "voice-two" } }];
    world.production = { ...handBuiltProduction(), brandId: "default", voice: fixed(V4) };
  });

  it("changes nothing until it is pressed, then is one edit the engine accepts from a person, and says what it costs", () => {
    const html = renderToStaticMarkup(createElement(VideoVoice, { busy: false, working: false, narrated: true }));
    expect(html).toContain("ElevenLabs · voice-one · Eleven v4");
    expect(html).toContain("narrated again in it, within the narration budget, and ElevenLabs bills those characters. Scenes you edited or locked keep the narration they have.");
    expect(world.applied).toEqual([]);
    let button: ReturnType<typeof buttonOf> = null;
    renderToStaticMarkup(createElement(() => ((button = buttonOf(VideoVoice({ busy: false, working: false, narrated: true }))), null)));
    button!.onClick();
    expect(world.applied).toHaveLength(1);
    const document = world.production as ReturnType<typeof handBuiltProduction>;
    const result = applyChangeSet(document, { id: "cs-voice", baseRevision: document.revision, at: "2026-12-23T10:00:00.000Z", by: "user", summary: "Voice", ops: world.applied[0].ops } as never);
    expect(result).toMatchObject({ status: "applied", production: { voice: voiceSnapshot({ ...V4, voiceId: "voice-two" }) } });
  });

  it("speaks of no narration or bill for a video that has no narration budget (#515)", () => {
    const html = renderToStaticMarkup(createElement(VideoVoice, { busy: false, working: false, narrated: false }));
    expect(html).toContain("It is used once the video has a narration budget.");
    expect(html).not.toMatch(/bills|narrated again/);
  });

  it("cannot be pressed while a pass works", () => {
    expect(renderToStaticMarkup(createElement(VideoVoice, { busy: false, working: true, narrated: true }))).toMatch(/<button[^>]*disabled=""/);
  });
});
