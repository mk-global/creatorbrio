/**
 * Draws a design (#614). The one place that says what a thumbnail looks like:
 * the editor, the previews and the export all show this markup, laid out at
 * 1280 by 720 and only scaled, so what is exported is what was seen. Every
 * value was read by `design.ts`, and is written here as a number, a colour or
 * escaped text. Pure.
 */
import { CANVAS, type Colour, type Design, type DrawingLayer, type DrawnItem, type Effects, type Layer, type LightLayer, type Paint, type PictureLayer, type ShapeLayer, type TextLayer } from "./design";

export interface DrawOptions {
  /** Where a picture of the project is found. */
  address: (picture: string) => string;
  /** Unlike that of any other design on the same page. */
  prefix: string;
  /** Shows where a picture is still wanted; an export leaves it out. */
  wanting?: boolean;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const n = (v: number): string => String(Math.round(v * 1000) / 1000);
const px = (v: number): string => `${n(v)}px`;
/** A colour with some of its strength taken away. */
const faint = (c: Colour, strength: number): string => {
  const alpha = (c.length === 9 ? parseInt(c.slice(7), 16) / 255 : 1) * (strength / 100);
  return `rgba(${parseInt(c.slice(1, 3), 16)},${parseInt(c.slice(3, 5), 16)},${parseInt(c.slice(5, 7), 16)},${n(alpha)})`;
};

const cssPaint = (p: Paint): string => (typeof p === "string" ? p : "from" in p ? `linear-gradient(${n(p.angle)}deg,${p.from},${p.to})` : `radial-gradient(circle at ${n(p.at[0])}% ${n(p.at[1])}%,${p.centre},${p.edge} ${n(p.reach)}%)`);

export function drawDesign(design: Design, options: DrawOptions): string {
  return `<div style="all:initial;display:block;position:relative;width:${CANVAS.width}px;height:${CANVAS.height}px;overflow:hidden;isolation:isolate;background:${cssPaint(design.ground)};font-synthesis:none;-webkit-font-smoothing:antialiased">${drawParts(design, options)
    .map(({ id, html }) => `<div data-part="${id}" style="display:contents">${html}</div>`)
    .join("")}</div>`;
}

/** Each layer's own markup, so that a page can renew only what was changed. */
export const drawParts = (design: Design, options: DrawOptions): { id: string; html: string }[] => design.layers.map((l) => ({ id: l.id, html: drawLayer(l, options) }));
export const drawGround = (design: Design): string => cssPaint(design.ground);

function drawLayer(layer: Layer, options: DrawOptions): string {
  if (layer.hidden) return "";
  const w = (layer.w / 100) * CANVAS.width;
  const h = (layer.h / 100) * CANVAS.height;
  const inside = body(layer, w, h, options);
  if (!inside) return "";
  const id = `${options.prefix}-${layer.id}`;
  const around = effectsOf(layer, id);
  const style = [
    "position:absolute;display:block;box-sizing:border-box",
    `left:${px((layer.x / 100) * CANVAS.width)}`,
    `top:${px((layer.y / 100) * CANVAS.height)}`,
    `width:${px(w)}`,
    `height:${px(h)}`,
    ...(layer.turn ? [`transform:rotate(${n(layer.turn)}deg)`] : []),
    ...(layer.opacity !== undefined ? [`opacity:${n(layer.opacity / 100)}`] : []),
    ...(layer.blend ? [`mix-blend-mode:${layer.blend}`] : []),
    ...(around ? [`filter:url(#${id}-around)`] : []),
  ].join(";");
  return `${around}<div data-layer="${layer.id}" style="${style}">${inside}</div>`;
}

function body(layer: Layer, w: number, h: number, options: DrawOptions): string {
  switch (layer.kind) {
    case "picture":
      return picture(layer, options);
    case "text":
      return text(layer);
    case "shape":
      return shape(layer, w, h, `${options.prefix}-${layer.id}`);
    case "light":
      return light(layer);
    case "drawing":
      return drawing(layer, `${options.prefix}-${layer.id}`);
  }
}

const filter = (id: string, inside: string, room: number): string =>
  `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="${id}" filterUnits="objectBoundingBox" x="${-room}" y="${-room}" width="${1 + 2 * room}" height="${1 + 2 * room}" color-interpolation-filters="sRGB">${inside}</filter></svg>`;

/**
 * Outline, glow and shadow around whatever the layer shows. The outline is the
 * layer's shape blurred and cut off again, which gives round, even edges
 * where growing the shape would give square ones.
 */
function effectsOf({ outline, shadow, glow }: Effects, id: string): string {
  if (!outline && !shadow && !glow) return "";
  const parts: string[] = [];
  const stack: string[] = [];
  let shape = "SourceAlpha";
  if (outline) {
    const slope = 14;
    // Where a straight edge, blurred by its width, has fallen to at that distance.
    parts.push(
      `<feGaussianBlur in="SourceAlpha" stdDeviation="${n(outline.width)}" result="spread"/>`,
      `<feComponentTransfer in="spread" result="grown"><feFuncA type="linear" slope="${slope}" intercept="${n(0.5 - 0.1587 * slope)}"/></feComponentTransfer>`,
      `<feMerge result="shape"><feMergeNode in="grown"/><feMergeNode in="SourceAlpha"/></feMerge>`,
      `<feFlood flood-color="${faint(outline.colour, 100)}"/><feComposite in2="shape" operator="in" result="outline"/>`
    );
    shape = "shape";
  }
  if (glow) {
    parts.push(
      `<feGaussianBlur in="${shape}" stdDeviation="${n(glow.size / 2)}" result="halo"/>`,
      `<feComponentTransfer in="halo" result="bright"><feFuncA type="linear" slope="1.8"/></feComponentTransfer>`,
      `<feFlood flood-color="${faint(glow.colour, glow.strength)}"/><feComposite in2="bright" operator="in" result="glow"/>`
    );
    stack.push("glow");
  }
  if (shadow) {
    parts.push(
      `<feGaussianBlur in="${shape}" stdDeviation="${n(shadow.blur / 2)}" result="soft"/><feOffset in="soft" dx="${n(shadow.x)}" dy="${n(shadow.y)}" result="moved"/>`,
      `<feFlood flood-color="${faint(shadow.colour, shadow.strength)}"/><feComposite in2="moved" operator="in" result="shadow"/>`
    );
    stack.push("shadow");
  }
  if (outline) stack.push("outline");
  return filter(`${id}-around`, `${parts.join("")}<feMerge>${[...stack, "SourceGraphic"].map((s) => `<feMergeNode in="${s}"/>`).join("")}</feMerge>`, 0.6);
}

function picture(layer: PictureLayer, options: DrawOptions): string {
  const corners = layer.round ? `border-radius:${layer.round >= 999 ? "50%" : px(layer.round)};` : "";
  if (!layer.picture) {
    if (!options.wanting) return "";
    return `<div style="position:absolute;inset:0;box-sizing:border-box;border:3px dashed #ffffff;outline:3px dashed #000000;outline-offset:-3px;${corners}background:rgba(120,126,134,.55);display:flex;align-items:center;justify-content:center;padding:16px;text-align:center;font:600 24px/1.25 Inter,Helvetica,sans-serif;color:#ffffff;text-shadow:0 1px 3px #000000">${esc(layer.wanted ?? "A picture belongs here")}</div>`;
  }
  const id = `${options.prefix}-${layer.id}-look`;
  const { brightness = 100, contrast = 100, saturation = 100, warmth = 0, blur = 0, tint, fade } = layer;
  const looks = [
    ...(warmth || tint ? [`url(#${id})`] : []),
    ...(brightness !== 100 ? [`brightness(${n(brightness / 100)})`] : []),
    ...(contrast !== 100 ? [`contrast(${n(contrast / 100)})`] : []),
    ...(saturation !== 100 ? [`saturate(${n(saturation / 100)})`] : []),
    ...(blur ? [`blur(${px(blur)})`] : []),
  ];
  const warm = warmth / 250;
  const look =
    warmth || tint
      ? filter(
          id,
          `<feColorMatrix type="matrix" values="${n(1 + warm)} 0 0 0 0 0 1 0 0 0 0 0 ${n(1 - warm)} 0 0 0 0 0 1 0" result="base"/>${tint ? `<feFlood flood-color="${faint(tint.colour, tint.strength)}"/><feComposite in2="base" operator="in" result="tint"/><feBlend in="tint" in2="base" mode="color"/>` : ""}`,
          0
        )
      : "";
  const sides = fade ? Object.entries(fade).map(([side, far]) => `linear-gradient(to ${{ left: "right", right: "left", top: "bottom", bottom: "top" }[side]},transparent,#000 ${n(far)}%)`) : [];
  const mask = sides.length > 0 ? `mask-image:${sides.join(",")};mask-composite:intersect;` : "";
  const moves = [...(layer.zoom > 1 ? [`scale(${n(layer.zoom)})`] : []), ...(layer.flip ? ["scaleX(-1)"] : [])];
  // A blurred picture is laid out a little larger, so its edges do not fade where the layer ends.
  const over = blur && layer.fit === "cover" ? blur * 2 : 0;
  const at = `${n(layer.flip ? 100 - layer.at[0] : layer.at[0])}% ${n(layer.at[1])}%`;
  const image = `<img alt="" draggable="false" decoding="sync" src="${esc(options.address(layer.picture))}" style="display:block;position:absolute;left:${px(-over)};top:${px(-over)};width:calc(100% + ${px(over * 2)});height:calc(100% + ${px(over * 2)});max-width:none;border:0;object-fit:${layer.fit};object-position:${n(layer.at[0])}% ${n(layer.at[1])}%;${moves.length > 0 ? `transform:${moves.join(" ")};transform-origin:${layer.zoom > 1 ? at : "50% 50%"};` : ""}${looks.length > 0 ? `filter:${looks.join(" ")};` : ""}">`;
  return `${look}<div style="position:absolute;inset:0;${layer.fit === "cover" || layer.zoom > 1 ? "overflow:hidden;" : ""}${corners}${mask}">${image}</div>`;
}

function text(layer: TextLayer): string {
  // Words taken away are shown as nothing, their ground with them.
  if (!layer.text.trim()) return "";
  const { box } = layer;
  const line = [
    `font-family:'${layer.font}',Inter,Helvetica,sans-serif`,
    `font-weight:${layer.weight}`,
    `font-size:${px(layer.size)}`,
    `line-height:${n(layer.line)}`,
    `color:${layer.colour}`,
    `text-align:${layer.align}`,
    `letter-spacing:${n((layer.spacing ?? 0) / 1000)}em`,
    "white-space:pre-wrap;overflow-wrap:normal;word-break:normal;font-kerning:normal;width:100%",
    ...(layer.caps ? ["text-transform:uppercase"] : []),
    ...(layer.italic ? ["font-style:italic;font-synthesis:style"] : []),
  ].join(";");
  const ground = box ? `background:${box.colour};padding:${px(box.pad * 0.5)} ${px(box.pad)};border-radius:${px(box.round)};-webkit-box-decoration-break:clone;box-decoration-break:clone;` : "";
  const at = { top: "flex-start", middle: "center", bottom: "flex-end" }[layer.valign];
  return `<div style="position:absolute;inset:0;display:flex;flex-direction:column;justify-content:${at}"><div style="${line}"><span data-words style="${ground}">${marked(layer)}</span></div></div>`;
}

/** The words, with those that have a colour of their own. */
function marked({ text: said, marks = [] }: TextLayer): string {
  const found = marks
    .flatMap(({ words, colour }) => {
      // Line breaks inside the marked words do not matter.
      const pattern = words.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
      const hit = new RegExp(pattern, "i").exec(said);
      return hit ? [{ from: hit.index, to: hit.index + hit[0].length, colour }] : [];
    })
    .sort((a, b) => a.from - b.from);
  let html = "";
  let done = 0;
  for (const { from, to, colour } of found) {
    if (from < done) continue;
    html += `${esc(said.slice(done, from))}<span style="color:${colour}">${esc(said.slice(from, to))}</span>`;
    done = to;
  }
  return html + esc(said.slice(done));
}

/** A paint for SVG: the value to use and the definition it needs. */
function svgPaint(p: Paint | null | undefined, id: string): [string, string] {
  if (!p) return ["none", ""];
  if (typeof p === "string") return [faint(p, 100), ""];
  if ("from" in p) {
    const turn = ((p.angle - 90) * Math.PI) / 180;
    const [dx, dy] = [Math.cos(turn) / 2, Math.sin(turn) / 2];
    return [`url(#${id})`, `<linearGradient id="${id}" x1="${n(0.5 - dx)}" y1="${n(0.5 - dy)}" x2="${n(0.5 + dx)}" y2="${n(0.5 + dy)}"><stop offset="0" stop-color="${faint(p.from, 100)}"/><stop offset="1" stop-color="${faint(p.to, 100)}"/></linearGradient>`];
  }
  return [`url(#${id})`, `<radialGradient id="${id}" cx="${n(p.at[0] / 100)}" cy="${n(p.at[1] / 100)}" r="${n(p.reach / 100)}"><stop offset="0" stop-color="${faint(p.centre, 100)}"/><stop offset="1" stop-color="${faint(p.edge, 100)}"/></radialGradient>`];
}

const svg = (w: number, h: number, inside: string, mirrored = false): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(w)} ${n(h)}" style="position:absolute;inset:0;display:block;width:100%;height:100%;overflow:visible${mirrored ? ";transform:scaleX(-1)" : ""}">${inside}</svg>`;

