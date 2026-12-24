import type { Starter } from "./index";

export const breathing: Starter = {
  id: "starter-breathing",
  name: "Gentle breathing",
  description: "Soft circles grow with the breath in and settle with the breath out.",
  category: "wellness",
  tags: ["breathing", "calm", "wellness", "meditation", "loop"],
  editorial: {
    purpose: "Gives the viewer a pace to breathe with.",
    useWhen: "The video asks the viewer to pause, breathe or relax.",
    avoidWhen: "The moment is energetic, or there are fewer than six seconds.",
    mood: ["calm", "warm", "soft"],
    energy: "calm",
  },
  design: {
    format: 1,
    duration: 16,
    intro: 1.6,
    outro: 1.4,
    poster: 5.4,
    style: {
      palette: { background: "#eef3ee", surface: "#dde8df", primary: "#7fa695", secondary: "#a9c6b8", accent: "#e7b99a", text: "#2f4a42", muted: "#6b857b" },
      fonts: { heading: "elegant", body: "rounded" },
    },
    inputs: [
      { id: "inhale", type: "text", label: "Breath in", default: "Breathe in", max: 24 },
      { id: "exhale", type: "text", label: "Breath out", default: "Breathe out", max: 24 },
      { id: "note", type: "text", label: "Line beneath", default: "Let your shoulders soften", max: 60, optional: true },
    ],
    layers: [
      { type: "rect", name: "Ground", bleed: true, fill: { type: "radial", x: 50, y: 45, stops: [{ color: "$background", at: 0 }, { color: "$surface", at: 100 }] }, tracks: [{ prop: "opacity", keys: [[0, 0], [1, 1, "sine"], [15, 1], [16, 0, "sine"]] }] },
      { type: "particles", name: "Air", bleed: true, count: 18, size: [6, 18], colors: ["$secondary/50", "$accent/45"], drift: { x: 0, y: -260, spread: 90 }, life: [9, 15], opacityMax: 0.6, seed: 11, tracks: [{ prop: "opacity", keys: [[0.5, 0], [2, 1], [14.4, 1], [15.4, 0]] }] },
      {
        type: "group", name: "Breath", box: { wide: { x: 560, y: 90, w: 800, h: 800 }, tall: { x: 140, y: 420, w: 800, h: 800 } },
        tracks: [{ prop: "opacity", keys: [[0.4, 0], [1.6, 1, "sine"], [14.6, 1], [15.6, 0, "sine"]] }],
        children: [
          { type: "ellipse", name: "Outer", box: { x: 0, y: 0, w: 800, h: 800 }, fill: "$secondary/28", tracks: [{ prop: "scale", loop: { from: 0, period: 8 }, keys: [[0, 0.52], [4, 1, "sine"], [8, 0.52, "sine"]] }] },
          { type: "ellipse", name: "Middle", box: { x: 110, y: 110, w: 580, h: 580 }, fill: "$secondary/45", tracks: [{ prop: "scale", loop: { from: 0, period: 8 }, keys: [[0, 0.62], [4, 1, "sine"], [8, 0.62, "sine"]] }] },
          { type: "ellipse", name: "Heart", box: { x: 220, y: 220, w: 360, h: 360 }, fill: { type: "radial", x: 40, y: 35, stops: [{ color: "$secondary", at: 0 }, { color: "$primary", at: 100 }] }, shadow: { x: 0, y: 24, blur: 70, color: "$primary/45" }, tracks: [{ prop: "scale", loop: { from: 0, period: 8 }, keys: [[0, 0.9], [4, 1.06, "sine"], [8, 0.9, "sine"]] }] },
          { type: "text", name: "In", text: "{{inhale}}", box: { x: 235, y: 325, w: 330, h: 150 }, font: "heading", weight: 600, size: 58, color: "$background", align: "center", valign: "middle", maxLines: 2, tracks: [{ prop: "opacity", loop: { from: 0, period: 8 }, keys: [[0, 0], [0.9, 1, "sine"], [3.4, 1], [4, 0, "sine"], [8, 0]] }] },
          { type: "text", name: "Out", text: "{{exhale}}", box: { x: 235, y: 325, w: 330, h: 150 }, font: "heading", weight: 600, size: 58, color: "$background", align: "center", valign: "middle", maxLines: 2, tracks: [{ prop: "opacity", loop: { from: 0, period: 8 }, keys: [[0, 0], [4, 0], [4.9, 1, "sine"], [7.4, 1], [8, 0, "sine"]] }] },
        ],
      },
      { type: "text", name: "Note", text: "{{note}}", box: { wide: { x: 360, y: 910, w: 1200, h: 90 }, tall: { x: 120, y: 1330, w: 840, h: 160 } }, font: "body", weight: 500, size: { wide: 38, tall: 46 }, color: "$muted", align: "center", valign: "middle", maxLines: 2, reveal: { by: "line", effect: "blur", at: 1.2, over: 0.2, duration: 1.4, ease: "sine" }, exit: { by: "block", effect: "fade", at: 14.6, over: 0, duration: 0.9 } },
    ],
  },
};
