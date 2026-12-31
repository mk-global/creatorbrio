/**
 * Reads untrusted JSON as a motion graphic (#528): every field by name, every
 * number inside its range, every colour, path and input name against a strict
 * pattern, so nothing a model or a request wrote can reach the overlay
 * document except through values checked here.
 *
 * `readMotionDesign` is strict for what is stored and rendered. With
 * `lenient`, for a design a model has just written, a number past its range is
 * brought to it, a field the format does not have is left out and a long list
 * is cut; what cannot be understood is still an issue, for the model to put right.
 */
import { pointer, Reader, type Obj } from "@/lib/video/capabilities/params";
import type { CapabilityIssue, ParseResult } from "@/lib/video/capabilities/types";
import type { JsonValue } from "@/types/production";
import { MOTION_FONT_IDS } from "./fonts";
import {
  BLENDS, EASES, MOTION_FORMAT, MOTION_LIMITS, NUMBER_PROPS, PALETTE_ROLES, REVEAL_FROM, SHARED_PROPS, TEXT_EFFECTS, TEXT_UNITS, WHEN,
  type Box, type Color, type Ease, type FieldInput, type Fill, type ImageValue, type Layer, type MotionDesign, type MotionFieldValue, type MotionGraphic, type MotionInput,
  type MotionStyle, type MotionValues, type Palette, type Placement, type Resp, type Shadow, type Stroke, type StyleOverride, type TextMotion, type Track,
} from "./types";

const COLOR = new RegExp(`^(?:\\$(?:${PALETTE_ROLES.join("|")})|#[0-9a-f]{6})(?:/(?:100|[0-9]{1,2}))?$`);
/** SVG path data: commands, numbers and separators only. */
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9eE\s,.+-]+$/;
const INPUT_ID = /^[a-z][a-zA-Z0-9]{0,31}$/;
const MEDIA_ID = /^[0-9a-f]{64}$/;
/** How a picture stands in what the designer is shown. */
const LABEL = /^picture-(\d{1,4})$/;
const BINDING = /\{\{\s*([a-zA-Z0-9.]+)\s*\}\}/g;
const FAR = 8_000;

const has = (o: Obj, key: string) => Object.prototype.hasOwnProperty.call(o, key) && o[key] !== null;

class DesignReader extends Reader {
  readonly lenient: boolean;
  /** What the labels a designer was shown stand for (`shownDesign`). */
  readonly pictures: readonly ImageValue[];

  constructor(lenient: boolean, pictures: readonly ImageValue[] = []) {
    super();
    this.lenient = lenient;
    this.pictures = pictures;
  }

  override object(value: JsonValue | undefined, path: string, required: readonly string[], optional: readonly string[] = []): Obj | null {
    if (!this.lenient || typeof value !== "object" || value === null || Array.isArray(value)) return super.object(value, path, required, optional);
    const known = Object.fromEntries(Object.entries(value).filter(([k]) => required.includes(k) || optional.includes(k)));
    return super.object(known, path, required, optional);
  }

  override array(value: JsonValue | undefined, path: string, max: number): JsonValue[] | null {
    return super.array(this.lenient && Array.isArray(value) ? value.slice(0, max) : value, path, max);
  }

  num(value: JsonValue | undefined, path: string, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) this.add(path, "expected a number");
    else if (value < min || value > max) {
      if (this.lenient) return Math.min(max, Math.max(min, value));
      this.add(path, `expected a number from ${min} to ${max}`);
    } else return Math.round(value * 10_000) / 10_000;
    return min;
  }

  whole(value: JsonValue | undefined, path: string, min: number, max: number): number {
    const n = this.num(value, path, min, max);
    if (Number.isInteger(n)) return n;
    if (!this.lenient) this.add(path, "expected a whole number");
    return Math.round(n);
  }

  words(value: JsonValue | undefined, path: string, min: number, max: number): string {
    const cut = this.lenient && typeof value === "string" ? Array.from(value.replace(/\s*[\t\n\v\f\r\u2028\u2029]\s*/g, " ")).slice(0, max).join("") : value;
    return this.text(cut, path, min, max) ?? "";
  }

  choice<T extends string>(value: JsonValue | undefined, path: string, allowed: readonly T[]): T {
    return this.oneOf(value, path, allowed) ?? allowed[0];
  }

  paint(value: JsonValue | undefined, path: string): Color {
    const text = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!COLOR.test(text)) this.add(path, `expected a colour: ${PALETTE_ROLES.map((r) => `$${r}`).join(", ")} or #rrggbb, with /NN for its opacity`);
    return text;
  }

  /** One value for both layouts, or one for each. */
  resp<T>(value: JsonValue | undefined, path: string, read: (v: JsonValue | undefined, p: string) => T): Resp<T> {
    if (typeof value === "object" && value !== null && !Array.isArray(value) && ("wide" in value || "tall" in value)) {
      const o = this.object(value, path, [], ["wide", "tall"]) ?? {};
      const wide = o.wide ?? o.tall;
      return { wide: read(wide, pointer(path, "wide")), tall: read(o.tall ?? wide, pointer(path, "tall")) };
    }
    return read(value, path);
  }
}

/** The inputs a layer may name where it stands. */
interface Scope {
  inputs: ReadonlyMap<string, MotionInput>;
  /** The fields of the list being repeated. */
  item?: ReadonlyMap<string, FieldInput>;
  depth: number;
}

class DesignParser {
  private readonly r: DesignReader;
  private layers = 0;

  constructor(r: DesignReader) {
    this.r = r;
  }

  design(value: JsonValue | undefined, path: string): MotionDesign | null {
    const { r } = this;
    const o = r.object(value, path, ["duration", "style", "inputs", "layers"], ["format", "intro", "outro", "poster"]);
    if (!o) return null;
    if (has(o, "format") && o.format !== MOTION_FORMAT) r.add(pointer(path, "format"), `expected format ${MOTION_FORMAT}`);
    const duration = r.num(o.duration, pointer(path, "duration"), MOTION_LIMITS.duration.min, MOTION_LIMITS.duration.max);
    let intro = has(o, "intro") ? r.num(o.intro, pointer(path, "intro"), 0, duration) : 0;
    let outro = has(o, "outro") ? r.num(o.outro, pointer(path, "outro"), 0, duration) : 0;
    // A hair over is only how decimals add up, as 0.2 and 0.4 in 0.6.
    if (intro + outro > duration + 1e-6) {
      if (!r.lenient) r.add(path, "intro and outro together are longer than the duration");
      const fit = duration / (intro + outro);
      [intro, outro] = [intro * fit, outro * fit];
    }
    const poster = has(o, "poster") ? r.num(o.poster, pointer(path, "poster"), 0, duration) : duration / 2;
    const style = this.style(o.style, pointer(path, "style"));
    const inputs = this.inputs(o.inputs, pointer(path, "inputs"));
    const scope: Scope = { inputs: new Map(inputs.map((i) => [i.id, i])), depth: 0 };
    const layers = this.children(o.layers, pointer(path, "layers"), scope);
    if (layers.length === 0) r.add(pointer(path, "layers"), "a graphic needs at least one layer");
    return { format: MOTION_FORMAT, duration, intro, outro, poster, style, inputs, layers };
  }

