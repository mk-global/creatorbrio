/**
 * A thumbnail as it is kept (#614): layers of data on a canvas of 1280 by 720,
 * from the back to the front, everything in them still to be changed. One
 * function draws it (`draw.ts`), for the editor, the previews and the export.
 *
 * It is never code or markup. What a model or the page sends is read here
 * field by field, bounded, and left out where it cannot be used. Pure.
 */

export const CANVAS = { width: 1280, height: 720 } as const;

/** `#rrggbb`, or `#rrggbbaa` where it may be partly see-through. */
export type Colour = string;
export type Paint = Colour | { from: Colour; to: Colour; angle: number } | { centre: Colour; edge: Colour; at: [number, number]; reach: number };

/** Around whatever the layer shows, following its shape. */
export interface Effects {
  outline?: { colour: Colour; width: number };
  shadow?: { colour: Colour; x: number; y: number; blur: number; strength: number };
  glow?: { colour: Colour; size: number; strength: number };
}
export const BLENDS = ["normal", "multiply", "screen", "overlay", "soft-light", "color"] as const;

interface Place extends Effects {
  id: string;
  /** What it is, in a few words a person would use: "House", "Headline". */
  name: string;
  /** In percent of the canvas; a part may reach over its edge. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Degrees, clockwise. */
  turn?: number;
  opacity?: number;
  blend?: (typeof BLENDS)[number];
  hidden?: true;
  /** To be kept exactly as it is: nothing that is asked for in words changes it. */
  held?: true;
}

export interface PictureLayer extends Place {
  kind: "picture";
  /** The picture's id in the project (`Asset`); null while one is still wanted. */
  picture: string | null;
  /** What belongs here, while there is none. */
  wanted?: string;
  fit: "cover" | "contain";
  /** 1 shows as much as fits; more goes closer, to `at`. */
  zoom: number;
  at: [number, number];
  flip?: true;
  /** Corners, in pixels of the canvas; 999 for a circle. */
  round?: number;
  /** 100 leaves it as it is. */
  brightness?: number;
  contrast?: number;
  saturation?: number;
  /** -100 cold to 100 warm. */
  warmth?: number;
  blur?: number;
  tint?: { colour: Colour; strength: number };
  /** How far each side fades away, in percent of the layer. */
  fade?: { left?: number; right?: number; top?: number; bottom?: number };
}

export interface TextLayer extends Place {
  kind: "text";
  /** Lines are broken where the text says so, and where one is wider than the layer. */
  text: string;
  font: string;
  weight: number;
  /** In pixels of the canvas. */
  size: number;
  colour: Colour;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
  /** Line height, of the size. */
  line: number;
  /** Letter spacing, in thousandths of the size. */
  spacing?: number;
  caps?: true;
  italic?: true;
  /** Words of it in another colour. */
  marks?: { words: string; colour: Colour }[];
  /** A ground behind each line. */
  box?: { colour: Colour; pad: number; round: number };
}

export const SHAPES = ["rect", "ellipse", "ring", "line", "arrow", "curved_arrow", "cross", "check", "triangle", "burst"] as const;
export interface ShapeLayer extends Place {
  kind: "shape";
  shape: (typeof SHAPES)[number];
  fill: Paint | null;
  stroke: Colour | null;
  /** The stroke's width, in pixels of the canvas. */
  width: number;
  round?: number;
  flip?: true;
}

export const LIGHTS = ["side", "glow", "vignette", "rays", "dots", "grid"] as const;
/** Light, dark or a texture laid over what is behind it. */
export interface LightLayer extends Place {
  kind: "light";
  light: (typeof LIGHTS)[number];
  colour: Colour;
  /** 0 to 100. */
  strength: number;
  /** `side`: where it comes from, in degrees: 0 from below, 90 from the left, 180 from above, 270 from the right. */
  angle: number;
  /** How far it reaches, in percent. */
  reach: number;
  at: [number, number];
}

