/** What can be measured of a design once it is drawn (#614), told to whoever looks at it: never a score, and nothing is refused for it. */
import { see } from "@/lib/vision/vision";
import { LENGTH_CHIP, type Design } from "./design";
import { fitWords, paint, type Measured, type ReadPicture } from "./paint";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const shared = (a: Box, b: Box): number => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** The smallest letters that can be read where a phone shows a list, in pixels of the canvas. */
const READABLE = 56;

export interface Fact {
  /** The layer it is about, so a new one can be told from one that was there before. */
  key: string;
  says: string;
}

export async function factsOf(design: Design, read: ReadPicture, signal?: AbortSignal): Promise<Fact[]> {
  const { measured } = await fitWords(design, "shrink", { read, only: new Set(), signal });
  const facts: Fact[] = [];
  const sizes = new Map(design.layers.flatMap((l) => (l.kind === "text" ? [[l.id, l.size] as const] : [])));
  for (const m of measured) {
    if (m.x < -0.5 || m.y < -2 || m.x + m.w > 100.5 || m.y + m.h > 102) facts.push({ key: `edge ${m.id}`, says: `"${m.name}" runs over the edge of the picture.` });
    if (shared(m, LENGTH_CHIP) > 4) facts.push({ key: `length ${m.id}`, says: `"${m.name}" lies where YouTube prints the length.` });
    if (m.over) facts.push({ key: `over ${m.id}`, says: `"${m.name}" does not fit its layer.` });
    if ((sizes.get(m.id) ?? 100) < READABLE) facts.push({ key: `small ${m.id}`, says: `"${m.name}" is too small to read on a phone.` });
  }
  facts.push(...(await covered(design, measured, read, signal)));
  return facts;
}

/** Words that run over a face, looked for in the picture as it is without them. */
async function covered(design: Design, words: readonly Measured[], read: ReadPicture, signal?: AbortSignal): Promise<Fact[]> {
  if (words.length === 0 || !design.layers.some((l) => l.kind === "picture" && l.picture && !l.hidden)) return [];
  const bare = await paint({ ...design, layers: design.layers.filter((l) => l.kind !== "text") }, { read, width: 1280, format: "jpeg", quality: 85, signal });
  const [seen] = await see([bare], signal).catch(() => [null]);
  return (seen?.faces ?? []).flatMap(([x, y, w, h]) => words.filter((m) => shared(m, { x, y, w, h }) > w * h * 0.12).map((m) => ({ key: `face ${m.id}`, says: `"${m.name}" runs over a face.` })));
}
