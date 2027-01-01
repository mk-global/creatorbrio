/**
 * A motion graphic's design (#528): what the reader lets through, how it is
 * laid out and timed, and that nothing written in a design or its content can
 * reach the overlay document as anything but words and checked values.
 */
import { describe, expect, it } from "vitest";

import { drawable } from "@/lib/video/motion/assistant";
import { brandStyle, contrast } from "@/lib/video/motion/brand";
import { MOTION } from "@/lib/video/motion/capability";
import { coverage } from "@/lib/video/motion/coverage";
import { refreshed } from "@/lib/video/studio/motion-library";
import { carryContent, contentOf, keepValues, NO_PLACEMENT, readMotionDesign, rebaseEdits, labelledAlone, readMotionGraphic, shownDesign, withoutImages, withPicturesOf } from "@/lib/video/motion/design";
import { emitMotion } from "@/lib/video/motion/emit";
import { closestFont } from "@/lib/video/motion/fonts";
import { layOut, type LaidNode } from "@/lib/video/motion/layout";
import { STARTERS } from "@/lib/video/motion/starters";
import { TimeMap } from "@/lib/video/motion/timing";
import { MOTION_LIMITS, REFERENCE, type Layer, type MotionDesign, type MotionGraphic } from "@/lib/video/motion/types";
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

  it("sends a model back that puts a binding where a figure's fixed text goes, and leaves a stored design readable (#615)", () => {
    const d = structuredClone(STARTERS.find((x) => x.id === "starter-statistic")!.design);
    const figure = (layers: Layer[]): Extract<Layer, { type: "number" }> | undefined => layers.flatMap((l) => (l.type === "number" ? [l] : "children" in l ? [figure(l.children)] : [])).find(Boolean) as never;
    figure(d.layers)!.prefix = "{{unit}}";
    const read = readMotionDesign(d, { lenient: true });
    expect(read.ok ? [] : read.issues.map((i) => i.message)).toEqual([expect.stringContaining("fixed text")]);
    expect(readMotionDesign(d).ok).toBe(true);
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

describe("the largest designs", () => {
  const text = (words: string) => ({ type: "text" as const, text: words, box: { x: 0, y: 0, w: 300, h: 40 }, font: "body" as const, weight: 400, size: 200, minSize: 8, color: "$text" as const, maxLines: 20 });
  const long = (d: MotionDesign, words: string) => {
    d.inputs = [{ id: "list", type: "list", label: "Lines", min: 1, max: 12, item: [{ id: "words", type: "text", label: "Words", max: 400 }], default: Array.from({ length: 12 }, () => ({ words })) }] as unknown as MotionDesign["inputs"];
    return d;
  };
  it("are judged at once, whatever their words multiply to", () => {
    const words = "some words that go on ".repeat(18).trim();
    const many = long(design("quote"), words);
    many.layers = [{ type: "repeat", input: "list", layout: "free", children: Array.from({ length: 20 }, () => text("{{item.words}}")) }] as MotionDesign["layers"];
    const often = long(design("quote"), words);
    often.layers = [{ type: "repeat", input: "list", layout: "free", children: [text("{{item.words}}".repeat(20))] }] as MotionDesign["layers"];
    const started = performance.now();
    const [a, b] = [drawable(many), drawable(often)];
    // Minutes before; the limit only tells the two apart on a busy machine.
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(a).toMatchObject({ ok: false, problems: [expect.stringContaining("more words than can be drawn")] });
    expect(b).toMatchObject({ ok: false, problems: [expect.stringContaining("characters")] });
  });

  it("are refused to the designer when a video's document could not hold them", () => {
    const d = design("quote");
    const tracks = (["x", "y"] as const).map((prop) => ({ prop, keys: Array.from({ length: 12 }, (_, i) => [i / 4, i]) }));
    d.layers = Array.from({ length: 120 }, () => ({ type: "rect", box: { x: 0, y: 0, w: 9, h: 9 }, fill: "$accent", tracks })) as unknown as MotionDesign["layers"];
    expect(readMotionDesign(d).ok).toBe(true);
    expect(drawable(d)).toMatchObject({ ok: false, problems: [expect.stringContaining("too large")] });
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

  it("does not cover once it is moved aside or made smaller, and does when it is larger than where it went", () => {
    const placed = (x: number, y: number, scale: number) => coverage({ ...graphic(design("quote")), place: { x, y, scale } }, clip("wide"));
    expect(placed(0, 0, 1)).not.toBeNull();
    for (const [x, y, scale] of [[20, 0, 1], [0, -5, 1], [0, 0, 0.5], [30, 0, 1.5]]) expect(placed(x, y, scale), `${x} ${y} ${scale}`).toBeNull();
    expect(placed(20, -20, 1.5)).not.toBeNull();
  });

  it("does not count a ground that only rises as far as a number as hiding the film", () => {
    const d = design("statistic");
    const number = d.inputs.find((i) => i.type === "number")!.id;
    d.layers = [{ type: "rect", bleed: true, fill: "$background", origin: [50, 100], tracks: [{ prop: "scaleY", keys: [[0, 0], [1, 1]] }] }];
    expect(coverage(graphic(d), clip("wide"))).not.toBeNull();
    d.layers[0].tracks = [{ prop: "scaleY", by: number, keys: [[0, 0], [1, 1]] }];
    expect(readMotionDesign(d).ok).toBe(true);
    expect(coverage(graphic(d), clip("wide"))).toBeNull();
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

describe("what a changed design carries over", () => {
  type Item = Record<string, unknown>;
  const photo = { mediaId: "a".repeat(64) };
  const [a, b, c] = ["a", "b", "c"].map((x) => ({ mediaId: x.repeat(64) }));
  const [a1, b1] = ["1", "2"].map((x) => ({ mediaId: x.repeat(64) }));
  const from = { design: design("character-intro"), values: { name: "Meera", role: "Pilot", photo }, style: { palette: { accent: "#112233" as const } }, speed: 1 };
  type Answer = Parameters<typeof carryContent>[0];
  /** What the graphic says in the end, whichever of design and values holds it. */
  const says = (made: Answer, was: Parameters<typeof carryContent>[1], now = was) => contentOf(made.design, carryContent(made, was, now).values);
  /** The designer's answer: the graphic as it is shown it, with what it then changed. */
  const answered = (was: { design: MotionDesign; values: MotionGraphic["values"] }, change: (d: MotionDesign) => void = () => undefined): Answer => {
    const { design: shown, pictures } = structuredClone(shownDesign(was.design, was.values)) as { design: MotionDesign; pictures: never[] };
    change(shown);
    const read = readMotionDesign(shown, { lenient: true, pictures });
    if (!read.ok) throw new Error(JSON.stringify(read.issues));
    const made = withoutImages(read.value);
    return { design: made.design, values: { ...made.values, ...labelledAlone(shown, made.design, pictures) } };
  };
  const rename = (d: MotionDesign) => void ((d.inputs.find((i) => i.id === "name") as { default: string }).default = "Ravi");

  it("shows the designer the person's words in place of the samples, and never a picture", () => {
    const { design: shown } = shownDesign(from.design, from.values);
    expect(contentOf(shown as MotionDesign, {})).toMatchObject({ name: "Meera", role: "Pilot", photo: "picture-1" });
    expect(JSON.stringify(shown)).not.toContain(photo.mediaId);
  });
  it("takes the words the designer was asked for over those set before, and keeps the rest", () => {
    expect(says(answered(from, rename), from)).toMatchObject({ name: "Ravi", role: "Pilot", photo });
    expect(carryContent(answered(from, rename), from, from)).toMatchObject({ style: {}, speed: 1 });
  });
  it("can put back the words the design was made with", () => {
    const first = (from.design.inputs.find((i) => i.id === "name") as { default: string }).default;
    expect(says(answered(from, (d) => void ((d.inputs.find((i) => i.id === "name") as { default: string }).default = first)), from).name).toBe(first);
  });
  it("keeps what the person set while it was being made", () => {
    const now = { ...from, values: { ...from.values, name: "Tomas" }, style: { palette: { accent: "#112233" as const, text: "#445566" as const } }, speed: 0.5 };
    expect(says(answered(from, rename), from, now)).toMatchObject({ name: "Tomas", role: "Pilot", photo });
    expect(carryContent(answered(from, rename), from, now)).toMatchObject({ style: { palette: { text: "#445566" } }, speed: 0.5 });
  });

  it("keeps the design's own look when the person went back to it meanwhile", () => {
    const now = { ...from, style: {} };
    const made = answered(from, (d) => void (d.style.palette.accent = "#112233"));
    expect(carryContent(made, from, now).style.palette?.accent).toBe(from.design.style.palette.accent);
  });

  it("keeps the pace of a list that is longer than its design was made for, through a change of something else", () => {
    const six = { design: design("timeline"), values: { events: Array.from({ length: 6 }, (_, i) => ({ when: `190${i}`, what: `Event ${i}`, detail: "" })) }, style: {}, speed: 1 };
    const starts = (c: Pick<MotionGraphic, "design" | "values">) => {
      const delays = (nodes: LaidNode[]): number[] => nodes.flatMap((n) => [Math.round(n.delay * 1000), ...delays(n.children)]);
      return delays(layOut({ ...graphic(c.design), values: c.values }, "wide").order.map((o) => o.node));
    };
    const was = starts(six);
    expect(Math.max(...was)).toBe(2200);
    const once = carryContent(answered(six, (d) => void (d.style.palette.accent = "#00aa55")), six, six);
    expect(starts(once)).toEqual(was);
    expect(starts(carryContent(answered(once), once, once))).toEqual(was);
  });
  it("takes a photograph out when the request does, and a correction does not bring it back", () => {
    const out = answered(from, (d) => void ((d.inputs.find((i) => i.id === "photo") as { default?: null }).default = null));
    expect(says(out, from).photo).toBeNull();
    const looked = withPicturesOf(out, { design: out.design, values: {} });
    expect(says(looked, from).photo).toBeNull();
    // The correction may take its empty place out as well, which must still be a graphic that can be saved.
    const gone = structuredClone(out.design);
    gone.inputs = gone.inputs.filter((i) => i.id !== "photo");
    expect(withPicturesOf(out, { design: gone, values: {} }).values).toEqual({});
    // In a correction the same null means nothing: only stand-ins are seen there.
    const kept = answered(from);
    expect(says(withPicturesOf(kept, { design: kept.design, values: { photo: null } }), from).photo).toEqual(photo);
  });
  it("moves a photograph that stands alone with its person: into a list, out of one, or to the other side", () => {
    type Input = { id: string; type: string; default?: unknown };
    const inputs = (d: MotionDesign) => d.inputs as unknown as Input[];
    const by = (d: MotionDesign, id: string) => inputs(d).find((i) => i.id === id)!;
    const more = (d: MotionDesign, ...add: Input[]) => {
      const read = readMotionDesign({ ...d, inputs: [...d.inputs, ...add] });
      if (!read.ok) throw new Error(JSON.stringify(read.issues));
      return read.value;
    };
    const base = design("quote");
    const slot = (id: string) => ({ id, type: "image", label: id });
    const text = (id: string) => ({ id, type: "text", label: id, max: 40, default: "" });
    const two = { design: more(base, text("left"), slot("leftPhoto"), text("right"), slot("rightPhoto")), values: { left: "Ann", leftPhoto: a1, right: "Bob", rightPhoto: b1 }, style: {}, speed: 1 };
    const swapped = answered(two, (d) => {
      [by(d, "left").default, by(d, "right").default] = ["Bob", "Ann"];
      [by(d, "leftPhoto").default, by(d, "rightPhoto").default] = [by(d, "rightPhoto").default, by(d, "leftPhoto").default];
    });
    expect(says(swapped, two)).toMatchObject({ left: "Bob", leftPhoto: b1, right: "Ann", rightPhoto: a1 });
    const listed = answered(two, (d) => {
      const people = [["left", "leftPhoto"], ["right", "rightPhoto"]].map(([n, f]) => ({ who: by(d, n).default, face: by(d, f).default }));
      inputs(d).splice(base.inputs.length, 4, { id: "people", type: "list", label: "People", min: 1, max: 4, item: [text("who"), slot("face")], default: people } as Input);
    });
    expect(says(listed, two).people).toEqual([{ who: "Ann", face: a1 }, { who: "Bob", face: b1 }]);
    // Moved to a place that was empty, it leaves the one it had.
    const one = { ...two, values: { left: "Ann", leftPhoto: a1, right: "Bob" } } as unknown as typeof two;
    expect(says(answered(one, (d) => {
      by(d, "rightPhoto").default = by(d, "leftPhoto").default;
      delete by(d, "leftPhoto").default;
    }), one)).toMatchObject({ leftPhoto: null, rightPhoto: a1 });
    // Without a label it stays where it was.
    expect(says(answered(two, (d) => void delete by(d, "leftPhoto").default), two)).toMatchObject({ leftPhoto: a1, rightPhoto: b1 });
  });

  describe("in a list", () => {
    const withList = (fields: Item[], items: Item[], more: Item = {}): MotionDesign => {
      const read = readMotionDesign({ ...design("quote"), inputs: [...design("quote").inputs, { id: "people", type: "list", label: "People", min: 1, max: 6, item: fields, default: items, ...more }] });
      if (!read.ok) throw new Error(JSON.stringify(read.issues));
      return read.value;
    };
    const [who, age, face] = [{ id: "who", type: "text", label: "Who", max: 40 }, { id: "age", type: "number", label: "Age", min: 0, max: 200 }, { id: "face", type: "image", label: "Face" }];
    const place = { id: "place", type: "text", label: "Place", max: 40 };
    const mine = [{ who: "Ann", age: 31, face: a }, { who: "Bob", age: 32, face: b }, { who: "Cy", age: 33, face: c }];
    const was = { design: withList([who, age, face], [{ who: "Sample", age: 1 }, { who: "Other", age: 2 }]), values: { people: mine }, style: {}, speed: 1 };
    const list = (d: MotionDesign) => d.inputs.find((i) => i.id === "people") as unknown as { item: Item[]; default: Item[]; max: number };
    const after = (change: (l: ReturnType<typeof list>) => void, now: Parameters<typeof carryContent>[2] = was) => says(answered(was, (d) => change(list(d))), was, now).people as Item[];

    it("keeps the person's items when a field comes or goes", () => {
      expect(after((l) => void l.item.push(place))).toEqual(mine.map((p) => ({ ...p, place: "" })));
      expect(after((l) => {
        l.item = [who, face];
        l.default = l.default.map((p) => ({ who: p.who, face: p.face }));
      })).toEqual(mine.map((p) => ({ who: p.who, face: p.face })));
    });
    it("takes the words the request gave for a new field, and one field told apart as two", () => {
      const places = ["Oslo", "Lima", "Rome"];
      expect(after((l) => {
        l.item.push(place);
        l.default = l.default.map((p, i) => ({ ...p, place: places[i] }));
      })).toEqual(mine.map((p, i) => ({ ...p, place: places[i] })));
      expect(after((l) => {
        l.item = [{ ...who, id: "first" }, { ...who, id: "last" }, face];
        l.default = l.default.map((p) => ({ first: p.who, last: "Hale", face: p.face }));
      })).toEqual(mine.map((p) => ({ first: p.who, last: "Hale", face: p.face })));
    });
    it("shows the designer a label for each picture, and takes no other", () => {
      const { design: shown, pictures } = shownDesign(was.design, was.values);
      expect(list(shown as MotionDesign).default.map((p) => p.face)).toEqual(["picture-1", "picture-2", "picture-3"]);
      expect(pictures).toEqual([a, b, c]);
      expect(JSON.stringify(shown)).not.toContain(a.mediaId);
      expect(after((l) => l.default.forEach((p, i) => (p.face = ["picture-9", { mediaId: a.mediaId }, "picture-3"][i]))).map((p) => p.face)).toEqual([null, null, c]);
      expect(JSON.stringify(answered(was).design)).not.toContain(a.mediaId);
    });
    it("tells an item that was renamed from one that took its place", () => {
      expect(after((l) => void (l.default[2].who = "Dee"))[2]).toEqual({ ...mine[2], who: "Dee" });
      expect(after((l) => void (l.default[2] = { who: "Dee", age: 9, face: null }))[2]).toEqual({ who: "Dee", age: 9, face: null });
      expect(after((l) => {
        l.default.shift();
        l.default.push({ who: "Dee", age: 9 });
      })).toEqual([mine[1], mine[2], { who: "Dee", age: 9, face: null }]);
    });
    it("keeps the pictures of a list that holds nothing else, and of items with unusual spaces", () => {
      const only = { design: withList([face], [{}, {}]), values: { people: [{ face: a }, { face: b }] }, style: {}, speed: 1 };
      const with4 = answered(only, (d) => void list(d).default.push({}));
      expect(says(with4, only).people).toEqual([{ face: a }, { face: b }, { face: null }]);
      const spaced = { ...was, values: { people: [mine[0], { who: "Cy  Hale\u00a0Jr", age: 1, face: c }] } };
      expect(says(answered(spaced, (d) => void list(d).default.shift()), spaced).people).toEqual([spaced.values.people[1]]);
    });
    it("keeps a figure when words become a number or a number words, and never shows another's", () => {
      const [year, count] = [{ id: "when", type: "number", label: "When", min: 0, max: 9_999_999 }, { id: "when", type: "text", label: "When", max: 20 }];
      const cases: [Item, Item, unknown[], unknown[]][] = [
        [count, year, ["1867", "3,400,000", "85%", "about 90"], [1867, 3_400_000, 85, 0]],
        [year, count, [1867, 85], ["1867", "85"]],
      ];
      for (const [old, now, given, want] of cases) {
        const items = given.map((when, i) => ({ who: `P${i}`, when }));
        const start = { design: withList([who, old], [{ who: "S" }]), values: { people: items }, style: {}, speed: 1 } as unknown as typeof was;
        const library = withList([who, now], items.map((p) => ({ ...p, when: now === year ? 7 : "about 7" })));
        const clip = { ...graphic(start.design), values: start.values } as unknown as MotionGraphic;
        const whens = (v: MotionGraphic["values"]) => (v.people as Item[]).map((p) => p.when);
        expect(whens(contentOf(library, refreshed(clip, { design: library, values: {}, style: {}, speed: 1 } as Parameters<typeof refreshed>[1]).values))).toEqual(want);
        // The last one is set while the change is made.
        const before = { ...start, values: { people: [...items.slice(0, -1), { who: "P9", when: old === year ? 1 : "1" }] } } as unknown as typeof was;
        const change = { design: library, values: {} };
        expect(whens(contentOf(library, carryContent(change, before, start).values)).at(-1)).toEqual(want.at(-1));
      }
      // A number whose field was renamed is not the library's either.
      const amount = { ...count, id: "amount" };
      const start = { ...graphic(withList([who, year], [{ who: "S" }])), values: { people: [{ who: "Users", when: 3_400_000 }] } } as unknown as MotionGraphic;
      const renamed = withList([who, amount], [{ who: "Users", amount: "1.2M" }]);
      expect(contentOf(renamed, refreshed(start, { design: renamed, values: {}, style: {}, speed: 1 } as Parameters<typeof refreshed>[1]).values).people).toEqual([{ who: "Users", amount: "" }]);
      // And one that stands alone, in a video or set meanwhile.
      const alone = (input: Item) => {
        const read = readMotionDesign({ ...design("quote"), inputs: [...design("quote").inputs, { id: "figure", label: "Figure", ...input }] });
        if (!read.ok) throw new Error(JSON.stringify(read.issues));
        return read.value;
      };
      const [asText, asNumber] = [alone({ type: "text", max: 20, default: "about 87%" }), alone({ type: "number", min: 0, max: 100, default: 87 })];
      for (const [from, to, given, want] of [[asNumber, asText, 85, "85"], [asText, asNumber, "85%", 85], [asText, asNumber, "most", 0]] as const) {
        const base = { design: from, values: {}, style: {}, speed: 1 };
        const set = { ...base, values: { figure: given } };
        expect(refreshed({ ...graphic(from), values: set.values }, { ...base, design: to } as Parameters<typeof refreshed>[1]).values.figure).toBe(want);
        expect(carryContent({ design: to, values: {} }, base, set).values.figure).toBe(want);
      }
    });
    it("takes a new number that nobody told for empty", () => {
      const year = { id: "year", type: "number", label: "Year", min: 0, max: 3000 };
      for (const none of [null, ""]) {
        expect(after((l) => {
          l.item.push(year);
          l.default.forEach((p) => (p.year = none));
        })).toEqual(mine.map((p) => ({ ...p, year: 0 })));
      }
    });
    it("lets a list be shorter than it was made for when that is asked", () => {
      const three = { ...was, design: withList([who, age, face], [1, 2, 3].map((n) => ({ who: `S${n}`, age: n })), { min: 3 }) };
      const made = answered(three, (d) => void list(d).default.pop());
      const content = carryContent(made, three, three);
      expect(contentOf(content.design, content.values).people).toEqual(mine.slice(0, 2));
      expect(readMotionGraphic({ ...content, place: NO_PLACEMENT }).ok).toBe(true);
    });
    it("lays what was set meanwhile over the change item by item", () => {
      const now = { ...was, values: { people: [mine[0], mine[1], { ...mine[2], face: photo }] } };
      const picked = { ...mine[2], face: photo };
      const cases: [(l: ReturnType<typeof list>) => void, Item[]][] = [
        [(l) => void (l.default[1].who = "Robert"), [mine[0], { ...mine[1], who: "Robert" }, picked]],
        [(l) => void l.default.unshift({ who: "Dee", age: 9 }), [{ who: "Dee", age: 9, face: null }, mine[0], mine[1], picked]],
        [(l) => l.default.forEach((p) => (p.who = `${p.who}!`)), [...mine.slice(0, 2), picked].map((p) => ({ ...p, who: `${p.who}!` }))],
      ];
      for (const [change, want] of cases) {
        expect(after(change, now)).toEqual(want);
        // The same for what is not saved yet.
        const made = answered(was, (d) => change(list(d)));
        const changed = carryContent(made, was, was);
        expect(contentOf(changed.design, rebaseEdits(changed, was, now).values).people).toEqual(want);
      }
      const added = { ...was, values: { people: [...mine, { who: "Eve", age: 5, face: null }] } };
      expect(after((l) => void (l.default[1].who = "Robert"), added)).toEqual(added.values.people);
    });
    it("gives what a change says of someone to nobody else when items were replaced, moved or added meanwhile", () => {
      const dee = { who: "Dee", age: 9, face: null };
      const years = (l: ReturnType<typeof list>) => {
        l.item.push(place);
        l.default = l.default.map((p, i) => ({ ...p, place: ["Oslo", "Lima", "Rome"][i] }));
      };
      const [ann, bob, cy] = mine.map((p, i) => ({ ...p, place: ["Oslo", "Lima", "Rome"][i] }));
      const cases: [Item[], Item[]][] = [
        [[mine[1], mine[2], dee], [bob, cy, { ...dee, place: "" }]],
        [[mine[0], mine[1], dee], [ann, bob, { ...dee, place: "" }]],
        [[mine[1], { ...mine[0], who: "Anna" }, mine[2]], [bob, { ...ann, who: "Anna", place: "" }, cy]],
        [[...mine, dee], [ann, bob, cy, { ...dee, place: "" }]],
      ];
      for (const [people, want] of cases) {
        const now = { ...was, values: { people } } as Parameters<typeof carryContent>[2];
        expect(after(years, now)).toEqual(want);
        const changed = carryContent(answered(was, (d) => years(list(d))), was, was);
        expect(contentOf(changed.design, rebaseEdits(changed, was, now).values).people).toEqual(want);
      }
    });
    it("puts an edit made meanwhile on its own item only, however the change reorders, rewords, replaces or swaps", () => {
      const [when, title, city, about] = ["when", "title", "city", "about"].map((id) => ({ id, type: "text", label: id, max: 60, default: "" }));
      const say = (items: Item[], change: (l: ReturnType<typeof list>) => void, people: Item[], fields: Item[]) => {
        const start = { design: withList(fields, [{}]), values: { people: items }, style: {}, speed: 1 } as unknown as typeof was;
        const now = { ...start, values: { people } } as unknown as typeof was;
        const made = answered(start, (d) => change(list(d)));
        const saved = says(made, start, now).people;
        const changed = carryContent(made, start, start);
        expect(contentOf(changed.design, rebaseEdits(changed, start, now).values).people).toEqual(saved);
        return saved;
      };
      const events = [{ when: "1911", title: "The second prize", city: "Stockholm" }, { when: "1903", title: "The first prize", city: "Paris" }, { when: "1934", title: "The last year", city: "Passy" }];
      const fixed = [{ ...events[0], city: "Stockholm, Sweden" }, events[1], events[2]];
      expect(say(events, (l) => (l.default = [1, 0, 2].map((i) => ({ ...l.default[i], title: String(l.default[i].title).slice(4) }))), fixed, [when, title, city])).toEqual([{ ...events[1], title: "first prize" }, { ...fixed[0], title: "second prize" }, { ...events[2], title: "last year" }]);
      // Every word in other words: nobody can tell, so the list stays the person's.
      expect(say(events, (l) => l.default.forEach((p) => Object.keys(p).forEach((k) => (p[k] = `${p[k]}?`))), fixed, [when, title, city])).toEqual(fixed);
      // Two people who get each other's photograph.
      const captain = [{ ...mine[0], age: 41 }, mine[1], mine[2]];
      expect(after((l) => ([l.default[0].face, l.default[1].face] = [l.default[1].face, l.default[0].face]), { ...was, values: { people: captain } } as typeof was)).toEqual([{ ...captain[0], face: b }, { ...mine[1], face: a }, mine[2]]);
      // Someone else in the same place who shares one thing with the one before.
      const crew = [{ title: "Director", when: "Ann Hale", city: "Oslo" }, { title: "Producer", when: "Cy Moss", city: "Rome" }];
      const dee = { title: "Sound", when: "Dee Park", city: "Rome" };
      expect(say(crew, (l) => {
        l.item.push(about);
        l.default = l.default.map((p) => ({ ...p, about: `About ${p.when}` }));
      }, [crew[0], dee], [title, when, city])).toEqual([{ ...crew[0], about: "About Ann Hale" }, { ...dee, about: "" }]);
      expect(say(crew, (l) => (l.default[1] = { title: "Sound", when: "Zoe", city: "Rome" }), [crew[0], { ...crew[1], city: "Milan" }], [title, when, city])).toEqual([crew[0], { ...crew[1], city: "Milan" }]);
    });
    it("gives nobody the name of someone else when the field that names them is split", () => {
      const [name, first, last, role] = ["name", "first", "last", "role"].map((id) => ({ id, type: "text", label: id, max: 60, default: "" }));
      const people = [{ name: "Ann Hale", role: "Pilot", face: a }, { name: "Cy Moss", role: "Cook", face: c }];
      const start = { design: withList([name, role, face], [{}]), values: { people }, style: {}, speed: 1 } as unknown as typeof was;
      const dee = { name: "Dee Park", role: "Cook", face: b };
      const split = answered(start, (d) => {
        const l = list(d);
        l.item = [first, last, role, face];
        l.default = l.default.map((p) => ({ first: String(p.name).split(" ")[0], last: String(p.name).split(" ")[1], role: p.role, face: p.face }));
      });
      expect(says(split, start).people).toEqual([{ first: "Ann", last: "Hale", role: "Pilot", face: a }, { first: "Cy", last: "Moss", role: "Cook", face: c }]);
      const want = [{ first: "Ann", last: "Hale", role: "Pilot", face: a }, { first: "", last: "", role: "Cook", face: b }];
      expect(says(split, start, { ...start, values: { people: [people[0], dee] } } as unknown as typeof was).people).toEqual(want);
      // Also for someone who has everything else in common, put there meanwhile or in a video.
      const twin = { ...people[1], name: "Dee Park" };
      const blank = [want[0], { first: "", last: "", role: "Cook", face: c }];
      expect(says(split, start, { ...start, values: { people: [people[0], twin] } } as unknown as typeof was).people).toEqual(blank);
      const done = carryContent(split, start, start);
      expect(contentOf(done.design, refreshed({ ...graphic(start.design), values: { people: [people[0], twin] } } as unknown as MotionGraphic, done as Parameters<typeof refreshed>[1]).values).people).toEqual(blank);
      expect(contentOf(done.design, refreshed({ ...graphic(start.design), values: { people: [people[0], dee] } } as unknown as MotionGraphic, done as Parameters<typeof refreshed>[1]).values).people).toEqual(want);
    });
    it("tells items without words apart by their pictures, and never guesses", () => {
      const blank = (face: unknown, name = "") => ({ who: name, face });
      const gallery = { design: withList([who, face], [{ who: "S" }]), values: { people: [blank(a), blank(b), blank(c)] }, style: {}, speed: 1 } as typeof was;
      const d = { mediaId: "d".repeat(64) };
      const change = (edit: (l: ReturnType<typeof list>) => void, people: Item[]) => says(answered(gallery, (x) => edit(list(x))), gallery, { ...gallery, values: { people } } as typeof was).people;
      expect(change((l) => void l.default.unshift(l.default.pop()!), [blank(a), blank(d), blank(c)])).toEqual([blank(c), blank(a), blank(d)]);
      expect(change((l) => void l.default.shift(), [blank(a), blank(b), blank(c, "Cy")])).toEqual([blank(b), blank(c, "Cy")]);
      const only = { design: withList([face], [{}, {}]), values: { people: [{ face: a }, { face: null }, { face: c }] }, style: {}, speed: 1 } as unknown as typeof was;
      const set = [{ face: a }, { face: d }, { face: c }];
      expect(says(answered(only, (x) => void list(x).default.unshift({})), only, { ...only, values: { people: set } } as typeof was).people).toEqual(set);
    });
    it("keeps each picture with its own item when one is taken out, added, moved or put in other words", () => {
      expect(after((l) => void l.default.shift())).toEqual(mine.slice(1));
      expect(after((l) => void l.default.unshift({ who: "Zed", age: 9 }))).toEqual([{ who: "Zed", age: 9, face: null }, ...mine]);
      expect(after((l) => void l.default.reverse())).toEqual([...mine].reverse());
      expect(after((l) => void (l.default[1].who = "Rob"))).toEqual([mine[0], { ...mine[1], who: "Rob" }, mine[2]]);
      expect(after((l) => {
        l.default = [l.default[2], { ...l.default[1], who: "Rob" }, l.default[0]];
      })).toEqual([mine[2], { ...mine[1], who: "Rob" }, mine[0]]);
    });
    it("keeps an item that was edited meanwhile, with what the change gave the others", () => {
      const now = { ...was, values: { people: [{ ...mine[0], who: "Anna" }, mine[1], mine[2]] } };
      expect(after((l) => {
        l.item.push(place);
        l.default = l.default.map((p) => ({ ...p, place: "Oslo" }));
      }, now)).toEqual([{ ...mine[0], who: "Anna", place: "Oslo" }, { ...mine[1], place: "Oslo" }, { ...mine[2], place: "Oslo" }]);
    });

    describe("of a video that takes the library's version", () => {
      const held = { ...graphic(was.design), values: was.values };
      const latest = (d: MotionDesign, values: Item = {}) => ({ design: d, values, style: {}, speed: 1 }) as Parameters<typeof refreshed>[1];
      const shown = (d: MotionDesign, values?: Item, clip: MotionGraphic = held) => contentOf(d, refreshed(clip, latest(d, values)).values);
      it("gives a person put in someone's place, picture kept, nothing the library says of the other", () => {
        const d = withList([who, age, face, place], [{ who: "Sample", age: 1, place: "" }]);
        const clip = { ...held, values: { people: [{ ...mine[0], who: "Dee" }, mine[1]] } };
        expect(shown(d, { people: mine.map((p) => ({ ...p, place: "Oslo" })) }, clip).people).toEqual([{ ...mine[0], who: "Dee", place: "" }, { ...mine[1], place: "Oslo" }]);
      });
      it("keeps the video's own items and brings in a new field that says something of the same ones", () => {
        const d = withList([who, age, face, place], [{ who: "Sample", age: 1, place: "Sampleville" }]);
        expect(shown(d).people).toEqual(mine.map((p) => ({ ...p, place: "" })));
        expect(shown(d, { people: mine.map((p) => ({ ...p, place: "Oslo" })) }).people).toEqual(mine.map((p) => ({ ...p, place: "Oslo" })));
      });
      it("keeps them when the design now wants more of them", () => {
        const d = withList([who, age, face], Array.from({ length: 4 }, (_, i) => ({ who: `S${i}`, age: i })), { min: 4 });
        expect(shown(d).people).toEqual([...mine, { who: "", age: 0, face: null }]);
      });
      it("leaves out a picture that was taken out of the video", () => {
        const clip = { ...graphic(design("character-intro")), values: { photo: null } };
        const d = structuredClone(clip.design);
        d.duration += 1;
        expect(refreshed(clip, latest(d, { photo })).values.photo).toBeNull();
        expect(refreshed({ ...clip, values: {} }, latest(d, { photo })).values.photo).toEqual(photo);
      });
      it("keeps words that are the design's own, whatever the library says now", () => {
        const clip = graphic(design("lower-third"));
        const own = contentOf(clip.design, {});
        const d = structuredClone(clip.design);
        d.duration += 1;
        expect(shown(d, { name: "Tom Hale" }, clip)).toEqual(own);
        rename(d);
        expect(shown(d, {}, clip)).toEqual(own);
      });
    });
  });
});

describe("what is set by hand and not saved, when the graphic changes under it", () => {
  const on = { design: design("character-intro"), values: { name: "Meera", role: "Pilot" }, style: { palette: { accent: "#112233" as const, text: "#445566" as const } }, speed: 1 };
  // The designer made it slower, wrote other words, took the colours into the design and renamed an input.
  const changed = design("character-intro");
  changed.style.palette.accent = "#00aa00";
  changed.inputs = changed.inputs.map((i) => (i.id === "role" ? { ...i, id: "job" } : i));
  const now = { design: changed, values: {}, style: {}, speed: 0.5 };

  it("lays only what was touched over the change", () => {
    expect(rebaseEdits(now, on, { ...on, values: { ...on.values, name: "Tomas" } })).toEqual({ values: { name: "Tomas" }, style: {}, speed: 0.5 });
    expect(rebaseEdits(now, on, { values: on.values, style: { palette: { ...on.style.palette, text: "#ffffff" } }, speed: 2 })).toEqual({ values: {}, style: { palette: { text: "#ffffff" } }, speed: 2 });
    expect(rebaseEdits(now, on, on)).toEqual({ values: {}, style: {}, speed: 0.5 });
  });
  it("leaves out what the graphic no longer asks for, and puts back what was put back", () => {
    expect(rebaseEdits(now, on, { ...on, values: { name: "Meera", role: "Captain" } }).values).toEqual({});
    const kept = { ...on, values: { name: "Meera", role: "Pilot" } };
    expect(rebaseEdits(kept, on, { ...on, values: { role: "Pilot" } }).values).toEqual({ role: "Pilot", name: contentOf(on.design, {}).name });
  });
});

it("takes an entrance and an exit that fill the whole length, however the decimals add up", () => {
  const d = { ...design("statistic"), duration: 0.6, intro: 0.2, outro: 0.4, poster: 0.3 };
  expect(readMotionDesign(d).ok).toBe(true);
  expect(readMotionDesign({ ...d, outro: 0.45 }).ok).toBe(false);
});

it("lets a designer name no picture, and shows only so many", () => {
  const people = (faces: unknown[]) => [{ id: "people", type: "list", label: "People", min: 1, max: 12, item: [{ id: "who", type: "text", label: "Who", max: 40 }, ...["a", "b", "c"].map((id) => ({ id, type: "image", label: id }))], default: faces }];
  const named = { ...design("quote"), inputs: [...design("quote").inputs, ...people([{ who: "Ann", a: { mediaId: "a".repeat(64) } }])] };
  const read = readMotionDesign(named, { lenient: true });
  expect(read.ok && read.value.inputs.at(-1)).toMatchObject({ default: [{ who: "Ann", a: null }] });
  const plain = { ...design("quote"), inputs: [...design("quote").inputs, ...people([{ who: "Ann" }])] };
  const faces = (n: number) => Array.from({ length: 12 }, (_, i) => ({ who: "x", ...Object.fromEntries(["a", "b", "c"].flatMap((id, f) => (i * 3 + f < n ? [[id, { mediaId: "a".repeat(64), frameUs: i * 3 + f }]] : []))) }));
  expect(readMotionGraphic({ design: plain, values: { people: faces(24) } }).ok).toBe(true);
  expect(readMotionGraphic({ design: plain, values: { people: faces(25) } })).toMatchObject({ ok: false, issues: [{ path: "/values" }] });
});

it("matches a brand's font by its whole name", () => {
  expect(["Roboto Mono", "Roboto Condensed", "Roboto", "Playfair Display SC", "Cormorant Infant", "Source Serif 4", "Nobody Knows"].map(closestFont)).toEqual(["mono", "condensed", "sans", "serif", "elegant", "serif", "sans"]);
});
