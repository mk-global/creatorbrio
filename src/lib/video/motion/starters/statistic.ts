import type { Starter } from "./index";

export const statistic: Starter = {
  id: "starter-statistic",
  name: "Counting percentage",
  description: "A number counts up as a ring fills to its share.",
  category: "statistic",
  tags: ["number", "statistic", "percent", "data"],
  editorial: {
    purpose: "Makes one number land.",
    useWhen: "A single figure is the point of the sentence.",
    avoidWhen: "Several figures are compared, or the number is not known to be right.",
    mood: ["bold", "clear"],
    energy: "high",
  },
  design: {
    format: 1,
    duration: 5,
    intro: 2.4,
    outro: 0.6,
    poster: 3.4,
    style: {
      palette: { background: "#0e1626", surface: "#17233a", primary: "#2b6fff", secondary: "#1f3f86", accent: "#5ef0c0", text: "#ffffff", muted: "#a4b3cf" },
      fonts: { heading: "geometric", body: "sans" },
    },
    inputs: [
      { id: "value", type: "number", label: "Percentage", default: 87, min: 0, max: 100 },
      { id: "label", type: "text", label: "What it counts", default: "of the route is behind us", max: 90 },
    ],
    layers: [
      { type: "rect", name: "Ground", bleed: true, fill: { type: "radial", x: 50, y: 40, stops: [{ color: "$surface", at: 0 }, { color: "$background", at: 90 }] }, tracks: [{ prop: "opacity", keys: [[0, 0], [0.3, 1], [4.6, 1], [5, 0]] }] },
      {
        type: "group", name: "Dial", box: { wide: { x: 670, y: 90, w: 580, h: 580 }, tall: { x: 220, y: 440, w: 640, h: 640 } },
        tracks: [{ prop: "scale", keys: [[0.1, 0.9], [0.9, 1, "out-strong"], [4.4, 1], [4.8, 0.96, "in"]] }, { prop: "opacity", keys: [[0.1, 0], [0.5, 1], [4.4, 1], [4.8, 0]] }],
        children: [
          { type: "ellipse", name: "Track", stroke: { color: "$secondary/60", width: 18 } },
          { type: "ellipse", name: "Ring", stroke: { color: "$accent", width: 18 }, tracks: [{ prop: "draw", by: "value", keys: [[0.4, 0], [2.2, 1, "out"]] }] },
          { type: "number", name: "Number", input: "value", suffix: "%", box: { wide: { x: 60, y: 170, w: 460, h: 240 }, tall: { x: 70, y: 190, w: 500, h: 260 } }, font: "heading", weight: 800, size: 210, color: "$text", align: "center", valign: "middle", count: { at: 0.4, duration: 1.8, from: 0 } },
        ],
      },
      { type: "text", name: "Label", text: "{{label}}", box: { wide: { x: 460, y: 730, w: 1000, h: 200 }, tall: { x: 120, y: 1160, w: 840, h: 280 } }, font: "body", weight: 500, size: { wide: 48, tall: 56 }, lineHeight: 1.3, color: "$muted", align: "center", maxLines: 4, reveal: { by: "word", effect: "rise", at: 1.2, over: 0.6, duration: 0.5 }, exit: { by: "block", effect: "fade", at: 4.4, over: 0, duration: 0.3 } },
    ],
  },
};
