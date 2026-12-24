import type { Starter } from "./index";

export const quote: Starter = {
  id: "starter-quote",
  name: "Quiet quotation",
  description: "A line of words appears phrase by phrase with its speaker underneath.",
  category: "quote",
  tags: ["quote", "words", "elegant"],
  editorial: {
    purpose: "Lets one sentence carry the moment.",
    useWhen: "A line is worth reading as well as hearing.",
    avoidWhen: "The line is longer than two sentences, or the speaker's face says more.",
    mood: ["elegant", "reflective"],
    energy: "calm",
  },
  design: {
    format: 1,
    duration: 7,
    intro: 3,
    outro: 0.8,
    poster: 4.5,
    style: {
      palette: { background: "#17141c", surface: "#241f2c", primary: "#4a3d5c", secondary: "#6d5a85", accent: "#e6c79c", text: "#f7f2ea", muted: "#b5abc0" },
      fonts: { heading: "elegant", body: "sans" },
    },
    inputs: [
      { id: "quote", type: "text", label: "Words", default: "The quiet ones are listening to everything.", max: 180 },
      { id: "speaker", type: "text", label: "Who said it", default: "A night watchman", max: 50, optional: true },
    ],
    layers: [
      { type: "rect", name: "Ground", bleed: true, fill: { type: "linear", angle: 155, stops: [{ color: "$surface", at: 0 }, { color: "$background", at: 65 }] }, tracks: [{ prop: "opacity", keys: [[0, 0], [0.6, 1], [6.4, 1], [7, 0]] }] },
      { type: "path", name: "Mark", d: "M0 60C0 24 20 4 50 0L54 12C36 18 28 28 28 42H50V100H0ZM74 60C74 24 94 4 124 0L128 12C110 18 102 28 102 42H124V100H74Z", view: [128, 100], fill: "$accent", box: { wide: { x: 200, y: 230, w: 116, h: 90 }, tall: { x: 100, y: 480, w: 128, h: 100 } }, tracks: [{ prop: "opacity", keys: [[0.4, 0], [1, 1], [6.1, 1], [6.5, 0]] }, { prop: "y", keys: [[0.4, 24], [1.1, 0, "out-strong"]] }] },
      {
        type: "group", layout: "column", gap: 44, box: { wide: { x: 200, y: 360, w: 1500, h: 520 }, tall: { x: 100, y: 630, w: 880, h: 900 } },
        children: [
          { type: "text", name: "Words", text: "{{quote}}", font: "heading", weight: 600, size: { wide: 104, tall: 100 }, lineHeight: 1.14, color: "$text", maxLines: { wide: 4, tall: 7 }, reveal: { by: "word", effect: "blur", at: 0.8, over: 1.5, duration: 0.7 }, exit: { by: "block", effect: "fade", at: 6.1, over: 0, duration: 0.5 } },
          {
            type: "group", layout: "row", gap: 24, align: "center", if: "speaker", box: { h: 60 },
            children: [
              { type: "rect", box: { w: 72, h: 3 }, fill: "$accent", origin: [0, 50], tracks: [{ prop: "scaleX", keys: [[2.3, 0], [2.9, 1, "out-strong"], [6.1, 1], [6.5, 0]] }] },
              { type: "text", name: "Speaker", text: "{{speaker}}", font: "body", weight: 500, size: 36, color: "$muted", maxLines: 1, reveal: { by: "block", effect: "fade", at: 2.5, over: 0, duration: 0.6 }, exit: { by: "block", effect: "fade", at: 6.1, over: 0, duration: 0.4 } },
            ],
          },
        ],
      },
    ],
  },
};
