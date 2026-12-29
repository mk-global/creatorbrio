/**
 * The overlay document (#144, ADR decision 3): one script-free HTML document
 * that draws every caption and graphic of a render plan, timed by the CSS
 * variable `--t`. The export browser loads it from `OVERLAY_ORIGIN` with page
 * JavaScript off and seeks `document.getAnimations()`; the Studio preview
 * shows the same document in `<iframe sandbox="">` with `--t` set and every
 * animation paused (`previewOverlayAt`). The two targets differ only in where
 * the bundled fonts come from and in the preview's meta CSP.
 *
 * The document is built from capability output only, never from user markup.
 * Each capability's CSS and HTML is checked after emission (`assertSafeCss`,
 * `assertSafeHtml`) and a violation fails the render rather than shipping a
 * document the renderer was not designed to load.
 */
import { createHash } from "node:crypto";

import type { CapabilityCatalog, ClipFrame, Emitted } from "@/lib/video/capabilities/types";
import { showWindow } from "@/lib/video/capabilities/emit";
import { safeZoneFor } from "@/lib/video/capabilities/safe-zone";
import { MOTION_FONTS, type MotionFontId } from "@/lib/video/motion/fonts";
import type { FontAsset, OverlayDocument, OverlayPicture } from "./execute-types";
import { RenderFailure } from "./execute-types";
import { bundledFace, BUNDLED_FACES, bundledFonts, familyFaces, graphicFonts, OVERLAY_FONT_CSS } from "./fonts";
import { PREVIEW_META, PREVIEW_PICTURES_META, TIME_RULE } from "./overlay-time";
import type { GraphicPlacement, RenderPlan } from "./plan";

export { overlayTimeSeconds, PREVIEW_OVERLAY_CSP, previewOverlayAt } from "./overlay-time";

/** The synthetic origin the export browser loads the document from; nothing is ever fetched from the network. */
export const OVERLAY_ORIGIN = "https://overlay.creatorbrio.invalid";
export const OVERLAY_PATH = "/overlay.html";
/** The Content-Security-Policy header the export renderer sends with the document: inline styles and same-origin fonts only. */
export const EXPORT_OVERLAY_CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'";
/**
 * The same for a document whose motion graphics show pictures (#528), which come from memory.
 * Only their own folder: with the whole origin allowed, the browser also asks for a site icon.
 */
export const EXPORT_PICTURES_CSP = `${EXPORT_OVERLAY_CSP}; img-src ${OVERLAY_ORIGIN}/pictures/`;

const pictureKey = (ref: { mediaId: string; frameUs?: number }) => `${ref.mediaId}@${ref.frameUs ?? ""}`;
/** Where an export document finds a picture: its own hash, so nothing else can stand in for it. */
export const picturePath = (picture: Pick<OverlayPicture, "sha256" | "type">) => `/pictures/${picture.sha256}.${picture.type === "image/png" ? "png" : "jpg"}`;

export interface OverlayOptions {
  catalog: CapabilityCatalog;
  /** The overlay's own font (`bundledFonts()`) and the families its graphics use, each face once (`overlayFonts()`). */
  fonts: readonly FontAsset[];
  target: "export" | "preview";
  /** The pictures its motion graphics show (#528). One that is missing is drawn as the graphic's own stand-in in a preview, and refused in an export. */
  pictures?: readonly OverlayPicture[];
  /** Draws a missing picture as the stand-in in an export document too: for the moments a graphic's designer looks at, which are never exported. */
  standIns?: boolean;
  /** A document of motion graphics alone, which carries only the fonts they use: the library's previews. */
  graphicsOnly?: boolean;
}

/** The families a plan's graphics use beside the overlay's own font (#528). */
function familiesOf(plan: Pick<RenderPlan, "graphics" | "canvas">, catalog: CapabilityCatalog): Set<MotionFontId> {
  const families = new Set<MotionFontId>();
  for (const g of plan.graphics) {
    const def = catalog.get(g.capability.id, g.capability.version);
    if (!def?.fonts) continue;
    const parsed = def.parse(g.capability.params, { durationFrames: g.durationFrames, fps: plan.canvas.fps, canvas: plan.canvas });
    if (parsed.ok) for (const id of def.fonts(parsed.value)) families.add(id);
  }
  return families;
}

