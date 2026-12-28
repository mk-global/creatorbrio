/**
 * Where a graphic's words are drawn, and on what (#531): measured from the
 * boxes the layout decided, in the canvas's own pixels, with every line as wide
 * as it is set and every shape as it stands while the words can be read. What
 * may be put in a video by itself is judged by these, and `readable.ts` puts a
 * look right by them, so there is one measurement.
 *
 * A turned layer is measured as if it stood straight, and a path or a blended
 * layer never counts as a ground, because what it covers is not known.
 */
import type { SafeZone } from "@/lib/video/capabilities/types";
import { safeZoneFor, type Canvas } from "@/lib/video/capabilities/safe-zone";
import { unit } from "@/lib/video/capabilities/emit";
import { contrast, mix } from "./brand";
import { layOut, layoutFor, type LaidNode, type Scene } from "./layout";
import { TimeMap } from "./timing";
import { REFERENCE, type Color, type Fill, type Key, type MotionDesign, type MotionGraphic, type Palette, type PaletteRole, type Track, type TrackProp } from "./types";

/** The least contrast words may have on the ground under them: WCAG's for large type. */
export const LEAST_CONTRAST = 3;
/** How opaque what is under words must be to be a ground they are read on, whatever film is behind it. */
export const SOLID = 0.8;

export interface WordsGround {
  /** The palette role that gives the ground its colour; null for a colour of the design's own. */
  role: PaletteRole | null;
  color: string;
  /** The least contrast the words have on it. */
  contrast: number;
}
export interface DrawnWords {
  /** The layer's name. */
  layer: string;
  lines: string[];
  /** Round the lines as they are set, not the box they were given. */
  box: SafeZone;
  /** The palette role they are written in; null for a colour of the design's own. */
  role: PaletteRole | null;
  color: string;
  /** What is solid under them, the hardest to read on first. */
  grounds: WordsGround[];
  /** Somewhere they have neither a solid ground nor a shadow, so what is behind the graphic decides whether they can be read. Always so for words that are blended with it. */
  bare: boolean;
}

/** Where a node's own pixels are on the canvas. */
interface Frame {
  x: number;
  y: number;
  sx: number;
  sy: number;
}
interface Painted {
  node: LaidNode;
  box: SafeZone;
  /** What it is filled with at the moment. */
  fill?: Fill;
  /** How much of its paint shows at the moment, and at the most. */
  opacity: number;
  most: number;
  /** A group round it hides what leaves the group. */
  clipped: boolean;
  /** It is blended with what is under it, so what is seen is not worked out. */
  blended: boolean;
}

const roleOf = (color: Color): PaletteRole | null => (color.startsWith("$") ? (color.slice(1).split("/")[0] as PaletteRole) : null);
const paintOf = (color: Color, palette: Palette): { color: string; opacity: number; role: PaletteRole | null } => {
  const role = roleOf(color);
  const [name, opacity] = color.split("/");
  return { color: role ? palette[role] : name, opacity: opacity === undefined ? 1 : Number(opacity) / 100, role };
};
type Paint = ReturnType<typeof paintOf>;

/** What a fill paints at a point of its box, given as shares of its width and height. */
function fillAt(fill: Fill, palette: Palette, at: { x: number; y: number }, size: { w: number; h: number }): Paint | null {
  if (typeof fill === "string") return paintOf(fill, palette);
  if (fill.type !== "linear" && fill.type !== "radial") return null;
  let along: number;
  if (fill.type === "linear") {
    const turn = (fill.angle * Math.PI) / 180;
    const length = Math.abs(size.w * Math.sin(turn)) + Math.abs(size.h * Math.cos(turn));
    along = ((at.x - 0.5) * size.w * Math.sin(turn) - (at.y - 0.5) * size.h * Math.cos(turn)) / length + 0.5;
  } else {
    const [cx, cy] = [(fill.x / 100) * size.w, (fill.y / 100) * size.h];
    along = Math.hypot(at.x * size.w - cx, at.y * size.h - cy) / Math.max(1, cx, size.w - cx, cy, size.h - cy);
  }
  const stops = fill.stops.map((s) => ({ at: s.at / 100, ...paintOf(s.color, palette) }));
  const next = stops.findIndex((s) => s.at >= along);
  if (next <= 0) return next === 0 ? stops[0] : stops[stops.length - 1];
  const [a, b] = [stops[next - 1], stops[next]];
  const share = (along - a.at) / Math.max(1e-6, b.at - a.at);
  const opacity = a.opacity + (b.opacity - a.opacity) * share;
  // A browser mixes colours by how opaque they are.
  return { color: mix(a.color, b.color, opacity > 0 ? (b.opacity * share) / opacity : share), opacity, role: share < 0.5 ? a.role : b.role };
}

