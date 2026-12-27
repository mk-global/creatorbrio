/**
 * Lays a graphic out (#528): from its design, content and style to the boxes
 * that are drawn, in pixels of the reference canvas. Everything is decided
 * here and nothing is left to the browser: stacks are measured, text is set
 * and shrunk to fit (`text.ts`), a list is drawn for as many items as it has,
 * and what has no content is left out and leaves no gap.
 */
import { BINDING, contentOf, staggerFor } from "./design";
import type { MotionFontId } from "./fonts";
import { setText, widthEm, type Face, type SetText } from "./text";
import {
  MOTION_LIMITS, REFERENCE,
  type Box, type CanvasLayout, type GroupLayer, type ImageValue, type Layer, type MotionFieldValue, type MotionGraphic, type MotionStyle, type MotionValues, type NumberLayer, type RepeatLayer, type Resp, type TextLayer, type TextStyle,
} from "./types";

export interface LaidText extends SetText {
  face: Face;
  lineHeight: number;
  align: "left" | "center" | "right";
  /** From the top of its box to the first line. */
  top: number;
  /** For a number that counts: what it shows at a share of the way, 0 to 1. */
  counted?: (share: number) => string;
}

export interface LaidNode {
  layer: Layer;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Seconds its motion is later than written, from its place in a repeat. */
  delay: number;
  radius: number;
  children: LaidNode[];
  /** Of its tracks that follow a number, the share of the way each goes. */
  shares?: Record<number, number>;
  text?: LaidText;
  image?: ImageValue | null;
}

export interface LayoutWarning {
  layer: string;
  problem: "cut" | "small" | "outside" | "crowded";
}

export interface Scene {
  layout: CanvasLayout;
  style: MotionStyle;
  /** Nodes that keep to the reference canvas. */
  stage: LaidNode[];
  /** Nodes that fill the whole canvas, in the canvas's own size, by their place among the layers. */
  order: { node: LaidNode; bleed: boolean }[];
  warnings: LayoutWarning[];
}

/** More than can be drawn: found while it is laid out or emitted, before it can hold up the server or a browser. */
export class TooHeavy extends Error {}

interface Scope {
  values: MotionValues;
  item?: Record<string, MotionFieldValue>;
  /** Every item of the list being repeated. */
  items?: Record<string, MotionFieldValue>[];
  n: number;
  of: number;
  delay: number;
}

/** Text smaller than this on the reference canvas is hard to read on a phone. */
export const READABLE = 26;

export function pick<T>(value: Resp<T>, layout: CanvasLayout): T {
  return typeof value === "object" && value !== null && "wide" in value && "tall" in value ? value[layout] : (value as T);
}

/** The layout a canvas takes: `tall` for anything upright or square. */
export const layoutFor = (canvas: { width: number; height: number }): CanvasLayout => (canvas.width > canvas.height * 1.15 ? "wide" : "tall");

export function styleOf(graphic: Pick<MotionGraphic, "design" | "style">): MotionStyle {
  const { palette, fonts } = graphic.design.style;
  return { palette: { ...palette, ...graphic.style.palette }, fonts: { ...fonts, ...graphic.style.fonts } };
}

export function layOut(graphic: Pick<MotionGraphic, "design" | "values" | "style">, layout: CanvasLayout, bleed: { width: number; height: number } = REFERENCE[layout]): Scene {
  const run = new Layout(graphic, layout);
  const scope: Scope = { values: contentOf(graphic.design, graphic.values), n: 1, of: 1, delay: 0 };
  const room = REFERENCE[layout];
  const order = graphic.design.layers.flatMap((layer) => {
    if (!run.drawn(layer, scope)) return [];
    const node = layer.bleed ? run.node({ ...layer, box: { x: 0, y: 0, w: bleed.width, h: bleed.height } }, { w: bleed.width, h: bleed.height }, scope) : run.placed(layer, { w: room.width, h: room.height }, scope);
    return [{ node, bleed: layer.bleed === true }];
  });
  const stage = order.filter((o) => !o.bleed).map((o) => o.node);
  run.lookOver(stage, 0, 0);
  return { layout, style: styleOf(graphic), stage, order, warnings: run.warnings };
}

class Layout {
  readonly warnings: LayoutWarning[] = [];
  private readonly fonts: { heading: MotionFontId; body: MotionFontId };
  private readonly graphic: Pick<MotionGraphic, "design" | "style">;
  private readonly layout: CanvasLayout;
  private characters = 0;

  constructor(graphic: Pick<MotionGraphic, "design" | "style">, layout: CanvasLayout) {
    this.graphic = graphic;
    this.layout = layout;
    this.fonts = styleOf(graphic).fonts;
  }