  private style(value: JsonValue | undefined, path: string): MotionStyle {
    const o = this.r.object(value, path, ["palette", "fonts"]) ?? {};
    const p = this.r.object(o.palette, pointer(path, "palette"), PALETTE_ROLES) ?? {};
    const palette = Object.fromEntries(PALETTE_ROLES.map((role) => [role, this.r.color(p[role], pointer(pointer(path, "palette"), role)) ?? "#000000"])) as Palette;
    const f = this.r.object(o.fonts, pointer(path, "fonts"), ["heading", "body"]) ?? {};
    return { palette, fonts: { heading: this.r.choice(f.heading, pointer(path, "fonts/heading"), MOTION_FONT_IDS), body: this.r.choice(f.body, pointer(path, "fonts/body"), MOTION_FONT_IDS) } };
  }

  // -- inputs -------------------------------------------------------------------

  private inputs(value: JsonValue | undefined, path: string): MotionInput[] {
    const { r } = this;
    const list = r.array(value, path, MOTION_LIMITS.inputs) ?? [];
    const inputs = list.flatMap((v, i): MotionInput[] => {
      const at = pointer(path, i);
      if (typeof v === "object" && v !== null && !Array.isArray(v) && v.type === "list") {
        const o = r.object(v, at, ["id", "type", "label", "item"], ["hint", "optional", "default", "min", "max"]) ?? {};
        const item = (r.array(o.item, pointer(at, "item"), MOTION_LIMITS.fields) ?? []).flatMap((f, j) => this.field(f, pointer(pointer(at, "item"), j)) ?? []);
        if (item.length === 0) r.add(pointer(at, "item"), "a list needs at least one field in its items");
        this.unique(item, pointer(at, "item"));
        const max = has(o, "max") ? r.whole(o.max, pointer(at, "max"), 1, MOTION_LIMITS.items) : MOTION_LIMITS.items;
        const min = has(o, "min") ? r.whole(o.min, pointer(at, "min"), 0, max) : 1;
        const input: MotionInput = { ...this.head(o, at), type: "list", item, min, max, default: [] };
        input.default = this.items(o.default ?? [], pointer(at, "default"), input);
        // A list that was asked to be shorter than it was made for: what it holds is what counts.
        if (r.lenient && input.default.length < min) input.min = input.default.length;
        return [input];
      }
      const field = this.field(v, at);
      return field ? [field] : [];
    });
    this.unique(inputs, path);
    return inputs;
  }

  private unique(inputs: readonly { id: string }[], path: string): void {
    const seen = new Set<string>();
    inputs.forEach((input, i) => {
      if (seen.has(input.id)) this.r.add(pointer(path, i), "this id is used twice");
      seen.add(input.id);
    });
  }

  private head(o: Obj, path: string) {
    const { r } = this;
    if (typeof o.id !== "string" || !INPUT_ID.test(o.id) || o.id === "item" || o.id === "n") r.add(pointer(path, "id"), "expected a short name of letters and digits that starts with a small letter");
    return {
      id: typeof o.id === "string" ? o.id : "",
      label: r.words(o.label, pointer(path, "label"), 1, 60),
      ...(has(o, "hint") && o.hint !== "" ? { hint: r.words(o.hint, pointer(path, "hint"), 0, 160) } : {}),
      ...(o.optional === true ? { optional: true } : {}),
    };
  }

  private field(v: JsonValue, path: string): FieldInput | null {
    const { r } = this;
    const o = r.object(v, path, ["id", "type", "label"], ["hint", "optional", "default", "min", "max"]);
    if (!o) return null;
    const type = r.choice(o.type, pointer(path, "type"), ["text", "number", "image"] as const);
    const head = this.head(o, path);
    if (type === "image") return { ...head, type };
    if (type === "number") {
      const min = has(o, "min") ? r.num(o.min, pointer(path, "min"), -1e12, 1e12) : 0;
      const max = has(o, "max") ? r.num(o.max, pointer(path, "max"), min, 1e12) : Math.max(min, 1e9);
      return { ...head, type, min, max, default: has(o, "default") ? r.num(o.default, pointer(path, "default"), min, max) : min };
    }
    const max = has(o, "max") ? r.whole(o.max, pointer(path, "max"), 1, MOTION_LIMITS.text) : 80;
    return { ...head, type, max, default: has(o, "default") ? r.words(o.default, pointer(path, "default"), 0, max) : "" };
  }

  /** A list's items, each with every field of the list. */
  items(value: JsonValue | undefined, path: string, input: Extract<MotionInput, { type: "list" }>): Record<string, MotionFieldValue>[] {
    const list = this.r.array(value, path, input.max) ?? [];
    return list.map((v, i) => {
      const at = pointer(path, i);
      const o = this.r.object(v, at, [], input.item.map((f) => f.id)) ?? {};
      return Object.fromEntries(input.item.map((f) => [f.id, f.id in o ? this.fieldValue(o[f.id], pointer(at, f.id), f) : emptyValue(f)]));
    });
  }

  fieldValue(value: JsonValue | undefined, path: string, input: FieldInput): MotionFieldValue {
    const { r } = this;
    if (input.type === "text") return value === null ? "" : r.words(value, path, 0, input.max);
    if (input.type === "number" && r.lenient && (value === null || value === "")) return emptyValue(input);
    if (input.type === "number") return r.num(value, path, input.min, input.max);
    if (value === null || value === "" || value === undefined) return null;
    // A designer has no media to name: a picture is the person's to choose, and it can only hand back one it was shown.
    if (r.lenient) return (typeof value === "string" && r.pictures[Number(LABEL.exec(value)?.[1]) - 1]) || null;
    const o = r.object(value, path, ["mediaId"], ["frameUs", "focus"]);
    if (!o) return null;
    if (typeof o.mediaId !== "string" || !MEDIA_ID.test(o.mediaId)) r.add(pointer(path, "mediaId"), "expected a media id");
    const image: ImageValue = { mediaId: String(o.mediaId) };
    if (has(o, "frameUs")) image.frameUs = r.whole(o.frameUs, pointer(path, "frameUs"), 0, Number.MAX_SAFE_INTEGER);
    if (has(o, "focus")) image.focus = this.pair(o.focus, pointer(path, "focus"), 0, 100);
    return image;
  }

  // -- layers -------------------------------------------------------------------

  private children(value: JsonValue | undefined, path: string, scope: Scope): Layer[] {
    const list = this.r.array(value, path, MOTION_LIMITS.layers) ?? [];
    return list.flatMap((v, i) => this.layer(v, pointer(path, i), scope) ?? []);
  }

