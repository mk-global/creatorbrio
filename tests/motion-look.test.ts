/**
 * How a graphic looks when nobody has looked at it (#531): its words where
 * they can be seen, on something they can be read on, in the colours of any
 * brand and clear of the captions.
 */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import { captionBox } from "@/lib/video/capabilities/captions";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { brandStyle, contrast, inBrandOf } from "@/lib/video/motion/brand";
import { coverage } from "@/lib/video/motion/coverage";
import { NO_PLACEMENT } from "@/lib/video/motion/design";
import { naturalFrames } from "@/lib/video/motion/document";
import { layOut } from "@/lib/video/motion/layout";
import type { LibraryGraphic } from "@/lib/video/motion/library-types";
import { captionsThrough, dimWords, drawnBox, drawnWords, keepsTo, LEAST_CONTRAST, wordArea } from "@/lib/video/motion/measure";
import { shortestSeconds, unreadable } from "@/lib/video/motion/readable";
import { STARTERS } from "@/lib/video/motion/starters";
import { REFERENCE, type Layer, type MotionDesign, type MotionGraphic } from "@/lib/video/motion/types";
import { chromeExecutable } from "@/lib/video/render/chrome";
import { buildOverlay, overlayFonts } from "@/lib/video/render/overlay";
import { DEFAULT_FRAME_DEADLINE_MS, DEFAULT_LOAD_DEADLINE_MS, OverlayBrowser, servedFiles } from "@/lib/video/render/overlay-browser";
import type { RenderPlan } from "@/lib/video/render/plan";
import type { Brand } from "@/types/brand";
import type { JsonValue } from "@/types/production";

const fonts = { heading: "Montserrat", body: "Open Sans" };
/** A yellow that white cannot be read on, and a dark brand whose colours are nearly its ground. */
const LIGHT = { fonts, colors: { primary: "#f5c518", secondary: "#8a6d00", accent: "#e4572e", background: "#ffffff", surface: "#f6f3ea" } };
const DARK = { fonts, colors: { primary: "#1f2937", secondary: "#334155", accent: "#38bdf8", background: "#0b1020", surface: "#111827" } };
const design = (id: string): MotionDesign => structuredClone(STARTERS.find((s) => s.id === `starter-${id}`)!.design);
const graphic = (d: MotionDesign, rest: Partial<MotionGraphic> = {}): MotionGraphic => ({ design: d, values: {}, style: {}, speed: 1, place: NO_PLACEMENT, ...rest });
const inBrand = (d: MotionDesign, brand?: Pick<Brand, "colors" | "fonts">) => graphic(d, inBrandOf({ brandId: null, content: graphic(d) }, brand));
const covers = (g: MotionGraphic, canvas: { width: number; height: number }) => coverage(g, { canvas, fps: 30, durationFrames: naturalFrames(g) }) !== null;

