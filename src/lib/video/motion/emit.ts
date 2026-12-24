/**
 * Compiles a graphic to the overlay document (#528): the CSS and markup of one
 * clip, timed like every capability by `--t`, from the boxes `layOut` decided.
 *
 * Every value written here is a number this module printed, a colour made from
 * checked hex digits, or text escaped for HTML; a design's own strings reach
 * CSS nowhere. SVG path data is checked against its alphabet when it is read.
 *
 * Each animated property is an animation of its own. Two that would set the
 * same CSS property (an entrance and a breathing loop, both scaling) are given
 * an element each, one inside the other, so their motions multiply instead of
 * one replacing the other.
 */
import { escapeHtml, showKeyframes, showWindow } from "@/lib/video/capabilities/emit";
import type { Emitted, EmitContext } from "@/lib/video/capabilities/types";
import { MOTION_FONTS, nearestWeight } from "./fonts";
import { layOut, layoutFor, TooHeavy, type LaidNode, type LaidText } from "./layout";
import { easing, TimeMap } from "./timing";
import {
  MOTION_LIMITS, REFERENCE,
  type Color, type Ease, type Fill, type ImageLayer, type MotionGraphic, type NumberLayer, type Palette, type ParticlesLayer, type PathLayer, type Shadow, type ShapeLayer, type TextLayer, type TextMotion, type Track,
} from "./types";

/** A number as CSS prints it: at most four decimals, never an exponent. */
function n(value: number): string {
  const text = (Math.abs(value) < 0.00005 ? 0 : value).toFixed(4);
  return text.replace(/\.?0+$/, "");
}

type Rule = Record<string, string>;

export function emitMotion(graphic: MotionGraphic, ctx: EmitContext): Emitted {
  return new Emitter(graphic, ctx).run();
}

class Emitter {
  private readonly css: string[] = [];
  private readonly c: string;
  private readonly time: TimeMap;
  private readonly start: number;
  private readonly palette: Palette;
  /** Pixels of the canvas in one pixel of the reference canvas. */
  private readonly k: number;
  private readonly scene;
  private elements = 0;
  private ids = 0;
  private frames = 0;

  constructor(private readonly graphic: MotionGraphic, private readonly ctx: EmitContext) {
    this.c = ctx.prefix;
    this.start = ctx.startFrame / ctx.fps;
    this.time = new TimeMap(graphic.design, ctx.durationFrames / ctx.fps, graphic.speed);
    const layout = layoutFor(ctx.canvas);
    const reference = REFERENCE[layout];
    const contain = Math.min(ctx.canvas.width / reference.width, ctx.canvas.height / reference.height);
    this.k = contain;
    this.scene = layOut(graphic, layout, { width: ctx.canvas.width / contain, height: ctx.canvas.height / contain });
    this.palette = this.scene.style.palette;
  }

  run(): Emitted {
    const { c, ctx, graphic, k } = this;
    const { width, height } = ctx.canvas;
    const reference = REFERENCE[this.scene.layout];
    this.css.push(
      showKeyframes(`${c}-show`),
      `.${c} { position: absolute; left: 0; top: 0; width: ${width}px; height: ${height}px; overflow: hidden; isolation: isolate; visibility: hidden; animation: ${showWindow(`${c}-show`, ctx.startFrame, ctx.durationFrames, ctx.fps)} }`,
      // Everything a graphic draws is placed inside its parent and takes its parent's size where it has none of its own.
      `.${c}-b { position: absolute; left: 0; top: 0; width: 100%; height: 100%; box-sizing: border-box }`
    );
    const { x, y, scale } = graphic.place;
    const moved = x !== 0 || y !== 0 || scale !== 1;
    this.css.push(
      `.${c}-s { position: absolute; left: ${n((width - reference.width * k) / 2)}px; top: ${n((height - reference.height * k) / 2)}px; width: ${n(reference.width * k)}px; height: ${n(reference.height * k)}px }`
    );
    // Moved or resized in a video, it is the same picture somewhere else: its ground and its words go together, and nothing outside its canvas shows.
    if (moved) this.css.push(`.${c}-p { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: hidden; translate: ${n((x * width) / 100)}px ${n((y * height) / 100)}px; scale: ${n(scale)} }`);
    // Runs of layers that keep to the reference canvas share its box; one that fills the canvas sits between them.
    let html = "";
    let run = "";
    const flush = () => {
      if (run !== "") html += `<div class="${c}-s">${run}</div>`;
      run = "";
    };
    for (const { node, bleed } of this.scene.order) {
      if (bleed) {
        flush();
        html += this.node(node);
      } else run += this.node(node);
    }
    flush();
    return { css: this.css.join("\n"), html: `<div class="${c}">${moved ? `<div class="${c}-p">${html}</div>` : html}</div>` };
  }

