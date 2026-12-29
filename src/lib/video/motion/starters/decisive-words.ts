import { dimmedFilm, ON_FILM } from "./dimmed-film";
import type { Starter } from "./index";

export const decisiveWords: Starter = {
  id: "starter-decisive-words",
  name: "Decisive words",
  description: "The film darkens and a few large words come into focus over it, with one stroke of colour under them.",
  category: "title",
  tags: ["emphasis", "words", "turn", "overlay"],
  editorial: {
    purpose: "Makes the few words that decide something stay with the viewer.",
    useWhen: "Everything turns on a word or a very short phrase of the line, and it is felt more when it is also seen.",
    avoidWhen: "The words only name the subject, a second one is near, or the moment is best left to a face or to silence.",
    mood: ["grave", "intense"],
    energy: "medium",
  },
  design: {
    format: 1,
    duration: 3.8,
    intro: 0.9,
    outro: 0.6,
    poster: 2,
    style: {
      palette: { background: "#0a0b0f", surface: "#17191f", primary: "#2d333d", secondary: "#59626f", accent: "#d8553f", text: "#ffffff", muted: "#b5bac2" },
      fonts: { heading: "condensed", body: "sans" },
    },
    inputs: [{ id: "words", type: "text", label: "Words", hint: "One to four words", default: "Nobody came back", max: 28 }],
    layers: [
      ...dimmedFilm([[0, 0], [0.7, 1, "sine"], [3.25, 1], [3.8, 0, "in"]]),
      {
        type: "group", name: "Words", layout: "column", gap: 22, justify: "center", align: "center",
        box: { wide: { x: 130, y: 210, w: 1660, h: 450 }, tall: { x: 100, y: 340, w: 850, h: 560 } },
        tracks: [{ prop: "scale", keys: [[0.2, 1], [3.8, 1.045, "linear"]] }],
        children: [
          { type: "text", name: "Words", text: "{{words}}", font: "heading", weight: 700, size: { wide: 224, tall: 170 }, minSize: 110, lineHeight: 1, caps: true, align: "center", color: ON_FILM, maxLines: { wide: 1, tall: 3 }, reveal: { by: "block", effect: "blur", at: 0.2, over: 0, duration: 0.7, ease: "out" }, exit: { by: "block", effect: "blur", at: 3.2, over: 0, duration: 0.45 } },
          { type: "rect", name: "Stroke", box: { w: 220, h: 10 }, fill: "$accent", origin: [50, 50], tracks: [{ prop: "scaleX", keys: [[0.65, 0], [1.2, 1, "out-strong"], [3.2, 1], [3.5, 0, "in"]] }] },
        ],
      },
    ],
  },
};