export const DRAWN = ["path", "circle", "ellipse", "rect", "line"] as const;
/** One stroke or form of a drawing, in the drawing's own units. */
export interface DrawnItem {
  form: (typeof DRAWN)[number];
  /** path: its commands. The others: x, y, w, h; a circle and an ellipse stand in that box, a line goes from x,y by w,h. */
  d?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  round?: number;
  fill?: Paint | null;
  stroke?: Colour | null;
  width?: number;
  opacity?: number;
  turn?: number;
  /** The same again: turned about a point, or moved on, each time. */
  repeat?: { times: number; turn?: number; about?: [number, number]; dx?: number; dy?: number };
}
export interface DrawingLayer extends Place {
  kind: "drawing";
  /** The size of the paper its items are drawn on; it is fitted into the layer unstretched. */
  paper: [number, number];
  items: DrawnItem[];
}

export type Layer = PictureLayer | TextLayer | ShapeLayer | LightLayer | DrawingLayer;
export type LayerKind = Layer["kind"];
export interface Design {
  ground: Paint;
  layers: Layer[];
}

export const DESIGN_LIMITS = { layers: 40, items: 80, path: 6_000, text: 200, name: 60, marks: 6 } as const;

/** Faces that hold up at the size of a phone's list, by what they are good for. Any other of Google Fonts may be named by a person. */
export const FACES: readonly (readonly [string, string])[] = [
  ["Anton", "very heavy, narrow, loud"],
  ["Bebas Neue", "tall narrow capitals"],
  ["Barlow Condensed", "narrow, strong, neutral"],
  ["Oswald", "narrow, newspaper-like"],
  ["League Gothic", "very narrow and tall"],
  ["Archivo Black", "wide and heavy"],
  ["Montserrat", "wide, geometric, clean"],
  ["Poppins", "round, geometric, friendly"],
  ["Inter", "neutral and very readable"],
  ["Space Grotesk", "technical"],
  ["Bricolage Grotesque", "characterful, modern"],
  ["DM Serif Display", "elegant, high contrast"],
  ["Playfair Display", "classical, serious"],
  ["Abril Fatface", "heavy, editorial"],
  ["Bowlby One", "chunky and playful"],
  ["Permanent Marker", "written with a marker"],
  ["Caveat", "handwriting for a small note"],
  ["Courier Prime", "typewriter, documents"],
];

/* ----------------------------- reading ----------------------------- */

export type Loose = Record<string, unknown>;
export const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);
const round = (n: number): number => Math.round(n * 100) / 100;
const number = (v: unknown, min: number, max: number, otherwise: number): number => (typeof v === "number" && Number.isFinite(v) ? round(Math.min(max, Math.max(min, v))) : otherwise);
const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;
export const colour = (v: unknown): Colour | null => {
  if (typeof v !== "string") return null;
  const said = v.trim();
  if (HEX.test(said)) return said.toLowerCase();
  return /^#[0-9a-f]{3}$/i.test(said) ? `#${[...said.slice(1)].map((c) => c + c).join("")}`.toLowerCase() : null;
};
const point = (v: unknown, otherwise: [number, number], min = 0, max = 100): [number, number] => (Array.isArray(v) && v.length === 2 ? [number(v[0], min, max, otherwise[0]), number(v[1], min, max, otherwise[1])] : otherwise);
const choice = <T extends string>(all: readonly T[], v: unknown, otherwise: T): T => all.find((k) => k === v) ?? otherwise;
/** Words without hidden or direction-changing characters; lines are kept where they may be. */
const words = (v: unknown, max: number, lines = false): string => {
  if (typeof v !== "string") return "";
  const kept = v.replace(/\r\n?/g, "\n").replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, (c) => (c === "\n" ? (lines ? "\n" : " ") : c === "\u200d" || c === "\u200c" ? c : ""));
  return kept.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
};
export const isFace = (v: unknown): v is string => typeof v === "string" && v.length <= 64 && /^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/.test(v);