  private layer(v: JsonValue, path: string, scope: Scope): Layer | null {
    const { r } = this;
    if (++this.layers > MOTION_LIMITS.layers) {
      if (this.layers === MOTION_LIMITS.layers + 1) r.add(path, `a graphic may have at most ${MOTION_LIMITS.layers} layers`);
      return null;
    }
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      r.add(path, "expected a layer");
      return null;
    }
    const TYPES = ["text", "number", "rect", "ellipse", "path", "image", "group", "repeat", "particles"] as const;
    const type = r.oneOf(v.type, pointer(path, "type"), TYPES);
    if (!type) return null;
    const own: Record<(typeof TYPES)[number], [string[], string[]]> = {
      text: [["text"], [...TEXT_FIELDS, "maxLines", "reveal", "exit"]],
      number: [["input"], [...TEXT_FIELDS, "prefix", "suffix", "decimals", "count"]],
      rect: [[], ["fill", "stroke", "radius", "shadow"]],
      ellipse: [[], ["fill", "stroke", "radius", "shadow"]],
      path: [["d", "view"], ["fill", "stroke", "shadow"]],
      image: [["input"], ["fit", "radius", "stroke", "shadow", "filter"]],
      group: [["children"], [...STACK_FIELDS, "clip", "fill", "stroke", "radius", "shadow"]],
      repeat: [["input", "children"], [...STACK_FIELDS, "stagger"]],
      particles: [["count", "size", "colors", "drift", "life"], ["shape", "opacityMax", "seed"]],
    };
    const o = r.object(v, path, ["type", ...own[type][0]], [...BASE_FIELDS, ...own[type][1]]);
    if (!o) return null;
    const at = (key: string) => pointer(path, key);
    const base = this.base(o, path, scope);
    const radius = has(o, "radius") ? { radius: r.resp(o.radius, at("radius"), (x, p) => r.num(x, p, 0, 2_000)) } : {};
    const shadow = has(o, "shadow") ? { shadow: this.shadow(o.shadow, at("shadow")) } : {};
    const stroke = has(o, "stroke") ? { stroke: this.stroke(o.stroke, at("stroke")) } : {};
    const fill = has(o, "fill") ? { fill: this.fill(o.fill, at("fill")) } : {};
    switch (type) {
      case "rect":
      case "ellipse":
        if (!has(o, "fill") && !has(o, "stroke")) r.add(path, "a shape needs a fill or a stroke");
        return { type, ...base, ...fill, ...stroke, ...radius, ...shadow };
      case "path": {
        const d = typeof o.d === "string" ? o.d.trim() : "";
        if (d.length === 0 || d.length > MOTION_LIMITS.pathData || !PATH_DATA.test(d) || !/^[Mm]/.test(d)) r.add(at("d"), `expected SVG path data that starts with M, at most ${MOTION_LIMITS.pathData} characters`);
        if (!has(o, "fill") && !has(o, "stroke")) r.add(path, "a path needs a fill or a stroke");
        const cap = typeof o.stroke === "object" && o.stroke !== null && !Array.isArray(o.stroke) && has(o.stroke, "cap") ? { cap: r.choice(o.stroke.cap, at("stroke/cap"), ["round", "butt"] as const) } : {};
        return { type, ...base, d: d.replace(/\s+/g, " "), view: this.pair(o.view, at("view"), 1, 10_000), ...(has(o, "fill") ? { fill: r.paint(o.fill, at("fill")) } : {}), ...(stroke.stroke ? { stroke: { ...stroke.stroke, ...cap } } : {}), ...shadow };
      }
      case "text":
        return {
          type, ...base, ...this.textStyle(o, path), text: this.template(o.text, at("text"), scope),
          ...(has(o, "maxLines") ? { maxLines: r.resp(o.maxLines, at("maxLines"), (x, p) => r.whole(x, p, 1, 12)) } : {}),
          ...(has(o, "reveal") ? { reveal: this.textMotion(o.reveal, at("reveal")) } : {}),
          ...(has(o, "exit") ? { exit: this.textMotion(o.exit, at("exit")) } : {}),
        };
      case "number": {
        const count = has(o, "count") ? r.object(o.count, at("count"), ["at", "duration"], ["from", "ease"]) : null;
        // Drawn as they are written, so a binding would be on screen as one. A design made before this was asked is left as it is.
        for (const key of ["prefix", "suffix"] as const) if (r.lenient && typeof o[key] === "string" && o[key].includes("{{")) r.add(at(key), "is fixed text and cannot hold {{...}}: for words that change, use a text input for the whole figure as it is to be read, in a text layer");
        return {
          type, ...base, ...this.textStyle(o, path), input: this.binding(o.input, at("input"), scope, ["number"]),
          ...(has(o, "prefix") ? { prefix: r.words(o.prefix, at("prefix"), 0, 12) } : {}),
          ...(has(o, "suffix") ? { suffix: r.words(o.suffix, at("suffix"), 0, 24) } : {}),
          ...(has(o, "decimals") ? { decimals: r.whole(o.decimals, at("decimals"), 0, 3) } : {}),
          ...(count
            ? { count: { at: this.time(count.at, at("count/at")), duration: r.num(count.duration, at("count/duration"), 0.1, 30), from: has(count, "from") ? r.num(count.from, at("count/from"), -1e12, 1e12) : 0, ...(has(count, "ease") ? { ease: this.ease(count.ease, at("count/ease")) } : {}) } }
            : {}),
        };
      }
      case "image": {
        const f = has(o, "filter") ? r.object(o.filter, at("filter"), [], FILTERS) : null;
        return {
          type, ...base, input: this.binding(o.input, at("input"), scope, ["image"]),
          ...(has(o, "fit") ? { fit: r.choice(o.fit, at("fit"), ["cover", "contain"] as const) } : {}), ...radius, ...stroke, ...shadow,
          ...(f ? { filter: Object.fromEntries(FILTERS.filter((k) => has(f, k)).map((k) => [k, r.num(f[k], at(`filter/${k}`), 0, 2)])) } : {}),
        };
      }
      case "group":
        return { type, ...base, ...this.stack(o, path), children: this.children(o.children, at("children"), this.deeper(scope, path)), ...(o.clip === true ? { clip: true } : {}), ...fill, ...stroke, ...radius, ...shadow };
      case "repeat": {
        const input = this.binding(o.input, at("input"), scope, ["list"]);
        if (scope.item) r.add(path, "a repeat may not be inside another");
        const list = scope.inputs.get(input);
        const item = new Map(list?.type === "list" ? list.item.map((f) => [f.id, f]) : []);
        return { type, ...base, ...this.stack(o, path), input, children: this.children(o.children, at("children"), { ...this.deeper(scope, path), item }), ...(has(o, "stagger") ? { stagger: r.num(o.stagger, at("stagger"), 0, 10) } : {}) };
      }
      case "particles": {
        const drift = r.object(o.drift, at("drift"), [], ["x", "y", "spread"]) ?? {};
        const colors = (r.array(o.colors, at("colors"), 6) ?? []).map((c, i) => r.paint(c, `${at("colors")}/${i}`));
        if (colors.length === 0) r.add(at("colors"), "particles need at least one colour");
        const n = (key: string, min: number, max: number) => (has(drift, key) ? r.num(drift[key], at(`drift/${key}`), min, max) : 0);
        return {
          type, ...base, count: r.whole(o.count, at("count"), 1, MOTION_LIMITS.particles), size: this.range(o.size, at("size"), 0.5, 400), colors,
          drift: { x: n("x", -4_000, 4_000), y: n("y", -4_000, 4_000), spread: n("spread", 0, 4_000) }, life: this.range(o.life, at("life"), 0.3, 60),
          ...(has(o, "shape") ? { shape: r.choice(o.shape, at("shape"), ["circle", "square", "streak"] as const) } : {}),
          ...(has(o, "opacityMax") ? { opacityMax: r.num(o.opacityMax, at("opacityMax"), 0, 1) } : {}),
          ...(has(o, "seed") ? { seed: r.whole(o.seed, at("seed"), 0, 1e6) } : {}),
        };
      }
    }
  }

  private deeper(scope: Scope, path: string): Scope {
    if (scope.depth >= MOTION_LIMITS.depth) this.r.add(path, `groups and repeats may be at most ${MOTION_LIMITS.depth} deep`);
    return { ...scope, depth: scope.depth + 1 };
  }

  private base(o: Obj, path: string, scope: Scope): Omit<Layer, "type"> & object {
    const { r } = this;
    const at = (key: string) => pointer(path, key);
    if (o.bleed === true && scope.depth > 0 && !r.lenient) r.add(at("bleed"), "only a top-level layer can fill the whole canvas");
    const tracks = has(o, "tracks") ? (r.array(o.tracks, at("tracks"), MOTION_LIMITS.tracks) ?? []).flatMap((t, i) => this.track(t, pointer(at("tracks"), i), scope) ?? []) : [];
    return {
      ...(has(o, "name") && o.name !== "" ? { name: r.words(o.name, at("name"), 1, 60) } : {}),
      ...(has(o, "box") ? { box: r.resp(o.box, at("box"), (x, p) => this.box(x, p)) } : {}),
      ...(o.bleed === true && scope.depth === 0 ? { bleed: true as const } : {}),
      ...(has(o, "only") ? { only: r.choice(o.only, at("only"), ["wide", "tall"] as const) } : {}),
      ...(has(o, "when") && scope.item ? { when: r.choice(o.when, at("when"), WHEN) } : {}),
      ...(has(o, "if") ? { if: this.binding(o.if, at("if"), scope, ["text", "number", "image", "list"]) } : {}),
      ...(has(o, "opacity") ? { opacity: r.num(o.opacity, at("opacity"), 0, 1) } : {}),
      ...(has(o, "rotate") ? { rotate: r.num(o.rotate, at("rotate"), -3_600, 3_600) } : {}),
      ...(has(o, "origin") ? { origin: this.pair(o.origin, at("origin"), -500, 500) } : {}),
      ...(has(o, "blend") ? { blend: r.choice(o.blend, at("blend"), BLENDS) } : {}),
      ...(has(o, "revealFrom") ? { revealFrom: r.choice(o.revealFrom, at("revealFrom"), REVEAL_FROM) } : {}),
      ...(tracks.length > 0 ? { tracks } : {}),
    };
  }

  private box(value: JsonValue | undefined, path: string): Box {
    const o = this.r.object(value, path, [], ["x", "y", "w", "h"]) ?? {};
    const box: Box = {};
    for (const k of ["x", "y"] as const) if (has(o, k)) box[k] = this.r.num(o[k], pointer(path, k), -FAR, FAR);
    for (const k of ["w", "h"] as const) if (has(o, k)) box[k] = this.r.num(o[k], pointer(path, k), 0.5, FAR);
    return box;
  }

  private textStyle(o: Obj, path: string) {
    const { r } = this;
    const at = (key: string) => pointer(path, key);
    return {
      font: has(o, "font") ? r.choice(o.font, at("font"), ["heading", "body"] as const) : ("body" as const),
      weight: has(o, "weight") ? r.num(o.weight, at("weight"), 100, 900) : 400,
      size: has(o, "size") ? r.resp(o.size, at("size"), (x, p) => r.num(x, p, 8, 1_200)) : 48,
      color: has(o, "color") ? this.fill(o.color, at("color")) : "$text",
      ...(has(o, "minSize") ? { minSize: r.num(o.minSize, at("minSize"), 8, 1_200) } : {}),
      ...(has(o, "align") ? { align: r.resp(o.align, at("align"), (x, p) => r.choice(x, p, ["left", "center", "right"] as const)) } : {}),
      ...(has(o, "valign") ? { valign: r.choice(o.valign, at("valign"), ["top", "middle", "bottom"] as const) } : {}),
      ...(has(o, "lineHeight") ? { lineHeight: r.num(o.lineHeight, at("lineHeight"), 0.7, 3) } : {}),
      ...(has(o, "tracking") ? { tracking: r.num(o.tracking, at("tracking"), -0.2, 2) } : {}),
      ...(o.caps === true ? { caps: true } : {}),
      ...(has(o, "shadow") ? { shadow: this.shadow(o.shadow, at("shadow")) } : {}),
    };
  }

  private stack(o: Obj, path: string) {
    const { r } = this;
    const at = (key: string) => pointer(path, key);
    const px = (x: JsonValue | undefined, p: string) => r.num(x, p, 0, 2_000);
    return {
      ...(has(o, "layout") ? { layout: r.resp(o.layout, at("layout"), (x, p) => r.choice(x, p, ["free", "row", "column"] as const)) } : {}),
      ...(has(o, "gap") ? { gap: r.resp(o.gap, at("gap"), px) } : {}),
      ...(has(o, "padding") ? { padding: r.resp(o.padding, at("padding"), px) } : {}),
      ...(has(o, "justify") ? { justify: r.resp(o.justify, at("justify"), (x, p) => r.choice(x, p, ["start", "center", "end", "between"] as const)) } : {}),
      ...(has(o, "align") ? { align: r.resp(o.align, at("align"), (x, p) => r.choice(x, p, ["start", "center", "end"] as const)) } : {}),
    };
  }

  /** Text whose `{{…}}` all name content the layer can see. */
  private template(value: JsonValue | undefined, path: string, scope: Scope): string {
    const text = this.r.words(value, path, 1, MOTION_LIMITS.text);
    for (const [, name] of text.matchAll(BINDING)) if (!(name === "n" && scope.item)) this.binding(name, path, scope, ["text", "number"]);
    return text;
  }

  private binding(value: JsonValue | undefined, path: string, scope: Scope, types: readonly MotionInput["type"][]): string {
    const name = typeof value === "string" ? value.trim().replace(/^\{\{\s*|\s*\}\}$/g, "") : "";
    const input = name.startsWith("item.") ? scope.item?.get(name.slice(5)) : scope.inputs.get(name);
    if (!input) this.r.add(path, scope.item ? "names no input of the graphic and no item.field of this list" : "names no input of the graphic");
    else if (!types.includes(input.type)) this.r.add(path, `names a ${input.type} input, and this needs ${types.join(" or ")}`);
    return name;
  }

  // -- paint and motion ---------------------------------------------------------

  private fill(value: JsonValue | undefined, path: string): Fill {
    const { r } = this;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return r.paint(value, path);
    const type = r.choice(value.type, pointer(path, "type"), ["linear", "radial", "stripes", "dots"] as const);
    const at = (key: string) => pointer(path, key);
    const angle = (o: Obj) => (has(o, "angle") ? r.num(o.angle, at("angle"), -720, 720) : 0);
    if (type === "stripes") {
      const o = r.object(value, path, ["type", "size", "color"], ["angle"]) ?? {};
      return { type, angle: angle(o), size: r.num(o.size, at("size"), 1, 1_000), color: r.paint(o.color, at("color")) };
    }
    if (type === "dots") {
      const o = r.object(value, path, ["type", "size", "gap", "color"]) ?? {};
      return { type, size: r.num(o.size, at("size"), 0.5, 200), gap: r.num(o.gap, at("gap"), 2, 1_000), color: r.paint(o.color, at("color")) };
    }
    const o = r.object(value, path, ["type", "stops"], type === "linear" ? ["angle"] : ["x", "y"]) ?? {};
    const stops = (r.array(o.stops, at("stops"), MOTION_LIMITS.stops) ?? []).map((s, i) => {
      const p = `${at("stops")}/${i}`;
      const stop = r.object(s, p, ["color", "at"]) ?? {};
      return { color: r.paint(stop.color, `${p}/color`), at: r.num(stop.at, `${p}/at`, -100, 200) };
    });
    if (stops.length < 2) r.add(at("stops"), "a gradient needs at least two stops");
    if (type === "linear") return { type, angle: angle(o), stops };
    return { type, x: has(o, "x") ? r.num(o.x, at("x"), -100, 200) : 50, y: has(o, "y") ? r.num(o.y, at("y"), -100, 200) : 50, stops };
  }

  private shadow(value: JsonValue | undefined, path: string): Shadow {
    const o = this.r.object(value, path, ["blur", "color"], ["x", "y"]) ?? {};
    const n = (k: string) => (has(o, k) ? this.r.num(o[k], pointer(path, k), -500, 500) : 0);
    return { x: n("x"), y: n("y"), blur: this.r.num(o.blur, pointer(path, "blur"), 0, 400), color: this.r.paint(o.color, pointer(path, "color")) };
  }

  private stroke(value: JsonValue | undefined, path: string): Stroke {
    const o = this.r.object(value, path, ["color", "width"], ["cap"]) ?? {};
    return { color: this.r.paint(o.color, pointer(path, "color")), width: this.r.num(o.width, pointer(path, "width"), 0.25, 400) };
  }

  private time(value: JsonValue | undefined, path: string): number {
    return this.r.num(value, path, 0, MOTION_LIMITS.duration.max);
  }

  private ease(value: JsonValue | undefined, path: string): Ease {
    if (!Array.isArray(value)) return this.r.choice(value, path, EASES);
    if (value.length !== 4) this.r.add(path, "expected the four numbers of a cubic Bezier curve");
    const [x1, y1, x2, y2] = value;
    const x = (v: JsonValue | undefined, i: number) => this.r.num(v, pointer(path, i), 0, 1);
    const y = (v: JsonValue | undefined, i: number) => this.r.num(v, pointer(path, i), -3, 3);
    return [x(x1, 0), y(y1, 1), x(x2, 2), y(y2, 3)];
  }

  private textMotion(value: JsonValue | undefined, path: string): TextMotion {
    const { r } = this;
    const o = r.object(value, path, ["effect", "at", "duration"], ["by", "over", "ease"]) ?? {};
    return {
      by: has(o, "by") ? r.choice(o.by, pointer(path, "by"), TEXT_UNITS) : "block",
      effect: r.choice(o.effect, pointer(path, "effect"), TEXT_EFFECTS),
      at: this.time(o.at, pointer(path, "at")),
      over: has(o, "over") ? r.num(o.over, pointer(path, "over"), 0, 30) : 0,
      duration: r.num(o.duration, pointer(path, "duration"), 0.03, 10),
      ...(has(o, "ease") ? { ease: this.ease(o.ease, pointer(path, "ease")) } : {}),
    };
  }

  private track(value: JsonValue, path: string, scope: Scope): Track | null {
    const { r } = this;
    const o = r.object(value, path, ["prop", "keys"], ["loop", "by"]);
    if (!o) return null;
    const prop = r.oneOf(o.prop, pointer(path, "prop"), [...NUMBER_PROPS, "color"] as const);
    if (!prop) return null;
    const l = has(o, "loop") ? r.object(o.loop, pointer(path, "loop"), ["period"], ["from"]) : null;
    const loop = l ? { from: has(l, "from") ? this.time(l.from, pointer(path, "loop/from")) : 0, period: r.num(l.period, pointer(path, "loop/period"), 0.1, 60) } : null;
    const list = r.array(o.keys, pointer(path, "keys"), MOTION_LIMITS.keys) ?? [];
    if (list.length === 0) r.add(pointer(path, "keys"), "a track needs at least one key");
    let last = -1;
    const keys = list.map((k, i) => {
      const at = pointer(pointer(path, "keys"), i);
      if (!Array.isArray(k) || k.length < 2 || k.length > 3) {
        r.add(at, "expected [time, value] or [time, value, ease]");
        return [0, 0] as [number, number];
      }
      let t = r.num(k[0], pointer(at, 0), 0, loop ? loop.period : MOTION_LIMITS.duration.max);
      if (t < last) {
        if (!r.lenient) r.add(pointer(at, 0), "keys must be in time order");
        t = last;
      }
      last = t;
      const [min, max] = RANGES[prop as keyof typeof RANGES] ?? [-FAR, FAR];
      const v = prop === "color" ? r.paint(k[1], pointer(at, 1)) : r.num(k[1], pointer(at, 1), min, max);
      return k.length === 3 && k[2] !== null ? [t, v, this.ease(k[2], pointer(at, 2))] : [t, v];
    });
    let by: string | undefined;
    if (has(o, "by")) {
      if (!SHARED_PROPS.includes(prop)) r.add(pointer(path, "by"), `only ${SHARED_PROPS.join(", ")} can follow a number`);
      by = this.binding(o.by, pointer(path, "by"), scope, ["number"]);
    }
    return { prop, keys, ...(loop ? { loop } : {}), ...(by !== undefined ? { by } : {}) } as Track;
  }

  pair(value: JsonValue | undefined, path: string, min: number, max: number): [number, number] {
    if (!Array.isArray(value) || value.length !== 2) this.r.add(path, "expected two numbers");
    const list = Array.isArray(value) ? value : [min, min];
    return [this.r.num(list[0], pointer(path, 0), min, max), this.r.num(list[1], pointer(path, 1), min, max)];
  }

  private range(value: JsonValue | undefined, path: string, min: number, max: number): [number, number] {
    const [a, b] = this.pair(value, path, min, max);
    return a <= b ? [a, b] : [b, a];
  }
}

