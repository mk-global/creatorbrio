/** Changes made by hand to a design (#614), as pure functions: the page holds none of these rules itself. */
import { DESIGN_LIMITS, type Colour, type Design, type DrawnItem, type Layer, type Paint, type PictureLayer } from "@/lib/video/thumbnails/make/design";

/** A layer without some of its settings, or with others; the kinds are kept apart by whoever calls it. */
export const setLayer = (design: Design, id: string, to: (layer: Layer) => Layer): Design => ({ ...design, layers: design.layers.map((l) => (l.id === id ? tidy(to(l)) : l)) });
/** Settings that are undefined are left out, as the server would. */
const tidy = (layer: Layer): Layer => Object.fromEntries(Object.entries(layer).filter(([, v]) => v !== undefined)) as unknown as Layer;

export function addLayer(design: Design, layer: Omit<Layer, "id"> & { id?: string }): { design: Design; id: string } | null {
  if (design.layers.length >= DESIGN_LIMITS.layers) return null;
  const taken = new Set(design.layers.map((l) => l.id));
  let n = design.layers.length + 1;
  while (taken.has(`${layer.kind}${n}`)) n++;
  const id = `${layer.kind}${n}`;
  return { design: { ...design, layers: [...design.layers, { ...layer, id } as Layer] }, id };
}

/** Moves parts together, but none that is locked. */
export const shift = (design: Design, ids: ReadonlySet<string>, dx: number, dy: number): Design => ({ ...design, layers: design.layers.map((l) => (ids.has(l.id) && !l.held ? { ...l, x: l.x + dx, y: l.y + dy } : l)) });

/**
 * What a drag did, from how the part stood when it began to how it stood when
 * let go, done to the design as it is by then: only what was dragged changes,
 * so what came from elsewhere meanwhile stays, and nothing gone or locked does.
 */
export const dragged = (from: Layer, to: Layer, together: ReadonlySet<string> = new Set()) => (design: Design): Design => {
  const now = design.layers.find((l) => l.id === from.id);
  const was = from as unknown as Record<string, unknown>;
  const set = Object.fromEntries((["x", "y", "w", "h", "turn", "size"] as const).flatMap((k) => ((to as unknown as Record<string, unknown>)[k] === was[k] ? [] : [[k, (to as unknown as Record<string, unknown>)[k]]])));
  if (!now || now.held || Object.keys(set).length === 0) return design;
  return setLayer(together.size > 0 ? shift(design, together, to.x - from.x, to.y - from.y) : design, from.id, (l) => ({ ...l, ...set }) as Layer);
};

/** Puts something into a picture part that still shows `was`: a picture that arrives late is not put over what was chosen or locked meanwhile. */
export function intoPicture(design: Design, id: string, was: string | null, set: Partial<PictureLayer>): Design {
  const now = design.layers.find((l) => l.id === id);
  return now?.kind === "picture" && !now.held && now.picture === was ? setLayer(design, id, (l) => ({ ...l, ...set }) as Layer) : design;
}

/** One step towards the front (1) or the back (-1). */
export function moveLayer(design: Design, id: string, by: 1 | -1): Design {
  const layers = [...design.layers];
  const at = layers.findIndex((l) => l.id === id);
  const to = at + by;
  if (at === -1 || to < 0 || to >= layers.length) return design;
  [layers[at], layers[to]] = [layers[to], layers[at]];
  return { ...design, layers };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const SNAP = 0.9;
/** A place drawn to the picture's edges and middle, and the lines it stands on. */
export function snapped(box: Box): { box: Box; lines: { x?: number; y?: number }[] } {
  const lines: { x?: number; y?: number }[] = [];
  const next = { ...box };
  for (const [at, size, axis] of [["x", "w", "x"], ["y", "h", "y"]] as const)
    for (const [part, goal] of [[0.5, 50], [0, 0], [1, 100]] as const)
      if (Math.abs(next[at] + next[size] * part - goal) < SNAP) {
        next[at] = goal - next[size] * part;
        lines.push({ [axis]: goal });
        break;
      }
  return { box: next, lines };
}

/** The layer under a point, in percent: the front one, but what lies over everything only when nothing else is there. */
export function layerAt(design: Design, x: number, y: number): string | null {
  // What shows nothing is not clicked: it is chosen in the list of parts.
  const under = [...design.layers].reverse().filter((l) => !l.hidden && !(l.kind === "text" && !l.text.trim()) && x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h);
  const wide = (l: Layer) => l.kind === "light" || (l.w >= 85 && l.h >= 85);
  return (under.find((l) => !wide(l)) ?? under.find((l) => l.kind !== "light") ?? null)?.id ?? null;
}

const paints = (p: Paint | null | undefined): Colour[] => (!p ? [] : typeof p === "string" ? [p] : "from" in p ? [p.from, p.to] : [p.centre, p.edge]);
/** The colours of a drawing, the most used first, however see-through they are where they are used. */
export function coloursOf(items: readonly DrawnItem[]): Colour[] {
  const counts = new Map<Colour, number>();
  for (const i of items) for (const c of [...paints(i.fill), ...(i.stroke ? [i.stroke] : [])].map(solid)) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([c]) => c);
}
export function recoloured(items: readonly DrawnItem[], from: Colour, to: Colour): DrawnItem[] {
  const one = (c: Colour) => (solid(c) === from ? withSolid(c, to) : c);
  const paint = (p: Paint): Paint => (typeof p === "string" ? one(p) : "from" in p ? { ...p, from: one(p.from), to: one(p.to) } : { ...p, centre: one(p.centre), edge: one(p.edge) });
  return items.map((i) => ({ ...i, ...(i.fill ? { fill: paint(i.fill) } : {}), ...(i.stroke ? { stroke: one(i.stroke) } : {}) }));
}

/** `#rrggbb` as the colour field takes it, with what is see-through kept when it is changed. */
export const solid = (c: Colour): string => c.slice(0, 7);
export const withSolid = (c: Colour, next: string): Colour => next.toLowerCase() + c.slice(7);