  private warn(layer: Layer, problem: LayoutWarning["problem"]): void {
    const name = layer.name ?? layer.type;
    if (!this.warnings.some((w) => w.layer === name && w.problem === problem)) this.warnings.push({ layer: name, problem });
  }

  // -- content ------------------------------------------------------------------

  private lookUp(name: string, scope: Scope) {
    return name.startsWith("item.") ? scope.item?.[name.slice(5)] : scope.values[name];
  }

  /** A number as a share, 0 to 1: of the largest its input allows, or of the largest in its list. */
  private share(name: string, scope: Scope): number {
    const value = this.lookUp(name, scope);
    if (typeof value !== "number") return 0;
    const field = name.startsWith("item.") ? name.slice(5) : null;
    const input = this.graphic.design.inputs.find((i) => i.id === name);
    const largest = field ? Math.max(...(scope.items ?? []).map((item) => Number(item[field]) || 0)) : input?.type === "number" ? input.max : 0;
    return largest > 0 ? Math.min(1, Math.max(0, value / largest)) : 0;
  }

  private filled(name: string, scope: Scope): boolean {
    const value = this.lookUp(name, scope);
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "";
  }

  private words(layer: TextLayer, scope: Scope): string {
    const text = layer.text.replace(BINDING, (_, name: string) => (name === "n" ? String(scope.n) : String(this.lookUp(name, scope) ?? "")));
    if (text.length > MOTION_LIMITS.words) throw new TooHeavy(`one text shows more than ${MOTION_LIMITS.words} characters: shorten it or its inputs`);
    return (layer.caps ? text.toUpperCase() : text).replace(/\s+/g, " ").trim();
  }

  drawn(layer: Layer, scope: Scope): boolean {
    if (layer.only && layer.only !== this.layout) return false;
    if (layer.if && !this.filled(layer.if, scope)) return false;
    const { n, of } = scope;
    if (layer.when && !{ first: n === 1, last: n === of, notFirst: n > 1, notLast: n < of, odd: n % 2 === 1, even: n % 2 === 0 }[layer.when]) return false;
    // Text whose content is all missing is not drawn, so a design can hold a line some uses leave out.
    if (layer.type === "text") {
      const names = [...layer.text.matchAll(BINDING)].map((m) => m[1]).filter((name) => name !== "n");
      return this.words(layer, scope) !== "" && (names.length === 0 || names.some((name) => this.filled(name, scope)));
    }
    return true;
  }

  // -- boxes --------------------------------------------------------------------

  private box(layer: Layer): Box {
    return layer.box ? pick(layer.box, this.layout) : {};
  }

  /** A layer where its own box says, in a room that places its children freely. */
  placed(layer: Layer, room: { w: number; h: number }, scope: Scope): LaidNode {
    const box = this.box(layer);
    return this.node(layer, { w: box.w ?? Math.max(1, room.w - (box.x ?? 0)), h: box.h ?? (sized(layer) ? undefined : Math.max(1, room.h - (box.y ?? 0))) }, scope);
  }

  /** A layer in a room of `w` by `h`; without `h`, it is as tall as what it holds. */
  node(layer: Layer, room: { w: number; h?: number }, scope: Scope): LaidNode {
    const box = this.box(layer);
    const node: LaidNode = { layer, x: box.x ?? 0, y: box.y ?? 0, w: room.w, h: room.h ?? 0, delay: scope.delay, radius: "radius" in layer && layer.radius !== undefined ? pick(layer.radius, this.layout) : 0, children: [] };
    layer.tracks?.forEach((track, i) => {
      if (track.prop !== "color" && track.by) (node.shares ??= {})[i] = this.share(track.by, scope);
    });
    switch (layer.type) {
      case "text":
        this.text(node, layer, this.words(layer, scope), room, pick(layer.maxLines ?? 3, this.layout));
        break;
      case "number":
        this.number(node, layer, room, scope);
        break;
      case "image": {
        const value = this.lookUp(layer.input, scope);
        node.image = typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
        node.h = room.h ?? room.w;
        break;
      }
      case "group":
        this.stack(node, layer, layer.children.filter((c) => this.drawn(c, scope)).map((c) => ({ layer: c, scope })), room);
        break;
      case "repeat":
        this.repeat(node, layer, room, scope);
        break;
      case "path":
        node.h = room.h ?? (room.w * layer.view[1]) / layer.view[0];
        break;
      default:
        node.h = room.h ?? room.w;
    }
    return node;
  }