const RANGES = { scale: [0, 50], scaleX: [0, 50], scaleY: [0, 50], rotate: [-36_000, 36_000], opacity: [0, 1], blur: [0, 200], tiltX: [-360, 360], tiltY: [-360, 360], reveal: [0, 1], draw: [0, 1], zoom: [1, 5], panX: [-100, 100], panY: [-100, 100] } as const;
const FILTERS = ["brightness", "contrast", "saturate", "grayscale", "sepia"] as const;
const BASE_FIELDS = ["name", "box", "bleed", "only", "when", "if", "opacity", "rotate", "origin", "blend", "revealFrom", "tracks"];
const TEXT_FIELDS = ["font", "weight", "size", "minSize", "color", "align", "valign", "lineHeight", "tracking", "caps", "shadow"];
const STACK_FIELDS = ["layout", "gap", "padding", "justify", "align"];

export function emptyValue(input: FieldInput): MotionFieldValue {
  return input.type === "text" ? "" : input.type === "number" ? input.min : null;
}

type Reading<T> = ParseResult<T>;
const reading = <T>(r: Reader, value: T | null): Reading<T> => (r.ok && value !== null ? { ok: true, value } : { ok: false, issues: r.issues as CapabilityIssue[] });

export function readMotionDesign(value: unknown, options: { lenient?: boolean; pictures?: readonly ImageValue[] } = {}): Reading<MotionDesign> {
  const r = new DesignReader(options.lenient === true, options.pictures);
  return reading(r, new DesignParser(r).design(value as JsonValue, ""));
}

