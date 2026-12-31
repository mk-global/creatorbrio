/**
 * The format of a thumbnail (#614): what a design may hold, that a change
 * touches only what it names, and what the page does to a design by hand.
 */
import { describe, expect, it } from "vitest";

import { nextTry } from "@/components/studio/thumbnails/make/begun";
import { addLayer, coloursOf, dragged, intoPicture, layerAt, moveLayer, recoloured, shift, snapped } from "@/components/studio/thumbnails/make/edit";
import { applyChange, readDesign, type Design, type DrawingLayer, type ShapeLayer } from "@/lib/video/thumbnails/make/design";
import { drawDesign, drawParts } from "@/lib/video/thumbnails/make/draw";
import { merged, resized } from "@/lib/video/thumbnails/make/making";
import { addVersion, after, before, type Concept, type Turn, type Work } from "@/lib/video/thumbnails/make/project";

const PICTURES = new Set(["a1"]);
const design = (): Design =>
  readDesign(
    {
      ground: { centre: "#204050", edge: "#000000", at: [40, 40], reach: 80 },
      layers: [
        { id: "face", kind: "picture", name: "The face", picture: "a1", x: 0, y: 0, w: 50, h: 100, fit: "contain", held: true },
        { id: "ball", kind: "drawing", name: "The ball", x: 50, y: 20, w: 30, h: 60, paper: [100, 100], items: [{ form: "circle", x: 10, y: 10, w: 80, h: 80, fill: { from: "#ffffff", to: "#ffffff80", angle: 90 }, stroke: "#112233" }] },
        { id: "words", kind: "text", name: "The words", text: "TOO BIG", font: "Anton", size: 120, x: 50, y: 5, w: 45, h: 20 },
        { id: "dark", kind: "light", name: "Dark edges", light: "vignette" },
      ],
    },
    PICTURES
  )!.design;

describe("a design", () => {
  it("keeps only what can be drawn, and counts what cannot", () => {
    const read = readDesign({ ground: "url(http://example.com)", layers: [{ kind: "script", text: "x" }, { kind: "text", text: "  " }, { kind: "drawing", items: [{ form: "path", d: "M0 0 url(#x)", fill: "#fff" }] }, { kind: "text", text: "Yes", font: "A;}body{", colour: "red;background:url(x)", x: 9999 }] }, PICTURES)!;
    expect(read.unusable).toBe(3);
    expect(read.design.ground).toBe("#111111");
    expect(read.design.layers).toEqual([expect.objectContaining({ kind: "text", font: "Inter", colour: "#ffffff", x: 150 })]);
  });

  it("is drawn with its words as words, never as markup, and only from the pictures it is given", () => {
    const d = design();
    const html = drawDesign({ ...d, layers: d.layers.map((l) => (l.kind === "text" ? { ...l, text: '<img src=x onerror="alert(1)">', name: '"><script>' } : l)) }, { prefix: "t", address: (id) => `/p/${id}` });
    expect(html).not.toMatch(/<script|<img src=x/);
    expect([...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1])).toEqual(["/p/a1"]);
    expect(drawParts(d, { prefix: "t", address: (id) => `/p/${id}` }).map((p) => p.id)).toEqual(["face", "ball", "words", "dark"]);
  });
});