  private repeat(node: LaidNode, layer: RepeatLayer, room: { w: number; h?: number }, scope: Scope): void {
    const items = scope.values[layer.input];
    const list = Array.isArray(items) ? items : [];
    const input = this.graphic.design.inputs.find((i) => i.id === layer.input);
    const stagger = staggerFor(layer.stagger ?? 0, input?.type === "list" ? input.default.length : 0, list.length);
    const cells = list.map((item, i) => {
      const inside: Scope = { ...scope, item, items: list, n: i + 1, of: list.length, delay: scope.delay + stagger * i };
      const cell: GroupLayer = { type: "group", children: layer.children, ...(layer.name ? { name: layer.name } : {}) };
      return { layer: cell as Layer, scope: inside };
    });
    this.stack(node, { layout: "row", ...stackOf(layer) }, cells, room);
    // Items in a column each have a share of its height: words past it would lie over the next one's.
    const over = (cell: LaidNode, i: number) => cell.y + lowestLine(cell) > (node.children[i + 1]?.y ?? node.h) + 2;
    if (pick(layer.layout ?? "row", this.layout) === "column" && node.children.some(over)) this.warn(layer, "crowded");
  }

  /** Lays children out one after another, or freely, and gives the node its height when it has none. */
  private stack(node: LaidNode, by: Pick<GroupLayer, "layout" | "gap" | "padding" | "justify" | "align">, entries: { layer: Layer; scope: Scope }[], room: { w: number; h?: number }): void {
    const layout = pick(by.layout ?? "free", this.layout);
    const pad = pick(by.padding ?? 0, this.layout);
    const inner = { w: Math.max(1, room.w - 2 * pad), h: room.h === undefined ? undefined : Math.max(1, room.h - 2 * pad) };
    if (layout === "free") {
      node.children = entries.map(({ layer, scope }) => {
        const drawn = this.kids(layer, scope);
        const child = this.placed(drawn, { w: inner.w, h: inner.h ?? inner.w }, scope);
        return { ...child, x: child.x + pad, y: child.y + pad };
      });
      node.h = room.h ?? Math.max(0, ...node.children.map((c) => c.y + c.h)) + pad;
      return;
    }
    const gap = pick(by.gap ?? 0, this.layout);
    const justify = pick(by.justify ?? "start", this.layout);
    const align = pick(by.align ?? "start", this.layout);
    const gaps = gap * Math.max(0, entries.length - 1);
    const row = layout === "row";
    const boxes = entries.map((e) => this.box(e.layer));
    let laid: LaidNode[];
    if (row) {
      // Text is as wide as it is written, up to its share; what is left is shared by the rest.
      const own = entries.map((e, i) => boxes[i].w ?? this.natural(e.layer, e.scope));
      const fixed = own.reduce<number>((sum, w) => sum + (w ?? 0), 0);
      const flexible = own.filter((w) => w === undefined).length;
      const share = flexible > 0 ? Math.max(1, (inner.w - gaps - fixed) / flexible) : 0;
      const squeeze = Math.min(1, Math.max(0.05, (inner.w - gaps - share * flexible) / Math.max(1, fixed)));
      laid = entries.map((e, i) => this.node(this.kids(e.layer, e.scope), { w: own[i] === undefined ? share : own[i] * squeeze, h: boxes[i].h ?? (sized(e.layer) ? undefined : inner.h) }, e.scope));
    } else {
      const rest = entries.filter((e, i) => boxes[i].h === undefined && !sized(e.layer)).length;
      const held = new Map<number, LaidNode>();
      entries.forEach((e, i) => {
        if (boxes[i].h !== undefined || sized(e.layer)) held.set(i, this.node(this.kids(e.layer, e.scope), { w: Math.min(boxes[i].w ?? inner.w, inner.w), h: boxes[i].h }, e.scope));
      });
      const used = [...held.values()].reduce((sum, n) => sum + n.h, 0);
      const share = rest > 0 && inner.h !== undefined ? Math.max(1, (inner.h - gaps - used) / rest) : undefined;
      laid = entries.map((e, i) => held.get(i) ?? this.node(this.kids(e.layer, e.scope), { w: Math.min(boxes[i].w ?? inner.w, inner.w), h: share }, e.scope));
    }
    const along = (n: LaidNode) => (row ? n.w : n.h);
    const across = (n: LaidNode) => (row ? n.h : n.w);
    const total = laid.reduce((sum, n) => sum + along(n), 0) + gaps;
    const length = row ? inner.w : (inner.h ?? total);
    const breadth = row ? (inner.h ?? Math.max(0, ...laid.map(across))) : inner.w;
    if (total > length + 1 && entries.length > 0) this.warn(node.layer, "crowded");
    const free = Math.max(0, length - total);
    let at = justify === "center" ? free / 2 : justify === "end" ? free : 0;
    const between = justify === "between" && laid.length > 1 ? free / (laid.length - 1) : 0;
    node.children = laid.map((n, i) => {
      const side = align === "center" ? (breadth - across(n)) / 2 : align === "end" ? breadth - across(n) : 0;
      const nudge = boxes[i];
      const placed = { ...n, x: pad + (row ? at : side) + (nudge.x ?? 0), y: pad + (row ? side : at) + (nudge.y ?? 0) };
      at += along(n) + gap + between;
      return placed;
    });
    node.h = room.h ?? (row ? breadth : total) + 2 * pad;
  }

