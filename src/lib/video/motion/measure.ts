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
import { contrast, luminance, mix } from "./brand";
import { layOut, layoutFor, type LaidNode, type Scene } from "./layout";
import { TimeMap } from "./timing";
import { REFERENCE, type Color, type Fill, type Key, type Layer, type MotionDesign, type MotionGraphic, type Palette, type PaletteRole, type Track, type TrackProp } from "./types";

/** The least contrast words may have on the ground under them: WCAG's for large type. */
export const LEAST_CONTRAST = 3;
/** The least for captions, whose words are smaller: WCAG's for text. */
const CAPTION_CONTRAST = 4.5;
/** How much of its opacity a soft shadow lays right round letters, as measured on what is drawn. */
const SHADOW = 1 / 3;
/** The largest particles that are specks in the air, in pixels of the reference canvas: larger ones hide what they pass. */
const SPECK = 24;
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
  /** They can be read on what is under and round them whatever film is behind it, dark or bright: everywhere it is solid, or dims the film enough. */
  overAnyFilm: boolean;
  /** They cannot, and have no shadow either. Always so for words that are blended with what is under them. */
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
  /** It is, or is in, what fills the canvas. */
  bleed: boolean;
  /** How much of its paint shows where a wipe that is under way has passed. */
  passed: number;
  /** It is turned, tilted or blurred. */
  turned: boolean;
}

/** What is seen under a point; `unsure` when something is painted there whose colour is not worked out. */
type Ground = Paint & { unsure: boolean };

const isSpecks = (layer: Layer): boolean => layer.type === "particles" && layer.size[1] <= SPECK;

/** One paint over another. */
function over(under: Paint, paint: Paint): Paint {
  const together = paint.opacity + under.opacity * (1 - paint.opacity);
  const share = together > 0 ? paint.opacity / together : 0;
  return { color: mix(under.color, paint.color, share), opacity: together, role: share >= 0.5 ? paint.role : under.role };
}

/** Whether a colour is told from a ground that lets film through, over black film, over white and over any between. */
function readOverFilm(ink: Paint, ground: Paint): boolean {
  const [dark, bright] = ["#000000", "#ffffff"].map((film) => mix(film, ground.color, ground.opacity));
  const [onDark, onBright] = [dark, bright].map((under) => mix(under, ink.color, ink.opacity));
  const clear = contrast(onDark, dark) >= LEAST_CONTRAST && contrast(onBright, bright) >= LEAST_CONTRAST;
  // Between the two, some film would be as light as the words are.
  return clear && (luminance(onBright) > luminance(bright) || luminance(onDark) < luminance(dark));
}

/** Whether one text stands where the other does, but for the little that gives letters an edge. */
const inPlaceOf = (a: SafeZone, b: SafeZone): boolean => {
  const near = 0.1 * (a.bottom - a.top);
  return (["left", "top", "right", "bottom"] as const).every((side) => Math.abs(a[side] - b[side]) <= near);
};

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

