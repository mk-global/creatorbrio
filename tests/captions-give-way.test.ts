import { describe, expect, it } from "vitest";

import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { STARTERS } from "@/lib/video/motion/starters";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { compile } from "@/lib/video/render/compile";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import { buildOverlay, overlayFonts } from "@/lib/video/render/overlay";
import { toSrt } from "@/lib/video/render/sidecars";
import type { GraphicsClip, Production } from "@/types/production";
import { footageProduction } from "./helpers/production-fixtures";

// A graphic over the whole picture that writes what is being said takes the
// place of the automatic caption saying it (#595), in what is drawn and never
// in the subtitle files. The production is made up, at 30 frames a second.

const FRAMES = 180;
const LINE = "The keeper stayed for one reason.";
const NEXT = "She was afraid of the sea.";
const CUES = [{ start: 0, end: 75, text: LINE }, { start: 80, end: 170, text: NEXT }];

const graphic = (id: string, values: Record<string, unknown>): MotionGraphic => ({ design: structuredClone(STARTERS.find((s) => s.id === id)!.design), values, style: {}, speed: 1, place: { x: 0, y: 0, scale: 1 } }) as unknown as MotionGraphic;

function production(shown: MotionGraphic, options: { start?: number; by?: "system" | "user"; duration?: number } = {}): Production {
  const base = footageProduction();
  const caption = {
    kind: "graphics", id: "cap", start: 0, duration: FRAMES, layer: "front", sceneId: "scene-1", provenance: { by: options.by ?? "system", changeSetId: "cs-1" },
    capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", accent: "#ffd23f", cues: CUES } },
  } as unknown as GraphicsClip;
  const over = { kind: "graphics", id: "over", start: options.start ?? 40, duration: options.duration ?? 100, layer: "front", sceneId: "scene-1", provenance: { by: "system", changeSetId: "cs-1" }, capability: { id: "graphics.motion", version: "1.0.0", params: shown } } as unknown as GraphicsClip;
  return {
    ...base,
    script: { origin: "generated", hookOptions: [], selectedHookId: null, status: "draft", sections: [{ id: "sec-1", role: "point", lines: [{ id: "line-1", speaker: "narrator", text: LINE, claimIds: [] }, { id: "line-2", speaker: "narrator", text: NEXT, claimIds: [] }] }] },
    storyboard: { ...base.storyboard!, scenes: base.storyboard!.scenes.map((s, i) => (i === 0 ? { ...s, id: "scene-1", scriptLineIds: ["line-1", "line-2"] } : s)) },
    timeline: { ...base.timeline, tracks: [{ id: "caps", kind: "graphics", hidden: false, clips: [caption] }, { id: "motion", kind: "graphics", hidden: false, clips: [over] }] },
  } as unknown as Production;
}