describe("the starters in a video nobody has looked at", () => {
  const looks = [["their own look", undefined], ["a light brand", LIGHT], ["a dark brand", DARK]] as const;
  it.each(STARTERS.flatMap((s) => looks.flatMap(([look, brand]) => (["wide", "tall"] as const).map((layout) => [s.id, look, layout, s.design, brand] as const))))("%s in %s, %s: fits, reads and keeps clear", (id, __, layout, d, brand) => {
    const canvas = REFERENCE[layout];
    const g = inBrand(d, brand);
    expect(layOut(g, layout).warnings).toEqual([]);
    const words = drawnWords(g, canvas);
    const over = !covers(g, canvas);
    expect(words.length).toBeGreaterThan(0);
    expect(words.filter((w) => !keepsTo(w.box, wordArea(canvas, !over)))).toEqual([]);
    // One starter's small heading in this dark brand's light accent is too close to the white it stands on, and whoever places it is told.
    const dim = id === "starter-says-does" && brand === DARK ? ["WHAT THEY DO"] : [];
    expect(dimWords(words).flatMap((w) => w.lines)).toEqual(dim);
    expect(unreadable(g, { ...canvas, fps: 30 }, Math.max(naturalFrames(g) / 30, shortestSeconds(g, canvas)))).toEqual(dim.length > 0 ? expect.stringContaining("cannot be told from what is under them") : null);
    expect(words.filter((w) => w.bare)).toEqual([]);
    // What lies over the film can stand above captions of three lines.
    if (!over) return;
    const three = { preset: "sentence" as const, position: "lower" as const, cues: [{ text: "harbour ".repeat(15).trim() }] };
    const captions = captionBox(canvas, three, three.cues)!;
    // One that dims the film leaves the captions readable through it, and its own words over any film.
    if (d.layers.some((l) => l.bleed)) expect([captionsThrough(g, canvas, captions), words.every((w) => w.overAnyFilm)]).toEqual([true, true]);
    const drawn = drawnBox(g, canvas)!;
    expect(captions.top - 24 - wordArea(canvas, false).top).toBeGreaterThan(drawn.bottom - drawn.top);
  });

  it("holds long content in a tall video too, and says when a list has no room for its words", () => {
    const long = (id: string, values: MotionGraphic["values"]) => {
      const g = graphic(design(id), { values });
      return { warnings: layOut(g, "tall").warnings, outside: drawnWords(g, REFERENCE.tall).filter((w) => !keepsTo(w.box, wordArea(REFERENCE.tall, true))) };
    };
    const fits = { warnings: [], outside: [] };
    expect(long("character-intro", { name: "Marguerite Oyelaran-Whitcombe", role: "Keeper of the northern lighthouse", description: "She has brought every ship home but one, and in forty years she has never once told anybody which of them it was." })).toEqual(fits);
    expect(long("quote", { quote: "We were told that the lights would be left on for the boats, and when we came round the headland that night there was not one light to be seen along the whole of the coast.", speaker: "Marguerite Oyelaran-Whitcombe" })).toEqual(fits);
    expect(long("says-does", { left: "There was nothing at all wrong with the engine when we left the harbour that morning.", right: "Three separate entries describe a failing pump in the week before they sailed out." })).toEqual(fits);
    expect(long("statistic", { value: 100, label: "of the boats that left the harbour in the week before the storm had come home by Sunday" })).toEqual(fits);
    const event = (detail: string) => ({ when: "March 1961", what: "The harbour wall gives way", detail });
    expect(long("timeline", { events: Array.from({ length: 4 }, () => event("Two boats are lost")) })).toEqual(fits);
    expect(long("timeline", { events: Array.from({ length: 6 }, () => event("Two boats are lost")) }).warnings).toEqual([{ layer: "Events", problem: "crowded" }]);
  });
});

