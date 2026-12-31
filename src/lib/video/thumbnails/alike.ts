/** Comparing pictures by what was measured of them (#609). Pure, for the server and the page. */
import type { Look, ThumbnailReference } from "./types";

/** Of 64 bits, how many may differ in what is still the same picture, encoded or scaled anew. */
const SAME_BITS = 5;
/** And how far the colours of their grids may be apart on average, of 255. */
const SAME_COLOUR = 14;
/** A picture with less contrast has too little in it to be told from another by its print. */
const PLAIN = 8;

function bitsApart(a: string, b: string): number {
  let n = 0;
  for (let i = 0; i < 16; i++) for (let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); x > 0; x &= x - 1) n++;
  return n;
}

/** How far two pictures are apart, 0 to 255: the average distance of their colours, place by place. */
export function apart(a: Look, b: Look): number {
  if (a.grid.length !== b.grid.length || a.grid === "") return 255;
  let sum = 0;
  for (let i = 0; i < a.grid.length; i += 2) sum += Math.abs(parseInt(a.grid.slice(i, i + 2), 16) - parseInt(b.grid.slice(i, i + 2), 16));
  return sum / (a.grid.length / 2);
}

/** Whether two pictures are one: the same file, or the same picture encoded or scaled anew. */
export const same = (a: Look, b: Look): boolean => a.bytes === b.bytes || (a.contrast >= PLAIN && b.contrast >= PLAIN && bitsApart(a.print, b.print) <= SAME_BITS && apart(a, b) <= SAME_COLOUR);

/** What may be the same picture though a part is hidden or it was cut out by hand: near enough to be looked at beside it, and never proof. */
const NEAR = { bits: 14, colour: 24, cell: 26, share: 0.68 } as const;
/** The reference that looks most like a picture, if any is near. */
export function nearest(look: Look, references: readonly ThumbnailReference[]): ThumbnailReference | null {
  let best: { r: ThumbnailReference; d: number } | null = null;
  for (const r of references) {
    if (r.look.grid.length !== look.grid.length) continue;
    const d = apart(look, r.look);
    if (best && d >= best.d) continue;
    if ((bitsApart(look.print, r.look.print) <= NEAR.bits && d <= NEAR.colour) || likeCells(look.grid, r.look.grid) >= NEAR.share) best = { r, d };
  }
  return best?.r ?? null;
}
/** How much of two grids is nearly one colour. */
export function likeCells(a: string, b: string): number {
  let like = 0;
  for (let i = 0; i < a.length; i += 6) if ([0, 2, 4].every((c) => Math.abs(parseInt(a.slice(i + c, i + c + 2), 16) - parseInt(b.slice(i + c, i + c + 2), 16)) < NEAR.cell)) like++;
  return like / (a.length / 6);
}

/** The most similar compositions, nearest first: where light and colour stand, and then how it is arranged and by what idea. */
export function similarTo(reference: ThumbnailReference, all: readonly ThumbnailReference[], count = 12): ThumbnailReference[] {
  const { study, patterns } = reference;
  const far = (r: ThumbnailReference): number => {
    let d = apart(reference.look, r.look);
    if (study && r.study) {
      if (study.composition !== r.study.composition) d += 20;
      if (study.people !== r.study.people) d += 8;
      if ((study.text.words === 0) !== (r.study.text.words === 0)) d += 8;
    } else d += 20;
    return d - (r.patterns.some((p) => patterns.includes(p)) ? 10 : 0);
  };
  return all
    .filter((r) => r.id !== reference.id && r.sameAs !== reference.id && reference.sameAs !== r.id)
    .map((r) => ({ r, d: far(r) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, count)
    .map(({ r }) => r);
}