describe("a change asked for", () => {
  it("touches what it names and leaves every other part exactly as it was", () => {
    const d = design();
    const { design: next, touched, held } = applyChange(d, { change: [{ id: "ball", set: { w: 45, h: 90 } }] }, PICTURES);
    expect(touched).toEqual(["The ball"]);
    expect(held).toEqual([]);
    expect(next.layers.filter((l) => l.id !== "ball")).toEqual(d.layers.filter((l) => l.id !== "ball"));
    expect(next.ground).toEqual(d.ground);
    expect(d).toEqual(design());
  });

  it("never changes or removes a locked part, and says which it wanted to", () => {
    const { design: next, touched, held } = applyChange(design(), { change: [{ id: "face", set: { x: 40, held: false } }], remove: ["face", "words"] }, PICTURES);
    expect(held).toEqual(["The face"]);
    expect(touched).toEqual(["The words"]);
    expect(next.layers.find((l) => l.id === "face")).toEqual(design().layers[0]);
  });

  it("shows no picture that is not the project's", () => {
    const { design: next } = applyChange(design(), { add: [{ above: "bottom", layer: { kind: "picture", picture: "a99", wanted: "A steel ball" } }] }, PICTURES);
    expect(next.layers[0]).toMatchObject({ picture: null, wanted: "A steel ball" });
  });

  /** One part of each kind, with every setting it can have set to something of its own. */
  const full = readDesign(
    {
      ground: { from: "#000000", to: "#ffffff", angle: 90 },
      layers: [
        { id: "pic", kind: "picture", name: "The face", picture: "a1", x: 5, y: 6, w: 50, h: 60, turn: 10, opacity: 80, blend: "screen", fit: "contain", zoom: 2, at: [10, 20], flip: true, round: 20, brightness: 120, contrast: 110, saturation: 90, warmth: 30, blur: 4, tint: { colour: "#ff0000", strength: 40 }, fade: { left: 20 }, outline: { colour: "#00ff00", width: 6 }, shadow: { colour: "#111111", x: 2, y: 3, blur: 4, strength: 50 }, glow: { colour: "#0000ff", size: 20, strength: 70 } },
        { id: "words", kind: "text", name: "The words", text: "TOO BIG", font: "Anton", weight: 600, size: 150, colour: "#ff0000", align: "center", valign: "top", line: 0.9, spacing: 20, caps: true, italic: true, marks: [{ words: "BIG", colour: "#00ff00" }], box: { colour: "#000000", pad: 10, round: 5 } },
        { id: "shape", kind: "shape", name: "The arrow", shape: "arrow", fill: { from: "#ffffff", to: "#000000", angle: 45 }, stroke: "#123456", width: 20, round: 4, flip: true },
        { id: "lit", kind: "light", name: "The lamp", light: "glow", colour: "#ff8800", strength: 40, angle: 90, reach: 30, at: [20, 30] },
        { id: "drawn", kind: "drawing", name: "The gear", paper: [200, 100], items: [{ form: "circle", x: 1, y: 1, w: 8, h: 8, fill: "#ffffff" }] },
      ],
    },
    PICTURES
  )!.design;
  /** For every setting, something it cannot be read as: a sheet's label for a picture, a number as a word, and so on. */
  const WRONG: Record<string, unknown> = {
    name: "  ", x: "200", y: "left", w: "50%", h: {}, turn: "a bit", opacity: "half", blend: "burn", hidden: "no",
    picture: "A1", fit: "stretch", zoom: "2x", at: "top", flip: "yes", round: "very", brightness: "brighter", contrast: "high", saturation: "low", warmth: "warm", blur: "soft",
    tint: "red", fade: "left", outline: "thick", shadow: true, glow: "soft",
    text: 42, font: "Anton, sans-serif", weight: "bold", size: "200", colour: "yellow", align: "justify", valign: "baseline", line: "tight", spacing: "wide", caps: "upper", italic: "slanted", marks: "BIG", box: "black",
    shape: "star", fill: "blue", stroke: "green", width: "thick",
    light: "sun", strength: "strong", angle: "up", reach: "far",
    paper: [100], items: "1 forms",
  };

  it.each(full.layers.flatMap((l) => Object.keys(l).filter((key) => key !== "id" && key !== "kind").map((key) => [l.id, key] as const)))("leaves a setting as it was when its new value cannot be used: %s %s", (id, key) => {
    expect(WRONG, `no unusable value for ${key}`).toHaveProperty(key);
    const changed = applyChange(full, { change: [{ id, set: { [key]: WRONG[key] } }] }, PICTURES);
    expect([changed.touched, changed.design]).toEqual([[], full]);
  });

  it.each([
    ["pic", { outline: { width: "thick" } }],
    ["pic", { shadow: { colour: "black" } }],
    ["pic", { glow: { size: "big" } }],
    ["pic", { tint: { strength: "much" } }],
    ["pic", { fade: { left: "a lot" } }],
    ["words", { box: { pad: "wide" } }],
    ["words", { marks: [{ words: "BIG", colour: "yellow" }] }],
    ["shape", { fill: { from: "red" } }],
    ["shape", { fill: { centre: "#ffffff" } }],
    ["drawn", { items: [{ form: "path", d: "url(x)", fill: "#ffffff" }] }],
  ])("also inside a setting: %s %j", (id, set) => {
    expect(applyChange(full, { change: [{ id, set }] }, PICTURES).design).toEqual(full);
  });

  it("takes what can be used of a change, and keeps the rest of a setting that it does not say", () => {
    const at = (id: string, set: object) => applyChange(full, { change: [{ id, set }] }, PICTURES).design.layers.find((l) => l.id === id)!;
    expect(at("pic", { shadow: { colour: "black", blur: 40 } })).toMatchObject({ shadow: { colour: "#111111", x: 2, y: 3, blur: 40, strength: 50 } });
    expect(at("pic", { fade: { right: 30 } })).toMatchObject({ fade: { left: 20, right: 30 } });
    expect(at("words", { size: "200", colour: "#00f" })).toMatchObject({ size: 150, colour: "#0000ff" });
    expect(at("drawn", { items: "1 forms", x: 12 })).toMatchObject({ x: 12, items: full.layers[4].kind === "drawing" ? full.layers[4].items : [] });
    expect(at("shape", { fill: { angle: 10 } })).toMatchObject({ fill: { from: "#ffffff", to: "#000000", angle: 10 } });
    // A round gradient takes the place of a straight one whole.
    expect((at("shape", { fill: { centre: "#ff0000", edge: "#000000" } }) as ShapeLayer).fill).toEqual({ centre: "#ff0000", edge: "#000000", at: [50, 50], reach: 75 });
    expect(at("shape", { fill: "#00ff00" })).toMatchObject({ fill: "#00ff00" });
    // Null still takes a setting away, also one inside another.
    expect(at("pic", { shadow: null, fade: { left: null }, picture: null })).not.toHaveProperty("shadow");
    expect(at("pic", { fade: { left: null } })).not.toHaveProperty("fade");
    expect(at("pic", { picture: null })).toMatchObject({ picture: null });
    const ground = (value: unknown) => applyChange(full, { ground: value }, PICTURES).design.ground;
    expect([ground("blue"), ground({ angle: "up" }), ground({ angle: 10 }), ground("#ff0000")]).toEqual([full.ground, full.ground, { from: "#000000", to: "#ffffff", angle: 10 }, "#ff0000"]);
  });

  it.each([null, false, "none", "transparent", " None "])("takes a setting away when it is to be %j", (none) => {
    const at = (id: string, set: object) => applyChange(full, { change: [{ id, set }] }, PICTURES).design.layers.find((l) => l.id === id)! as unknown as Record<string, unknown>;
    for (const [id, key] of [["pic", "outline"], ["pic", "shadow"], ["pic", "glow"], ["pic", "tint"], ["pic", "fade"], ["words", "box"], ["shape", "stroke"], ["shape", "fill"]]) expect(at(id, { [key]: none })[key] ?? null, `${id} ${key}`).toBeNull();
  });

  it.each([null, false, "none", "transparent"])("leaves a shape what it is seen by when that is to be %j", (none) => {
    const of = (from: Design, set: object) => applyChange(from, { change: [{ id: "shape", set }] }, PICTURES).design;
    expect(of(full, { fill: none, stroke: none })).toEqual(full);
    const lined = of(full, { fill: none });
    expect(of(lined, { stroke: none })).toEqual(lined);
    const filled = of(full, { stroke: none });
    expect(of(filled, { fill: none })).toEqual(filled);
    // A filling given in place of the line lets the line go.
    expect(of(lined, { stroke: none, fill: "#00ff00" }).layers[2]).toMatchObject({ fill: "#00ff00", stroke: null });
    expect(applyChange(full, { ground: none }, PICTURES).design.ground).toEqual(full.ground);
  });

  it("passes over names every object has, which are no settings", () => {
    const set = JSON.parse('{"constructor":{"name":"x"},"__proto__":{"toString":1},"toString":2,"shadow":{"constructor":1}}') as object;
    expect(applyChange(full, { change: [{ id: "pic", set }] }, PICTURES).design).toEqual(full);
  });

  it("removes a words part whose words it takes away, and adds none without any", () => {
    for (const text of ["", "   ", null]) {
      const changed = applyChange(design(), { change: [{ id: "words", set: { text } }], add: [{ layer: { kind: "text", text: " " } }] }, PICTURES);
      expect([changed.touched, changed.design.layers.map((l) => l.id)]).toEqual([["The words"], ["face", "ball", "dark"]]);
    }
    // One the person left empty is theirs: it can be moved, and given words again.
    const empty = readDesign({ ...design(), layers: design().layers.map((l) => (l.kind === "text" ? { ...l, text: "" } : l)) }, PICTURES, true)!.design;
    expect(applyChange(empty, { change: [{ id: "words", set: { x: 3 } }] }, PICTURES).design.layers[2]).toMatchObject({ id: "words", text: "", x: 3 });
    expect(applyChange(empty, { change: [{ id: "words", set: { text: "\nBACK\n" } }] }, PICTURES).design.layers[2]).toMatchObject({ text: "BACK", size: 120 });
  });

  it("keeps what the person changed by hand while it was worked on", () => {
    const was = design();
    const made = applyChange(was, { change: [{ id: "ball", set: { x: 10 } }, { id: "words", set: { text: "NO WAY" } }] }, PICTURES).design;
    const now = { ...was, layers: was.layers.filter((l) => l.id !== "dark").map((l) => (l.id === "words" ? { ...l, x: 1 } : l)) };
    const both = merged(was, made, now);
    expect(both.layers.map((l) => l.id)).toEqual(["face", "ball", "words"]);
    expect(both.layers[1].x).toBe(10);
    expect(both.layers[2]).toMatchObject({ x: 1, text: "TOO BIG" });
    expect([...resized(was, made)]).toEqual(["words"]);
  });
});