describe("measuring words", () => {
  const label = (change: Record<string, unknown> = {}, plate: Record<string, unknown> = {}): MotionDesign => ({
    ...design("lower-third"),
    layers: [{ type: "rect", box: { x: 100, y: 500, w: 800, h: 200 }, fill: "$surface", ...plate }, { type: "text", name: "Name", text: "{{name}}", box: { x: 120, y: 540, w: 700, h: 100 }, font: "heading", weight: 700, size: 60, color: "$text", ...change }] as Layer[],
  });
  const only = (d: MotionDesign, rest: Partial<MotionGraphic> = {}, canvas = REFERENCE.wide) => drawnWords(graphic(d, rest), canvas)[0];

  it("measures the lines, not their box, and follows where the video puts the graphic", () => {
    const { box } = only(label());
    expect(box).toMatchObject({ left: 120, top: 540 });
    expect(box.right).toBeLessThan(600);
    const moved = only(label(), { place: { x: 10, y: -20, scale: 0.5 } });
    expect(moved.box.left).toBeCloseTo(960 + 192 + (120 - 960) / 2);
    expect(moved.box.top).toBeCloseTo(540 - 216);
    expect(only(label(), {}, { width: 960, height: 540 }).box.left).toBeCloseTo(60);
  });

  it("knows a plate that is too thin, too short or gone before the words can be read, and takes a shadow for one", () => {
    expect(only(label()).bare).toBe(false);
    // By what is left of the brightest film under it, not by a share: a pale plate under dark words lets black film through.
    expect(only(label({}, { fill: "$surface/60" })).bare).toBe(false);
    expect(only(label({}, { fill: "$surface/40" })).bare).toBe(true);
    expect(only(label({ color: "#111111" }, { fill: "#ffffff/60" })).bare).toBe(false);
    expect(only(label({ color: "#111111" }, { fill: "#ffffff/30" })).bare).toBe(true);
    expect(only(label({}, { box: { x: 100, y: 500, w: 200, h: 200 } })).bare).toBe(true);
    expect(only(label({}, { fill: { type: "linear", angle: 90, stops: [{ color: "$surface/92", at: 0 }, { color: "$surface/0", at: 60 }] } })).bare).toBe(true);
    expect(only(label({}, { tracks: [{ prop: "opacity", keys: [[0, 0], [0.4, 1], [0.8, 1], [1.2, 0]] }] })).bare).toBe(true);
    expect(only(label({}, { tracks: [{ prop: "x", keys: [[0, 0], [1, 900]] }] })).bare).toBe(true);
    expect(only(label({ shadow: { x: 0, y: 2, blur: 12, color: "#000000/80" } }, { fill: "$surface/20" })).bare).toBe(false);
  });

  it("counts a soft shadow for the little it lays round letters, a held step as it is held, and a dark copy under the words as their edge", () => {
    const veil = (opacity: number, change: Record<string, unknown> = {}) => only(label(change, { fill: `#000000/${opacity}`, box: undefined, bleed: true })).overAnyFilm;
    const shadow = { x: 0, y: 0, blur: 24, color: "#000000/90" };
    expect([veil(60), veil(35), veil(35, { shadow }), veil(5, { shadow })]).toEqual([true, false, true, false]);
    // The plate is whole until it goes in one step, where the same keys without that are a fade.
    const until = (...ease: string[]) => only(label({}, { tracks: [{ prop: "opacity", keys: [[0, 1], [design("lower-third").poster + 0.3, 0, ...ease]] }] })).bare;
    expect([until("hold"), until()]).toEqual([false, true]);
    const twice = (x: number) => {
      const d = label();
      d.layers.splice(1, 0, { ...d.layers[1], name: "Edge", color: "#000000", box: { x, y: 542, w: 700, h: 100 } } as Layer);
      return drawnWords(graphic(d), REFERENCE.wide).map((w) => w.layer);
    };
    expect([twice(122), twice(400)]).toEqual([["Name"], ["Edge", "Name"]]);
  });

  it("reads captions through what dims the film, and not through what washes it out or cannot be worked out", () => {
    const captions = { left: 60, top: 788, right: 1860, bottom: 960 };
    const through = (layer: Record<string, unknown>) => captionsThrough(graphic(label({}, { bleed: true, box: undefined, ...layer })), REFERENCE.wide, captions);
    expect([through({ fill: "#000000/50" }), through({ fill: "#ffffff/80" }), through({ fill: "#000000/95" }), through({ fill: "#000000/50", blend: "screen" })]).toEqual([true, false, false, false]);
    // Only what lies where the captions are takes anything from them.
    expect(through({ fill: { type: "linear", angle: 180, stops: [{ color: "#000000/95", at: 0 }, { color: "#000000/95", at: 50 }, { color: "#000000/0", at: 70 }] } })).toBe(true);
  });

  it("sees the colour that is really under them, and never takes a picture for a ground", () => {
    expect(only(label({ color: "$background" })).grounds).toEqual([{ role: "surface", color: "#12161c", contrast: contrast("#0f1216", "#12161c") }]);
    expect(only(label({ color: "$text/10" })).grounds[0].contrast).toBeLessThan(LEAST_CONTRAST);
    expect(only(label({ tracks: [{ prop: "opacity", keys: [[0, 0], [1, 0.1]] }] })).grounds[0].contrast).toBeLessThan(LEAST_CONTRAST);
    // Words that are blended are still words, and nobody can say how they read.
    expect(only(label({ blend: "overlay" }))).toMatchObject({ lines: ["Maya Lindqvist"], bare: true });
    expect(only(label({}, { blend: "screen" }))).toMatchObject({ grounds: [], bare: true });
    const photo = label();
    photo.inputs.push({ id: "photo", type: "image", label: "Photograph" });
    photo.layers.splice(1, 0, { type: "image", input: "photo", box: { x: 100, y: 500, w: 800, h: 200 } });
    expect(only(photo)).toMatchObject({ grounds: [], bare: true });
  });
});

