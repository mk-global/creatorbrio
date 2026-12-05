import { describe, expect, it } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { cuesOfText } from "@/lib/video/capabilities/captions";
import type { CapabilityCatalog, CapabilityDefinition } from "@/lib/video/capabilities/types";
import { captionOverride, isAutomaticCaption, sceneCaptionSource } from "@/lib/video/production/narration";
import { compile } from "@/lib/video/render/compile";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import type { GraphicsClip, Production } from "@/types/production";
import { footageProduction } from "./helpers/production-fixtures";

// Which words a captions clip shows (#345): an automatic caption (stamped
// `system`, in a scene of a production with a script) always shows what the
// scene's lines that may be narrated say, any other captions clip shows what
// it holds unless its scene has a held line. Hand-built productions, so each
// condition of the rule is its own case; the realistic runs are in
// `autopilot-script.test.ts`. 30 fps: a 90 frame clip is three seconds.

const FRAMES = 90;
const OK = "claim-ok";
const UNVERIFIED = "claim-unverified";

const OLD_LINE = "The line as it stood when the scene was realized.";
const NEW_LINE = "The line as the script says it now.";
const SECOND_LINE = "A second line that cites nothing.";

type Stamp = "system" | "user" | "agent";
interface Options {
  stamp?: Stamp;
  /** The words the clip holds. */
  stored?: string;
  /** The scene's lines, as `[id, text, claimIds]`. */
  lines?: Array<[string, string, string[]]>;
  /** The line ids the scene lists. */
  sceneLineIds?: string[];
  script?: boolean;
  scene?: boolean;
  /** The clip's capability, when it is not `captions.timed`. */
  capability?: { id: string; version: string };
  /** The params the clip stores; by default what realization writes for `stored`. */
  params?: Record<string, unknown>;
}

function production(options: Options = {}): Production {
  const { stamp = "system", stored = OLD_LINE, script = true, scene = true } = options;
  const lines = options.lines ?? [["line-1", NEW_LINE, []]];
  const base = footageProduction();
  const clip = {
    kind: "graphics",
    id: "scene-1-cap",
    start: 0,
    duration: FRAMES,
    capability: {
      ...(options.capability ?? { id: "captions.timed", version: "1.0.0" }),
      params: options.params ?? { preset: "sentence", position: "lower", cues: cuesOfText(stored, FRAMES) },
    },
    layer: "front",
    sceneId: "scene-1",
    provenance: { by: stamp, changeSetId: "cs-1" },
  } as unknown as GraphicsClip;
  return {
    ...base,
    format: { ...base.format, width: 1080, height: 1920, fps: 30 },
    media: [],
    research: {
      sources: [],
      claims: [
        { id: OK, text: "A claim the person asserts.", sourceIds: [], status: "user-asserted" },
        { id: UNVERIFIED, text: "A claim nothing has judged.", sourceIds: [], status: "sourced" },
      ],
    },
    script: script ? { origin: "generated", sections: [{ id: "sec-1", role: "point", lines: lines.map(([id, text, claimIds]) => ({ id, speaker: "narrator", text, claimIds })) }], status: "draft" } : null,
    storyboard: scene ? { id: "board", scenes: [{ id: "scene-1", title: "A scene", scriptLineIds: options.sceneLineIds ?? lines.map(([id]) => id), status: "realized", approvals: [], comments: [] }], structure: null, status: "draft" } : null,
    review: { comments: [] },
    timeline: {
      tracks: [{ id: "t-captions", kind: "graphics", hidden: false, clips: [clip] }],
      captions: { presetId: null, hidden: false },
      audio: { masterLufs: -14, ducking: { depthDb: 12, attackMs: 80, releaseMs: 300 } },
      markers: [],
    },
  } as unknown as Production;
}

const run = (p: Production, catalog: CapabilityCatalog = DEFAULT_CATALOG) => {
  const result = compile(p, new Map(), { profile: INSTAGRAM_PROFILE, catalog });
  if (!result.ok) throw new Error(`expected a plan, got ${JSON.stringify(result.issues)}`);
  return result.plan;
};
const shown = (p: Production, catalog?: CapabilityCatalog) => run(p, catalog).captions.map((c) => c.text).join(" ");
const clipOf = (p: Production) => p.timeline.tracks[0].clips[0] as GraphicsClip;