export function paint(v: unknown): Paint | null {
  const plain = colour(v);
  if (plain || !isObject(v)) return plain;
  const [from, to, centre, edge] = [colour(v.from), colour(v.to), colour(v.centre), colour(v.edge)];
  if (from && to) return { from, to, angle: number(v.angle, -360, 360, 180) };
  if (centre && edge) return { centre, edge, at: point(v.at, [50, 50]), reach: number(v.reach, 5, 200, 75) };
  return null;
}

function effects(v: Loose): Effects {
  const kept: Effects = {};
  if (isObject(v.outline)) {
    const c = colour(v.outline.colour);
    const width = number(v.outline.width, 0, 40, 0);
    if (c && width > 0) kept.outline = { colour: c, width };
  }
  if (isObject(v.shadow)) {
    const strength = number(v.shadow.strength, 0, 100, 60);
    if (strength > 0) kept.shadow = { colour: colour(v.shadow.colour) ?? "#000000", x: number(v.shadow.x, -80, 80, 0), y: number(v.shadow.y, -80, 80, 8), blur: number(v.shadow.blur, 0, 80, 16), strength };
  }
  if (isObject(v.glow)) {
    const c = colour(v.glow.colour);
    const size = number(v.glow.size, 0, 120, 0);
    if (c && size > 0) kept.glow = { colour: c, size, strength: number(v.glow.strength, 0, 100, 80) };
  }
  return kept;
}

const ID = /^[a-z][a-z0-9_]{0,23}$/;

function placeOf(v: Loose, kind: string): Place {
  const whole = kind === "light";
  const place: Place = {
    id: typeof v.id === "string" && ID.test(v.id) ? v.id : "",
    name: words(v.name, DESIGN_LIMITS.name).trim() || { picture: "Picture", text: "Words", shape: "Shape", light: "Light", drawing: "Drawing" }[kind] || "Part",
    x: number(v.x, -150, 150, whole ? 0 : 10),
    y: number(v.y, -150, 150, whole ? 0 : 10),
    w: number(v.w, 0.5, 300, whole ? 100 : 40),
    h: number(v.h, 0.5, 300, whole ? 100 : 40),
    ...effects(v),
  };
  const turn = number(v.turn, -360, 360, 0);
  if (turn !== 0) place.turn = turn;
  const opacity = number(v.opacity, 0, 100, 100);
  if (opacity !== 100) place.opacity = opacity;
  const blend = choice(BLENDS, v.blend, "normal");
  if (blend !== "normal") place.blend = blend;
  if (v.hidden === true) place.hidden = true;
  if (v.held === true) place.held = true;
  return place;
}

/**
 * One layer, or null for what cannot be one. A picture that is not in the
 * project is left empty. `typed` reads what a person wrote: words taken away
 * stay a part with none, shown as nothing, and empty lines stay as typed.
 */