function shape(layer: ShapeLayer, w: number, h: number, id: string): string {
  const [fill, defs] = svgPaint(layer.fill, `${id}-fill`);
  const line = layer.stroke ? faint(layer.stroke, 100) : null;
  const t = layer.width;
  const stroked = line && t > 0 ? ` stroke="${line}" stroke-width="${n(t)}"` : "";
  // What is only a line takes its colour from the stroke, or from the fill without one.
  const ink = line ?? fill;
  const strokes = `fill="none" stroke="${ink}" stroke-width="${n(Math.max(1, t))}" stroke-linecap="round" stroke-linejoin="round"`;
  const i = stroked ? t / 2 : 0;
  const head = Math.max(t * 2.6, 14);
  const inside = ((): string => {
    switch (layer.shape) {
      case "rect":
        return `<rect x="${n(i)}" y="${n(i)}" width="${n(Math.max(0, w - 2 * i))}" height="${n(Math.max(0, h - 2 * i))}" rx="${n(Math.min(layer.round ?? 0, w / 2, h / 2))}" fill="${fill}"${stroked}/>`;
      case "ellipse":
        return `<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(Math.max(0, w / 2 - i))}" ry="${n(Math.max(0, h / 2 - i))}" fill="${fill}"${stroked}/>`;
      case "ring":
        return `<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(Math.max(0, w / 2 - t / 2))}" ry="${n(Math.max(0, h / 2 - t / 2))}" ${strokes}/>`;
      case "line":
        return `<path d="M${n(t / 2)} ${n(h / 2)}L${n(w - t / 2)} ${n(h / 2)}" ${strokes}/>`;
      case "arrow":
        return `<path d="M${n(t / 2)} ${n(h / 2)}L${n(w - head * 0.8)} ${n(h / 2)}" ${strokes}/><path d="M${n(w)} ${n(h / 2)}L${n(w - head * 1.25)} ${n(h / 2 - head * 0.85)}L${n(w - head * 1.25)} ${n(h / 2 + head * 0.85)}Z" fill="${ink}"/>`;
      case "curved_arrow": {
        // From the lower left over the top to the right, its head along the end of the curve.
        const [cx, cy, ex, ey] = [w * 0.55, -h * 0.25, w - head * 0.5, h * 0.72];
        const turn = (Math.atan2(ey - cy, ex - cx) * 180) / Math.PI;
        return `<path d="M${n(t / 2)} ${n(h - t / 2)}Q${n(cx)} ${n(cy)} ${n(ex)} ${n(ey)}" ${strokes}/><path d="M${n(head * 1.2)} 0L${n(-head * 0.3)} ${n(-head * 0.85)}L${n(-head * 0.3)} ${n(head * 0.85)}Z" transform="translate(${n(ex)} ${n(ey)}) rotate(${n(turn)})" fill="${ink}"/>`;
      }
      case "cross":
        return `<path d="M${n(t / 2)} ${n(t / 2)}L${n(w - t / 2)} ${n(h - t / 2)}M${n(w - t / 2)} ${n(t / 2)}L${n(t / 2)} ${n(h - t / 2)}" ${strokes}/>`;
      case "check":
        return `<path d="M${n(t / 2)} ${n(h * 0.55)}L${n(w * 0.38)} ${n(h - t / 2)}L${n(w - t / 2)} ${n(t / 2)}" ${strokes}/>`;
      case "triangle":
        return `<path d="M${n(w / 2)} ${n(i)}L${n(w - i)} ${n(h - i)}L${n(i)} ${n(h - i)}Z" fill="${fill}"${stroked} stroke-linejoin="round"/>`;
      case "burst": {
        const points = Array.from({ length: 32 }, (_, k) => {
          const far = k % 2 === 0 ? 0.5 : 0.38;
          const a = (k / 32) * 2 * Math.PI - Math.PI / 2;
          return `${n(w / 2 + Math.cos(a) * far * w)} ${n(h / 2 + Math.sin(a) * far * h)}`;
        });
        return `<path d="M${points.join("L")}Z" fill="${fill}"${stroked} stroke-linejoin="round"/>`;
      }
    }
  })();
  return svg(w, h, `${defs ? `<defs>${defs}</defs>` : ""}${inside}`, layer.flip);
}