describe("an automatic caption", () => {
  it("shows what the scene's lines say now, whatever words the clip still holds", () => {
    const p = production();
    expect(isAutomaticCaption(p, clipOf(p))).toBe(true);
    expect(shown(p)).toBe(NEW_LINE);
    expect(shown(p)).not.toContain(OLD_LINE);
  });

  it("shows only the lines that may be narrated, and nothing when none may", () => {
    const some = production({ lines: [["line-1", NEW_LINE, [UNVERIFIED]], ["line-2", SECOND_LINE, []]] });
    expect(shown(some)).toBe(SECOND_LINE);
    const none = production({ lines: [["line-1", NEW_LINE, [UNVERIFIED]]] });
    expect(shown(none)).toBe("");
    expect(run(none).graphics).toEqual([]);
    // A line citing a claim the person asserts may be narrated.
    expect(shown(production({ lines: [["line-1", NEW_LINE, [OK]]] }))).toBe(NEW_LINE);
  });

  it("shows nothing once the scene has no line at all, never the words of the lines it had", () => {
    const p = production({ sceneLineIds: [], lines: [["line-9", "A line no scene uses.", []]] });
    expect(captionOverride(p, clipOf(p))).toBe("");
    expect(shown(p)).toBe("");
    expect(run(p).graphics).toEqual([]);
  });

  it("is left exactly as stored when its cues already are the script's, so the plan does not change", () => {
    const p = production({ stored: NEW_LINE });
    const graphic = run(p).graphics[0];
    // The stored parameters, without the accent a rewrite would add, and the same cues.
    expect(graphic.capability).toEqual(clipOf(p).capability);
    expect(JSON.stringify(run(p))).toBe(JSON.stringify(run(production({ stamp: "user", stored: NEW_LINE }))));
    // A long caption is several cues, and untouched ones are left as stored too.
    const long = Array.from({ length: 30 }, (_, i) => `Word${i} of a long line.`).join(" ");
    const many = production({ stored: long, lines: [["line-1", long, []]] });
    expect((clipOf(many).capability.params as { cues: unknown[] }).cues.length).toBeGreaterThan(1);
    expect(JSON.stringify(run(many))).toBe(JSON.stringify(run(production({ stamp: "user", stored: long, lines: [["line-1", long, []]] }))));
  });

  it("keeps the timing of cues that already say the script's words, whatever the spacing, and is written again only for other words", () => {
    const params = { preset: "sentence", position: "lower", cues: [{ start: 0, end: 30, text: "First part." }, { start: 30, end: 90, text: "Second part." }] };
    const timing = (p: Production) => run(p).captions.map((c) => [c.startFrame, c.endFrame, c.text]);
    // The script's words are the cues' words, so the person's boundary at frame 30 stays.
    expect(timing(production({ params, lines: [["line-1", "First part. Second part.", []]] }))).toEqual([[0, 30, "First part."], [30, 90, "Second part."]]);
    expect(timing(production({ params, lines: [["line-1", "First  part.   Second part.", []]] }))).toEqual([[0, 30, "First part."], [30, 90, "Second part."]]);
    expect(JSON.stringify(run(production({ params, lines: [["line-1", "First part. Second part.", []]] })).graphics[0].capability)).toBe(JSON.stringify({ id: "captions.timed", version: "1.0.0", params }));
    // Another word: the cues are made again from the script over the clip's length.
    expect(timing(production({ params, lines: [["line-1", "First part. Second part, changed.", []]] }))).toEqual([[0, 90, "First part. Second part, changed."]]);
  });

  it("is written again, keeping its preset, position and accent, when the script differs", () => {
    const p = production({ params: { preset: "kinetic", position: "center", accent: "#112233", cues: cuesOfText(OLD_LINE, FRAMES) } });
    const graphic = run(p).graphics[0];
    expect(graphic.capability.params).toEqual({ preset: "kinetic", position: "center", accent: "#112233", cues: cuesOfText(NEW_LINE, FRAMES) });
  });

  it("takes its timing from its own length, not the scene's", () => {
    const p = production({ params: { preset: "sentence", position: "lower", cues: cuesOfText(OLD_LINE, 45) } });
    (clipOf(p) as { duration: number }).duration = 45;
    expect(run(p).captions).toEqual([{ clipId: "scene-1-cap", startFrame: 0, endFrame: 45, text: NEW_LINE }]);
  });

  it("shows nothing, never its stored words, when its capability cannot be written again", () => {
    const stored: CapabilityDefinition<{ cues: Array<{ startFrame: number; endFrame: number; text: string }> }> = {
      id: "captions.stored-only",
      version: "1.0.0",
      kind: "captions",
      describe: "Captions that cannot be written again.",
      parse: (params) => ({ ok: true, value: params as never }),
      captionCues: (value) => value.cues,
      emit: () => ({ css: "", html: "" }),
    };
    const catalog: CapabilityCatalog = { get: (id, version) => (id === stored.id && version === stored.version ? (stored as CapabilityDefinition) : undefined), list: () => [stored as CapabilityDefinition] };
    const p = production({ capability: { id: stored.id, version: stored.version }, params: { cues: [{ startFrame: 0, endFrame: FRAMES, text: OLD_LINE }] } });
    expect(shown(p, catalog)).toBe("");
  });
});

