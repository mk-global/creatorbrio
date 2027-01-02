/** What of a thumbnail's design would be drawn otherwise than asked (#630). */
import { describe, expect, it } from "vitest";

import { readDesign } from "@/lib/video/thumbnails/make/design";
import { misread } from "@/lib/video/thumbnails/make/misread";

const PICTURES = new Set(["asset-1"]);
const wrong = (layers: unknown[], ground: unknown = "#102030") => misread({ ground, layers }, PICTURES);
const at = { x: 0, y: 0, w: 50, h: 50 };

/** One of every kind, with every setting the format names. */
const WHOLE = {
  ground: { from: "#101418", to: "#ABC", angle: 90 },
  layers: [
    { id: "back", kind: "picture", name: "Back", ...at, picture: "asset-1", fit: "cover", zoom: 1.5, at: [40, 50], flip: true, round: 0, brightness: 120, contrast: 100, saturation: 90, warmth: -10, blur: 12, tint: { colour: "#ff0000", strength: 20 }, fade: { left: 10, right: 0 }, turn: 0, opacity: 100, blend: "normal", hidden: false },
    { kind: "picture", name: "To come", ...at, picture: null, wanted: "a lighthouse", fit: "contain", zoom: 1, at: [50, 50] },
    { kind: "text", name: "Words", ...at, text: "ONE\nTWO", font: "Anton", weight: 800, size: 120, colour: "#ffffff", align: "left", valign: "top", line: 0.9, spacing: -20, caps: true, italic: false, marks: [{ words: "TWO", colour: "#ffcc00" }], box: { colour: "#00000080", pad: 10, round: 4 }, outline: { colour: "#000000", width: 6 }, shadow: { colour: "#000", x: 0, y: 8, blur: 20, strength: 60 }, glow: null },
    { kind: "shape", name: "Ring", ...at, shape: "ring", fill: null, stroke: "#ff0000", width: 12 },
    { kind: "light", name: "Side", ...at, light: "side", colour: "#000000", strength: 70, angle: 90, reach: 60, at: [50, 50] },
    { kind: "drawing", name: "Bell", ...at, paper: [500, 400], items: [{ form: "path", d: "M 0 0 L 10 10 Z", fill: { centre: "#ffffff", edge: "#5b6673", at: [35, 30], reach: 80 } }, { form: "circle", x: 10, y: 10, w: 40, h: 40, fill: null, stroke: "#222222", width: 3, repeat: { times: 9, turn: 40, about: [250, 200] } }] },
  ],
};

describe("a design that is drawn as it was asked", () => {
  it("has nothing to say about what the format allows, nor about what the editor keeps", () => {
    expect(misread(WHOLE, PICTURES)).toEqual([]);
    const kept = readDesign(WHOLE, PICTURES)!;
    expect(kept.unusable).toBe(0);
    expect(misread(kept.design, PICTURES)).toEqual([]);
  });
});

describe("a value the editor would replace", () => {
  it("is named by its place, whatever the layer", () => {
    for (const [layer, place] of [
      [{ kind: "picture", ...at, picture: "asset-2" }, "layers/0/picture"],
      [{ kind: "picture", ...at, picture: "asset-1", brightness: 900 }, "layers/0/brightness"],
      [{ kind: "picture", ...at, picture: "asset-1", tint: { colour: "red", strength: 10 } }, "layers/0/tint/colour"],
      [{ kind: "text", ...at, text: "A", colour: "white" }, "layers/0/colour"],
      [{ kind: "text", ...at, text: "A", font: "Impact; x" }, "layers/0/font"],
      [{ kind: "text", ...at, text: "A".repeat(201) }, "layers/0/text"],
      [{ kind: "text", ...at, text: "A", outline: { colour: "#000000" } }, "layers/0/outline"],
      [{ kind: "text", ...at, text: "A", brightness: 120 }, "layers/0/brightness"],
      [{ kind: "text", ...at, text: " " }, "layers/0"],
      [{ kind: "text", ...at, text: "A", marks: [{ words: "A" }] }, "layers/0/marks/0"],
      [{ kind: "text", ...at, x: "12", text: "A" }, "layers/0/x"],
      [{ kind: "shape", ...at, shape: "star", fill: "#ffffff" }, "layers/0/shape"],
      [{ kind: "shape", ...at, shape: "rect", fill: "linear-gradient(red, blue)" }, "layers/0/fill"],
      [{ kind: "light", ...at, light: "side", blend: "burn" }, "layers/0/blend"],
      [{ kind: "drawing", ...at, items: [{ form: "path", d: "url(#x)", fill: "#ffffff" }] }, "layers/0/items/0"],
      [{ kind: "drawing", ...at, items: [{ form: "rect", x: 1, y: 1, w: 5, h: 5, fill: "#ffffff", colour: "#000000" }] }, "layers/0/items/0/colour"],
      [{ kind: "drawing", ...at, items: [{ form: "circle", x: 1, y: 1, w: 5, h: 5, fill: "#ffffff", repeat: { times: 100 } }] }, "layers/0/items/0/repeat/times"],
      [{ kind: "drawing", ...at, items: [{ form: "circle", x: 1, y: 1, w: 5, h: 5, fill: "#ffffff", repeat: 9 }] }, "layers/0/items/0/repeat"],
      [{ kind: "shape", ...at, shape: "rect", fill: { from: "#000000", to: "#ffffff", angle: "90" } }, "layers/0/fill/angle"],
      [{ kind: "shape", ...at, shape: "rect", fill: "none" }, "layers/0"],
      [{ kind: "video", ...at }, "layers/0/kind"],
      ["a layer", "layers/0"],
    ] as const) {
      const said = wrong([layer]);
      expect(said.some((s) => s.startsWith(`design/${place}:`)), `${place}: ${said.join("; ") || "nothing"}`).toBe(true);
    }
    expect(wrong([], "blue")[0]).toContain("design/ground");
    expect(wrong([], "none")[0]).toContain("design/ground");
    // What was there before is the person's, as the editor keeps it.
    expect(misread({ ground: "#000000", layers: [{ kind: "text", ...at, text: "" }] }, PICTURES, () => true)).toEqual([]);
    expect(wrong(Array.from({ length: 41 }, () => ({ kind: "text", ...at, text: "A" })))[0]).toContain("more than 40");
  });
});
