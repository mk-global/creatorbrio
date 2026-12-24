/**
 * A motion graphic's design (#528): what the reader lets through, how it is
 * laid out and timed, and that nothing written in a design or its content can
 * reach the overlay document as anything but words and checked values.
 */
import { describe, expect, it } from "vitest";

import { brandStyle, contrast } from "@/lib/video/motion/brand";
import { MOTION } from "@/lib/video/motion/capability";
import { coverage } from "@/lib/video/motion/coverage";
import { keepValues, NO_PLACEMENT, readMotionDesign, readMotionGraphic } from "@/lib/video/motion/design";
import { emitMotion } from "@/lib/video/motion/emit";
import { layOut } from "@/lib/video/motion/layout";
import { STARTERS } from "@/lib/video/motion/starters";
import { TimeMap } from "@/lib/video/motion/timing";
import { MOTION_LIMITS, REFERENCE, type MotionDesign, type MotionGraphic } from "@/lib/video/motion/types";
import { safeZoneFor } from "@/lib/video/capabilities/safe-zone";

const design = (id: string): MotionDesign => structuredClone(STARTERS.find((s) => s.id === `starter-${id}`)!.design);
const graphic = (d: MotionDesign, rest: Partial<MotionGraphic> = {}): MotionGraphic => ({ design: d, values: {}, style: {}, speed: 1, place: NO_PLACEMENT, ...rest });
const clip = (layout: "wide" | "tall", durationFrames = 180) => ({ startFrame: 0, durationFrames, fps: 30, canvas: REFERENCE[layout] });
const drawn = (g: MotionGraphic, layout: "wide" | "tall" = "wide") => emitMotion(g, { ...clip(layout, Math.round(g.design.duration * 30)), prefix: "c0", safeZone: safeZoneFor(REFERENCE[layout]), fontFamily: "" });

describe("the starters", () => {
  it.each(STARTERS.map((s) => [s.id, s] as const))("%s reads strictly and fits both shapes", (_, starter) => {
    expect(readMotionDesign(starter.design)).toEqual({ ok: true, value: expect.anything() });
    for (const layout of ["wide", "tall"] as const) {
      expect(layOut(graphic(starter.design), layout).warnings).toEqual([]);
      expect(MOTION.parse(graphic(starter.design) as never, clip(layout)).ok).toBe(true);
    }
  });
});

describe("reading a design", () => {
  const layer = (change: Record<string, unknown>) => {
    const d = design("quote") as unknown as { layers: Record<string, unknown>[] };
    d.layers.push({ type: "rect", box: { x: 0, y: 0, w: 10, h: 10 }, fill: "$accent", ...change });
    return readMotionDesign(d);
  };
  it.each([
    ["a colour that carries CSS", { fill: "red; background: url(https://example.com/x)" }],
    ["a colour that closes the rule", { fill: "#000000} body {display:none" }],
    ["path data with markup", { type: "path", fill: "$accent", d: 'M0 0"/><script>', view: [1, 1] }],
    ["an ease of its own", { tracks: [{ prop: "opacity", keys: [[0, 0], [1, 1, "steps(9)"]] }] }],
    ["a layer kind that does not exist", { type: "html", html: "<b>" }],
    ["a field that does not exist", { onclick: "x" }],
    ["a picture named by address", { type: "image", input: "https://example.com/a.png" }],
    ["text that names no input", { type: "text", text: "{{nobody}}", font: "body", weight: 400, size: 40, color: "$text" }],
    ["a number out of range", { opacity: 4 }],
  ])("refuses %s", (_, change) => {
    expect(layer({}).ok).toBe(true);
    expect(layer(change).ok).toBe(false);
  });

  it("brings a model's slips into range when lenient, and still refuses what it cannot understand", () => {
    const d = design("quote") as unknown as Record<string, unknown>;
    expect(readMotionDesign({ ...d, duration: 900, mood: "calm" }).ok).toBe(false);
    const read = readMotionDesign({ ...d, duration: 900, mood: "calm" }, { lenient: true });
    expect(read.ok && read.value.duration).toBe(MOTION_LIMITS.duration.max);
    expect(read.ok && readMotionDesign(read.value).ok).toBe(true);
    expect(readMotionDesign({ ...d, layers: "a lovely animation" }, { lenient: true }).ok).toBe(false);
  });

  it("refuses values that are not what the inputs ask for", () => {
    const d = design("character-intro");
    const reads = (values: unknown) => readMotionGraphic({ design: d, values }).ok;
    expect(reads({ name: "Tomas Wren", photo: { mediaId: "a".repeat(64), focus: [40, 30] } })).toBe(true);
    for (const values of [{ name: 4 }, { nobody: "x" }, { photo: { mediaId: "../../etc/passwd" } }, { photo: { url: "https://example.com" } }, { name: "a\u0000b" }]) expect(reads(values)).toBe(false);
  });

  it("refuses more than can be drawn before a video holds it", () => {
    const d = design("quote") as unknown as { layers: unknown[] };
    for (let i = 0; i < 40; i++) d.layers.push({ type: "particles", box: { x: 0, y: 0, w: 900, h: 900 }, count: MOTION_LIMITS.particles, size: [2, 6], colors: ["$accent"], drift: { x: 0, y: -80, spread: 40 }, life: [2, 4] });
    const read = readMotionDesign(d);
    expect(read.ok).toBe(true);
    expect(read.ok ? MOTION.parse(graphic(read.value) as never, clip("wide")).ok : true).toBe(false);
  });
});

