import { dimmedFilm, ON_FILM } from "./dimmed-film";
import type { Starter } from "./index";

/** One tick every 40, twice as wide as the picture, so they can pass without an end being seen. */
const TICKS = Array.from({ length: 97 }, (_, i) => `M${i * 40} ${i % 6 === 0 ? 0 : 16}V40`).join("");

export const timeJump: Starter = {
  id: "starter-time-jump",
  name: "Time passes",
  description: "The marks of a scale run past over the dimmed film, slow down and stop under a time or a place.",
  category: "title",
  tags: ["time", "date", "place", "later", "transition", "overlay"],
  editorial: {
    purpose: "Carries the viewer over a gap in time or to another place, so what comes next is not mistaken for what came before.",
    useWhen: "The story moves by months or years, or somewhere else, and a line says when or where.",
    avoidWhen: "It goes on in the same time and place, or several dates belong beside one another.",
    mood: ["reflective", "clear"],
    energy: "calm",
  },
  design: {
    format: 1,
    duration: 4.2,
    intro: 1.4,
    outro: 0.6,
    poster: 2.4,
    style: {
      palette: { background: "#0b0f14", surface: "#151c25", primary: "#25384a", secondary: "#56718a", accent: "#7cc4c0", text: "#f3f6f7", muted: "#aebbc6" },
      fonts: { heading: "geometric", body: "sans" },
    },
    inputs: [
      { id: "when", type: "text", label: "Time or place", hint: "A few words", default: "Nine winters later", max: 32 },
      { id: "detail", type: "text", label: "Small line under it", hint: "Such as the place, a few words", default: "The north pier", max: 40, optional: true },
    ],
    layers: [
      ...dimmedFilm([[0, 0], [0.5, 1, "out"], [3.65, 1], [4.2, 0, "in"]]),
      {
        type: "group", name: "Words", layout: "column", gap: 18, justify: "end", align: "center",
        box: { wide: { x: 160, y: 200, w: 1600, h: 290 }, tall: { x: 100, y: 340, w: 850, h: 440 } },
        children: [
          { type: "text", name: "Time or place", text: "{{when}}", font: "heading", weight: 700, size: { wide: 116, tall: 108 }, minSize: 64, lineHeight: 1.08, align: "center", color: ON_FILM, maxLines: { wide: 1, tall: 2 }, reveal: { by: "letter", effect: "fade", at: 0.6, over: 0.5, duration: 0.35 }, exit: { by: "block", effect: "fade", at: 3.6, over: 0, duration: 0.35 } },
          { type: "text", name: "Small line", text: "{{detail}}", if: "detail", font: "body", weight: 500, size: { wide: 40, tall: 42 }, align: "center", color: ON_FILM, maxLines: 1, reveal: { by: "block", effect: "fade", at: 1.1, over: 0, duration: 0.45 }, exit: { by: "block", effect: "fade", at: 3.6, over: 0, duration: 0.35 } },
        ],
      },
      {
        type: "group", name: "Scale", clip: true, box: { wide: { x: 360, y: 530, w: 1200, h: 44 }, tall: { x: 140, y: 830, w: 800, h: 44 } },
        tracks: [{ prop: "opacity", keys: [[0.1, 0], [0.5, 1], [3.6, 1], [3.95, 0, "in"]] }],
        children: [{ type: "path", name: "Marks", d: TICKS, view: [3840, 40], box: { x: 0, y: 2, w: 3840, h: 40 }, stroke: { color: `${ON_FILM}/70`, width: 3 }, tracks: [{ prop: "x", keys: [[0, 0], [1.9, -1800, "out-strong"]] }] }],
      },
      { type: "rect", name: "Now", box: { wide: { x: 957, y: 522, w: 6, h: 60 }, tall: { x: 537, y: 822, w: 6, h: 60 } }, fill: "$accent", origin: [50, 0], tracks: [{ prop: "scaleY", keys: [[0.9, 0], [1.4, 1, "out-strong"], [3.6, 1], [3.9, 0, "in"]] }] },
    ],
  },
};