export function readLayer(v: unknown, pictures: ReadonlySet<string>, typed = false): Layer | null {
  if (!isObject(v)) return null;
  const place = placeOf(v, String(v.kind));
  switch (v.kind) {
    case "picture": {
      const known = typeof v.picture === "string" && pictures.has(v.picture) ? v.picture : null;
      const layer: PictureLayer = { ...place, kind: "picture", picture: known, fit: choice(["cover", "contain"], v.fit, "cover"), zoom: number(v.zoom, 1, 10, 1), at: point(v.at, [50, 50]) };
      const wanted = words(v.wanted, 200).trim();
      if (!known && wanted) layer.wanted = wanted;
      if (v.flip === true) layer.flip = true;
      for (const [key, max, plain] of [["round", 999, 0], ["brightness", 300, 100], ["contrast", 300, 100], ["saturation", 300, 100], ["blur", 80, 0]] as const) {
        const n = number(v[key], 0, max, plain);
        if (n !== plain) layer[key] = n;
      }
      const warmth = number(v.warmth, -100, 100, 0);
      if (warmth !== 0) layer.warmth = warmth;
      if (isObject(v.tint)) {
        const c = colour(v.tint.colour);
        const strength = number(v.tint.strength, 0, 100, 0);
        if (c && strength > 0) layer.tint = { colour: c, strength };
      }
      if (isObject(v.fade)) {
        const sides = (["left", "right", "top", "bottom"] as const).flatMap((s) => {
          const n = number((v.fade as Loose)[s], 0, 100, 0);
          return n > 0 ? [[s, n] as const] : [];
        });
        if (sides.length > 0) layer.fade = Object.fromEntries(sides);
      }
      return layer;
    }
    case "text": {
      const said = words(v.text, DESIGN_LIMITS.text, true);
      const text = typed ? said : said.replace(/^\n+|\n+$/g, "");
      if (!text.trim() && !(typed && typeof v.text === "string")) return null;
      const layer: TextLayer = {
        ...place,
        kind: "text",
        text,
        font: isFace(v.font) ? v.font : "Inter",
        weight: Math.round(number(v.weight, 300, 800, 800) / 100) * 100,
        size: number(v.size, 10, 600, 96),
        colour: colour(v.colour) ?? "#ffffff",
        align: choice(["left", "center", "right"], v.align, "left"),
        valign: choice(["top", "middle", "bottom"], v.valign, "middle"),
        line: number(v.line, 0.6, 2, 1),
      };
      const spacing = number(v.spacing, -120, 500, 0);
      if (spacing !== 0) layer.spacing = spacing;
      if (v.caps === true) layer.caps = true;
      if (v.italic === true) layer.italic = true;
      const marks = (Array.isArray(v.marks) ? v.marks : []).filter(isObject).flatMap((m) => {
        const [said, c] = [words(m.words, 80).trim(), colour(m.colour)];
        return said && c ? [{ words: said, colour: c }] : [];
      });
      if (marks.length > 0) layer.marks = marks.slice(0, DESIGN_LIMITS.marks);
      if (isObject(v.box)) {
        const c = colour(v.box.colour);
        if (c) layer.box = { colour: c, pad: number(v.box.pad, 0, 80, 12), round: number(v.box.round, 0, 80, 0) };
      }
      return layer;
    }
    case "shape": {
      const layer: ShapeLayer = { ...place, kind: "shape", shape: choice(SHAPES, v.shape, "rect"), fill: paint(v.fill), stroke: colour(v.stroke), width: number(v.width, 0, 120, 8) };
      if (!layer.fill && !layer.stroke) layer.fill = "#ffffff";
      const corners = number(v.round, 0, 999, 0);
      if (corners > 0) layer.round = corners;
      if (v.flip === true) layer.flip = true;
      return layer;
    }
    case "light":
      return { ...place, kind: "light", light: choice(LIGHTS, v.light, "side"), colour: colour(v.colour) ?? "#000000", strength: number(v.strength, 0, 100, 60), angle: number(v.angle, -360, 360, 0), reach: number(v.reach, 2, 200, 60), at: point(v.at, [50, 50], -50, 150) };
    case "drawing": {
      const paper = point(v.paper, [1000, 1000], 10, 4_000);
      const items = (Array.isArray(v.items) ? v.items : []).slice(0, DESIGN_LIMITS.items).flatMap((i) => readItem(i) ?? []);
      return items.length > 0 ? { ...place, kind: "drawing", paper, items } : null;
    }
    default:
      return null;
  }
}