describe("beginning again after a try that failed", () => {
  const empty = { concepts: [], work: null, talk: [] };
  // What the form says by then: the same, more in it, something gone from it, or both.
  const forms = [[false, false], [false, true], [true, false], [true, true]];
  const left = ["open", "another", "another", "another"];
  it.each([
    ["none could be read", null, ["another", "another", "another", "another"]],
    ["it holds nothing", empty, ["go_on", "go_on", "replace", "replace"]],
    ["it has a concept", { ...empty, concepts: [{}] as unknown as Concept[] }, left],
    ["work was begun in it", { ...empty, work: { state: "failed" } as unknown as Work }, left],
    ["something was asked in it", { ...empty, talk: [{}] as unknown as Turn[] }, left],
  ])("does this with the begun project when %s", (_, project, expected) => {
    expect(forms.map(([takenBack, added]) => nextTry(project, { takenBack, added }))).toEqual(expected);
  });
});

describe("words a person took away", () => {
  const typed = (text: unknown) => readDesign({ ground: "#000000", layers: [{ id: "under", kind: "shape", x: 0, y: 0, w: 50, h: 50 }, { id: "words", kind: "text", text, size: 150, box: { colour: "#ff0000" }, x: 0, y: 0, w: 50, h: 50 }] }, PICTURES, true)!;

  it("are stored as a part with none, and empty lines as they were typed", () => {
    for (const text of ["", "  ", "TOO\n", "\n\nBIG"]) expect(typed(text)).toMatchObject({ unusable: 0, design: { layers: [{ id: "under" }, { id: "words", text, size: 150 }] } });
    // What says nothing of its words is still no words part, and what Claude writes is not taken empty.
    expect(typed(undefined).unusable).toBe(1);
    expect(readDesign({ layers: [{ kind: "text", text: "" }] }, PICTURES)).toMatchObject({ unusable: 1, design: { layers: [] } });
  });

  it("are drawn as nothing, their ground with them, and are not clicked", () => {
    const html = drawDesign(typed("").design, { prefix: "t", address: (id) => id });
    expect(html).not.toContain('data-layer="words"');
    expect(html).not.toContain("#ff0000");
    expect(layerAt(typed("").design, 10, 10)).toBe("under");
    expect(layerAt(typed("BIG").design, 10, 10)).toBe("words");
  });
});