/** The fonts a plan's document needs: the overlay's own, always, and what its motion graphics use. */
export async function overlayFonts(plan: Pick<RenderPlan, "graphics" | "canvas">, catalog: CapabilityCatalog, graphicsOnly = false): Promise<readonly FontAsset[]> {
  const families = familiesOf(plan, catalog);
  if (graphicsOnly) return graphicFonts(families);
  families.delete("sans");
  const own = await bundledFonts();
  return families.size === 0 ? own : [...own, ...(await graphicFonts(families))];
}

/** The most a preview document holds of its pictures, repeats included. */
const PREVIEW_PICTURES_MAX = 48 * 1024 * 1024;

const internal = (message: string) => new RenderFailure("permanent", "internal_error", message);

/**
 * Builds the overlay document for a plan. Throws `RenderFailure` with code
 * `internal_error` when a graphic names a capability the catalog does not
 * know or parameters it refuses (the compiler refuses both first), when a
 * capability emits CSS or markup outside the safe subset, or when `fonts` is
 * not exactly the bundled set.
 */
export function buildOverlay(plan: Pick<RenderPlan, "canvas" | "graphics" | "durationFrames">, options: OverlayOptions): OverlayDocument {
  const { width, height, fps } = plan.canvas;
  if (![width, height, fps].every((n) => Number.isSafeInteger(n) && n > 0)) throw internal("the plan's canvas is malformed");
  const canvas = { width, height };
  const safeZone = safeZoneFor(canvas);
  const { target } = options;
  const pictures = new Map((options.pictures ?? []).map((p) => [pictureKey(p), p]));
  const shown = new Map<string, OverlayPicture>();
  /** Only an address handed out here may appear in the document. */
  const sources = new Set<string>();
  let embedded = 0;
  const imageSrc = (ref: { mediaId: string; frameUs?: number }): string | undefined => {
    const picture = pictures.get(pictureKey(ref));
    if (!picture) {
      if (target === "export" && !options.standIns) throw internal("a motion graphic's picture was not prepared");
      return undefined;
    }
    // A preview holds a picture once for every layer that shows it. Past what a page can take, its stand-in is drawn.
    if (target === "preview" && (embedded += picture.bytes.length) > PREVIEW_PICTURES_MAX) return undefined;
    const src = target === "export" ? picturePath(picture) : `data:${picture.type};base64,${picture.bytes.toString("base64")}`;
    shown.set(picturePath(picture), picture);
    sources.add(src);
    return src;
  };

  const clips = plan.graphics.map((g, index) => {
    if (!Number.isSafeInteger(g.startFrame) || g.startFrame < 0 || !Number.isSafeInteger(g.durationFrames) || g.durationFrames < 1) {
      throw internal(`graphic ${g.clipId} has a malformed time range`);
    }
    const { id, version, params } = g.capability;
    const def = options.catalog.get(id, version);
    if (!def) throw internal(`graphic ${g.clipId} uses a capability this catalog does not know`);
    const frame: ClipFrame = { durationFrames: g.durationFrames, fps, canvas };
    const parsed = def.parse(params, frame);
    if (!parsed.ok) throw internal(`graphic ${g.clipId} has parameters its capability refuses`);
    const prefix = `c${index}`;
    const emitted = withGaps(def.emit(parsed.value, { ...frame, prefix, startFrame: g.startFrame, safeZone, fontFamily: OVERLAY_FONT_CSS, imageSrc }), g.hidden ?? [], prefix, fps);
    try {
      assertSafeCss(emitted.css, prefix);
      assertSafeHtml(emitted.html, prefix, sources);
    } catch (error) {
      if (error instanceof UnsafeEmission) throw internal(`capability ${id}@${version} emitted unsafe ${error.part} for graphic ${g.clipId}`);
      throw error;
    }
    return emitted;
  });

  const fonts = fontFaces(options.fonts, target, familiesOf(plan, options.catalog), options.graphicsOnly === true);
  const html = assemble(canvas, fonts, clips, target, shown.size > 0);
  return {
    html,
    activeRanges: activeRanges(plan.graphics),
    sha256: createHash("sha256").update(html).digest("hex"),
    ...(target === "export" && shown.size > 0 ? { pictures: [...shown.values()] } : {}),
  };
}