  /** A repeat's cell keeps only the children its item draws. */
  private kids(layer: Layer, scope: Scope): Layer {
    return layer.type === "group" ? { ...layer, children: layer.children.filter((c) => this.drawn(c, scope)) } : layer;
  }

  // -- text ---------------------------------------------------------------------

  private face(style: TextStyle): Face {
    return { font: this.fonts[style.font], weight: style.weight, tracking: style.tracking ?? 0 };
  }

  /** How wide a layer wants to be in a row, when it is text. */
  private natural(layer: Layer, scope: Scope): number | undefined {
    if (layer.type !== "text" && layer.type !== "number") return undefined;
    const text = layer.type === "text" ? this.words(layer, scope) : this.formatted(layer, scope)(1);
    return widthEm(text, this.face(layer)) * pick(layer.size, this.layout) + 1;
  }

  private text(node: LaidNode, layer: TextLayer | NumberLayer, words: string, room: { w: number; h?: number }, maxLines: number): void {
    if ((this.characters += words.length) > MOTION_LIMITS.allWords) throw new TooHeavy("it holds more words than can be drawn: use fewer or shorter texts");
    const face = this.face(layer);
    const lineHeight = layer.lineHeight ?? (layer.font === "heading" ? 1.1 : 1.35);
    const size = pick(layer.size, this.layout);
    const set = setText(words, face, { width: room.w, height: room.h, maxLines, lineHeight, size, minSize: layer.minSize });
    const height = set.lines.length * set.size * lineHeight;
    node.h = room.h ?? height;
    const free = node.h - height;
    const top = layer.valign === "bottom" ? free : layer.valign === "middle" ? free / 2 : 0;
    node.text = { ...set, face, lineHeight, align: pick(layer.align ?? "left", this.layout), top };
    if (set.cut) this.warn(layer, "cut");
    else if (set.size < READABLE && size >= READABLE) this.warn(layer, "small");
  }

  private formatted(layer: NumberLayer, scope: Scope): (share: number) => string {
    const given = this.lookUp(layer.input, scope);
    const to = typeof given === "number" ? given : 0;
    const from = layer.count?.from ?? to;
    const decimals = layer.decimals ?? 0;
    const show = new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    return (share) => `${layer.prefix ?? ""}${show.format(share >= 1 ? to : from + (to - from) * share)}${layer.suffix ?? ""}`;
  }

  private number(node: LaidNode, layer: NumberLayer, room: { w: number; h?: number }, scope: Scope): void {
    const shown = this.formatted(layer, scope);
    // Set for its widest moment, so it never changes size as it counts.
    const widest = [0, 0.25, 0.5, 0.75, 1].map(shown).reduce((a, b) => (widthEm(b, this.face(layer)) > widthEm(a, this.face(layer)) ? b : a));
    this.text(node, layer, widest, room, 1);
    node.text = { ...node.text!, lines: [shown(1)], ...(layer.count ? { counted: shown } : {}) };
  }

  /** Warns of text that would leave the canvas. */
  lookOver(nodes: readonly LaidNode[], x: number, y: number): void {
    const { width, height } = REFERENCE[this.layout];
    for (const node of nodes) {
      const [left, top] = [x + node.x, y + node.y];
      if (node.text) {
        const slack = node.w - node.text.width;
        const from = left + (node.text.align === "center" ? slack / 2 : node.text.align === "right" ? slack : 0);
        const bottom = top + node.text.top + node.text.lines.length * node.text.size * node.text.lineHeight;
        if (from < -2 || top + node.text.top < -2 || from + node.text.width > width + 2 || bottom > height + 2) this.warn(node.layer, "outside");
      }
      this.lookOver(node.children, left, top);
    }
  }
}

/** Where the lowest words in a node end, from its own top. */
const lowestLine = (node: LaidNode): number => Math.max(node.text ? node.text.top + node.text.lines.length * node.text.size * node.text.lineHeight : 0, ...node.children.map((c) => c.y + lowestLine(c)));

/** Whether a layer is as tall as what it holds when nothing says otherwise. */
function sized(layer: Layer): boolean {
  return layer.type === "text" || layer.type === "number" || layer.type === "path" || ((layer.type === "group" || layer.type === "repeat") && layer.layout !== undefined && !(typeof layer.layout === "string" && layer.layout === "free"));
}

const stackOf = ({ layout, gap, padding, justify, align }: RepeatLayer) => ({ ...(layout ? { layout } : {}), ...(gap !== undefined ? { gap } : {}), ...(padding !== undefined ? { padding } : {}), ...(justify ? { justify } : {}), ...(align ? { align } : {}) });
