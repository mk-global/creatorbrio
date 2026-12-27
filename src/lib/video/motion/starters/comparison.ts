import type { Starter } from "./index";

export const beforeAfter: Starter = {
  id: "starter-says-does",
  name: "What they say, what they do",
  description: "Words on one side, then a line divides the picture and the truth answers from the other.",
  category: "comparison",
  tags: ["comparison", "contrast", "says", "does", "minimal"],
  editorial: {
    purpose: "Sets a claim against what really happens.",
    useWhen: "Someone's words and actions disagree and the viewer should feel the gap.",
    avoidWhen: "The two sides agree, or need more than a sentence each.",
    mood: ["minimal", "sharp", "wry"],
    energy: "medium",
  },
  design: {
    format: 1,
    duration: 7,
    intro: 3.6,
    outro: 0.6,
    poster: 4.6,
    style: {
      palette: { background: "#f4f1ea", surface: "#e6e0d3", primary: "#1c2b2a", secondary: "#56706c", accent: "#d9512c", text: "#17201f", muted: "#6d7775" },
      fonts: { heading: "serif", body: "sans" },
    },
    inputs: [
      { id: "leftLabel", type: "text", label: "First label", default: "What they say", max: 30 },
      { id: "left", type: "text", label: "First side", default: "I am not nervous at all.", max: 90 },
      { id: "rightLabel", type: "text", label: "Second label", default: "What they do", max: 30 },
      { id: "right", type: "text", label: "Second side", default: "Checks the engine for the fourth time.", max: 90 },
    ],
    layers: [
      { type: "rect", name: "First ground", bleed: true, fill: "$background", tracks: [{ prop: "opacity", keys: [[0, 0], [0.3, 1], [6.6, 1], [7, 0]] }] },
      { type: "rect", name: "Second ground", box: { wide: { x: 960, y: -200, w: 1700, h: 1480 }, tall: { x: -300, y: 760, w: 1680, h: 1500 } }, fill: "$text", revealFrom: "left", tracks: [{ prop: "reveal", keys: [[1.9, 0], [2.7, 1, "in-out-strong"]] }, { prop: "opacity", keys: [[6.6, 1], [7, 0]] }] },
      {
        type: "group", name: "First", layout: "column", gap: 28, justify: "center", box: { wide: { x: 140, y: 190, w: 700, h: 700 }, tall: { x: 100, y: 280, w: 850, h: 440 } },
        tracks: [{ prop: "opacity", keys: [[2, 1], [2.7, 0.45, "in-out"]] }],
        children: [
          { type: "text", text: "{{leftLabel}}", font: "body", weight: 600, size: 32, tracking: 0.16, caps: true, color: "$muted", maxLines: 1, reveal: { by: "block", effect: "fade", at: 0.4, over: 0, duration: 0.5 }, exit: { by: "block", effect: "fade", at: 6.4, over: 0, duration: 0.3 } },
          { type: "text", text: "\u201c{{left}}\u201d", font: "heading", weight: 400, size: { wide: 80, tall: 78 }, lineHeight: 1.18, color: "$text", maxLines: { wide: 5, tall: 4 }, reveal: { by: "word", effect: "rise", at: 0.6, over: 0.7, duration: 0.5 }, exit: { by: "block", effect: "fade", at: 6.4, over: 0, duration: 0.3 } },
        ],
      },
      {
        type: "group", name: "Second", layout: "column", gap: 28, justify: "center", box: { wide: { x: 1080, y: 190, w: 700, h: 700 }, tall: { x: 100, y: 800, w: 850, h: 440 } },
        children: [
          { type: "text", text: "{{rightLabel}}", font: "body", weight: 600, size: 32, tracking: 0.16, caps: true, color: "$accent", maxLines: 1, reveal: { by: "block", effect: "fade", at: 2.6, over: 0, duration: 0.4 }, exit: { by: "block", effect: "fade", at: 6.4, over: 0, duration: 0.3 } },
          { type: "text", text: "{{right}}", font: "heading", weight: 700, size: { wide: 80, tall: 78 }, lineHeight: 1.18, color: "$background", maxLines: { wide: 5, tall: 4 }, reveal: { by: "word", effect: "mask", at: 2.8, over: 0.5, duration: 0.6, ease: "out-strong" }, exit: { by: "block", effect: "fade", at: 6.4, over: 0, duration: 0.3 } },
        ],
      },
    ],
  },
};