/** The values one use gives a design's inputs. An input left out keeps the design's own; a required text may not be emptied. */
function values(r: DesignReader, value: JsonValue | undefined, path: string, design: MotionDesign): MotionValues {
  const parser = new DesignParser(r);
  const o = r.object(value, path, [], design.inputs.map((i) => i.id)) ?? {};
  const read: MotionValues = {};
  for (const input of design.inputs) {
    if (!Object.prototype.hasOwnProperty.call(o, input.id)) continue;
    const at = pointer(path, input.id);
    if (input.type === "list") {
      const items = parser.items(o[input.id], at, input);
      if (items.length < input.min) r.add(at, `at least ${input.min} ${input.min === 1 ? "item is" : "items are"} needed`);
      read[input.id] = items;
    } else read[input.id] = parser.fieldValue(o[input.id], at, input);
  }
  return read;
}

function styleOverride(r: DesignReader, value: JsonValue | undefined, path: string): StyleOverride {
  const o = r.object(value, path, [], ["palette", "fonts"]) ?? {};
  const override: StyleOverride = {};
  if (has(o, "palette")) {
    const p = r.object(o.palette, pointer(path, "palette"), [], PALETTE_ROLES) ?? {};
    override.palette = Object.fromEntries(PALETTE_ROLES.filter((role) => has(p, role)).map((role) => [role, r.color(p[role], pointer(pointer(path, "palette"), role)) ?? "#000000"]));
  }
  if (has(o, "fonts")) {
    const f = r.object(o.fonts, pointer(path, "fonts"), [], ["heading", "body"]) ?? {};
    override.fonts = Object.fromEntries((["heading", "body"] as const).filter((k) => has(f, k)).map((k) => [k, r.choice(f[k], pointer(pointer(path, "fonts"), k), MOTION_FONT_IDS)]));
  }
  return override;
}