describe("where captions are", () => {
  const captions = (texts: string[], change: Record<string, unknown> = {}) => ({ preset: "sentence" as const, position: "lower" as const, wrap: "balanced", cues: texts.map((text, i) => ({ start: i * 10, end: (i + 1) * 10, text })), ...change });
  const texts = ["Short one.", "The harbour lights were left burning all night and nobody could say why", "lights were every extraordinarily happened the", "Nobody remembered whose responsibility putting them out had been, not even the master"];

  it("is nowhere without a cue, and as tall as the most lines of the cues that are shown", () => {
    const params = captions(texts);
    expect(captionBox(REFERENCE.wide, params, [])).toBeNull();
    // Two lines of a phrase at most 84 characters long, wide; three, tall.
    expect(captionBox(REFERENCE.wide, params, params.cues)).toEqual({ left: 60, top: 788, right: 1860, bottom: 960 });
    expect(captionBox(REFERENCE.wide, params, params.cues.slice(0, 1))!.top).toBe(860);
    expect(captionBox(REFERENCE.tall, params, params.cues)!.top).toBe(1248 - 28 - 3 * Math.ceil(1.2 * Math.floor(852 / (Math.ceil(texts[3].length / 3) * 0.6))));
  });

  it.runIf(chromeExecutable())("is where the capability lays the lines, wide and tall, at the bottom and in the middle", async () => {
    for (const layout of ["wide", "tall"] as const) {
      const canvas = REFERENCE[layout];
      for (const change of [{}, { position: "center" }, { preset: "kinetic", wrap: undefined }]) {
        const params = JSON.parse(JSON.stringify(captions(texts, change))) as ReturnType<typeof captions>;
        const plan = { canvas: { ...canvas, fps: 30 }, durationFrames: 40, graphics: [{ clipId: "c", trackId: "t", trackIndex: 0, capability: { id: "captions.timed", version: "1.0.0", params: params as unknown as Record<string, JsonValue> }, startFrame: 0, durationFrames: 40 }] } as Pick<RenderPlan, "canvas" | "graphics" | "durationFrames">;
        const files = await overlayFonts(plan, DEFAULT_CATALOG);
        const profileDir = await mkdtemp(path.join(tmpdir(), "creatorbrio-captions-"));
        const browser = await OverlayBrowser.launch(0, { signal: new AbortController().signal, executablePath: chromeExecutable()!, profileDir, canvas, fps: 30, frameDeadlineMs: DEFAULT_FRAME_DEADLINE_MS, loadDeadlineMs: DEFAULT_LOAD_DEADLINE_MS, served: servedFiles(buildOverlay(plan, { catalog: DEFAULT_CATALOG, fonts: files, target: "export" }), files) });
        try {
          for (const [i, cue] of params.cues.entries()) {
            const { data, info } = await sharp(await browser.capture(i * 10 + 9)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
            const inked = Array.from({ length: info.height }, (_, y) => y).filter((y) => data.subarray(y * info.width, (y + 1) * info.width).some((a) => a > 128));
            const box = captionBox(canvas, params, [cue])!;
            const said = `${layout} ${JSON.stringify(change)} ${cue.text}`;
            expect(inked[0], said).toBeGreaterThanOrEqual(box.top);
            expect(inked.at(-1), said).toBeLessThanOrEqual(box.bottom);
            // Never a line short; a line more only for the second, whose words just fit in two.
            expect(inked[0] - box.top, said).toBeLessThan(i === 1 ? 110 : 50);
          }
        } finally {
          await browser.close();
          await rm(profileDir, { recursive: true, force: true });
        }
      }
    }
  }, 120_000);
});

describe("starters put right in a library that has them", () => {
  it("gives one nobody changed its new design once, and leaves changed, deleted and damaged ones alone", async () => {
    const cwd = process.cwd();
    const workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-motion-starters-")));
    process.chdir(workdir);
    const file = (id: string) => path.join(workdir, `data/motion-graphics/starter-${id}.json`);
    const read = async (id: string) => JSON.parse(await readFile(file(id), "utf8")) as LibraryGraphic;
    /** The store as a server that has just started has it. */
    const store = async () => {
      vi.resetModules();
      return import("@/lib/video/motion/store");
    };
    const seeded = path.join(workdir, "data/motion-library.json");
    try {
      await (await store()).listGraphics();
      expect(JSON.parse(await readFile(seeded, "utf8"))).toMatchObject({ refreshed: 2 });
      // As a library made before the refresh has them: every starter with an older design.
      const old = async (id: string, change: Partial<LibraryGraphic>) => {
        const g = await read(id);
        await writeFile(file(id), JSON.stringify({ ...g, ...change, content: { ...g.content, design: { ...g.content.design, poster: 0.123 } } }));
      };
      await old("quote", { favourite: true, collection: "Calm", name: "My quotations" });
      await old("timeline", { revision: 2 });
      await old("statistic", { polished: 1 });
      await old("says-does", { origin: "variation" });
      await rm(file("breathing"));
      await writeFile(file("lower-third"), "{ not json");
      const { starters } = JSON.parse(await readFile(seeded, "utf8")) as { starters: string[] };
      await writeFile(seeded, JSON.stringify({ starters }));

      const { graphics, unreadable } = await (await store()).listGraphics();
      expect(await read("quote")).toMatchObject({ name: "My quotations", favourite: true, collection: "Calm", revision: 1, content: { design: design("quote") } });
      for (const id of ["timeline", "statistic", "says-does"]) expect((await read(id)).content.design.poster).toBe(0.123);
      expect(graphics.map((g) => g.id)).not.toContain("starter-breathing");
      expect(unreadable).toBe(1);
      expect(await readFile(file("lower-third"), "utf8")).toBe("{ not json");
      expect(JSON.parse(await readFile(seeded, "utf8"))).toEqual({ starters, refreshed: 2 });

      // Once: what is in the library after that is the person's.
      await old("quote", {});
      await (await store()).listGraphics();
      expect((await read("quote")).content.design.poster).toBe(0.123);
    } finally {
      vi.resetModules();
      process.chdir(cwd);
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("keeps a shape visible when a brand's own colour is its background, with words still readable on it (#615)", () => {
    const brand = (colors: Partial<typeof DARK.colors>) => brandStyle({ ...DARK, colors: { ...DARK.colors, ...colors } }).palette;
    for (const [background, text] of [["#171b22", "#f5f1e9"], ["#ffffff", "#111318"]]) {
      const look = brand({ background, primary: background, secondary: text });
      expect(look.background).toBe(background);
      expect(contrast(look.primary, background)).toBeGreaterThan(1.5);
      expect(contrast(look.text, look.primary)).toBeGreaterThan(4);
      expect(look.secondary).toBe(text);
    }
    // Told apart already: the brand's own colours, exactly.
    expect(brand({ background: "#171b22", primary: "#2b6fff", secondary: "#f5f1e9" })).toMatchObject({ primary: "#2b6fff", secondary: "#f5f1e9" });
  });
});
