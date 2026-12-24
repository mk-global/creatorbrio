import type { Starter } from "./index";

export const lowerThird: Starter = {
  id: "starter-lower-third",
  name: "Sweep name label",
  description: "A small label over the footage: a bar of colour sweeps across and leaves a name and a role behind.",
  category: "lower-third",
  tags: ["name", "label", "lower third", "overlay"],
  editorial: {
    purpose: "Names who or what is on screen without stopping the scene.",
    useWhen: "Someone speaks or appears and the viewer needs a name while the footage goes on.",
    avoidWhen: "Captions already fill the lower part of a vertical video, or the person needs a proper introduction.",
    mood: ["clean", "confident"],
    energy: "medium",
  },
  design: {
    format: 1,
    duration: 4.5,
    intro: 1.2,
    outro: 0.7,
    poster: 2.4,
    style: {
      palette: { background: "#0f1216", surface: "#12161c", primary: "#2b3440", secondary: "#475466", accent: "#ff6a3d", text: "#ffffff", muted: "#c5ccd6" },
      fonts: { heading: "geometric", body: "sans" },
    },
    inputs: [
      { id: "name", type: "text", label: "Name", default: "Maya Lindqvist", max: 40 },
      { id: "role", type: "text", label: "Role", default: "Marine biologist", max: 50, optional: true },
    ],
    layers: [
      {
        type: "group", name: "Label", box: { wide: { x: 120, y: 780, w: 760, h: 170 }, tall: { x: 70, y: 1130, w: 760, h: 170 } },
        children: [
          { type: "rect", name: "Plate", box: { x: 0, y: 0, w: 760, h: 170 }, fill: { type: "linear", angle: 90, stops: [{ color: "$surface/92", at: 0 }, { color: "$surface/70", at: 60 }, { color: "$surface/0", at: 100 }] }, revealFrom: "left", tracks: [{ prop: "reveal", keys: [[0.25, 0], [0.8, 1, "out-strong"], [3.95, 1], [4.4, 0, "in"]] }] },
          { type: "rect", name: "Sweep", box: { x: 0, y: 0, w: 10, h: 170 }, fill: "$accent", origin: [0, 50], tracks: [{ prop: "scaleY", keys: [[0, 0], [0.3, 1, "out-strong"], [4.1, 1], [4.4, 0, "in"]] }] },
          { type: "text", name: "Name", text: "{{name}}", box: { x: 44, y: 24, w: 640, h: 72 }, font: "heading", weight: 700, size: 58, color: "$text", maxLines: 1, valign: "middle", reveal: { by: "line", effect: "mask", at: 0.45, over: 0, duration: 0.6, ease: "out-strong" }, exit: { by: "block", effect: "fade", at: 3.9, over: 0, duration: 0.3 } },
          { type: "text", name: "Role", text: "{{role}}", box: { x: 46, y: 100, w: 640, h: 48 }, font: "body", weight: 500, size: 32, color: "$muted", maxLines: 1, valign: "middle", reveal: { by: "line", effect: "mask", at: 0.6, over: 0, duration: 0.6, ease: "out-strong" }, exit: { by: "block", effect: "fade", at: 3.85, over: 0, duration: 0.3 } },
        ],
      },
    ],
  },
};
