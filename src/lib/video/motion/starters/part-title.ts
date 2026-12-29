import { dimmedFilm, ON_FILM } from "./dimmed-film";
import type { Starter } from "./index";

export const partTitle: Starter = {
  id: "starter-part-title",
  name: "Part title over film",
  description: "The film dims, a line of colour is drawn down, and the title of a new part rises beside it.",
  category: "title",
  tags: ["title", "chapter", "part", "section", "overlay"],
  editorial: {
    purpose: "Tells the viewer that a new part of the story begins, and what it is about, while the film goes on.",
    useWhen: "The story turns to a new subject, person or stage, and a line there names it in a few words.",
    avoidWhen: "The story simply goes on, or the film at that moment is what should be looked at.",
    mood: ["composed", "cinematic"],
    energy: "calm",
  },
  design: {
    format: 1,
    duration: 4.6,
    intro: 1.3,
    outro: 0.6,
    poster: 2.4,
    style: {
      palette: { background: "#0b0e14", surface: "#161b24", primary: "#263447", secondary: "#4b5f7a", accent: "#e0a458", text: "#f6f3ec", muted: "#b4bac4" },
      fonts: { heading: "elegant", body: "sans" },
    },
    inputs: [
      { id: "title", type: "text", label: "Title", hint: "Two to six words that name the part", default: "The harbour in winter", max: 48 },
      { id: "above", type: "text", label: "Small line above", hint: "Such as when or where, a few words", default: "Before the storm", max: 36, optional: true },
    ],
    layers: [
      ...dimmedFilm([[0, 0], [0.55, 1, "out"], [4.05, 1], [4.6, 0, "in"]]),
      { type: "rect", name: "Line", box: { wide: { x: 140, y: 270, w: 8, h: 370 }, tall: { x: 90, y: 380, w: 8, h: 520 } }, fill: "$accent", origin: [50, 0], tracks: [{ prop: "scaleY", keys: [[0.2, 0], [0.95, 1, "out-strong"], [4, 1], [4.4, 0, "in"]] }] },
      {
        type: "group", name: "Words", layout: "column", gap: 26, justify: "center",
        box: { wide: { x: 200, y: 270, w: 1500, h: 370 }, tall: { x: 140, y: 380, w: 810, h: 520 } },
        children: [
          { type: "text", name: "Small line above", text: "{{above}}", if: "above", font: "body", weight: 600, size: { wide: 36, tall: 40 }, tracking: 0.16, caps: true, color: ON_FILM, maxLines: 1, reveal: { by: "block", effect: "fade", at: 0.75, over: 0, duration: 0.5 }, exit: { by: "block", effect: "fade", at: 4, over: 0, duration: 0.35 } },
          { type: "text", name: "Title", text: "{{title}}", font: "heading", weight: 700, size: { wide: 128, tall: 116 }, minSize: 72, lineHeight: 1.08, color: ON_FILM, maxLines: { wide: 2, tall: 3 }, reveal: { by: "line", effect: "mask", at: 0.45, over: 0.14, duration: 0.75, ease: "out-strong" }, exit: { by: "block", effect: "fade", at: 4, over: 0, duration: 0.35 } },
        ],
      },
    ],
  },
};