describe("a change that was begun a while ago", () => {
  it("is a drag of only what was dragged, done to the design as it is by then", () => {
    const was = design();
    const [, ball, words] = was.layers;
    // Meanwhile the words were changed elsewhere, and the ball made larger there.
    const now: Design = { ground: "#ff0000", layers: was.layers.map((l) => (l.id === "words" ? { ...l, text: "NEW", x: 40 } : l.id === "ball" ? { ...l, w: 44 } : l)) };
    const moved = dragged(ball, { ...ball, x: ball.x + 5 }, new Set(["words"]))(now);
    expect(moved.ground).toBe("#ff0000");
    expect(moved.layers[1]).toEqual({ ...now.layers[1], x: ball.x + 5 });
    expect(moved.layers[2]).toEqual({ ...now.layers[2], x: 45 });
    // Nothing that was not dragged, and nothing that is gone or locked by then.
    expect(dragged(words, { ...words })(now)).toBe(now);
    expect(dragged(ball, { ...ball, x: 1 })({ ...now, layers: [] }).layers).toEqual([]);
    const locked = { ...now, layers: now.layers.map((l) => ({ ...l, held: true as const })) };
    expect(dragged(ball, { ...ball, x: 1 })(locked)).toBe(locked);
  });

  it("puts a picture only into the part that still shows what it showed", () => {
    const d: Design = { ...design(), layers: design().layers.map((l) => (l.id === "face" ? { ...l, held: undefined, x: 3 } : l)) };
    expect(intoPicture(d, "face", "a1", { picture: "a2" }).layers[0]).toMatchObject({ picture: "a2", x: 3 });
    for (const [id, shows] of [["face", "a9"], ["gone", "a1"], ["words", "a1"]] as const) expect(intoPicture(d, id, shows, { picture: "a2" })).toBe(d);
    expect(intoPicture(design(), "face", "a1", { picture: "a2" })).toEqual(design());
  });
});