const PATH = /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE ,.+\-\s]*$/;
function readItem(v: unknown): DrawnItem | null {
  if (!isObject(v)) return null;
  const form = DRAWN.find((f) => f === v.form);
  if (!form) return null;
  const item: DrawnItem = { form };
  if (form === "path") {
    if (typeof v.d !== "string" || v.d.length > DESIGN_LIMITS.path || !PATH.test(v.d.trim())) return null;
    item.d = v.d.trim().replace(/\s+/g, " ");
  } else for (const k of ["x", "y", "w", "h"] as const) item[k] = number(v[k], -8_000, 8_000, 0);
  if (v.fill !== undefined) item.fill = paint(v.fill);
  const stroke = colour(v.stroke);
  if (stroke) Object.assign(item, { stroke, width: number(v.width, 0, 400, 4) });
  if (!item.fill && !stroke) return null;
  for (const [key, min, max, plain] of [["round", 0, 2_000, 0], ["opacity", 0, 100, 100], ["turn", -360, 360, 0]] as const) {
    const n = number(v[key], min, max, plain);
    if (n !== plain) item[key] = n;
  }
  if (isObject(v.repeat)) {
    const times = Math.round(number(v.repeat.times, 1, 72, 1));
    if (times > 1) item.repeat = { times, turn: number(v.repeat.turn, -360, 360, 0), about: point(v.repeat.about, [0, 0], -8_000, 8_000), dx: number(v.repeat.dx, -4_000, 4_000, 0), dy: number(v.repeat.dy, -4_000, 4_000, 0) };
  }
  return item;
}

export const newLayerId = (kind: string, taken: ReadonlySet<string>): string => {
  for (let n = 1; ; n++) if (!taken.has(`${kind}_${n}`)) return `${kind}_${n}`;
};

/** A design with ids of its own for every layer; what cannot be used is counted, not kept. */
export function readDesign(value: unknown, pictures: ReadonlySet<string>, typed = false): { design: Design; unusable: number } | null {
  if (!isObject(value) || !Array.isArray(value.layers)) return null;
  const taken = new Set<string>();
  const layers: Layer[] = [];
  let unusable = Math.max(0, value.layers.length - DESIGN_LIMITS.layers);
  for (const v of value.layers.slice(0, DESIGN_LIMITS.layers)) {
    const layer = readLayer(v, pictures, typed);
    if (!layer) {
      unusable++;
      continue;
    }
    if (!layer.id || taken.has(layer.id)) layer.id = newLayerId(layer.kind, taken);
    taken.add(layer.id);
    layers.push(layer);
  }
  return { design: { ground: paint(value.ground) ?? "#111111", layers }, unusable };
}

/* ----------------------------- changing ----------------------------- */

/** What a change asked for in words does to a design; everything it does not name stays as it is. */
export interface DesignChange {
  ground?: unknown;
  change?: unknown;
  add?: unknown;
  remove?: unknown;
  /** Every layer's id from the back to the front, when their order changes. */
  order?: unknown;
}
export interface Changed {
  design: Design;
  /** The names of what was changed, added and removed. */
  touched: string[];
  /** The names of held layers it wanted to change. */
  held: string[];
}

type Takes = (v: unknown, pictures: ReadonlySet<string>) => boolean;
const finite: Takes = (v) => typeof v === "number" && Number.isFinite(v);
const tone: Takes = (v) => colour(v) !== null;
const said: Takes = (v) => typeof v === "string";
const named: Takes = (v) => typeof v === "string" && v.trim() !== "";
const yes: Takes = (v) => typeof v === "boolean";
const spot: Takes = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "number" && v.every((n) => Number.isFinite(n));
const among = (all: readonly string[]): Takes => (v) => all.some((k) => k === v);