describe("any other captions clip", () => {
  it.each<Stamp>(["user", "agent"])("shows what a clip %s changed holds, whatever the script says", (stamp) => {
    const p = production({ stamp });
    expect(isAutomaticCaption(p, clipOf(p))).toBe(false);
    expect(captionOverride(p, clipOf(p))).toBeUndefined();
    expect(shown(p)).toBe(OLD_LINE);
  });

  it.each<Stamp>(["user", "agent"])("shows the scene's other lines while a line is held, and nothing when none may be", (stamp) => {
    expect(shown(production({ stamp, lines: [["line-1", NEW_LINE, [UNVERIFIED]], ["line-2", SECOND_LINE, []]] }))).toBe(SECOND_LINE);
    expect(shown(production({ stamp, lines: [["line-1", NEW_LINE, [UNVERIFIED]]] }))).toBe("");
  });

  it("is a system caption left as stored when the production has no script or no such scene", () => {
    for (const p of [production({ script: false }), production({ scene: false })]) {
      expect(isAutomaticCaption(p, clipOf(p))).toBe(false);
      expect(shown(p)).toBe(OLD_LINE);
    }
  });

  it("is a system caption of no scene, left as stored", () => {
    const p = production();
    delete (clipOf(p) as { sceneId?: string }).sceneId;
    expect(isAutomaticCaption(p, clipOf(p))).toBe(false);
    expect(shown(p)).toBe(OLD_LINE);
  });

  it("is left alone when captions are hidden, or when the clip is not captions", () => {
    const hidden = production();
    hidden.timeline.captions = { presetId: null, hidden: true };
    expect(run(hidden).captions).toEqual([]);
    const title = production({ capability: { id: "graphics.title-card", version: "1.0.0" }, params: { title: OLD_LINE, align: "center", scrim: false } });
    expect(captionOverride(title, clipOf(title))).toBe(NEW_LINE);
    expect(sceneCaptionSource(title, { id: "scene-1" }, () => false)).toBe("none");
    expect(run(title).captions).toEqual([]);
    expect(JSON.stringify(run(title).graphics[0].capability.params)).toContain(OLD_LINE);
  });
});

describe("where a scene's caption comes from", () => {
  const isCaptions = () => true;
  it("is the script when every captions clip it owns is automatic, its own when one is not, and none when it owns none", () => {
    const p = production();
    expect(sceneCaptionSource(p, { id: "scene-1" }, isCaptions)).toBe("script");
    (clipOf(p) as { provenance: { by: Stamp } }).provenance.by = "user";
    expect(sceneCaptionSource(p, { id: "scene-1" }, isCaptions)).toBe("own");
    expect(sceneCaptionSource(p, { id: "scene-2" }, isCaptions)).toBe("none");
    expect(sceneCaptionSource(p, { id: "scene-1" }, () => false)).toBe("none");
  });
});