/** The most a fill paints anywhere. */
const strongest = (fill: Fill, palette: Palette): number =>
  Math.max(...(typeof fill === "string" ? [fill] : "stops" in fill ? fill.stops.map((s) => s.color) : [fill.color]).map((c) => paintOf(c, palette).opacity));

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
    const times = (keys as Key<number | Color>[]).map(([t, v, ease]) => ({ t: loop ? t : this.time.later(t, node.delay), v, held: ease === "hold" }));
    const next = times.findIndex(({ t }) => t > now);
    const [a, b] = next === 0 ? [times[0], times[0]] : next === -1 ? [times[times.length - 1], times[times.length - 1]] : [times[next - 1], times[next]];
    // Held, it stays as it was until the next is reached.
    if (typeof a.v !== "number" || typeof b.v !== "number" || (b.held && now < b.t)) return (typeof a.v === "number" ? a.v * share : a.v) as T;
    return ((a.v + (b.v - a.v) * (b.t > a.t ? (now - a.t) / (b.t - a.t) : 0)) * share) as T;
  }

  /** Everything drawn at a moment, bottom to top. */
  painted(at: number): Painted[] {
    const found: Painted[] = [];
    const walk = (node: LaidNode, room: Frame, opacity: number, most: number, clipped: boolean, blended: boolean, bleed: boolean, passed: number, round: boolean) => {
      const { layer } = node;
      const of = (prop: TrackProp, otherwise: number) => this.value<number>(node, prop, at) ?? otherwise;
      const [sx, sy] = [of("scale", 1) * of("scaleX", 1), of("scale", 1) * of("scaleY", 1)];
      const [ox, oy] = layer.origin ?? [50, 50];
      const left = room.x + room.sx * (node.x + of("x", 0) + (ox / 100) * node.w * (1 - sx));
      const top = room.y + room.sy * (node.y + of("y", 0) + (oy / 100) * node.h * (1 - sy));
      const frame: Frame = { x: left, y: top, sx: room.sx * sx, sy: room.sy * sy };
      const box = { left, top, right: left + node.w * frame.sx, bottom: top + node.h * frame.sy };
      const own = layer.opacity ?? 1;
      const reveal = of("reveal", 1);
      const full = own * of("opacity", 1);
      const shown = opacity * full * (reveal < 0.5 ? 0 : 1);
      const past = passed * full * (reveal > 0 ? 1 : 0);
      const turned = round || (layer.rotate ?? 0) !== 0 || (["rotate", "tiltX", "tiltY", "blur"] as const).some((prop) => of(prop, 0) !== 0);
      const fades = layer.tracks?.find((t) => t.prop === "opacity")?.keys.map((key) => Number(key[1])) ?? [1];
      const atMost = most * own * Math.max(...fades);
      const mixed = blended || layer.blend !== undefined;
      const fill = "fill" in layer ? this.value<Color>(node, "color", at) ?? layer.fill : undefined;
      found.push({ node, box, ...(fill === undefined ? {} : { fill }), opacity: shown, most: atMost, clipped, blended: mixed, bleed, passed: past, turned });
      for (const child of node.children) walk(child, frame, shown, atMost, clipped || (layer.type === "group" && layer.clip === true), mixed, bleed, past, turned);
    };
    for (const { node, bleed } of this.scene.order) {
      const { x, y, k } = bleed ? this.bleed : this.place;
      walk(node, { x, y, sx: k, sy: k }, 1, 1, false, false, bleed, 1, false);
    }
    return found;
  }

  /** The moment words are looked at: the design's best, when they have arrived by then and not left. */
  private moment(node: LaidNode): number {
    const { layer, delay } = node;
    const { poster } = this.design;
    if (layer.type === "number") return layer.count ? Math.max(poster, this.time.later(layer.count.at + layer.count.duration, delay)) : poster;
    return layer.type === "text" ? Math.min(Math.max(poster, this.arrived(node)), this.gone(node)) : poster;
  }

  /** When words are all there, and when they begin to leave. */
  private arrived({ layer, delay }: LaidNode): number {
    return layer.type === "text" && layer.reveal ? this.time.later(layer.reveal.at + layer.reveal.over + layer.reveal.duration, delay) : 0;
  }
  private gone({ layer, delay }: LaidNode): number {
    return layer.type === "text" && layer.exit ? this.time.later(layer.exit.at, delay) : this.design.duration;
  }

  /** The moments at which what fills the canvas is at its most or its least: at each of its keys, and just before one that is held until then. */
  private turns(): number[] {
    const found = new Set<number>();
    const walk = (node: LaidNode) => {
      for (const { keys, loop } of node.layer.tracks ?? []) {
        for (const [t, , ease] of keys as Key<number | Color>[]) {
          const at = loop ? this.time.later(loop.from, node.delay) + t : this.time.later(t, node.delay);
          found.add(at);
          if (ease === "hold") found.add(Math.max(0, at - 0.001));
        }
      }
      node.children.forEach(walk);
    };
    for (const { node, bleed } of this.scene.order) if (bleed) walk(node);
    return [...found].filter((at) => at <= this.design.duration);
  }

  /** What is under a text at a moment, all over it. */
  private groundsOf(paints: readonly Painted[], i: number, box: SafeZone): Ground[] {
    const under = paints.slice(0, i).filter((p) => p.opacity > 0.01);
    return [0, 0.25, 0.5, 0.75, 1].flatMap((across) => [0, 0.5, 1].map((down) => this.ground(under, box.left + (box.right - box.left) * across, box.top + (box.bottom - box.top) * down)));
  }

  /** Whether words are read on a ground that lets film through, with the shadow round them. */
  private readOn(layer: Layer, inks: readonly Paint[], most: number, ground: Paint): boolean {
    const shade = "shadow" in layer && layer.shadow && paintOf(layer.shadow.color, this.palette);
    const round = shade ? over(ground, { ...shade, opacity: shade.opacity * SHADOW }) : ground;
    return inks.every((ink) => readOverFilm({ ...ink, opacity: ink.opacity * most }, round));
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
    const turns = this.turns();
    const drawn = during(this.design.poster).flatMap(({ node }, i): Array<DrawnWords & { shown: number }> => {
      const { layer, text } = node;
      if (!text || (layer.type !== "text" && layer.type !== "number") || text.lines.length === 0) return [];
      const at = this.moment(node);
      const paints = during(at);
      const { most, blended, opacity: shown } = paints[i];
      const box = this.lines(paints[i]);
      const recoloured = this.value<Color>(node, "color", at);
      const inks = (recoloured ? [recoloured] : typeof layer.color === "string" ? [layer.color] : "stops" in layer.color ? layer.color.stops.map((s) => s.color) : [layer.color.color]).map((c) => paintOf(c, this.palette));
      const grounds = new Map<string, WordsGround>();
      let [open, unsure] = [false, false];
      for (const ground of this.groundsOf(paints, i, box)) {
        unsure ||= ground.unsure;
        if (ground.opacity < SOLID) {
          open ||= !this.readOn(layer, inks, most, ground);
          continue;
        }
        for (const ink of inks) {
          const seen = contrast(mix(ground.color, ink.color, ink.opacity * most), ground.color);
          const key = ground.role ?? ground.color;
          if (!(seen >= (grounds.get(key)?.contrast ?? Infinity))) grounds.set(key, { role: ground.role, color: ground.color, contrast: seen });
        }
      }
      // What dims the film may come and go while the words stay.
      const stays = turns.every((turn) => {
        if (turn < this.arrived(node) || turn > this.gone(node)) return true;
        const then = during(turn);
        return then[i].opacity < most / 2 || this.groundsOf(then, i, this.lines(then[i])).every((ground) => !ground.unsure && (ground.opacity >= SOLID || this.readOn(layer, inks, most, ground)));
      });
      return [{ layer: layer.name ?? layer.type, lines: text.lines, box, role: inks[0].role, color: inks[0].color, grounds: [...grounds.values()].sort((a, b) => a.contrast - b.contrast), overAnyFilm: !blended && !open && !unsure && stays, bare: blended || (open && !layer.shadow), shown }];
    });
    // The same words over themselves, a dark copy under a bright one or an edge of light round them, are read by the one on top.
    return drawn.filter((w, i) => !drawn.slice(i + 1).some((top) => top.shown >= SOLID && top.lines.join(" ") === w.lines.join(" ") && inPlaceOf(w.box, top.box))).map(({ shown: _shown, ...w }) => (void _shown, w));
  }

  /** Whether captions in a box can be read, all the while, through what this lays over the whole film: white words in their dark outline. False when what it lays there is not worked out. */
  captionsThrough(captions: SafeZone): boolean {
    return [this.design.poster, ...this.turns()].every((at) => {
      // Where a wipe has not passed yet, the captions are as they were.
      const laid = this.painted(at).filter((p) => p.bleed && p.passed > 0.01 && !p.node.text).map((p) => ({ ...p, opacity: p.passed }));
      const known = ({ node: { layer }, blended, turned }: Painted) => !blended && !turned && (layer.type === "rect" || layer.type === "ellipse" || layer.type === "group") && layer.stroke === undefined;
      return laid.every(known) && [0, 0.25, 0.5, 0.75, 1].every((across) =>
        [0, 0.5, 1].every((down) => {
          const veil = this.ground(laid, captions.left + (captions.right - captions.left) * across, captions.top + (captions.bottom - captions.top) * down);
          return !veil.unsure && contrast(mix("#ffffff", veil.color, veil.opacity), mix("#000000", veil.color, veil.opacity)) >= CAPTION_CONTRAST;
        })
      );
    });
  }

  /** What is seen under a point of the canvas: what is painted there, one over another. */
  private ground(under: readonly Painted[], x: number, y: number): Ground {
    let seen: Paint = { color: "#808080", opacity: 0, role: null };
    let unsure = false;
    for (const { node, box, fill, opacity, blended } of under) {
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
      if (layer.type === "particles") {
        unsure ||= !isSpecks(layer) && opacity * (layer.opacityMax ?? 1) > 0.1;
        continue;
      }
      if (fill === undefined || node.text) continue;
      const paint = blended || layer.type === "path" ? null : fillAt(fill, this.palette, at, { w, h });
      if (!paint) {
        unsure ||= opacity * strongest(fill, this.palette) > 0.1;
        continue;
      }
      const share = paint.opacity * opacity;
      if (share <= 0) continue;
      if (share >= SOLID) unsure = false;
      seen = over(seen, { ...paint, opacity: share });
    }
    return { ...seen, unsure };
  }

  /** Round everything drawn that keeps to the reference canvas, at its best moment, but for specks in the air, which hide nothing they pass. */
  box(): SafeZone | null {
    const drawn = ({ node: { layer, children }, fill, opacity, clipped }: Painted) => opacity > 0 && !clipped && layer.bleed !== true && !isSpecks(layer) && (children.length === 0 || fill !== undefined || (layer.type === "group" && layer.clip === true));
    const boxes = this.painted(this.design.poster).filter(drawn).map((p) => this.lines(p));
    if (boxes.length === 0) return null;
    return { left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)), right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)) };
  }
}

/** Every text and number a graphic shows on a canvas, bottom to top. */
export const drawnWords = (graphic: MotionGraphic, canvas: Canvas): DrawnWords[] => new Measured(graphic, canvas).words();

/** Whether captions in a box can be read through what a graphic lays over the whole film, as one that dims it does. */
export const captionsThrough = (graphic: MotionGraphic, canvas: Canvas, captions: SafeZone): boolean => new Measured(graphic, canvas).captionsThrough(captions);

/** Whether a graphic lays something over the whole canvas, so that it cannot be moved or made smaller without leaving an edge of it bare. */
export function fillsCanvas({ design }: MotionGraphic, canvas: Canvas): boolean {
  const layout = layoutFor(canvas);
  return design.layers.some((l) => l.bleed && (l.only ?? layout) === layout);
}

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