/** A graphic that is not seen on some frames, while it goes on behind them (#595). */
function withGaps(emitted: Emitted, gaps: NonNullable<GraphicPlacement["hidden"]>, prefix: string, fps: number): Emitted {
  if (gaps.length === 0) return emitted;
  // By opacity: what is inside shows and hides itself by its own visibility.
  const windows = gaps.map((g) => showWindow(`${prefix}-gap`, g.startFrame, g.endFrame - g.startFrame, fps));
  return {
    css: `${emitted.css}\n@keyframes ${prefix}-gap { from { opacity: 0 } to { opacity: 0 } }\n.${prefix}-gaps { animation: ${windows.join(", ")} }`,
    html: `<div class="${prefix}-gaps">${emitted.html}</div>`,
  };
}

function assemble(canvas: { width: number; height: number }, fonts: string[], clips: Emitted[], target: OverlayOptions["target"], pictures: boolean): string {
  const css = [
    TIME_RULE,
    `html, body { margin: 0; padding: 0; width: ${canvas.width}px; height: ${canvas.height}px; overflow: hidden; background: transparent }`,
    `body { position: relative; font-family: ${OVERLAY_FONT_CSS} }`,
    ...fonts,
    ...clips.map((c) => c.css),
  ].join("\n");
  const meta = target === "preview" ? (pictures ? PREVIEW_PICTURES_META : PREVIEW_META) : "";
  return `<!doctype html>\n<html><head><meta charset="utf-8">${meta}<style>\n${css}\n</style></head><body>${clips.map((c) => c.html).join("")}</body></html>\n`;
}

/** `@font-face` rules for the bundled faces: same-origin URLs for export, `data:` URLs of the bundled bytes for preview. */
function fontFaces(fonts: readonly FontAsset[], target: OverlayOptions["target"], families: ReadonlySet<MotionFontId>, graphicsOnly: boolean): string[] {
  const seen = new Set<string>();
  const rules = fonts.map((font) => {
    const face = bundledFace(font.urlPath);
    if (!face || font.family !== face.family || font.weight !== face.weight || seen.has(face.urlPath)) {
      throw internal("the overlay was given a font that is not one of the bundled faces");
    }
    seen.add(face.urlPath);
    const src = target === "export" ? face.urlPath : `data:font/woff2;base64,${font.bytes.toString("base64")}`;
    return `@font-face { font-family: "${face.family}"; font-style: normal; font-weight: ${face.weight}; font-display: block; src: url(${src}) format("woff2"); ${face.metrics ? `ascent-override: ${face.metrics.ascent}%; descent-override: ${face.metrics.descent}%; line-gap-override: 0%; ` : ""}unicode-range: ${face.unicodeRange} }`;
  });
  const needed = [...(graphicsOnly ? [] : BUNDLED_FACES), ...[...families].flatMap((id) => familyFaces(id))];
  if (needed.some((face) => !seen.has(face.urlPath))) throw internal("the overlay needs every bundled font face");
  return rules;
}

/** The frames on which any graphic is visible, `[startFrame, endFrame)`, sorted, with overlapping and touching ranges merged. */
export function activeRanges(graphics: readonly Pick<GraphicPlacement, "startFrame" | "durationFrames">[]): OverlayDocument["activeRanges"] {
  const ranges = graphics
    .filter((g) => g.durationFrames > 0)
    .map((g) => ({ startFrame: g.startFrame, endFrame: g.startFrame + g.durationFrames }))
    .sort((a, b) => a.startFrame - b.startFrame || a.endFrame - b.endFrame);
  const merged: OverlayDocument["activeRanges"] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.startFrame <= last.endFrame) last.endFrame = Math.max(last.endFrame, r.endFrame);
    else merged.push({ ...r });
  }
  return merged;
}

// -- post-emission checks ------------------------------------------------------

class UnsafeEmission extends Error {
  constructor(readonly part: "CSS" | "markup") {
    super(`unsafe ${part}`);
  }
}

