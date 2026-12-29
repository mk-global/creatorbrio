import type { Key, Layer } from "../types";

/** What stands on dimmed film is light in every brand: a pale ground of a brand's own would wash out the captions. Its accent and typefaces make it the brand's. */
export const ON_FILM = "#f8f6f1";
export const DARK = "#0b0d12";

/**
 * Film dimmed enough for words to be read over any of it, down to where
 * captions begin, and from there on little enough that those stay bright:
 * they stand higher in a vertical video.
 */
export const dimmedFilm = (opacity: Key<number>[]): Layer[] =>
  ([["wide", 54, 66], ["tall", 47, 52]] as const).map(([only, until, captions]) => ({
    type: "rect", name: "Dimmed film", bleed: true, only,
    fill: { type: "linear", angle: 180, stops: [{ color: `${DARK}/74`, at: 0 }, { color: `${DARK}/74`, at: until }, { color: `${DARK}/42`, at: captions }, { color: `${DARK}/36`, at: 100 }] },
    tracks: [{ prop: "opacity", keys: opacity }],
  }));