class Measured {
  private readonly scene: Scene;
  private readonly palette: Palette;
  private readonly time: TimeMap;
  private readonly design: MotionDesign;
  private readonly place: { x: number; y: number; k: number };
  private readonly bleed: { x: number; y: number; k: number };

  constructor(graphic: MotionGraphic, canvas: Canvas) {
    const layout = layoutFor(canvas);
    const reference = REFERENCE[layout];
    const k = Math.min(canvas.width / reference.width, canvas.height / reference.height);
    this.scene = layOut(graphic, layout, { width: canvas.width / k, height: canvas.height / k });
    this.palette = this.scene.style.palette;
    this.design = graphic.design;
    this.time = new TimeMap(graphic.design, graphic.design.duration, 1);
    // Moved or resized in a video, it is the same picture somewhere else.
    const { x, y, scale } = graphic.place;
    const placed = (left: number, top: number) => ({ x: canvas.width / 2 + (x * canvas.width) / 100 + (left - canvas.width / 2) * scale, y: canvas.height / 2 + (y * canvas.height) / 100 + (top - canvas.height / 2) * scale, k: k * scale });
    this.place = placed((canvas.width - reference.width * k) / 2, (canvas.height - reference.height * k) / 2);
    this.bleed = placed(0, 0);
  }

  /** What a layer's tracks make of a property at a moment of the design; null when none moves it. */
  private value<T extends number | Color>(node: LaidNode, prop: TrackProp, at: number): T | null {
    const i = (node.layer.tracks ?? []).findIndex((t) => t.prop === prop);
    if (i === -1) return null;
    const { keys, loop } = node.layer.tracks![i] as Track;
    const share = node.shares?.[i] ?? 1;
    const start = loop ? this.time.later(loop.from, node.delay) : 0;
    const now = loop ? Math.max(0, at - start) % loop.period : at;
    const times = (keys as Key<number | Color>[]).map(([t, v]) => ({ t: loop ? t : this.time.later(t, node.delay), v }));
    const next = times.findIndex(({ t }) => t > now);
    const [a, b] = next === 0 ? [times[0], times[0]] : next === -1 ? [times[times.length - 1], times[times.length - 1]] : [times[next - 1], times[next]];
    if (typeof a.v !== "number" || typeof b.v !== "number") return a.v as T;
    return ((a.v + (b.v - a.v) * (b.t > a.t ? (now - a.t) / (b.t - a.t) : 0)) * share) as T;
  }

