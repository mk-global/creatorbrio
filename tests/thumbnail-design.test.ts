/**
 * The format of a thumbnail (#614): what a design may hold, that a change
 * touches only what it names, and what the page does to a design by hand.
 */
import { describe, expect, it } from "vitest";

import { addLayer, coloursOf, layerAt, moveLayer, recoloured, shift, snapped } from "@/components/studio/thumbnails/make/edit";
import { applyChange, readDesign, type Design, type DrawingLayer } from "@/lib/video/thumbnails/make/design";
import { drawDesign, drawParts } from "@/lib/video/thumbnails/make/draw";
import { merged, resized } from "@/lib/video/thumbnails/make/making";
import { addVersion, after, before, type Concept } from "@/lib/video/thumbnails/make/project";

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