  // -- names, colours, paint ------------------------------------------------------

  private count(): void {
    if (++this.elements > MOTION_LIMITS.elements) throw new TooHeavy("it draws too many elements: use fewer particles, or reveal long text by word instead of by letter");
  }

  /** A class of its own with these declarations. */
  private rule(rule: Rule): string {
    const name = `${this.c}-e${(this.ids++).toString(36)}`;
    this.css.push(`.${name} { ${Object.entries(rule).map(([p, v]) => `${p}: ${v}`).join("; ")} }`);
    return name;
  }

  private element(rule: Rule, inside: string, tag: "div" | "span" = "div"): string {
    this.count();
    return `<${tag} class="${this.c}-b ${this.rule(rule)}">${inside}</${tag}>`;
  }

  private color(color: Color): string {
    const [name, opacity] = color.split("/");
    const hex = name.startsWith("$") ? this.palette[name.slice(1) as keyof Palette] : name;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return opacity === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${n(Number(opacity) / 100)})`;
  }

  private fill(fill: Fill): Rule {
    if (typeof fill === "string") return { "background-color": this.color(fill) };
    const { k } = this;
    switch (fill.type) {
      case "linear":
        return { "background-image": `linear-gradient(${n(fill.angle)}deg, ${this.stops(fill.stops)})` };
      case "radial":
        return { "background-image": `radial-gradient(circle farthest-side at ${n(fill.x)}% ${n(fill.y)}%, ${this.stops(fill.stops)})` };
      case "stripes":
        return { "background-image": `repeating-linear-gradient(${n(fill.angle)}deg, ${this.color(fill.color)} 0px, ${this.color(fill.color)} ${n(fill.size * k)}px, transparent ${n(fill.size * k)}px, transparent ${n(fill.size * 2 * k)}px)` };
      case "dots":
        return { "background-image": `radial-gradient(circle at 50% 50%, ${this.color(fill.color)} ${n((fill.size / 2) * k)}px, transparent ${n((fill.size / 2 + 0.75) * k)}px)`, "background-size": `${n(fill.gap * k)}px ${n(fill.gap * k)}px` };
    }
  }

  private stops(stops: readonly { color: Color; at: number }[]): string {
    return stops.map((s) => `${this.color(s.color)} ${n(s.at)}%`).join(", ");
  }

  private shadow({ x, y, blur, color }: Shadow): string {
    const { k } = this;
    return `${n(x * k)}px ${n(y * k)}px ${n(blur * k)}px ${this.color(color)}`;
  }

  // -- motion ---------------------------------------------------------------------

  /** Keyframes and the `animation` item that plays them from `from` to `to`, in the clip's seconds. */
  private animate(points: readonly { at: number; set: string; ease?: Ease }[], fill: "none" | "both" | "forwards" | "backwards", repeat = false): string {
    this.count();
    const name = `${this.c}-k${(this.frames++).toString(36)}`;
    const from = points[0].at;
    const length = Math.max(0.0001, points[points.length - 1].at - from);
    const seen = new Map<string, { set: string; ease?: Ease }>();
    points.forEach((p, i) => seen.set(n(Math.min(100, ((p.at - from) / length) * 100)), { set: p.set, ease: points[i + 1]?.ease }));
    if (!seen.has("100")) seen.set("100", { set: points[points.length - 1].set });
    const last = [...seen.keys()].at(-1);
    // Unless its keys say: a cycle breathes, a single move settles, and a longer one eases through its keys.
    const otherwise: Ease = repeat ? "sine" : points.length > 2 ? "in-out" : "out";
    this.css.push(`@keyframes ${name} { ${[...seen].map(([at, p]) => `${at}% { ${p.set}${at === last ? "" : `; animation-timing-function: ${easing(p.ease, otherwise)}`} }`).join(" ")} }`);
    return `${name} ${length.toFixed(6)}s linear calc(${(this.start + from).toFixed(6)}s - var(--t, 0s)) ${repeat ? "infinite" : "1"} normal ${fill}`;
  }

  /** A track as an animation, or as a plain declaration when it never changes. */
  private track(track: Track, delay: number, set: (value: number | Color) => string): { animation?: string; still?: string } {
    const { loop } = track;
    const keys = track.keys as [number, number | Color, Ease?][];
    if (keys.every((key) => key[1] === keys[0][1])) return { still: set(keys[0][1]) };
    if (loop) {
      const start = this.time.later(loop.from, delay);
      const pace = 1 / this.graphic.speed;
      const points = keys.map(([t, v, ease]) => ({ at: start + t * pace, set: set(v), ease }));
      const end = start + loop.period * pace;
      if (points[0].at > start) points.unshift({ at: start, set: points[0].set, ease: undefined });
      if (points[points.length - 1].at < end - 0.0005) points.push({ at: end, set: points[points.length - 1].set, ease: undefined });
      return { animation: this.animate(points, "backwards", true) };
    }
    return { animation: this.animate(keys.map(([t, v, ease]) => ({ at: this.time.later(t, delay), set: set(v), ease })), "both") };
  }

  /** A layer's tracks, those that follow a number taken only as far as its share. */
  private tracks(node: LaidNode): Track[] {
    const tracks = node.layer.tracks ?? [];
    const { shares } = node;
    if (!shares) return tracks;
    return tracks.map((track, i) => (track.prop === "color" || shares[i] === undefined ? track : { ...track, keys: track.keys.map(([t, v, ...ease]) => [t, v * shares[i], ...ease] as typeof track.keys[number]) }));
  }

  /** What an element's own tracks set, by CSS property, in the order they are nested. */
  private motions(node: LaidNode): { property: string; animation?: string; still?: string }[] {
    const { k } = this;
    const tracks = this.tracks(node);
    const found: { property: string; animation?: string; still?: string }[] = [];
    const same = (a: Track, b: Track) => JSON.stringify([a.loop, a.keys.map((key) => [key[0], key[2]])]) === JSON.stringify([b.loop, b.keys.map((key) => [key[0], key[2]])]);
    const joined = new Set<Track>();
    for (const track of tracks) {
      if (joined.has(track)) continue;
      const add = (property: string, set: (value: number) => string) => found.push({ property, ...this.track(track, node.delay, (v) => set(v as number)) });
      switch (track.prop) {
        case "x":
        case "y": {
          // Moving both ways at once is one straight move; otherwise each has its own element, and the path can curve.
          const other = tracks.find((t) => t !== track && !joined.has(t) && (t.prop === "x" || t.prop === "y") && t.prop !== track.prop && same(t, track));
          if (other) {
            joined.add(other);
            const [xs, ys] = (track.prop === "x" ? [track, other] : [other, track]).map((t) => t.keys as [number, number, Ease?][]);
            const pairs = { ...track, prop: "x", keys: xs.map((key, i) => [key[0], i, key[2]]) } as unknown as Track;
            found.push({ property: "translate", ...this.track(pairs, node.delay, (i) => `translate: ${n(xs[i as number][1] * k)}px ${n(ys[i as number][1] * k)}px`) });
          } else add("translate", (v) => `translate: ${track.prop === "x" ? `${n(v * k)}px 0px` : `0px ${n(v * k)}px`}`);
          break;
        }
        case "scale":
          add("scale", (v) => `scale: ${n(v)}`);
          break;
        case "scaleX":
          add("scale", (v) => `scale: ${n(v)} 1`);
          break;
        case "scaleY":
          add("scale", (v) => `scale: 1 ${n(v)}`);
          break;
        case "rotate":
          add("rotate", (v) => `rotate: ${n(v)}deg`);
          break;
        case "opacity":
          add("opacity", (v) => `opacity: ${n(v)}`);
          break;
        case "blur":
          add("filter", (v) => `filter: blur(${n(v * k)}px)`);
          break;
        case "tiltX":
          add("transform", (v) => `transform: perspective(${n(1_400 * k)}px) rotateX(${n(v)}deg)`);
          break;
        case "tiltY":
          add("transform", (v) => `transform: perspective(${n(1_400 * k)}px) rotateY(${n(v)}deg)`);
          break;
        case "reveal":
          add("clip-path", (v) => `clip-path: ${this.reveal(node, v)}`);
          break;
      }
    }
    return found;
  }

  /** How much of a layer shows, from the side it is uncovered from, with room around it for shadows and glows. */
  private reveal(node: LaidNode, v: number): string {
    const out = `-${n(120 * this.k)}px`;
    const side = (share: number) => `calc(${n((1 - v) * share)}% - ${n(v * 120 * this.k)}px)`;
    switch (node.layer.revealFrom ?? "left") {
      case "left":
        return `inset(${out} ${side(100)} ${out} ${out})`;
      case "right":
        return `inset(${out} ${out} ${out} ${side(100)})`;
      case "top":
        return `inset(${out} ${out} ${side(100)} ${out})`;
      case "bottom":
        return `inset(${side(100)} ${out} ${out} ${out})`;
      case "middle-x":
        return `inset(${out} ${side(50)} ${out} ${side(50)})`;
      case "middle-y":
        return `inset(${side(50)} ${out} ${side(50)} ${out})`;
      case "center":
        return `circle(${n(v * (Math.hypot(node.w, node.h) / 2 + 120) * this.k)}px at 50% 50%)`;
    }
  }

  // -- nodes ----------------------------------------------------------------------

  private node(node: LaidNode, parent?: LaidNode): string {
    const { k } = this;
    const { layer } = node;
    const body = this.body(node, parent);
    const outer: Rule = { left: `${n(node.x * k)}px`, top: `${n(node.y * k)}px`, width: `${n(node.w * k)}px`, height: `${n(node.h * k)}px` };
    if (layer.opacity !== undefined) outer.opacity = n(layer.opacity);
    if (layer.rotate !== undefined) outer.rotate = `${n(layer.rotate)}deg`;
    if (layer.blend) outer["mix-blend-mode"] = layer.blend;
    const origin: Rule = layer.origin ? { "transform-origin": `${n(layer.origin[0])}% ${n(layer.origin[1])}%` } : {};
    // Each element carries at most one motion of each CSS property.
    const shells: Rule[] = [{ ...outer, ...origin }];
    for (const motion of this.motions(node)) {
      let shell = shells.find((s) => !(motion.property in s) && !(`-${motion.property}` in s));
      if (!shell) shells.push((shell = { ...origin }));
      if (motion.animation) {
        shell.animation = shell.animation ? `${shell.animation}, ${motion.animation}` : motion.animation;
        shell[`-${motion.property}`] = "";
      } else if (motion.still) shell[motion.property] = motion.still.slice(motion.still.indexOf(":") + 2);
    }
    const plain = (rule: Rule): Rule => Object.fromEntries(Object.entries(rule).filter(([p]) => !p.startsWith("-") || p.startsWith("-webkit")));
    // A shape's own paint goes on its innermost element, which is the outermost when nothing nests.
    const inner = plain(shells[shells.length - 1]);
    const both = [inner.animation, body.paint.animation].filter(Boolean).join(", ");
    let html = this.element({ ...inner, ...body.paint, ...(both ? { animation: both } : {}) }, body.inside);
    for (let i = shells.length - 2; i >= 0; i--) html = this.element(plain(shells[i]), html);
    return html;
  }

  /** What a node is, apart from where it is and how it moves: declarations for its element and what is inside. */
  private body(node: LaidNode, parent?: LaidNode): { paint: Rule; inside: string } {
    const { layer } = node;
    switch (layer.type) {
      case "rect":
      case "ellipse":
        return (layer.tracks ?? []).some((t) => t.prop === "draw") ? { paint: {}, inside: this.drawnShape(node, layer) } : { paint: { ...this.surface(node, layer), ...this.recolour(node, "background-color") }, inside: "" };
      case "path":
        return { paint: {}, inside: this.path(node, layer, layer.d, layer.view) };
      case "image":
        return { paint: this.surface(node, layer), inside: this.image(node, layer, parent) };
      case "text":
        return { paint: {}, inside: this.text(node, layer) };
      case "number":
        return { paint: {}, inside: this.text(node, layer) };
      case "group":
        return { paint: { ...this.surface(node, layer), ...(layer.clip ? { overflow: "hidden" } : {}), ...this.recolour(node, "background-color") }, inside: node.children.map((c) => this.node(c, node)).join("") };
      case "repeat":
        return { paint: {}, inside: node.children.map((c) => this.node(c)).join("") };
      case "particles":
        return { paint: {}, inside: this.particles(node, layer) };
    }
  }

  private surface(node: LaidNode, layer: { fill?: Fill; stroke?: { color: Color; width: number }; shadow?: Shadow; type: string }): Rule {
    return {
      ...(layer.fill !== undefined ? this.fill(layer.fill) : {}),
      ...(layer.stroke ? { border: `${n(layer.stroke.width * this.k)}px solid ${this.color(layer.stroke.color)}` } : {}),
      ...(layer.type === "ellipse" ? { "border-radius": "50%" } : node.radius > 0 ? { "border-radius": `${n(node.radius * this.k)}px` } : {}),
      ...(layer.shadow ? { "box-shadow": this.shadow(layer.shadow) } : {}),
    };
  }

  /** A colour track, on the property that paints this layer. */
  private recolour(node: LaidNode, property: "background-color" | "color" | "stroke" | "fill"): Rule {
    const track = node.layer.tracks?.find((t) => t.prop === "color");
    if (!track) return {};
    const { animation, still } = this.track(track, node.delay, (v) => `${property}: ${this.color(v as Color)}`);
    return animation ? { animation } : { [property]: still!.slice(property.length + 2) };
  }

  /** A shape whose outline draws itself, as a path of its own size. */
  private drawnShape(node: LaidNode, layer: ShapeLayer): string {
    const { w, h } = node;
    const inset = (layer.stroke?.width ?? 0) / 2;
    const [x, y, right, bottom] = [inset, inset, Math.max(inset + 0.1, w - inset), Math.max(inset + 0.1, h - inset)];
    const r = Math.max(0, Math.min(node.radius, (right - x) / 2, (bottom - y) / 2));
    const [rx, ry] = [(right - x) / 2, (bottom - y) / 2];
    const d =
      layer.type === "ellipse"
        ? `M${n(w / 2)} ${n(y)}A${n(rx)} ${n(ry)} 0 1 1 ${n(w / 2)} ${n(bottom)}A${n(rx)} ${n(ry)} 0 1 1 ${n(w / 2)} ${n(y)}Z`
        : r > 0
          ? `M${n(x + r)} ${n(y)}H${n(right - r)}A${n(r)} ${n(r)} 0 0 1 ${n(right)} ${n(y + r)}V${n(bottom - r)}A${n(r)} ${n(r)} 0 0 1 ${n(right - r)} ${n(bottom)}H${n(x + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(bottom - r)}V${n(y + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}Z`
          : `M${n(x)} ${n(y)}H${n(right)}V${n(bottom)}H${n(x)}Z`;
    const { fill, stroke, shadow } = layer;
    return this.path(node, { type: "path", d, view: [w, h], ...(typeof fill === "string" ? { fill } : {}), ...(stroke ? { stroke } : {}), ...(shadow ? { shadow } : {}) }, d, [w, h]);
  }

  private path(node: LaidNode, layer: PathLayer, d: string, view: readonly [number, number]): string {
    const { k } = this;
    // Its stroke is as wide as it is written, whatever its own units are.
    const unit = Math.max(1e-6, Math.min((node.w * k) / view[0], (node.h * k) / view[1]));
    const draw = this.tracks(node).find((t) => t.prop === "draw");
    // Past its end by a little, so a round cap leaves no dot before the line starts.
    const drawing = draw && layer.stroke ? this.track(draw, node.delay, (v) => `stroke-dashoffset: ${n(1.02 * (1 - (v as number)))}`) : null;
    const recolour = this.recolour(node, layer.stroke ? "stroke" : "fill");
    const animation = [drawing?.animation, recolour.animation].filter(Boolean).join(", ");
    const shape = this.rule({
      fill: layer.fill ? this.color(layer.fill) : "none",
      ...(layer.stroke
        ? { stroke: this.color(layer.stroke.color), "stroke-width": n((layer.stroke.width * k) / unit), "stroke-linejoin": "round", "stroke-linecap": layer.stroke.cap ?? (draw ? "butt" : "round"), ...(drawing ? { "stroke-dasharray": "1 1.1", ...(drawing.still ? { "stroke-dashoffset": drawing.still.slice(19) } : {}) } : {}) }
        : {}),
      ...recolour,
      ...(animation ? { animation } : {}),
    });
    this.count();
    const svg = this.rule({ overflow: "visible", display: "block", ...(layer.shadow ? { filter: `drop-shadow(${this.shadow(layer.shadow)})` } : {}) });
    return `<svg class="${this.c}-b ${svg}" viewBox="0 0 ${n(view[0])} ${n(view[1])}"><path class="${shape}" d="${d}" pathLength="1"></path></svg>`;
  }

  private image(node: LaidNode, layer: ImageLayer, parent?: LaidNode): string {
    const { k } = this;
    const inner = node.layer.tracks?.filter((t) => t.prop === "zoom" || t.prop === "panX" || t.prop === "panY") ?? [];
    const src = node.image ? this.ctx.imageSrc?.(node.image) : undefined;
    const radius = layer.stroke ? Math.max(0, node.radius - layer.stroke.width) : node.radius;
    const f = layer.filter ?? {};
    const filter = [f.brightness !== undefined ? `brightness(${n(f.brightness)})` : "", f.contrast !== undefined ? `contrast(${n(f.contrast)})` : "", f.saturate !== undefined ? `saturate(${n(f.saturate)})` : "", f.grayscale !== undefined ? `grayscale(${n(Math.min(1, f.grayscale))})` : "", f.sepia !== undefined ? `sepia(${n(Math.min(1, f.sepia))})` : ""].filter(Boolean).join(" ");
    let html: string;
    if (src !== undefined) {
      const focus = node.image?.focus ?? [50, 50];
      this.count();
      html = `<img class="${this.c}-b ${this.rule({ "object-fit": layer.fit ?? "cover", "object-position": `${n(focus[0])}% ${n(focus[1])}%`, ...(filter ? { filter } : {}) })}" src="${src}" alt="">`;
    } else html = this.placeholder(node);
    for (const track of inner) {
      const { animation, still } = this.track(track, node.delay, (v) => (track.prop === "zoom" ? `scale: ${n(v as number)}` : `translate: ${track.prop === "panX" ? `${n(v as number)}% 0%` : `0% ${n(v as number)}%`}`));
      const [property, value] = (still ?? "").split(": ");
      html = this.element(animation ? { animation } : { [property]: value }, html);
    }
    const within = radius > 0 ? null : this.within(node, parent);
    return this.element({ overflow: "hidden", ...(radius > 0 ? { "border-radius": `${n(radius * k)}px` } : {}), ...(within ? { "clip-path": within } : {}) }, html);
  }

  /**
   * A picture that fills what clips it stays a pixel inside it. The browser rounds the edge of a
   * moving picture outwards in a preview shown smaller than the video, so it would stand out as a
   * bright line beside whatever covers it. An edge of the video itself is left alone.
   */
  private within(node: LaidNode, parent?: LaidNode): string | null {
    if (parent?.layer.type !== "group" || !parent.layer.clip) return null;
    const canvas = { w: this.ctx.canvas.width / this.k, h: this.ctx.canvas.height / this.k };
    const meets = (a: number, b: number) => Math.abs(a - b) < 0.5;
    const sides = [
      meets(node.y, 0) && parent.y > 0.5,
      meets(node.x + node.w, parent.w) && parent.x + parent.w < canvas.w - 0.5,
      meets(node.y + node.h, parent.h) && parent.y + parent.h < canvas.h - 0.5,
      meets(node.x, 0) && parent.x > 0.5,
    ];
    return sides.some(Boolean) ? `inset(${sides.map((s) => (s ? "1px" : "0px")).join(" ")})` : null;
  }

  /** What stands for a picture nobody has chosen yet: the graphic's own colours and a plain portrait. */
  private placeholder(node: LaidNode): string {
    const size = Math.min(node.w, node.h) * this.k;
    this.count();
    const mark = this.rule({ left: `${n((node.w * this.k - size) / 2)}px`, top: "auto", bottom: "0", width: `${n(size)}px`, height: `${n(size)}px` });
    const shape = this.rule({ fill: this.color("$text"), opacity: "0.22" });
    return this.element({ "background-image": `linear-gradient(160deg, ${this.color("$secondary")} 0%, ${this.color("$primary")} 100%)` }, `<svg class="${this.c}-b ${mark}" viewBox="0 0 100 100"><path class="${shape}" d="M50 20A17 17 0 1 1 50 54A17 17 0 1 1 50 20ZM14 100C14 76 30 62 50 62C70 62 86 76 86 100Z" pathLength="1"></path></svg>`);
  }

  // -- text -----------------------------------------------------------------------

  private text(node: LaidNode, layer: TextLayer | NumberLayer): string {
    const { k } = this;
    const text = node.text!;
    const line = text.size * text.lineHeight * k;
    const gradient = typeof layer.color === "string" ? null : this.fill(layer.color);
    const rule: Rule = {
      top: `${n(text.top * k)}px`,
      height: "auto",
      "font-family": MOTION_FONTS[text.face.font].css,
      "font-weight": String(nearestWeight(text.face.font, text.face.weight)),
      "font-size": `${n(text.size * k)}px`,
      "line-height": `${n(line)}px`,
      "letter-spacing": `${n(text.face.tracking)}em`,
      "text-align": text.align,
      "white-space": "pre",
      color: typeof layer.color === "string" ? this.color(layer.color) : "transparent",
      ...(layer.shadow ? { "text-shadow": this.shadow(layer.shadow) } : {}),
      ...(gradient ? {} : this.recolour(node, "color")),
    };
    const inked: Rule = gradient ? { ...gradient, "-webkit-background-clip": "text", "background-clip": "text" } : {};
    if (layer.type === "number" && layer.count && text.counted) return this.element(rule, this.counting(node, layer, text, line, inked));
    const { reveal, exit } = layer.type === "text" ? layer : {};
    const by = finest(reveal, exit, text.lines);
    const units = by === "block" ? 1 : by === "line" ? text.lines.length : text.lines.reduce((sum, l) => sum + (by === "word" ? l.split(" ").length : Array.from(l.replace(/ /g, "")).length), 0);
    let at = 0;
    const unit = (content: string, tag: "div" | "span"): string => {
      const i = at++;
      const animation = [this.enter(node, reveal, by, i, units, line), this.leave(node, exit, by, i, units, line)].filter(Boolean).join(", ");
      const own: Rule = { ...(tag === "span" ? { display: "inline-block", "white-space": "pre" } : { width: "100%" }), ...inked, ...(animation ? { animation } : {}) };
      this.count();
      return `<${tag} class="${this.rule(own)}">${content}</${tag}>`;
    };
    this.plainLine();
    const masked = [reveal, exit].some((m) => m?.effect === "mask");
    const lines = text.lines.map((l) => {
      const words = l.split(" ");
      const inside =
        by === "word"
          ? words.map((w) => unit(escapeHtml(w), "span")).join(" ")
          : by === "letter"
            ? words.map((w) => Array.from(w).map((ch) => unit(escapeHtml(ch), "span")).join("")).join(" ")
            : by === "line"
              ? unit(escapeHtml(l), "div")
              : escapeHtml(l);
      if (!masked || by === "block") return `<div class="${this.c}-l">${inside}</div>`;
      // Hides what has not risen into its line, with room for tails and overhangs.
      this.count();
      return `<div class="${this.rule({ overflow: "hidden", padding: "0.16em 0.4em", margin: "-0.16em -0.4em" })}">${inside}</div>`;
    });
    if (by !== "block") return this.element(rule, lines.join(""));
    const whole = unit(lines.join(""), "div");
    return this.element({ ...rule, ...(masked ? { overflow: "hidden", padding: "0.16em 0.4em", margin: "-0.16em -0.4em", "box-sizing": "content-box" } : {}) }, whole);
  }

  private lineRule = false;
  private plainLine(): void {
    if (this.lineRule) return;
    this.lineRule = true;
    this.css.push(`.${this.c}-l { width: 100% }`);
  }

  private enter(node: LaidNode, motion: TextMotion | undefined, by: TextMotion["by"], i: number, units: number, line: number): string {
    if (!motion) return "";
    const from = motion.at + (units > 1 && by !== "block" ? (motion.over * i) / (units - 1) : 0);
    const [start, end] = [this.time.later(from, node.delay), this.time.later(from + motion.duration, node.delay)];
    const { hidden, shown } = states(motion.effect, -1, line);
    return this.animate([{ at: start, set: hidden }, { at: Math.max(end, start + 0.001), set: shown, ease: motion.effect === "type" ? "hold" : (motion.ease ?? (motion.effect === "pop" ? "out-back" : "out")) }], "both");
  }

  private leave(node: LaidNode, motion: TextMotion | undefined, by: TextMotion["by"], i: number, units: number, line: number): string {
    if (!motion) return "";
    const from = motion.at + (units > 1 && by !== "block" ? (motion.over * i) / (units - 1) : 0);
    const [start, end] = [this.time.later(from, node.delay), this.time.later(from + motion.duration, node.delay)];
    const { hidden, shown } = states(motion.effect, 1, line);
    return this.animate([{ at: start, set: shown }, { at: Math.max(end, start + 0.001), set: hidden, ease: motion.effect === "type" ? "hold" : (motion.ease ?? "in") }], "forwards");
  }

  /** A number counting up: the moments it passes, each shown in turn. */
  private counting(node: LaidNode, layer: NumberLayer, text: LaidText, line: number, inked: Rule): string {
    const { at, duration, ease } = layer.count!;
    const start = this.time.later(at, node.delay);
    const end = Math.max(start + 0.05, this.time.later(at + duration, node.delay));
    const steps = Math.max(2, Math.min(30, Math.round((end - start) * 15)));
    const moments: { from: number; shown: string }[] = [];
    for (let i = 0; i <= steps; i++) {
      const share = progress(ease, i / steps);
      const shown = i === steps ? text.counted!(1) : text.counted!(Math.max(0, Math.min(0.9999, share)));
      if (moments.at(-1)?.shown !== shown) moments.push({ from: start + ((end - start) * i) / steps, shown });
    }
    return moments
      .map(({ from, shown }, i) => {
        const until = moments[i + 1]?.from;
        // The first stands before it starts and the last after it ends.
        const window: Rule = i === 0 && until === undefined ? {} : { opacity: "0", animation: this.animate([{ at: i === 0 ? this.time.at(0) : from, set: "opacity: 1" }, { at: until ?? from + 0.001, set: "opacity: 1", ease: "linear" }], until === undefined ? "forwards" : "none") };
        return this.element({ height: `${n(line)}px`, ...window }, `<div class="${this.rule(Object.keys(inked).length > 0 ? inked : { width: "100%" })}">${escapeHtml(shown)}</div>`);
      })
      .join("");
  }

  // -- particles --------------------------------------------------------------------

  private particles(node: LaidNode, layer: ParticlesLayer): string {
    const { k } = this;
    const random = generator(layer.seed ?? 7);
    const between = (a: number, b: number) => a + (b - a) * random();
    return Array.from({ length: layer.count }, (_, i) => {
      const size = between(...layer.size) * k;
      const life = between(...layer.life);
      const opacity = (layer.opacityMax ?? 0.8) * between(0.45, 1);
      const x = layer.drift.x + between(-1, 1) * layer.drift.spread;
      const y = layer.drift.y + between(-1, 1) * layer.drift.spread;
      // Already on their way when the graphic starts, so it never opens on an empty air.
      const begin = this.time.later(0, node.delay) - life * random();
      const animation = this.animate(
        [
          { at: begin, set: "translate: 0px 0px; opacity: 0" },
          { at: begin + life * 0.25, set: `translate: ${n(x * k * 0.25)}px ${n(y * k * 0.25)}px; opacity: ${n(opacity)}`, ease: "linear" },
          { at: begin + life * 0.7, set: `translate: ${n(x * k * 0.7)}px ${n(y * k * 0.7)}px; opacity: ${n(opacity)}`, ease: "linear" },
          { at: begin + life, set: `translate: ${n(x * k)}px ${n(y * k)}px; opacity: 0`, ease: "linear" },
        ],
        "both",
        true
      );
      const streak = layer.shape === "streak";
      // Spread by steps that never line up: chance alone leaves clumps and holes.
      return this.element(
        {
          left: `${n(((i * 0.7549 + random() * 0.12) % 1) * 100)}%`, top: `${n(((i * 0.5698 + random() * 0.12) % 1) * 100)}%`, width: `${n(size)}px`, height: `${n(streak ? Math.max(1, size / 12) : size)}px`,
          "background-color": this.color(layer.colors[i % layer.colors.length]), ...(layer.shape === "circle" || layer.shape === undefined || streak ? { "border-radius": streak ? "999px" : "50%" } : {}),
          ...(streak ? { rotate: `${n((Math.atan2(y, x) * 180) / Math.PI)}deg` } : {}), animation,
        },
        ""
      );
    }).join("");
  }
}

/** The part both motions of a text can be cut into; letters only while there are few enough to move each. */
function finest(reveal: TextMotion | undefined, exit: TextMotion | undefined, lines: readonly string[]): TextMotion["by"] {
  const order: TextMotion["by"][] = ["block", "line", "word", "letter"];
  const by = [reveal, exit].reduce<TextMotion["by"]>((best, m) => (m && order.indexOf(m.by) > order.indexOf(best) ? m.by : best), "block");
  return by === "letter" && lines.join("").length > 90 ? "word" : by;
}

/** Declarations of a part before it has come (or, with `way` 1, after it has gone) and in its place. */
function states(effect: TextMotion["effect"], way: 1 | -1, line: number): { hidden: string; shown: string } {
  const move = (x: number, y: number) => `translate: ${n(x * line)}px ${n(y * line)}px`;
  switch (effect) {
    case "rise":
      return { hidden: `opacity: 0; ${move(0, -way * 0.6)}`, shown: `opacity: 1; ${move(0, 0)}` };
    case "drop":
      return { hidden: `opacity: 0; ${move(0, way * 0.6)}`, shown: `opacity: 1; ${move(0, 0)}` };
    case "slide":
      return { hidden: `opacity: 0; ${move(way * 0.8, 0)}`, shown: `opacity: 1; ${move(0, 0)}` };
    case "mask":
      return { hidden: move(0, -way * 1.35), shown: move(0, 0) };
    case "blur":
      return { hidden: `opacity: 0; filter: blur(${n(line * 0.25)}px)`, shown: "opacity: 1; filter: blur(0px)" };
    case "scale":
      return { hidden: "opacity: 0; scale: 0.7", shown: "opacity: 1; scale: 1" };
    case "pop":
      return { hidden: "opacity: 0; scale: 0.2", shown: "opacity: 1; scale: 1" };
    default:
      return { hidden: "opacity: 0", shown: "opacity: 1" };
  }
}

/** How far a count has come at a share of its time; named curves are close enough by a power. */
function progress(ease: Ease | undefined, t: number): number {
  if (ease === "linear") return t;
  if (ease === "in" || ease === "in-strong") return t ** 3;
  if (ease === "in-out" || ease === "in-out-strong" || ease === "sine") return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
  return 1 - (1 - t) ** 3;
}

/** The same numbers for the same seed on every computer (mulberry32). */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
