import type { Starter } from "./index";

export const timeline: Starter = {
  id: "starter-timeline",
  name: "Timeline of events",
  description: "A line draws itself and each event arrives on it in order.",
  category: "timeline",
  tags: ["timeline", "events", "chronology", "history", "steps"],
  editorial: {
    purpose: "Puts events in order so cause and effect are plain.",
    useWhen: "Three or more events matter for when they happened.",
    avoidWhen: "The order does not matter, or there are only one or two events.",
    mood: ["clear", "documentary"],
    energy: "medium",
  },
  design: {
    format: 1,
    duration: 8,
    intro: 4.4,
    outro: 0.7,
    poster: 5.5,
    style: {
      palette: { background: "#101418", surface: "#1b2229", primary: "#2f6f73", secondary: "#24434a", accent: "#f2b75c", text: "#f4f1ea", muted: "#a9b4b8" },
      fonts: { heading: "geometric", body: "sans" },
    },
    inputs: [
      { id: "title", type: "text", label: "Title", default: "How it unfolded", max: 60, optional: true },
      {
        id: "events", type: "list", label: "Events", min: 2, max: 6,
        item: [
          { id: "when", type: "text", label: "When", default: "", max: 20 },
          { id: "what", type: "text", label: "What happened", default: "", max: 50 },
          { id: "detail", type: "text", label: "Detail", default: "", max: 90, optional: true },
        ],
        default: [
          { when: "2008", what: "The first sketch", detail: "Drawn on the back of a ferry ticket" },
          { when: "2012", what: "The first crossing", detail: "Eleven hours against the wind" },
          { when: "2019", what: "The whole coast", detail: "Every harbour on one map" },
        ],
      },
    ],
    layers: [
      { type: "rect", name: "Ground", bleed: true, fill: { type: "linear", angle: 160, stops: [{ color: "$surface", at: 0 }, { color: "$background", at: 70 }] }, tracks: [{ prop: "opacity", keys: [[0, 0], [0.4, 1], [7.5, 1], [8, 0]] }] },
      { type: "text", name: "Title", text: "{{title}}", box: { wide: { x: 160, y: 150, w: 1600, h: 130 }, tall: { x: 90, y: 280, w: 860, h: 170 } }, font: "heading", weight: 700, size: { wide: 96, tall: 80 }, color: "$text", maxLines: { wide: 1, tall: 2 }, valign: "middle", reveal: { by: "word", effect: "mask", at: 0.3, over: 0.2, duration: 0.7, ease: "out-strong" }, exit: { by: "block", effect: "fade", at: 7.3, over: 0, duration: 0.4 } },
      { type: "rect", name: "Line", only: "wide", box: { x: 160, y: 459, w: 1600, h: 4 }, fill: "$muted/50", origin: [0, 50], tracks: [{ prop: "scaleX", keys: [[0.8, 0], [4, 1, "in-out"]] }, { prop: "opacity", keys: [[7.3, 1], [7.7, 0]] }] },
      { type: "rect", name: "Line", only: "tall", box: { x: 113, y: 500, w: 4, h: 740 }, fill: "$muted/50", origin: [50, 0], tracks: [{ prop: "scaleY", keys: [[0.8, 0], [4, 1, "in-out"]] }, { prop: "opacity", keys: [[7.3, 1], [7.7, 0]] }] },
      {
        type: "repeat", name: "Events", input: "events", stagger: 1.1, layout: { wide: "row", tall: "column" }, gap: { wide: 48, tall: 16 },
        box: { wide: { x: 160, y: 440, w: 1600, h: 500 }, tall: { x: 94, y: 500, w: 860, h: 740 } },
        tracks: [{ prop: "opacity", keys: [[7.3, 1], [7.7, 0]] }],
        children: [
          { type: "ellipse", name: "Ring", box: { x: 0, y: 0, w: 42, h: 42 }, fill: "$background", stroke: { color: "$accent", width: 5 }, tracks: [{ prop: "scale", keys: [[1, 0], [1.45, 1, "out-back"]] }] },
          { type: "ellipse", name: "Dot", box: { x: 13, y: 13, w: 16, h: 16 }, fill: "$accent", tracks: [{ prop: "scale", keys: [[1.2, 0], [1.6, 1, "out-back"]] }] },
          {
            type: "group", layout: "column", gap: { wide: 12, tall: 6 }, box: { wide: { x: 0, y: 80, h: 400 }, tall: { x: 90, y: -6 } },
            children: [
              { type: "text", name: "When", text: "{{item.when}}", font: "heading", weight: 700, size: { wide: 78, tall: 60 }, color: "$accent", maxLines: 1, reveal: { by: "block", effect: "rise", at: 1.2, over: 0, duration: 0.5 } },
              { type: "text", name: "What", text: "{{item.what}}", font: "heading", weight: 600, size: { wide: 50, tall: 42 }, lineHeight: 1.2, color: "$text", maxLines: 2, reveal: { by: "line", effect: "rise", at: 1.35, over: 0.1, duration: 0.5 } },
              { type: "text", name: "Detail", text: "{{item.detail}}", font: "body", weight: 400, size: { wide: 36, tall: 34 }, minSize: 26, color: "$muted", maxLines: 3, reveal: { by: "block", effect: "fade", at: 1.6, over: 0, duration: 0.6 } },
            ],
          },
        ],
      },
    ],
  },
};