/** Substrings no capability CSS may contain: loads, imports, fonts, markup, legacy script hooks, escapes, quotes and anything that could fight the preview's pause. */
const FORBIDDEN_CSS = ["url(", "@import", "@font-face", "@namespace", "</", "<", ">", "expression(", "javascript:", "\\", "'", '"', "!important", "animation-play-state"];

/** The bundled families' names, the only quoted strings a capability may write. */
const FONT_NAMES = Object.values(MOTION_FONTS).map((f) => f.css);

/**
 * Capability CSS: none of `FORBIDDEN_CSS` (the bundled family names are the
 * only quoted strings allowed), and every top-level rule is either
 * `@keyframes <prefix>[-name]` or a list of single-class selectors
 * `.<prefix>[-name]`, so a capability can style only its own elements.
 */
export function assertSafeCss(css: string, prefix: string): void {
  const lower = FONT_NAMES.reduce((rest, name) => rest.split(name).join(""), css).toLowerCase();
  if (FORBIDDEN_CSS.some((token) => lower.includes(token))) throw new UnsafeEmission("CSS");
  const name = `${prefix}(?:-[a-z0-9]+)?`;
  const keyframes = new RegExp(`^@keyframes ${name}$`);
  const selector = new RegExp(`^\\.${name}$`);
  let depth = 0;
  let prelude = "";
  for (const ch of css) {
    if (ch === "{") {
      if (depth === 0) {
        const p = prelude.trim();
        if (!keyframes.test(p) && !p.split(",").every((s) => selector.test(s.trim()))) throw new UnsafeEmission("CSS");
      }
      depth++;
    } else if (ch === "}") {
      if (--depth < 0) throw new UnsafeEmission("CSS");
      if (depth === 0) prelude = "";
    } else if (depth === 0) {
      prelude += ch;
    }
  }
  if (depth !== 0 || prelude.trim() !== "") throw new UnsafeEmission("CSS");
}

/**
 * Capability markup: only balanced `<div>` and `<span>` elements whose only
 * attribute is `class` naming the capability's own classes, and text with no
 * raw `<` or `>` (user text is escaped). A motion graphic (#528) may also
 * draw: an `<svg>` with a `viewBox`, a `<path>` in it with path data and
 * nothing else, and an `<img>` whose address is one of `sources`, which the
 * document itself handed out. That excludes every tag that loads anything
 * else, navigates or runs anything (`script`, `link`, `meta`, `base`,
 * `iframe`, `object`, `embed`, `style`, `form`, `input`, and in an `<svg>`
 * `use`, `image`, `a`, `foreignObject` and `animate`) and any `http-equiv`,
 * `href`, `style` or event attribute.
 */
export function assertSafeHtml(html: string, prefix: string, sources: ReadonlySet<string> = new Set()): void {
  const cls = `${prefix}(?:-[a-z0-9]+)?`;
  const classes = `class="${cls}(?: ${cls})*"`;
  const open = new RegExp(`^<(?:(div|span) ${classes}|(svg) ${classes} viewBox="0 0 [0-9.]+ [0-9.]+"|(path) ${classes} d="[MmLlHhVvCcSsQqTtAaZz0-9eE ,.+-]+" pathLength="1")>$`);
  const image = new RegExp(`^<img ${classes} src="([^"]+)" alt="">$`);
  const close = /^<\/(div|span|svg|path)>$/;
  const stack: string[] = [];
  const text = html.replace(/<[^<>]*>/g, (tag) => {
    const i = image.exec(tag);
    if (i && sources.has(i[1])) return "";
    const o = open.exec(tag);
    if (o) {
      const name = o[1] ?? o[2] ?? o[3];
      // A path is only drawing inside an svg, and an svg holds nothing else.
      if ((name === "path") !== (stack.at(-1) === "svg")) throw new UnsafeEmission("markup");
      stack.push(name);
      return "";
    }
    const c = close.exec(tag);
    if (!c || stack.pop() !== c[1]) throw new UnsafeEmission("markup");
    return "";
  });
  if (stack.length > 0 || text.includes("<") || text.includes(">")) throw new UnsafeEmission("markup");
}