function drawn(p: Production) {
  const result = compile(p, new Map(), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  const cap = result.plan.graphics.find((g) => g.clipId === "cap")!;
  // Its cues stay as they were, so its words keep their times.
  expect(cap.capability.params).toEqual((p.timeline.tracks[0] as unknown as { clips: GraphicsClip[] }).clips[0].capability.params);
  return { hidden: (cap.hidden ?? []).map((h) => [h.startFrame, h.endFrame]), srt: toSrt(result.plan.captions, 30), plan: result.plan };
}
/** The production with other captions, in a scene whose script says the same. */
function saying(p: Production, cues: Array<{ start: number; end: number; text: string }>): Production {
  const copy = structuredClone(p) as unknown as { script: { sections: Array<{ lines: Array<{ text: string }> }> }; storyboard: { scenes: Array<{ scriptLineIds: string[] }> }; timeline: { tracks: Array<{ clips: Array<{ capability: { params: { cues: unknown } } }> }> } };
  copy.script.sections[0].lines = [{ ...copy.script.sections[0].lines[0], text: cues.map((c) => c.text).join(" ") }];
  copy.storyboard.scenes[0].scriptLineIds = ["line-1"];
  copy.timeline.tracks[0].clips[0].capability.params.cues = cues;
  return copy as unknown as Production;
}

describe("a caption under a graphic that writes the same words", () => {
  const WORDS = graphic("starter-decisive-words", { words: "One reason" });

  it("is hidden only while the graphic stands, and the subtitle files keep it whole", () => {
    const { hidden, srt } = drawn(production(WORDS, { start: 25, duration: 25 }));
    expect(hidden).toEqual([[25, 50]]);
    expect(srt).toBe(drawn(production(graphic("starter-decisive-words", { words: "Nothing alike" }))).srt);
    expect(srt).toContain(LINE);
  });

  it("is not shown where it would only flash before or after it, whatever the case and the marks of its words", () => {
    expect(drawn(production(WORDS, { start: 10, duration: 60 })).hidden).toEqual([[0, 75]]);
    expect(drawn(production(graphic("starter-question", { sentence: "“ONE  reason”?" }), { start: 10, duration: 40 })).hidden).toEqual([[0, 50]]);
  });

  it("stays beside words it does not say, or says only in part, and when the graphic is gone before it", () => {
    for (const words of ["One reasonable man", "Reason one", "The sea keeper"]) expect(drawn(production(graphic("starter-decisive-words", { words }))).hidden, words).toEqual([]);
    expect(drawn(production(graphic("starter-decisive-words", { words: "Afraid" }), { start: 0, duration: 80 })).hidden).toEqual([]);
  });

  it("loses only the frames it shares with a graphic that ends as it begins", () => {
    expect(drawn(production(graphic("starter-decisive-words", { words: "Afraid" }), { start: 22, duration: 60 })).hidden).toEqual([[80, 82]]);
  });

  it("is hidden with the one beside it when the words go over both", () => {
    const cues = [{ start: 0, end: 80, text: "Who keeps the light burning" }, { start: 80, end: 170, text: "when nobody is looking? She did." }];
    const question = graphic("starter-question", { sentence: "Who keeps the light burning when nobody is looking?" });
    expect(drawn(saying(production(question, { start: 30, duration: 100 }), cues)).hidden).toEqual([[30, 130]]);
  });

  it("goes by the graphic's large words, not the small line with them, and never by a figure alone", () => {
    const cues = [{ start: 0, end: 170, text: "Nine winters later, he came back." }];
    const jump = graphic("starter-time-jump", { when: "Nine winters later", detail: "On the old north pier of the harbour" });
    expect(drawn(saying(production(jump), cues)).hidden).toEqual([[40, 140]]);
    const place = graphic("starter-time-jump", { when: "On the pier", detail: "Nine winters later" });
    expect(drawn(saying(production(place), cues)).hidden).toEqual([]);
    expect(drawn(saying(production(graphic("starter-decisive-words", { words: "37" })), [{ start: 0, end: 170, text: "For 37 years nobody asked." }])).hidden).toEqual([]);
  });

  it("stays under a graphic that hides the film, which hides it too", () => {
    expect(drawn(production(graphic("starter-quote", { quote: LINE, speaker: "" }))).hidden).toEqual([]);
  });

  it("stays beside a graphic over a part of the picture, such as a name", () => {
    expect(drawn(production(graphic("starter-lower-third", { name: "The keeper", role: "One reason" }))).hidden).toEqual([]);
  });

  it("stays when a person wrote it", () => {
    expect(drawn(production(WORDS, { by: "user" })).hidden).toEqual([]);
  });

  it("is hidden in the document both the preview and the export draw, and its words keep their times", async () => {
    const { plan } = drawn(production(WORDS, { start: 25, duration: 25 }));
    const fonts = await overlayFonts(plan, DEFAULT_CATALOG);
    const without = { ...plan, graphics: plan.graphics.map((g) => ({ ...g, hidden: undefined })) };
    for (const target of ["preview", "export"] as const) {
      const [gone, whole] = [plan, without].map((p) => buildOverlay(p, { catalog: DEFAULT_CATALOG, fonts, target }).html);
      const prefix = `c${plan.graphics.findIndex((g) => g.clipId === "cap")}`;
      const rule = `\n@keyframes ${prefix}-gap { from { opacity: 0 } to { opacity: 0 } }\n.${prefix}-gaps { animation: ${prefix}-gap 0.833333s linear calc(0.833333s - var(--t, 0s)) 1 normal none }`;
      expect(gone).toContain(rule);
      expect(gone.replace(rule, "").replace(`<div class="${prefix}-gaps">`, "").length).toBe(whole.length + "</div>".length);
    }
  });
});