  /** Everything drawn at a moment, bottom to top. */
  painted(at: number): Painted[] {
    const found: Painted[] = [];
    const walk = (node: LaidNode, room: Frame, opacity: number, most: number, clipped: boolean, blended: boolean) => {
      const { layer } = node;
      const of = (prop: TrackProp, otherwise: number) => this.value<number>(node, prop, at) ?? otherwise;
      const [sx, sy] = [of("scale", 1) * of("scaleX", 1), of("scale", 1) * of("scaleY", 1)];
      const [ox, oy] = layer.origin ?? [50, 50];
      const left = room.x + room.sx * (node.x + of("x", 0) + (ox / 100) * node.w * (1 - sx));
      const top = room.y + room.sy * (node.y + of("y", 0) + (oy / 100) * node.h * (1 - sy));
      const frame: Frame = { x: left, y: top, sx: room.sx * sx, sy: room.sy * sy };
      const box = { left, top, right: left + node.w * frame.sx, bottom: top + node.h * frame.sy };
      const own = layer.opacity ?? 1;
      const shown = opacity * own * of("opacity", 1) * (of("reveal", 1) < 0.5 ? 0 : 1);
      const fades = layer.tracks?.find((t) => t.prop === "opacity")?.keys.map((key) => Number(key[1])) ?? [1];
      const atMost = most * own * Math.max(...fades);
      const mixed = blended || layer.blend !== undefined;
      const fill = "fill" in layer ? this.value<Color>(node, "color", at) ?? layer.fill : undefined;
      found.push({ node, box, ...(fill === undefined ? {} : { fill }), opacity: shown, most: atMost, clipped, blended: mixed });
      for (const child of node.children) walk(child, frame, shown, atMost, clipped || (layer.type === "group" && layer.clip === true), mixed);
    };
    for (const { node, bleed } of this.scene.order) {
      const { x, y, k } = bleed ? this.bleed : this.place;
      walk(node, { x, y, sx: k, sy: k }, 1, 1, false, false);
    }
    return found;
  }

  /** The moment words are looked at: the design's best, when they have arrived by then and not left. */
  private moment({ layer, delay }: LaidNode): number {
    const { poster } = this.design;
    if (layer.type === "number") return layer.count ? Math.max(poster, this.time.later(layer.count.at + layer.count.duration, delay)) : poster;
    if (layer.type !== "text") return poster;
    const arrived = layer.reveal ? this.time.later(layer.reveal.at + layer.reveal.over + layer.reveal.duration, delay) : 0;
    return Math.min(Math.max(poster, arrived), layer.exit ? this.time.later(layer.exit.at, delay) : this.design.duration);
  }

  /** Round the lines of a text as they are set, not the box they were given. */
  private lines({ node, box }: Painted): SafeZone {
    const { text } = node;
    if (!text) return box;
    const [kx, ky] = [(box.right - box.left) / Math.max(1e-6, node.w), (box.bottom - box.top) / Math.max(1e-6, node.h)];
    const slack = node.w - text.width;
    const left = box.left + kx * (text.align === "center" ? slack / 2 : text.align === "right" ? slack : 0);
    const top = box.top + ky * text.top;
    return { left, top, right: left + kx * text.width, bottom: top + ky * text.lines.length * text.size * text.lineHeight };
  }

  words(): DrawnWords[] {
    const moments = new Map<number, Painted[]>();
    const during = (at: number) => moments.get(at) ?? moments.set(at, this.painted(at)).get(at)!;
    return during(this.design.poster).flatMap(({ node }, i): DrawnWords[] => {
      const { layer, text } = node;
      if (!text || (layer.type !== "text" && layer.type !== "number") || text.lines.length === 0) return [];
      const at = this.moment(node);
      const paints = during(at);
      const { most, blended } = paints[i];
      const box = this.lines(paints[i]);
      const recoloured = this.value<Color>(node, "color", at);
      const inks = (recoloured ? [recoloured] : typeof layer.color === "string" ? [layer.color] : "stops" in layer.color ? layer.color.stops.map((s) => s.color) : [layer.color.color]).map((c) => paintOf(c, this.palette));
      const under = paints.slice(0, i).filter((p) => p.opacity > 0.01 && !p.blended);
      const grounds = new Map<string, WordsGround>();
      let open = false;
      for (const across of [0, 0.25, 0.5, 0.75, 1]) {
        for (const down of [0, 0.5, 1]) {
          const ground = this.ground(under, box.left + (box.right - box.left) * across, box.top + (box.bottom - box.top) * down);
          if (ground.opacity < SOLID) {
            open = true;
            continue;
          }
          for (const ink of inks) {
            const seen = contrast(mix(ground.color, ink.color, ink.opacity * most), ground.color);
            const key = ground.role ?? ground.color;
            if (!(seen >= (grounds.get(key)?.contrast ?? Infinity))) grounds.set(key, { role: ground.role, color: ground.color, contrast: seen });
          }
        }
      }
      return [{ layer: layer.name ?? layer.type, lines: text.lines, box, role: inks[0].role, color: inks[0].color, grounds: [...grounds.values()].sort((a, b) => a.contrast - b.contrast), bare: blended || (open && !layer.shadow) }];
    });
  }

