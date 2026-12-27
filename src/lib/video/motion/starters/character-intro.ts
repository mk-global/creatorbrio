import type { Starter } from "./index";

export const characterIntro: Starter = {
  id: "starter-character-intro",
  name: "Cinematic character introduction",
  description: "A portrait pushes in while the name rises beside it and a line of accent draws under it.",
  category: "character",
  tags: ["character", "portrait", "name", "introduction", "cinematic"],
  editorial: {
    purpose: "Tells the viewer who someone is the first time they matter.",
    useWhen: "A person is named for the first time and the story turns on them.",
    avoidWhen: "The person has been introduced already, or a small label over the footage is enough.",
    mood: ["cinematic", "dramatic", "premium"],
    energy: "medium",
  },
  design: {
    format: 1,
    duration: 6,
    intro: 2.4,
    outro: 1.2,
    poster: 3.4,
    style: {
      palette: { background: "#0b0d12", surface: "#161a22", primary: "#1f2a3a", secondary: "#3b4a63", accent: "#d9a441", text: "#f5f1e8", muted: "#a8adb8" },
      fonts: { heading: "condensed", body: "sans" },
    },
    inputs: [
      { id: "photo", type: "image", label: "Photograph", hint: "A clear picture of the person" },
      { id: "name", type: "text", label: "Name", default: "Ines Halvorsen", max: 40 },
      { id: "role", type: "text", label: "Role", default: "Harbour pilot", max: 40, optional: true },
      { id: "description", type: "text", label: "Description", default: "She has brought every ship home but one.", max: 140, optional: true },
    ],
    layers: [
      { type: "rect", name: "Ground", bleed: true, fill: "$background", tracks: [{ prop: "opacity", keys: [[0, 0], [0.35, 1, "out"], [5.6, 1], [6, 0, "in"]] }] },
      {
        type: "group", name: "Portrait", clip: true, revealFrom: "bottom",
        box: { wide: { x: 0, y: 0, w: 900, h: 1080 }, tall: { x: 0, y: 0, w: 1080, h: 960 } },
        tracks: [{ prop: "reveal", keys: [[0.2, 0], [1.3, 1, "in-out-strong"], [4.95, 1], [5.6, 0, "in"]] }],
        children: [
          { type: "image", input: "photo", filter: { contrast: 1.08, saturate: 0.85 }, tracks: [{ prop: "zoom", keys: [[0.2, 1.18], [6, 1.02, "out"]] }] },
          { type: "rect", only: "wide", fill: { type: "linear", angle: 0, stops: [{ color: "$background/95", at: 0 }, { color: "$background/0", at: 45 }] } },
          { type: "rect", only: "tall", fill: { type: "linear", angle: 0, stops: [{ color: "$background", at: 0 }, { color: "$background/90", at: 32 }, { color: "$background/0", at: 62 }] } },
          { type: "rect", only: "wide", fill: { type: "linear", angle: 270, stops: [{ color: "$background", at: 0 }, { color: "$background/0", at: 40 }] } },
        ],
      },
      { type: "rect", name: "Seam", box: { x: 920, y: 300, w: 6, h: 480 }, fill: "$accent", only: "wide", tracks: [{ prop: "scaleY", keys: [[0.9, 0], [1.6, 1, "out-strong"], [5.2, 1], [5.6, 0, "in"]] }] },
      { type: "rect", name: "Seam", box: { x: 84, y: 1236, w: 220, h: 8 }, fill: "$accent", origin: [0, 50], only: "tall", tracks: [{ prop: "scaleX", keys: [[0.9, 0], [1.6, 1, "out-strong"], [5.2, 1], [5.6, 0, "in"]] }] },
      {
        type: "group", name: "Words", layout: "column", gap: { wide: 34, tall: 22 }, justify: { wide: "center", tall: "end" },
        box: { wide: { x: 980, y: 200, w: 820, h: 680 }, tall: { x: 84, y: 620, w: 860, h: 590 } },
        children: [
          { type: "text", name: "Role", text: "{{role}}", font: "body", weight: 600, size: { wide: 34, tall: 38 }, tracking: 0.22, caps: true, color: "$accent", maxLines: 1, reveal: { by: "letter", effect: "fade", at: 1.5, over: 0.5, duration: 0.3 }, exit: { by: "block", effect: "fade", at: 4.9, over: 0, duration: 0.4 } },
          { type: "text", name: "Name", text: "{{name}}", font: "heading", weight: 700, size: { wide: 148, tall: 118 }, minSize: 52, lineHeight: 1.12, caps: true, color: "$text", maxLines: 2, reveal: { by: "word", effect: "mask", at: 1.05, over: 0.24, duration: 0.8, ease: "out-strong" }, exit: { by: "word", effect: "mask", at: 4.8, over: 0.1, duration: 0.5, ease: "in" } },
          { type: "text", name: "Description", text: "{{description}}", font: "body", weight: 400, size: { wide: 40, tall: 38 }, lineHeight: 1.42, color: "$muted", maxLines: 4, reveal: { by: "line", effect: "rise", at: 1.8, over: 0.2, duration: 0.6 }, exit: { by: "block", effect: "fade", at: 4.85, over: 0, duration: 0.4 } },
        ],
      },
    ],
  },
};