function light({ light: kind, colour, strength, angle, reach, at }: LightLayer): string {
  const full = faint(colour, strength);
  const none = faint(colour, 0);
  const centre = `${n(at[0])}% ${n(at[1])}%`;
  const ground = {
    side: `linear-gradient(${n(angle)}deg,${full},${none} ${n(reach)}%)`,
    glow: `radial-gradient(circle at ${centre},${full},${none} ${n(reach)}%)`,
    vignette: `radial-gradient(ellipse at ${centre},${none} ${n(Math.max(0, 100 - reach))}%,${full} 100%)`,
    rays: `repeating-conic-gradient(from ${n(angle)}deg at ${centre},${full} 0deg 7.5deg,${none} 7.5deg 15deg)`,
    dots: `radial-gradient(circle,${full} 28%,${none} 31%) 0 0/${px(4 + reach / 4)} ${px(4 + reach / 4)}`,
    grid: `linear-gradient(${full} 2px,${none} 2px) 0 0/${px(20 + reach)} ${px(20 + reach)},linear-gradient(90deg,${full} 2px,${none} 2px) 0 0/${px(20 + reach)} ${px(20 + reach)}`,
  }[kind];
  return `<div style="position:absolute;inset:0;background:${ground}"></div>`;
}

function drawing(layer: DrawingLayer, id: string): string {
  const defs: string[] = [];
  const items = layer.items.map((item, i) => {
    const [fill, def] = svgPaint(item.fill, `${id}-${i}`);
    if (def) defs.push(def);
    const one = drawnItem(item, fill);
    const { repeat } = item;
    if (!repeat) return one;
    const [ax, ay] = repeat.about ?? [0, 0];
    return Array.from({ length: repeat.times }, (_, k) => `<g transform="translate(${n((repeat.dx ?? 0) * k)} ${n((repeat.dy ?? 0) * k)}) rotate(${n((repeat.turn ?? 0) * k)} ${n(ax)} ${n(ay)})">${one}</g>`).join("");
  });
  return svg(layer.paper[0], layer.paper[1], `${defs.length > 0 ? `<defs>${defs.join("")}</defs>` : ""}${items.join("")}`);
}