  /** What is seen under a point of the canvas: what is painted there, one over another. */
  private ground(under: readonly Painted[], x: number, y: number): Paint {
    let seen: Paint = { color: "#808080", opacity: 0, role: null };
    for (const { node, box, fill, opacity } of under) {
      const { layer } = node;
      const [w, h] = [box.right - box.left, box.bottom - box.top];
      const at = { x: (x - box.left) / Math.max(1e-6, w), y: (y - box.top) / Math.max(1e-6, h) };
      if (at.x < 0 || at.x > 1 || at.y < 0 || at.y > 1) continue;
      if (layer.type === "ellipse" && Math.hypot(at.x - 0.5, at.y - 0.5) > 0.5) continue;
      if (layer.type === "image") {
        // A picture can be of any colour, so it is no more a ground than film is.
        if (opacity > 0.1) seen = { color: "#808080", opacity: 0, role: null };
        continue;
      }
      if ((layer.type !== "rect" && layer.type !== "ellipse" && layer.type !== "group") || fill === undefined) continue;
      const paint = fillAt(fill, this.palette, at, { w, h });
      const share = (paint?.opacity ?? 0) * opacity;
      if (!paint || share <= 0) continue;
      const together = share + seen.opacity * (1 - share);
      seen = { color: mix(seen.color, paint.color, share / together), opacity: together, role: share / together >= 0.5 ? paint.role : seen.role };
    }
    return seen;
  }

  /** Round everything drawn that keeps to the reference canvas, at its best moment. */
  box(): SafeZone | null {
    const drawn = ({ node: { layer, children }, fill, opacity, clipped }: Painted) => opacity > 0 && !clipped && layer.bleed !== true && (children.length === 0 || fill !== undefined || (layer.type === "group" && layer.clip === true));
    const boxes = this.painted(this.design.poster).filter(drawn).map((p) => this.lines(p));
    if (boxes.length === 0) return null;
    return { left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)), right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)) };
  }
}

/** Every text and number a graphic shows on a canvas, bottom to top. */
export const drawnWords = (graphic: MotionGraphic, canvas: Canvas): DrawnWords[] => new Measured(graphic, canvas).words();

/** The box round all a graphic draws but what fills the canvas; null when it draws nothing else. */
export const drawnBox = (graphic: MotionGraphic, canvas: Canvas): SafeZone | null => new Measured(graphic, canvas).box();

/**
 * Where a graphic's words may be. A vertical video keeps them clear of what an
 * app draws over it; on other canvases one that hides the film also hides the
 * captions, so only one over the film leaves them their place.
 */
export function wordArea(canvas: Canvas, covers: boolean): SafeZone {
  if (!covers || canvas.width * 16 === canvas.height * 9) return safeZoneFor(canvas);
  const side = unit(canvas, 60);
  return { left: side, top: side, right: canvas.width - side, bottom: canvas.height - side };
}

/** Whether a box keeps to an area, give or take what rounding moves it. */
export const keepsTo = (box: SafeZone, area: SafeZone): boolean => box.left >= area.left - 2 && box.top >= area.top - 2 && box.right <= area.right + 2 && box.bottom <= area.bottom + 2;

/** The words that cannot be read well on what is solid under them. */
export const dimWords = (words: readonly DrawnWords[]): DrawnWords[] => words.filter((w) => w.grounds.some((g) => g.contrast < LEAST_CONTRAST));
