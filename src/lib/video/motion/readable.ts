/**
 * A look its words can be read in (#531). A brand's colours are made for its
 * pages, so in a graphic two of them can meet that do not read on each other:
 * the one that is not the brand's ground or text is moved, no further than it
 * must be, towards the brand's own text or background. Only the style of the
 * use changes, never the design, which stays the library's.
 */
import type { Canvas } from "@/lib/video/capabilities/safe-zone";
import { contrast, mix } from "./brand";
import { styleOf } from "./layout";
import { dimWords, drawnWords, LEAST_CONTRAST } from "./measure";
import type { MotionGraphic, PaletteRole, StyleOverride } from "./types";

/** What everything else stands on or is written in: moving one would change the whole look. */
const KEPT: readonly PaletteRole[] = ["background", "surface", "text"];

/**
 * The style of a graphic on this canvas with every colour its words need to be
 * read: its own when they are read already, and `own`, the graphic's without
 * the brand, when no small change is enough.
 */
export function readable(graphic: MotionGraphic, canvas: Canvas, own: StyleOverride): StyleOverride {
  const dim = (style: StyleOverride) => dimWords(drawnWords({ ...graphic, style }, canvas));
  let style = graphic.style;
  for (let round = 0; round < 2; round++) {
    const words = dim(style);
    if (words.length === 0) return style;
    for (const { role, color, grounds } of words) {
      for (const ground of grounds.filter((g) => g.contrast < LEAST_CONTRAST)) {
        const [moved, other] = role && !KEPT.includes(role) ? [role, ground.color] : ground.role && !KEPT.includes(ground.role) ? [ground.role, color] : [null, ""];
        if (!moved) continue;
        const { palette } = styleOf({ design: graphic.design, style });
        const towards = contrast(palette.text, other) >= contrast(palette.background, other) ? palette.text : palette.background;
        const still = (tried: StyleOverride) => dim(tried).some((w) => w.role === role && w.grounds.some((g) => g.role === ground.role && g.contrast < LEAST_CONTRAST));
        for (let tenth = 1; tenth <= 10 && still(style); tenth++) style = { ...style, palette: { ...style.palette, [moved]: mix(palette[moved], towards, tenth / 10) } };
      }
    }
  }
  return dim(style).length === 0 ? style : own;
}