describe("drawing", () => {
  it("shows markup in a person's words as words", () => {
    const { html, css } = drawn(graphic(design("quote"), { values: { quote: '<img src=x onerror="alert(1)"> & more', source: "</style><script>1</script>" } }));
    expect(html).not.toMatch(/<(img|script|\/style)/);
    expect(html).toContain("&lt;img");
    expect(css).not.toContain("script");
    expect(css).not.toMatch(/url\(/);
  });

  it("names a picture only through the source it was given", () => {
    const g = graphic(design("character-intro"), { values: { photo: { mediaId: "a".repeat(64) } } });
    expect(MOTION.pictures!(g)).toEqual([{ mediaId: "a".repeat(64) }]);
    expect(drawn(g).html).not.toContain("<img");
    const given = emitMotion(g, { ...clip("wide"), prefix: "c0", safeZone: safeZoneFor(REFERENCE.wide), fontFamily: "", imageSrc: () => "/pictures/x.jpg" });
    expect(given.html.match(/<img[^>]*src="([^"]*)"/)?.[1]).toBe("/pictures/x.jpg");
  });

  it("keeps a moving picture a pixel inside the frame that clips it, but not at the edge of the video", () => {
    const g = graphic(design("character-intro"));
    expect(drawn(g, "wide").css).toContain("clip-path: inset(0px 1px 0px 0px)");
    expect(drawn(g, "tall").css).toContain("clip-path: inset(0px 0px 1px 0px)");
  });

  it("makes a long name smaller rather than letting it leave its place, and says when words are cut", () => {
    const d = design("character-intro");
    expect(layOut(graphic(d, { values: { name: "Dr. Alexandria Constantinopoulos" } }), "wide").warnings.filter((w) => w.problem === "cut" || w.problem === "outside")).toEqual([]);
    const input = d.inputs.find((i) => i.id === "name")!;
    if (input.type === "text") input.max = 400;
    expect(layOut(graphic(d, { values: { name: "Constantinopoulos ".repeat(20) } }), "wide").warnings.map((w) => w.problem)).toContain("cut");
  });
});

describe("timing", () => {
  it("keeps the entrance and exit at their pace in a longer place, and in proportion in one too short for both", () => {
    const d = { duration: 6, intro: 2, outro: 1 };
    const long = new TimeMap(d, 12, 1);
    expect([0, 1, 2, 5, 5.5, 6].map((t) => long.at(t))).toEqual([0, 1, 2, 11, 11.5, 12]);
    const short = new TimeMap(d, 1.5, 1);
    expect([0, 2, 5, 6].map((t) => short.at(t))).toEqual([0, 1, 1, 1.5]);
    expect(new TimeMap(d, 12, 2).at(2)).toBe(1);
  });
});

describe("what it hides, for the usage report", () => {
  it("covers while its ground is wholly there, and never for a label over footage", () => {
    const covers = coverage(graphic(design("quote")), clip("wide", Math.round(design("quote").duration * 30)))!;
    expect(covers.fromFrame).toBeGreaterThan(0);
    expect(covers.toFrame).toBeGreaterThan(covers.fromFrame);
    expect(coverage(graphic(design("lower-third")), clip("wide"))).toBeNull();
  });
});

describe("a brand's look", () => {
  it("is worked out from the brand as it is stored, with words that can be read", () => {
    for (const background of ["#ffffff", "#0b0e14", "#7a7a7a", "not a colour"]) {
      const { palette, fonts } = brandStyle({ colors: { primary: "#444444", secondary: "#777777", accent: "#e94560", background, surface: "" }, fonts: { heading: "Some Unknown Serif", body: "Inter" } });
      expect(contrast(palette.text, palette.background)).toBeGreaterThan(4);
      expect(readMotionGraphic({ design: design("quote"), style: { palette, fonts } }).ok).toBe(true);
    }
  });
});

it("keeps the words and pictures that a changed design still asks for", () => {
  const before = { name: "Ada", role: "Pilot", photo: { mediaId: "a".repeat(64) }, gone: "x" };
  const d = design("character-intro");
  d.inputs = d.inputs.filter((i) => i.id !== "role");
  expect(keepValues(d, before)).toEqual({ name: "Ada", photo: before.photo });
});