/** What each setting of a layer can be changed to. */
export const TAKES: Record<string, Takes> = {
  name: named, x: finite, y: finite, w: finite, h: finite, turn: finite, opacity: finite, blend: among(BLENDS), hidden: yes,
  picture: (v, pictures) => typeof v === "string" && pictures.has(v), wanted: named, fit: among(["cover", "contain"]), zoom: finite, at: spot, flip: yes,
  round: finite, brightness: finite, contrast: finite, saturation: finite, warmth: finite, blur: finite,
  text: said, font: isFace, weight: finite, size: finite, colour: tone, align: among(["left", "center", "right"]), valign: among(["top", "middle", "bottom"]), line: finite, spacing: finite, caps: yes, italic: yes,
  marks: (v) => Array.isArray(v) && (v.length === 0 || v.some((m) => isObject(m) && named(m.words, new Set()) && colour(m.colour) !== null)),
  shape: among(SHAPES), stroke: tone, width: finite, light: among(LIGHTS), strength: finite, angle: finite, reach: finite,
  paper: spot, items: (v) => Array.isArray(v) && v.some((i) => readItem(i) !== null),
};
/** The settings made of settings, and what each of those can be. */
export const WITHIN: Record<string, Record<string, Takes>> = {
  outline: { colour: tone, width: finite },
  shadow: { colour: tone, x: finite, y: finite, blur: finite, strength: finite },
  glow: { colour: tone, size: finite, strength: finite },
  tint: { colour: tone, strength: finite },
  fade: { left: finite, right: finite, top: finite, bottom: finite },
  box: { colour: tone, pad: finite, round: finite },
  fill: { from: tone, to: tone, angle: finite, centre: tone, edge: tone, at: spot, reach: finite },
};
/** A straight gradient and a round one share nothing. */
const otherWay = (a: Loose, b: Loose): boolean => ("from" in a || "to" in a) && ("centre" in b || "edge" in b);
/** The new value of a setting made of settings: what it does not say, or says unusably, stays. Undefined when nothing of it can be used. */
function within(key: string, was: unknown, v: unknown, pictures: ReadonlySet<string>): unknown {
  if (!isObject(v)) return key === "fill" && tone(v, pictures) ? v : undefined;
  const good = Object.entries(v).filter(([k, s]) => s === null || (Object.hasOwn(WITHIN[key], k) && WITHIN[key][k](s, pictures)));
  if (good.length === 0 && Object.keys(v).length > 0) return undefined;
  const next: Loose = Object.fromEntries(good);
  const kept = isObject(was) && !otherWay(next, was) && !otherWay(was, next) ? { ...was, ...next } : next;
  return key === "fill" && !paint(kept) ? undefined : kept;
}
/** Settings a part may be without, and the words besides null that say it is to have none. */
const MAY_BE_WITHOUT = ["outline", "shadow", "glow", "tint", "fade", "box", "stroke", "fill"];
export const saysNone = (v: unknown): boolean => v === false || (typeof v === "string" && /^(none|transparent)$/i.test(v.trim()));
/** What of a change's settings is taken: one whose new value cannot be used is left out, so it stays as it was. */
function takable(old: Layer, set: Loose, pictures: ReadonlySet<string>): Loose {
  const taken: Loose = Object.fromEntries(
    Object.entries(set).flatMap(([key, v]): [string, unknown][] => {
      // Null takes a setting away, and of words that leaves none.
      if (v === null || (MAY_BE_WITHOUT.includes(key) && saysNone(v))) return [[key, key === "text" ? "" : null]];
      // The answer's own names: one that every object has by itself is not a setting.
      if (Object.hasOwn(WITHIN, key)) {
        const next = within(key, (old as unknown as Loose)[key], v, pictures);
        return next === undefined ? [] : [[key, next]];
      }
      if (Object.hasOwn(TAKES, key) && !TAKES[key](v, pictures)) return [];
      return [[key, key === "text" ? (v as string).replace(/^\n+|\n+$/g, "") : v]];
    })
  );
  // A shape with neither filling nor line cannot be drawn: then neither is taken from it.
  const next: Loose = { ...old, ...taken };
  if (old.kind === "shape" && !paint(next.fill) && !colour(next.stroke)) for (const key of ["fill", "stroke"]) if (taken[key] === null) delete taken[key];
  return taken;
}

