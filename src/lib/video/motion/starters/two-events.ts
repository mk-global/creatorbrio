import type { Layer } from "../types";
import type { Starter } from "./index";

/** One of the two: its picture, then what it was, then what came of it, all `at` seconds later than the first. The words stand at the foot of the picture, or, below in a vertical video, at its head, so that the two are read together and clear of a phone's own buttons. */
function event(side: "first" | "second", at: number): Layer[] {
  const second = side === "second";
  const wide = second ? { x: 963, y: 0, w: 957, h: 1080 } : { x: 0, y: 0, w: 957, h: 1080 };
  const tall = second ? { x: 0, y: 963, w: 1080, h: 957 } : { x: 0, y: 0, w: 1080, h: 957 };
  const shade = (angle: number, until: number) => ({ type: "linear" as const, angle, stops: [{ color: "$background/96", at: 0 }, { color: "$background/86", at: 24 }, { color: "$background/0", at: until }] });
  const words: Layer[] = [
    { type: "text", name: "What it was", text: `{{${side}Label}}`, font: "heading", weight: 700, size: { wide: 64, tall: 60 }, minSize: 40, lineHeight: 1.12, color: "$text", maxLines: 2, reveal: { by: "line", effect: "rise", at: at + 0.7, over: 0.15, duration: 0.5 }, exit: { by: "block", effect: "fade", at: 6.35, over: 0, duration: 0.3 } },
    { type: "text", name: "What came of it", text: `{{${side}Outcome}}`, if: `${side}Outcome`, font: "body", weight: 600, size: { wide: 38, tall: 40 }, lineHeight: 1.3, color: "$accent", maxLines: 2, reveal: { by: "line", effect: "fade", at: at + 1.2, over: 0.15, duration: 0.45 }, exit: { by: "block", effect: "fade", at: 6.35, over: 0, duration: 0.3 } },
  ];
  return [
    {
      type: "group", name: second ? "Second event" : "First event", clip: true, box: { wide, tall }, revealFrom: second ? "right" : "left",
      tracks: [{ prop: "reveal", keys: [[at, 0], [at + 0.8, 1, "in-out-strong"]] }, { prop: "opacity", keys: [[6.45, 1], [7, 0, "in"]] }],
      children: [
        { type: "image", input: side, filter: { contrast: 1.04, saturate: 0.9 }, tracks: [{ prop: "zoom", keys: [[at, 1.1], [7, 1.02, "out"]] }] },
        { type: "rect", only: "wide", fill: shade(0, 62) },
        // Faces stand high in a picture: below, the shade is over sooner.
        { type: "rect", only: "tall", fill: second ? shade(180, 44) : shade(0, 62) },
      ],
    },
    {
      type: "group", name: second ? "Second words" : "First words", layout: "column", gap: 16, justify: { wide: "end", tall: second ? "start" : "end" },
      box: { wide: { x: wide.x + 88, y: 640, w: 760, h: 330 }, tall: { x: 84, y: second ? 1012 : 610, w: 860, h: 300 } },
      children: words,
    },
  ];
}

export const twoEvents: Starter = {
  id: "starter-two-events",
  name: "Two events side by side",
  description: "A moment of the film with a few words, then a second one beside it, and what came of each.",
  category: "comparison",
  tags: ["comparison", "before and after", "same choice", "pictures", "film", "consequence"],
  editorial: {
    purpose: "Sets two moments of the film against each other, so that what they share, or what changed between them, is seen at once.",
    useWhen: "The lines hold one event against another: the same act with another outcome, a promise and what came of it, then and now.",
    avoidWhen: "There is only one event, no picture of each, or the second is meant to come as a surprise later.",
    mood: ["cinematic", "clear", "reflective"],
    energy: "medium",
  },
  design: {
    format: 1,
    duration: 7,
    intro: 3.4,
    outro: 0.7,
    poster: 4.6,
    style: {
      palette: { background: "#0b0d12", surface: "#161a22", primary: "#1f2a3a", secondary: "#3b4a63", accent: "#e0a94f", text: "#f5f1e8", muted: "#a8adb8" },
      fonts: { heading: "condensed", body: "sans" },
    },
    inputs: [
      { id: "first", type: "image", label: "First event", hint: "A picture of the event that is told first" },
      { id: "firstLabel", type: "text", label: "What the first was", hint: "A few words", default: "She lights the lamp", max: 36 },
      { id: "firstOutcome", type: "text", label: "What came of the first", hint: "A few words", default: "Every boat comes home", max: 44, optional: true },
      { id: "second", type: "image", label: "Second event", hint: "A picture of the other event" },
      { id: "secondLabel", type: "text", label: "What the second was", hint: "A few words", default: "She leaves it dark", max: 36 },
      { id: "secondOutcome", type: "text", label: "What came of the second", hint: "A few words", default: "One does not", max: 44, optional: true },
    ],
    layers: [
      { type: "rect", name: "Ground", bleed: true, fill: "$background", tracks: [{ prop: "opacity", keys: [[0, 0], [0.3, 1, "out"], [6.5, 1], [7, 0, "in"]] }] },
      ...event("first", 0.1),
      ...event("second", 1.8),
      { type: "rect", name: "Seam", only: "wide", box: { x: 957, y: 0, w: 6, h: 1080 }, fill: "$accent", origin: [50, 0], tracks: [{ prop: "scaleY", keys: [[1.6, 0], [2.5, 1, "in-out-strong"]] }, { prop: "opacity", keys: [[6.45, 1], [6.9, 0, "in"]] }] },
      { type: "rect", name: "Seam", only: "tall", box: { x: 0, y: 957, w: 1080, h: 6 }, fill: "$accent", origin: [0, 50], tracks: [{ prop: "scaleX", keys: [[1.6, 0], [2.5, 1, "in-out-strong"]] }, { prop: "opacity", keys: [[6.45, 1], [6.9, 0, "in"]] }] },
    ],
  },
};