function drawnItem(item: DrawnItem, fill: string): string {
  const { x = 0, y = 0, w = 0, h = 0 } = item;
  const [left, top, wide, high] = [Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h)];
  const look = `fill="${item.form === "line" ? "none" : fill}"${item.stroke ? ` stroke="${faint(item.stroke, 100)}" stroke-width="${n(item.width ?? 4)}" stroke-linecap="round" stroke-linejoin="round"` : ""}${item.opacity !== undefined ? ` opacity="${n(item.opacity / 100)}"` : ""}`;
  // A path turns about the middle of what it draws, the others about the middle of their box.
  const turn = item.turn ? (item.form === "path" ? ` style="transform-box:fill-box;transform-origin:center;transform:rotate(${n(item.turn)}deg)"` : ` transform="rotate(${n(item.turn)} ${n(x + w / 2)} ${n(y + h / 2)})"`) : "";
  switch (item.form) {
    case "path":
      return `<path d="${esc(item.d ?? "")}" ${look}${turn}/>`;
    case "circle": {
      const r = Math.min(wide, high || wide) / 2;
      return `<circle cx="${n(left + wide / 2)}" cy="${n(top + (high || wide) / 2)}" r="${n(r)}" ${look}${turn}/>`;
    }
    case "ellipse":
      return `<ellipse cx="${n(left + wide / 2)}" cy="${n(top + high / 2)}" rx="${n(wide / 2)}" ry="${n(high / 2)}" ${look}${turn}/>`;
    case "rect":
      return `<rect x="${n(left)}" y="${n(top)}" width="${n(wide)}" height="${n(high)}" rx="${n(Math.min(item.round ?? 0, wide / 2, high / 2))}" ${look}${turn}/>`;
    case "line":
      return `<path d="M${n(x)} ${n(y)}L${n(x + w)} ${n(y + h)}" ${look}${turn}/>`;
  }
}