/** Applies a change; `mayHeld` when the person changes the design by hand. */
export function applyChange(design: Design, asked: DesignChange, pictures: ReadonlySet<string>): Changed {
  const layers = design.layers.map((l) => structuredClone(l));
  const touched = new Set<string>();
  const held = new Set<string>();
  const at = (id: unknown) => layers.findIndex((l) => l.id === id);
  for (const c of Array.isArray(asked.change) ? asked.change.filter(isObject) : []) {
    const i = at(c.id);
    if (i === -1 || !isObject(c.set)) continue;
    const old = layers[i];
    if (old.held) {
      held.add(old.name);
      continue;
    }
    // Its kind and id stay; a setting given as null goes back to having none, and one whose new value cannot be used stays.
    const next = readLayer({ ...old, ...takable(old, c.set, pictures), id: old.id, kind: old.kind }, pictures, true);
    if (!next || JSON.stringify(next) === JSON.stringify(old)) continue;
    // Words a change takes away take their part with them; only a person leaves one empty.
    if (next.kind === "text" && !next.text.trim() && old.kind === "text" && old.text.trim()) {
      touched.add(layers.splice(i, 1)[0].name);
      continue;
    }
    delete next.held;
    layers[i] = next;
    touched.add(next.name);
  }
  for (const id of Array.isArray(asked.remove) ? asked.remove : []) {
    const i = at(id);
    if (i === -1) continue;
    if (layers[i].held) held.add(layers[i].name);
    else touched.add(layers.splice(i, 1)[0].name);
  }
  const taken = new Set(layers.map((l) => l.id));
  const named = new Map<string, string>();
  for (const a of Array.isArray(asked.add) ? asked.add.filter(isObject) : []) {
    if (layers.length >= DESIGN_LIMITS.layers) break;
    const layer = readLayer(a.layer, pictures);
    if (!layer) continue;
    const said = layer.id;
    if (!layer.id || taken.has(layer.id)) layer.id = newLayerId(layer.kind, taken);
    if (said) named.set(said, layer.id);
    delete layer.held;
    taken.add(layer.id);
    const above = at(named.get(String(a.above)) ?? a.above);
    layers.splice(a.above === "bottom" ? 0 : above === -1 ? layers.length : above + 1, 0, layer);
    touched.add(layer.name);
  }
  if (Array.isArray(asked.order)) {
    const order = [...new Set(asked.order.map((id) => named.get(String(id)) ?? id))].filter((id) => at(id) !== -1);
    if (order.length === layers.length) {
      const was = layers.map((l) => l.id).join();
      layers.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      if (layers.map((l) => l.id).join() !== was) touched.add("The order of the parts");
    }
  }
  const ground = asked.ground === undefined || asked.ground === null ? null : paint(within("fill", design.ground, asked.ground, pictures));
  if (ground && JSON.stringify(ground) !== JSON.stringify(design.ground)) touched.add("The ground");
  return { design: { ground: ground ?? design.ground, layers }, touched: [...touched], held: [...held] };
}

export const picturesIn = (design: Design): string[] => [...new Set(design.layers.flatMap((l) => (l.kind === "picture" && l.picture ? [l.picture] : [])))];
export const facesIn = (design: Design): string[] => [...new Set(design.layers.flatMap((l) => (l.kind === "text" ? [l.font] : [])))];
export const hasItalic = (design: Design): boolean => design.layers.some((l) => l.kind === "text" && l.italic);
/** All that a design says, for searching and for whoever cannot see it. */
export const wordsIn = (design: Design): string => design.layers.flatMap((l) => (l.kind === "text" && !l.hidden ? [l.text.replace(/\s+/g, " ")] : [])).join(" / ");

/** Where YouTube prints a video's length, in percent, with a little room. */
export const LENGTH_CHIP = { x: 88, y: 87, w: 12, h: 13 } as const;