export const NO_PLACEMENT: Placement = { x: 0, y: 0, scale: 1 };

function placement(r: DesignReader, value: JsonValue | undefined, path: string): Placement {
  const o = r.object(value, path, [], ["x", "y", "scale"]) ?? {};
  const n = (k: "x" | "y") => (has(o, k) ? r.num(o[k], pointer(path, k), -100, 100) : 0);
  return { x: n("x"), y: n("y"), scale: has(o, "scale") ? r.num(o.scale, pointer(path, "scale"), MOTION_LIMITS.scale.min, MOTION_LIMITS.scale.max) : 1 };
}

/** Everything a clip holds of a graphic, strictly: the parameters of `graphics.motion`. */
export function readMotionGraphic(value: unknown): Reading<MotionGraphic> {
  const r = new DesignReader(false);
  const o = r.object(value as JsonValue, "", ["design"], ["values", "style", "speed", "place", "from"]);
  if (!o) return { ok: false, issues: r.issues };
  const design = new DesignParser(r).design(o.design, "/design");
  if (!design) return { ok: false, issues: r.issues };
  const graphic: MotionGraphic = {
    design,
    values: values(r, o.values ?? {}, "/values", design),
    style: styleOverride(r, o.style ?? {}, "/style"),
    speed: has(o, "speed") ? r.num(o.speed, "/speed", MOTION_LIMITS.speed.min, MOTION_LIMITS.speed.max) : 1,
    place: placement(r, o.place ?? {}, "/place"),
  };
  if (has(o, "from")) {
    const f = r.object(o.from, "/from", ["id", "name"]) ?? {};
    graphic.from = { id: r.words(f.id, "/from/id", 1, 80), name: r.words(f.name, "/from/name", 1, 120) };
  }
  if (r.ok && imagesOf(graphic).length > MOTION_LIMITS.pictures) r.add("/values", `a graphic may show at most ${MOTION_LIMITS.pictures} different pictures`);
  return reading(r, graphic);
}