describe("the versions of a concept", () => {
  it("go back and forth, and a new way begun from an old one loses none", () => {
    const concept = { versions: [], current: null } as unknown as Concept;
    const add = (id: string) => addVersion(concept, { id, design: design(), said: id, by: "hand", at: "2026-12-31T00:00:00.000Z" });
    ["a", "b", "c"].forEach(add);
    concept.current = before(concept);
    expect(concept.current).toBe("b");
    expect(after(concept)).toBe("c");
    add("d");
    expect(before(concept)).toBe("b");
    expect(after(concept)).toBeNull();
    concept.current = "b";
    expect(after(concept)).toBe("d");
    expect(concept.versions.map((v) => v.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("changing by hand", () => {
  it("chooses the part in front, and what covers everything only when nothing else is there", () => {
    const d = design();
    expect(layerAt(d, 60, 10)).toBe("words");
    expect(layerAt(d, 60, 50)).toBe("ball");
    expect(layerAt(d, 95, 95)).toBeNull();
    expect(layerAt({ ...d, layers: d.layers.map((l) => ({ ...l, hidden: true })) }, 60, 10)).toBeNull();
  });
  it("moves several together, but none that is locked", () => {
    const moved = shift(design(), new Set(["face", "ball"]), 5, -5);
    expect(moved.layers.map((l) => l.x)).toEqual([0, 55, 50, 0]);
  });
  it("is drawn to the middle and the edges when it is near them", () => {
    expect(snapped({ x: 34.6, y: 10, w: 30, h: 20 })).toEqual({ box: { x: 35, y: 10, w: 30, h: 20 }, lines: [{ x: 50 }] });
    expect(snapped({ x: 20, y: 80.4, w: 30, h: 20 }).box.y).toBe(80);
  });
  it("gives a new part an id of its own and stops at the most there may be", () => {
    let d = design();
    const first = addLayer(d, { ...d.layers[2] })!;
    expect(first.id).not.toBe("words");
    d = first.design;
    while (addLayer(d, d.layers[2])) d = addLayer(d, d.layers[2])!.design;
    expect(new Set(d.layers.map((l) => l.id)).size).toBe(40);
    expect(readDesign(d, PICTURES)!.unusable).toBe(0);
    expect(moveLayer(d, d.layers[0].id, -1)).toBe(d);
  });
  it("changes one colour of a drawing everywhere, however see-through it is there", () => {
    const { items } = design().layers[1] as DrawingLayer;
    expect(coloursOf(items)).toEqual(["#ffffff", "#112233"]);
    expect(recoloured(items, "#ffffff", "#ff0000")[0]).toMatchObject({ fill: { from: "#ff0000", to: "#ff000080" }, stroke: "#112233" });
  });
});
