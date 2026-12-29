import { dimmedFilm, ON_FILM } from "./dimmed-film";
import type { Starter } from "./index";

export const question: Starter = {
  id: "starter-question",
  name: "Open question",
  description: "The film dims, one sentence arrives over it word by word, and a thin line runs on under it while it is left open.",
  category: "title",
  tags: ["question", "thesis", "idea", "statement", "overlay"],
  editorial: {
    purpose: "Stops everything for one sentence, so the viewer carries it through what follows.",
    useWhen: "The narrator asks what the whole video or a part of it is about, or states the idea it argues, in one short sentence.",
    avoidWhen: "The sentence is only a step on the way, or the film shows what it is about.",
    mood: ["thoughtful", "quiet"],
    energy: "calm",
  },
  design: {
    format: 1,
    duration: 6,
    intro: 2.2,
    outro: 0.6,
    poster: 3.6,
    style: {
      palette: { background: "#10131a", surface: "#1a202b", primary: "#2c3a4f", secondary: "#516684", accent: "#e0a458", text: "#f6f3ec", muted: "#aab2bf" },
      fonts: { heading: "elegant", body: "sans" },
    },
    inputs: [{ id: "sentence", type: "text", label: "Question or idea", hint: "One short sentence", default: "Who keeps the light burning when nobody is looking?", max: 120 }],
    layers: [
      ...dimmedFilm([[0, 0], [0.6, 1, "out"], [5.4, 1], [6, 0, "in"]]),
      { type: "text", name: "Sentence", text: "{{sentence}}", box: { wide: { x: 180, y: 130, w: 1480, h: 450 }, tall: { x: 100, y: 330, w: 850, h: 540 } }, font: "heading", weight: 600, size: { wide: 112, tall: 100 }, minSize: 60, lineHeight: 1.16, color: ON_FILM, valign: "middle", maxLines: { wide: 3, tall: 5 }, reveal: { by: "word", effect: "rise", at: 0.4, over: 1.3, duration: 0.55, ease: "out" }, exit: { by: "block", effect: "fade", at: 5.45, over: 0, duration: 0.35 } },
      { type: "rect", name: "Line left open", box: { wide: { x: 184, y: 625, w: 1552, h: 4 }, tall: { x: 104, y: 905, w: 842, h: 4 } }, fill: "$accent", origin: [0, 50], tracks: [{ prop: "scaleX", keys: [[0.6, 0], [5.4, 0.86, "linear"]] }, { prop: "opacity", keys: [[0.6, 1], [5.4, 1], [5.8, 0, "in"]] }] },
    ],
  },
};