/** Text that is one plain number, as "1867", "3,400,000" or "85%"; null for any other. */
function numberIn(text: string): number | null {
  const plain = /^[$€£¥]?\s*([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*%?$/.exec(text.trim());
  return plain ? Number(plain[1].replaceAll(",", "")) : null;
}

/**
 * A value as a field takes it now: cut or brought into range when it has less
 * room. Between words and numbers it is the same figure or, when it cannot be,
 * empty: never undefined, for which another's figure would be shown.
 */
function fitted(value: MotionFieldValue, field: FieldInput): MotionFieldValue | undefined {
  if (field.type === "number" && typeof value === "string") {
    const number = numberIn(value);
    return number !== null && number >= field.min && number <= field.max ? number : emptyValue(field);
  }
  if (field.type === "text" && typeof value === "number") return String(value).length <= field.max ? String(value) : "";
  // A lenient reader drops pictures, which are a designer's to leave out and a person's to keep.
  for (const lenient of field.type === "image" ? [false] : [false, true]) {
    const r = new DesignReader(lenient);
    const read = new DesignParser(r).fieldValue(value as unknown as JsonValue, "", field);
    if (r.ok) return read;
  }
  return undefined;
}

type Item = Record<string, MotionFieldValue>;
type ListInput = Extract<MotionInput, { type: "list" }>;

/**
 * The one of `items` that says the same as `item` in every field of words or
 * numbers both have, or -1. Empty words say nothing; the picture tells apart
 * those that say the same or have no words.
 */
function sameItem(item: Item, items: readonly Item[], fields: readonly FieldInput[]): number {
  const said = (field: FieldInput, one: Item) => field.type !== "image" && Object.hasOwn(one, field.id) && typeof one[field.id] === (field.type === "text" ? "string" : "number");
  const pictured = (other: Item) => fields.some((f) => f.type === "image" && item[f.id] && sameValue(item[f.id], other[f.id]));
  const same = items.flatMap((other, i) => {
    const both = fields.filter((f) => said(f, item) && said(f, other));
    return both.every((f) => item[f.id] === other[f.id]) && (both.some((f) => item[f.id] !== "") || pictured(other)) ? [i] : [];
  });
  const found = same.length > 1 ? same.filter((i) => pictured(items[i])) : same;
  return found.length === 1 ? found[0] : -1;
}

const filled = (value: unknown): boolean => value !== undefined && value !== null && value !== "";
/** In how many fields two items hold the same. */
const alike = (a: Item, b: Item, fields: readonly FieldInput[]): number => fields.filter((f) => filled(a[f.id]) && sameValue(a[f.id], b[f.id])).length;

/**
 * Which of `made` is `was[i]` after a change, or -1 when it is not certain:
 * the one that kept most of what it held, when it is more like it than any
 * other, both ways. Its place in the list says nothing.
 */
function keptItem(was: readonly Item[], i: number, made: readonly Item[], fields: readonly FieldInput[]): number {
  const holds = fields.filter((f) => filled(was[i][f.id])).length;
  const at = made.findIndex((item) => alike(was[i], item, fields) * 2 > holds);
  if (at === -1) return -1;
  const own = alike(was[i], made[at], fields);
  return made.every((item, k) => k === at || alike(was[i], item, fields) < own) && was.every((item, k) => k === i || alike(item, made[at], fields) < own) ? at : -1;
}

/**
 * The values that still fit a design whose inputs may have changed; the rest
 * fall back to the design's own. A list keeps its items when their fields
 * changed: a field that is gone is left out, and a new one takes what `filled`,
 * the graphic's content now, has for an item that says the same. Without one
 * it is empty, because words for another item would be wrong.
 */
export function keepValues(design: MotionDesign, before: MotionValues, filled: MotionValues = {}): MotionValues {
  const kept: MotionValues = {};
  const content = contentOf(design, filled);
  for (const input of design.inputs) {
    if (!Object.hasOwn(before, input.id)) continue;
    const had = before[input.id];
    if (input.type !== "list") {
      const value = Array.isArray(had) ? undefined : fitted(had, input);
      if (value !== undefined) kept[input.id] = value;
      continue;
    }
    if (!Array.isArray(had) || (had.length === 0 && input.min > 0)) continue;
    let shared = had.length === 0;
    const items = had.slice(0, input.max).map((item) => {
      const own = Object.fromEntries(input.item.flatMap((field) => {
        const value = Object.hasOwn(item, field.id) ? fitted(item[field.id], field) : undefined;
        return value === undefined ? [] : [[field.id, value]];
      }));
      if (Object.keys(own).length > 0) shared = true;
      const now = content[input.id] as Item[];
      const same = now[sameItem(own, now, input.item)];
      // What a field that is gone said may have told who it is or how much, as a name that was split: then the other must say it too.
      const lost = Object.entries(item).flatMap(([id, value]) => (input.item.some((f) => f.id === id) ? [] : wordsIn(value)));
      const said = same ? Object.values(same).flatMap(wordsIn) : [];
      return { ...emptyItem(input), ...(lost.every((word) => said.includes(word)) ? same : {}), ...own };
    });
    while (items.length < input.min) items.push(emptyItem(input));
    // Items that share nothing with the old ones are another list.
    if (shared) kept[input.id] = items;
  }
  return kept;
}

const wordsIn = (value: MotionFieldValue): string[] => (typeof value === "object" ? [] : String(value).toLowerCase().split(/\s+/).filter(Boolean));

const emptyItem = (input: ListInput): Item => Object.fromEntries(input.item.map((field) => [field.id, emptyValue(field)]));

const sameValue = (a: unknown, b: unknown): boolean => {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => sameValue(x[k], y[k]));
};

/**
 * A graphic as the designer is shown it: what it says is in place of the
 * design's own words, so its answer is what the graphic should say. A picture
 * stands there as a label only, which the designer leaves with what it belongs
 * to; `pictures` is what the labels stand for. Pictures that
 * were `labelled` before keep their label.
 */
export function shownDesign(design: MotionDesign, given: MotionValues, labelled: readonly ImageValue[] = []): { design: unknown; pictures: ImageValue[] } {
  const content = contentOf(design, given);
  const pictures = [...labelled];
  const shown = (value: MotionFieldValue) => {
    if (typeof value !== "object" || value === null) return value;
    const at = pictures.findIndex((p) => sameValue(p, value));
    return `picture-${at === -1 ? pictures.push(value) : at + 1}`;
  };
  const inputs = design.inputs.map((input) => {
    const says = content[input.id];
    if (input.type === "image") return says ? { ...input, default: shown(says as MotionFieldValue) } : input;
    return { ...input, default: Array.isArray(says) ? says.map((item) => Object.fromEntries(Object.entries(item).map(([id, value]) => [id, shown(value)]))) : says };
  });
  // Its items are the design's own now, so what comes one after another has the pace it is played at (`staggerFor`).
  const lengths = new Map(design.inputs.flatMap((i) => (i.type === "list" ? [[i.id, [i.default.length, (content[i.id] as Item[]).length]] as const] : [])));
  const paced = (layer: Layer): Layer => {
    if (!("children" in layer)) return layer;
    const next = { ...layer, children: layer.children.map(paced) };
    if (next.type !== "repeat" || !next.stagger) return next;
    const [made, now] = lengths.get(next.input) ?? [0, 0];
    return { ...next, stagger: Math.round(staggerFor(next.stagger, made, now) * 1e4) / 1e4 };
  };
  return { design: { ...design, inputs, layers: design.layers.map(paced) }, pictures };
}

/** The time between the items of a list of `count` in a design made with `made`: more of them share its time, so the motion never outlasts it. */
export function staggerFor(stagger: number, made: number, count: number): number {
  const reference = Math.max(2, made);
  return count > reference ? (stagger * (reference - 1)) / (count - 1) : stagger;
}

/** The pictures that stand alone in a designer's answer, by the labels it gave them; null where it wrote that there is none. */
export function labelledAlone(answer: unknown, design: MotionDesign, pictures: readonly ImageValue[]): MotionValues {
  const given = ((answer as { inputs?: unknown }).inputs as unknown[]).map((input) => (input ?? {}) as Record<string, unknown>);
  return Object.fromEntries(
    design.inputs.flatMap(({ id, type }) => {
      const label = type === "image" ? given.find((input) => input.id === id)?.default : undefined;
      const picture = typeof label === "string" ? pictures[Number(LABEL.exec(label)?.[1]) - 1] : label === null && pictures.length > 0 ? null : undefined;
      return picture === undefined ? [] : [[id, picture]];
    })
  );
}

/** `after` with the pictures of `before` that stood alone, came back without their label and are nowhere else: where they were. */
function withAlone(before: Pick<Content, "design" | "values">, after: Pick<Content, "design" | "values">): MotionValues {
  const values = { ...after.values };
  const shows = (values: MotionValues, picture: MotionFieldValue) => Object.values(values).flatMap((v) => (Array.isArray(v) ? v.flatMap((item) => Object.values(item)) : [v])).filter((v) => sameValue(v, picture)).length;
  for (const { id, type } of after.design.inputs) {
    const picture = before.values[id];
    if (type !== "image" || !picture || Array.isArray(picture) || Object.hasOwn(values, id) || !before.design.inputs.some((o) => o.id === id && o.type === "image")) continue;
    if (shows(values, picture) < shows(before.values, picture)) values[id] = picture;
  }
  return values;
}

/** A design the designer answered with, and apart from it the lists that hold pictures: a design itself names none. */
export function withoutImages(design: MotionDesign): { design: MotionDesign; values: MotionValues } {
  const values: MotionValues = {};
  const inputs = design.inputs.map((input): MotionInput => {
    if (input.type !== "list" || imagesOf({ design: { ...design, inputs: [input] }, values: {} }).length === 0) return input;
    values[input.id] = input.default;
    return { ...input, default: input.default.map((item) => Object.fromEntries(Object.entries(item).map(([id, value]) => [id, typeof value === "object" ? null : value]))) };
  });
  return { design: { ...design, inputs }, values };
}

/**
 * A correction of how a graphic looks, with the pictures it had: an item that
 * came back without its picture gets it again. The designer only sees
 * stand-ins, so it has no reason to take one away.
 */
export function withPicturesOf(before: Pick<Content, "design" | "values">, after: Pick<Content, "design" | "values">): Pick<Content, "design" | "values"> {
  // What the change took out stays out.
  const out = Object.entries(before.values).filter(([id, value]) => value === null && after.design.inputs.some((i) => i.id === id && i.type === "image"));
  const values = withAlone(before, { design: after.design, values: { ...Object.fromEntries(out), ...Object.fromEntries(Object.entries(after.values).filter(([, value]) => value !== null)) } });
  const [had, has] = [before, after].map((c) => contentOf(c.design, c.values));
  for (const input of after.design.inputs) {
    const [old, items] = [had[input.id], has[input.id]];
    if (input.type !== "list" || !Array.isArray(old) || !Array.isArray(items)) continue;
    const images = input.item.filter((f) => f.type === "image");
    const next = items.map((item, i) => {
      const from = old[i] && sameItem(item, [old[i]], input.item) === 0 ? old[i] : old[sameItem(item, old, input.item)];
      return { ...item, ...Object.fromEntries(images.flatMap((f) => (item[f.id] === null && from?.[f.id] ? [[f.id, from[f.id]]] : []))) };
    });
    if (next.some((item) => images.some((f) => item[f.id]))) values[input.id] = next;
  }
  return { design: after.design, values };
}

/**
 * The items of a changed list with what the person set in them meanwhile, field
 * by field. Only for items that were edited where they stand and are known for
 * certain among the changed ones; otherwise, as when items were added, removed,
 * replaced or moved, null: then the list is theirs as a whole.
 */
function mergedItems(input: ListInput, had: readonly FieldInput[], was: readonly Item[], is: readonly Item[], made: readonly Item[]): Item[] | null {
  if (was.length !== is.length) return null;
  // Edited where it stands: at least half of what the old item there held is as it was, and it is no more like another. One without words is known by its place.
  const inPlace = (item: Item, i: number) => {
    const own = alike(was[i], item, had);
    const held = had.filter((f) => filled(was[i][f.id]));
    return was.every((old) => alike(old, item, had) <= own) && (own > 0 ? own * 2 >= held.length : held.every((f) => f.type === "image"));
  };
  if (!is.every(inPlace)) return null;
  const items = made.map((item) => ({ ...item }));
  for (const [i, item] of is.entries()) {
    if (sameValue(was[i], item)) continue;
    // What they set has no field any more, as when a name was split: what the change made of the old one is not theirs.
    if (had.some((f) => !sameValue(was[i][f.id], item[f.id]) && !input.item.some((now) => now.id === f.id))) return null;
    const at = keptItem(was, i, made, input.item);
    if (at === -1) return null;
    for (const field of input.item) {
      const value = Object.hasOwn(item, field.id) && !sameValue(was[i][field.id], item[field.id]) ? fitted(item[field.id], field) : undefined;
      if (value !== undefined) items[at][field.id] = value;
    }
  }
  return items;
}

/** `onto`, with what differs between `was` and `is` laid over it: what the person set while something else changed the graphic. */
function layOver(onto: Omit<Content, "speed">, was: Omit<Content, "speed">, is: Omit<Content, "speed">): Omit<Content, "design" | "speed"> {
  const [before, after, made] = [was, is, onto].map((c) => contentOf(c.design, c.values));
  const values = { ...onto.values };
  for (const input of onto.design.inputs) {
    const { id } = input;
    if (!Object.hasOwn(after, id) || sameValue(before[id], after[id])) continue;
    const lists = [before[id], after[id], made[id]];
    // The person edited the fields of the design they had.
    const had = is.design.inputs.find((i) => i.id === id);
    const merged = input.type === "list" && had?.type === "list" && lists.every(Array.isArray) ? mergedItems(input, had.item, ...(lists as [Item[], Item[], Item[]])) : null;
    const value = merged ?? keepValues(onto.design, { [id]: after[id] }, onto.values)[id];
    if (value !== undefined) values[id] = value;
  }
  const style: StyleOverride = {};
  for (const part of ["palette", "fonts"] as const) {
    const [a, b] = [was, is].map((c) => ({ ...c.design.style[part], ...c.style[part] }) as Record<string, string>);
    const set = { ...onto.style[part], ...Object.fromEntries(Object.entries(b).filter(([key, value]) => value !== a[key])) };
    if (Object.keys(set).length > 0) Object.assign(style, { [part]: set });
  }
  return { values, style };
}

/**
 * The content of a design the designer made from `from`, as it was shown it
 * (`shownDesign`): what its answer says, `values` holding its lists with
 * pictures, and the pictures that stand alone. `now` is what the graphic holds
 * since; what the person set meanwhile is theirs, whatever the designer wrote.
 */
export function carryContent({ design, values }: Pick<Content, "design" | "values">, from: Content, now: Content): Content {
  return { design, ...layOver({ design, values: withAlone(from, { design, values }), style: {} }, from, now), speed: now.speed };
}
type Content = Pick<MotionGraphic, "design" | "values" | "style" | "speed">;

/**
 * What a person set on `from` and has not saved, on the graphic as it is
 * `now`: only what they touched is laid over it, so a change that was made
 * meanwhile stays.
 */
export function rebaseEdits(now: Content, from: Content, set: Omit<Content, "design">): Omit<Content, "design"> {
  return { ...layOver(now, from, { ...set, design: from.design }), speed: set.speed === from.speed ? now.speed : set.speed };
}

/** A design's own content under what one use gives it. */
export function contentOf(design: MotionDesign, given: MotionValues): MotionValues {
  return Object.fromEntries(design.inputs.map((input) => [input.id, (Object.hasOwn(given, input.id) ? given[input.id] : null) ?? ("default" in input ? input.default : null)]));
}

/** Every picture a graphic shows, each once. */
export function imagesOf(graphic: Pick<MotionGraphic, "design" | "values">): ImageValue[] {
  const found = new Map<string, ImageValue>();
  const add = (value: MotionFieldValue) => {
    if (typeof value === "object" && value !== null) found.set(imageKey(value), value);
  };
  for (const value of Object.values(contentOf(graphic.design, graphic.values))) {
    if (Array.isArray(value)) value.forEach((item) => Object.values(item).forEach(add));
    else add(value);
  }
  return [...found.values()];
}

export const imageKey = (ref: { mediaId: string; frameUs?: number }): string => `${ref.mediaId}@${ref.frameUs ?? ""}`;

export { BINDING };
