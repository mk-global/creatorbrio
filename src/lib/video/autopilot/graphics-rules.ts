/**
 * What may be put in a video by itself (#531): a graphic of the library filled
 * for the lines it is about, or the first reason it is not shown. It is filled
 * from nothing, so what its design says as an example never stands for what a
 * video has to say. Its words must fit, be seen and be read; its figures and
 * quotations must be the sources'. Whether everything else it says follows from
 * them is asked of a fresh reader afterwards. Pure.
 *
 * The rules keep the numbers they are counted under: R4 to R15, and for what is
 * offered in the first place F1 to F8.
 */
import { PACE_SPEED } from "@/lib/video-playbook";
import { inBrandOf } from "@/lib/video/motion/brand";
import { MOTION, undrawable } from "@/lib/video/motion/capability";
import { covers } from "@/lib/video/motion/coverage";
import { BINDING, contentOf, NO_PLACEMENT, readMotionGraphic } from "@/lib/video/motion/design";
import { layOut, layoutFor, READABLE, type LaidNode } from "@/lib/video/motion/layout";
import type { LibraryGraphic, MotionCategory } from "@/lib/video/motion/library-types";
import { dimWords, drawnBox, drawnWords, keepsTo, wordArea } from "@/lib/video/motion/measure";
import { readable } from "@/lib/video/motion/readable";
import { MOTION_LIMITS, type FieldInput, type Layer, type MotionDesign, type MotionFieldValue, type MotionGraphic, type MotionInput, type MotionValue, type MotionValues, type StyleOverride } from "@/lib/video/motion/types";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import type { Brand } from "@/types/brand";
import type { PlaybookGraphics } from "@/types/playbook";
import type { JsonValue, OutputFormat, PlannedGraphic } from "@/types/production";
import { isFigureWord, isPercentage, isShare, ITEM_NUMBER, kindsOf, strayFigure } from "./figures";
import { placeGraphics, shortestSeconds, type SceneShown } from "./graphics-layout";
import { locateQuote } from "./verification";

/** What the lines a graphic is about say, and what they rest on. */
export interface GraphicSources {
  lines: readonly string[];
  /** The claims they cite, each with the words quoted as its evidence. */
  claims: ReadonlyArray<{ text: string; quotes: readonly string[] }>;
}

type Format = Pick<OutputFormat, "width" | "height" | "fps">;
type Look = Pick<Brand, "colors" | "fonts">;

export interface GraphicUse {
  graphic: Pick<LibraryGraphic, "id" | "name" | "category" | "brandId" | "content">;
  /** What the model gives its inputs. */
  values: Readonly<Record<string, unknown>>;
  sources: GraphicSources;
  format: Format;
  /** The look of the video's brand. */
  brand?: Look;
  /** How large the video's graphics are over the film. */
  size?: PlaybookGraphics["size"];
  /** From where its first line begins to the end of the scene or the next graphic. */
  seconds: number;
}

/** A graphic as it can be shown, or the rule it breaks and why, in words for a report. */
export type Judged = { ok: true; graphic: MotionGraphic } | { ok: false; rule: number; why: string };

const no = (rule: number, why: string): Extract<Judged, { ok: false }> => ({ ok: false, rule, why });

/** The least text a graphic over the film must stand clear of: captions of three lines. */
const LONG_CAPTION = "harbour ".repeat(15).trim();

// -- words -----------------------------------------------------------------------

/** Scripts written without spaces, where a word may begin anywhere. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const IN_WORD = /[\p{L}\p{M}\p{N}]/u;

/** Whether what is found from `start` to `end` is whole words of a text. */
function whole(text: string, start: number, end: number): boolean {
  const joins = (a: string, b: string) => IN_WORD.test(a) && IN_WORD.test(b) && !(UNSPACED.test(a) && UNSPACED.test(b));
  const [before, after] = [Array.from(text.slice(0, start)), Array.from(text.slice(end))];
  const own = Array.from(text.slice(start, end));
  // "He can" is not in "he can't".
  const next = /^['\u2019]$/.test(after[0] ?? "") ? after[1] : after[0];
  return !joins(before.at(-1) ?? "", own[0] ?? "") && !joins(own.at(-1) ?? "", next ?? "");
}

/** A text as it is compared: "can't" is one word, so that it never says "can". */
const folded = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\p{Cf}/gu, "").replace(/n['\u2019]t(?!\p{L})/gu, "nt").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** Whether a text says these words, in this order and whole, whatever their case and punctuation. */
function says(text: string, words: string): boolean {
  const [within, wanted] = [folded(text), folded(words)];
  for (let at = within.indexOf(wanted); at !== -1; at = within.indexOf(wanted, at + 1)) if (whole(within, at, at + wanted.length)) return true;
  return false;
}

/** What may stand round a quotation without being of it. */
const EDGE = /^[\s.,;:\u2026\u2014\u2013"'\u2018-\u201e\u00ab\u00bb\u2039\u203a\u300c-\u300f-]+|[\s.,;:\u2026\u2014\u2013"'\u2018-\u201e\u00ab\u00bb\u2039\u203a\u300c-\u300f-]+$/gu;

/** Whether a quotation is in the cited words, as the check of a claim's evidence reads them, and not inside another word. What a sentence ends with may be left out or added, but not a question. */
function quotes(evidence: string, quotation: string): boolean {
  const wanted = quotation.replace(EDGE, "");
  for (let rest = evidence; ; ) {
    const at = locateQuote(rest, wanted);
    if (!at) return false;
    if (whole(rest, at.start, at.end)) return true;
    rest = rest.slice(at.start + 1);
  }
}

const QUOTED = [
  /\u201e([^\u201c\u201d\u201e]*)(?:[\u201c\u201d]|$)/gu,
  /\u201c([^\u201c\u201d]*)(?:\u201d|$)/gu,
  /^([^\u201c\u201d]*)\u201d/gu,
  /\u00ab([^\u00ab\u00bb]*)(?:\u00bb|$)/gu,
  /\u00bb([^\u00ab\u00bb]*)\u00ab/gu,
  /\u2039([^\u2039\u203a]*)(?:\u203a|$)/gu,
  /[\u300c\u300e]([^\u300c-\u300f]*)(?:[\u300d\u300f]|$)/gu,
  /(?<![\p{L}\p{N}])"([^"]*)(?:"|$)/gu,
  // Not an apostrophe: it opens before a word and closes after one.
  /(?<![\p{L}\p{N}])[\u2018'](?=\p{L})(.+?)[\u2019'](?![\p{L}\p{N}])/gu,
];

/** What a text puts in quotation marks. */
function quotedIn(text: string): string[] {
  const found: string[] = [];
  for (const marks of QUOTED) {
    text = text.replace(marks, (_, words: string) => {
      found.push(words);
      return " ";
    });
  }
  return found.filter((words) => folded(words) !== "");
}

/** A quotation mark that stands by itself, for the words in another layer. */
const LONE_MARK = /^[\s\p{P}]*["\u201c-\u201e\u00ab\u00bb\u2039\u203a\u300c-\u300f][\s\p{P}]*$/u;

// -- filling ----------------------------------------------------------------------

const absent = (value: unknown): boolean => value === undefined || value === null || (typeof value === "string" && value.trim() === "");

/** One field's value: the one given, or nothing where it may be left out. A picture is a person's to choose, and a number has no way to be nothing. */
function fieldOf(field: FieldInput, given: unknown): { value: MotionFieldValue } | { why: string } {
  if (field.type === "image") return absent(given) && field.optional ? { value: null } : { why: `"${field.label}" is a picture` };
  if (absent(given)) return field.type === "text" && field.optional ? { value: "" } : { why: `"${field.label}" was not filled` };
  return { value: field.type === "text" && typeof given === "number" ? String(given) : (given as MotionFieldValue) };
}

function valueOf(input: MotionInput, given: unknown): { value: MotionValue } | { why: string } {
  if (input.type !== "list") return fieldOf(input, given);
  if (absent(given) && input.optional && input.min === 0) return { value: [] };
  if (!Array.isArray(given) || given.length < input.min || given.length > input.max || given.length === 0) return { why: `"${input.label}" needs ${input.min} to ${input.max} items` };
  const items: Record<string, MotionFieldValue>[] = [];
  for (const item of given as unknown[]) {
    const own = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const stranger = Object.keys(own).find((id) => !input.item.some((f) => f.id === id));
    if (stranger) return { why: `"${input.label}" has no "${stranger}"` };
    const read = input.item.map((f) => [f.id, fieldOf(f, own[f.id])] as const);
    const missing = read.find(([, r]) => "why" in r)?.[1];
    if (missing && "why" in missing) return missing;
    items.push(Object.fromEntries(read.map(([id, r]) => [id, (r as { value: MotionFieldValue }).value])));
  }
  return { value: items };
}

/** Every input of a design with a value of its own, so none falls back to the design's. */
function filled(design: MotionDesign, given: Readonly<Record<string, unknown>>): { values: MotionValues } | { why: string } {
  const stranger = Object.keys(given).find((id) => !design.inputs.some((i) => i.id === id));
  if (stranger) return { why: `it has no "${stranger}"` };
  const values: MotionValues = {};
  for (const input of design.inputs) {
    const read = valueOf(input, Object.hasOwn(given, input.id) ? given[input.id] : undefined);
    if ("why" in read) return read;
    values[input.id] = read.value;
  }
  return { values };
}

/** Every text among a graphic's values. */
const textsOf = (values: MotionValues): string[] => Object.values(values).flatMap((v) => (Array.isArray(v) ? v.flatMap((item) => Object.values(item)) : [v])).filter((v): v is string => typeof v === "string" && folded(v) !== "");

// -- what is drawn ------------------------------------------------------------------

/** Every layer that is drawn, with its words on one line. */
function drawnLayers(graphic: MotionGraphic, format: Format): Array<{ layer: Layer; text: string; size: number }> {
  const found: ReturnType<typeof drawnLayers> = [];
  const walk = (node: LaidNode) => {
    found.push({ layer: node.layer, text: node.text?.lines.join(" ") ?? "", size: node.text?.size ?? 0 });
    node.children.forEach(walk);
  };
  layOut(graphic, layoutFor(format)).order.forEach(({ node }) => walk(node));
  return found;
}

/** The graphic with a mark where the number of a repeat's item is drawn, so it is told from the content. */
function numbered(graphic: MotionGraphic): MotionGraphic {
  const marked = (layer: Layer): Layer => {
    if (layer.type === "text") return { ...layer, text: layer.text.replace(BINDING, (whole, name: string) => (name === "n" ? ITEM_NUMBER : whole)) };
    return "children" in layer ? { ...layer, children: layer.children.map(marked) } : layer;
  };
  return { ...graphic, design: { ...graphic.design, layers: graphic.design.layers.map(marked) } };
}

/** The words the design itself writes round its content, but for those that only say what a figure counts in. */
function literalsOf(layer: Layer): string[] {
  const own = layer.type === "text" ? layer.text.replaceAll(ITEM_NUMBER, "\n").replace(BINDING, "\n").split("\n").map((text, i) => ({ text, after: i > 0 })) : layer.type === "number" ? [{ text: layer.prefix ?? "", after: false }, { text: layer.suffix ?? "", after: true }] : [];
  return own.flatMap(({ text, after }) => {
    let rest = text.replace(/^\s*per\s+cent(?!\p{L})/iu, "");
    for (let first; (first = /^[^\p{L}]*(\p{L}+)/u.exec(rest)) && isFigureWord(first[1], after && rest === text && first[0] === first[1]); ) rest = rest.slice(first[0].length);
    return folded(rest) === "" ? [] : [rest.trim()];
  });
}

const framesOf = ({ design, speed }: Pick<MotionGraphic, "design" | "speed">, fps: number): number => Math.max(1, Math.round((design.duration / speed) * fps));

// -- the rules ----------------------------------------------------------------------

/** R6 to R8: whether it can be drawn, its words fit and nothing lies over them. */
function misfit(graphic: MotionGraphic, format: Format): Extract<Judged, { ok: false }> | null {
  const { fps, ...canvas } = format;
  const read = MOTION.parse(graphic as unknown as JsonValue, { canvas, fps, durationFrames: framesOf(graphic, fps) });
  const issue = read.ok ? undrawable(graphic)[0] : read.issues[0];
  if (issue) return no(7, `it cannot be drawn: ${issue.message}`);
  const [warning] = layOut(graphic, layoutFor(canvas)).warnings;
  if (warning) return no(6, `the words of "${warning.layer}" ${{ cut: "are cut short", small: "become too small to read", outside: "leave the picture", crowded: "lie over one another" }[warning.problem]}`);
  const area = wordArea(canvas, covers(graphic, format));
  const outside = drawnWords(graphic, canvas).find((w) => !keepsTo(w.box, area));
  return outside ? no(8, `the words of "${outside.layer}" leave the part of the picture that is always seen`) : null;
}

/** Shapes that are as long as a number says: a part of `most`, or, null, each as its number is to the others of its list. */
interface Shape {
  values: number[];
  most: number | null;
}

/** What a graphic draws of the number inputs its shapes and numbers name. */
function numbersOf({ values }: MotionGraphic, layers: readonly Layer[], name: string): number[] {
  if (!name.startsWith("item.")) return [Number(values[name])];
  return layers.flatMap((l) => (l.type === "repeat" ? (values[l.input] as Record<string, MotionFieldValue>[]) : [])).map((item) => item[name.slice(5)]).filter((v): v is number => typeof v === "number");
}

function shapesIn(graphic: MotionGraphic, layers: readonly Layer[]): Shape[] {
  const names = new Set(layers.flatMap((l) => (l.tracks ?? []).flatMap((t) => (t.prop !== "color" && t.by ? [t.by] : []))));
  return [...names].map((name) => {
    const input = graphic.design.inputs.find((i) => i.id === name);
    return { values: numbersOf(graphic, layers, name), most: name.startsWith("item.") ? null : input?.type === "number" ? input.max : 0 };
  });
}

/** What a graphic's shapes say without a word, for the reader that checks it. */
export const shapesShown = (graphic: MotionGraphic, format: Format): string[] =>
  shapesIn(graphic, drawnLayers(graphic, format).map((d) => d.layer)).map(({ values, most }) => (most === null ? `shapes set beside one another, as long as their numbers: ${values.join(", ")}` : `a shape shows ${values[0]} as a part of ${most}`));

/** R9 for the numbers a design draws: as they were given, not rounded, and a bar or a ring only as long as the sources say. */
function strayNumber(graphic: MotionGraphic, layers: readonly Layer[], texts: readonly string[]): string | null {
  for (const layer of layers) {
    if (layer.type !== "number") continue;
    const rounded = numbersOf(graphic, layers, layer.input).find((v) => Number(v.toFixed(layer.decimals ?? 0)) !== v);
    if (rounded !== undefined) return `${rounded} would be rounded`;
  }
  for (const { values, most } of shapesIn(graphic, layers)) {
    if (most === null) {
      // Lengths compare what the numbers are, not how they are written: 4 million is longer than 600 thousand, and 40% is no longer than 12 boats.
      const kinds = values.filter((v) => v !== 0).map((v) => kindsOf(v, texts));
      if (values.some((v) => v < 0) || (kinds.length > 0 && ![...kinds[0]].some((k) => kinds.every((own) => own.has(k))))) return "its shapes would compare numbers that are not of one kind";
    } else if (!values.every((v) => (most === 100 && isPercentage(v, texts)) || isShare(v, most, texts))) return `a shape would show ${values[0]} as a part of ${most}, which its sources do not say`;
  }
  return null;
}

/** R5 and R9 to R11: whether what it says is its sources'. */
function unfounded(graphic: MotionGraphic, { category, content }: GraphicUse["graphic"], sources: GraphicSources, format: Format): Extract<Judged, { ok: false }> | null {
  const evidence = sources.claims.flatMap((c) => c.quotes);
  const texts = [...sources.lines, ...sources.claims.map((c) => c.text), ...evidence];
  const said = (words: string) => texts.some((t) => says(t, words));
  // Who is named need not be named in the source's order ("the night watchman, Ada Voss"), but no word of it is added; that it is who said it, the check judges.
  const named = (words: string) => said(words) || texts.some((t) => folded(words).split(" ").every((word) => says(t, word)));

  const examples = new Set([{}, content.values].flatMap((values) => textsOf(contentOf(content.design, values))).map(folded));
  const example = textsOf(graphic.values).find((t) => examples.has(folded(t)) && !said(t));
  if (example) return no(5, `"${example}" is the design's own example`);
  const drawn = drawnLayers(numbered(graphic), format);
  const literal = drawn.flatMap(({ layer }) => literalsOf(layer)).find((t) => !said(t));
  if (literal) return no(5, `"${literal}" is written in the design, and its lines and sources do not say it`);

  const words = drawn.map((d) => d.text).filter(Boolean);
  const number = strayNumber(graphic, drawn.map((d) => d.layer), texts);
  if (number) return no(9, number);
  const figure = strayFigure(words, texts);
  if (figure) return no(9, `it shows "${figure}", which its lines and sources do not say`);

  const isQuote = category === "quote" || words.some((t) => LONE_MARK.test(t));
  // The words quoted are the longest text; a short quotation is still the largest, whoever is named under it.
  const most = (by: (d: (typeof drawn)[number]) => number) => drawn.filter((d) => folded(d.text) !== "").reduce((a, b) => (by(b) > by(a) ? b : a), drawn[0]).text;
  const quoted = isQuote ? [most((d) => folded(d.text).length), most((d) => d.size)] : [];
  const quotations = [...words.flatMap(quotedIn), ...quoted];
  const changed = quotations.find((q) => !evidence.some((e) => quotes(e, q)));
  if (changed) return no(10, `"${changed}" is not quoted from its evidence`);
  const other = isQuote ? words.find((t) => !quoted.includes(t) && folded(t) !== "" && !named(t)) : undefined;
  return other ? no(11, `"${other}" beside the quotation is not in its lines and sources`) : null;
}

/** R12 to R15: whether it can be read where it is shown, for as long as it can be. */
function unreadable(graphic: MotionGraphic, format: Format, seconds: number): Extract<Judged, { ok: false }> | null {
  const words = drawnWords(graphic, format);
  const [dim] = dimWords(words);
  if (dim) return no(12, `the words of "${dim.layer}" cannot be told from what is under them`);
  const over = !covers(graphic, format);
  const bare = over ? words.find((w) => w.bare) : undefined;
  if (bare) return no(13, `the words of "${bare.layer}" have nothing under them to be read on over the film`);
  const least = shortestSeconds(graphic, format);
  if (least > seconds) return no(15, `it takes ${least.toFixed(1)} seconds to read, and there are ${seconds.toFixed(1)}`);
  if (!over) return null;
  const layout = layoutFor(format);
  if (graphic.design.layers.some((l) => l.bleed && (l.only ?? layout) === layout)) return no(14, "it lies over the whole film without hiding it");
  return placeGraphics([{ entry: { fromLineId: "line", toLineId: "line", graphic } as PlannedGraphic, graphic }], overCaptions(format, Math.ceil(least * format.fps) + 1)).placed.length === 0 ? no(14, "there is no room for it above the captions") : null;
}

/** A scene of film with captions of three lines all through it. */
function overCaptions(format: Format, frames: number): SceneShown {
  const params = { preset: "sentence", position: "lower", cues: [{ start: 0, end: frames, text: LONG_CAPTION }] };
  return {
    format, frames, backgroundId: "",
    said: [{ lineId: "line", text: "", words: [], from: 0, to: frames }],
    clips: [{ trackId: STUDIO_TRACKS.captions, clip: { kind: "graphics", id: "captions", start: 0, duration: frames, layer: "front", capability: { id: "captions.timed", version: "1.0.0", params } } }],
  };
}

/** The look a graphic has in the video: its brand's, or its own when it was made for one, put right so its words are read. */
function inLook(graphic: MotionGraphic, format: Format, own: StyleOverride): MotionGraphic {
  return { ...graphic, style: readable(graphic, format, own) };
}

/** How much larger a graphic is at the size a brand likes. */
const SIZE = { smaller: 0.85, "as-designed": 1, larger: 1.15 } as const;

/** A library graphic at the video's pace; the library's own is left as it is. */
function atPace(graphic: LibraryGraphic, pace: PlaybookGraphics["pace"] = "as-designed"): LibraryGraphic {
  const { min, max } = MOTION_LIMITS.speed;
  const { content } = graphic;
  return pace === "as-designed" ? graphic : { ...graphic, content: { ...content, speed: Math.min(max, Math.max(min, Math.round(content.speed * PACE_SPEED[pace] * 100) / 100)) } };
}

/** A graphic over the film at the size a brand likes, on the edges of the picture it stands nearest to; as designed when it covers the film or would no longer fit or be read. */
function inSize(graphic: MotionGraphic, format: Format, seconds: number, size: PlaybookGraphics["size"] = "as-designed"): MotionGraphic {
  const box = size === "as-designed" || covers(graphic, format) ? null : drawnBox(graphic, format);
  if (!box) return graphic;
  const scale = SIZE[size];
  /** How far it moves, in percent, for the edge it is nearest to, or its middle, to stay where it is. */
  const kept = (from: number, to: number, whole: number): number => {
    const nearer = whole - to - from;
    const still = Math.abs(nearer) < whole * 0.02 ? (from + to) / 2 : nearer > 0 ? from : to;
    return Math.round((still / whole - 0.5) * (1 - scale) * 1000) / 10;
  };
  const sized = { ...graphic, place: { x: kept(box.left, box.right, format.width), y: kept(box.top, box.bottom, format.height), scale } };
  // Larger never makes words harder to read, however small they were designed.
  const small = scale < 1 && drawnLayers(graphic, format).some((d) => d.size > 0 && d.size * scale < READABLE);
  return small || misfit(sized, format) || unreadable(sized, format, seconds) ? graphic : sized;
}

/** A library graphic filled for its lines and in the video's look and size, or the first of R4 to R15 it breaks. */
export function judgeGraphic({ graphic: chosen, values: given, sources, format, brand, size, seconds }: GraphicUse): Judged {
  const { design, style, speed } = chosen.content;
  const full = filled(design, given);
  if ("why" in full) return no(4, full.why);
  const read = readMotionGraphic({ design, values: full.values, style: inBrandOf(chosen, brand).style, speed, place: NO_PLACEMENT, from: { id: chosen.id, name: chosen.name } });
  if (!read.ok) return no(7, `it cannot be read: ${read.issues[0].path} ${read.issues[0].message}`);
  // Looked at before anything is measured, because the look decides the typeface.
  const heavy = undrawable(read.value)[0];
  if (heavy) return no(7, `it cannot be drawn: ${heavy.message}`);
  const graphic = inLook(read.value, format, style);
  return misfit(graphic, format) ?? unfounded(graphic, chosen, sources, format) ?? unreadable(graphic, format, seconds) ?? { ok: true, graphic: inSize(graphic, format, seconds, size) };
}

// -- what is offered ------------------------------------------------------------------

/** The most graphics a choice is made from. */
const MOST_OFFERED = 40;

export interface OfferedFor {
  brandId: string;
  brand?: Look;
  /** The kinds this video never shows. */
  never?: readonly MotionCategory[];
  /** How fast its graphics move. */
  pace?: PlaybookGraphics["pace"];
  /** The video is made from footage, so a graphic may lie over it. */
  footage: boolean;
  format: Format;
}

/** The library's graphics a video may be offered, F1 to F8, at its pace, the most wanted first. */
export function offeredGraphics(library: readonly LibraryGraphic[], { brandId, brand, never = [], pace, footage, format }: OfferedFor): LibraryGraphic[] {
  const fits = (g: LibraryGraphic): boolean => {
    const { design, values, speed, style } = g.content;
    const read = readMotionGraphic({ design, values, style: inBrandOf(g, brand).style, speed });
    if (!read.ok || undrawable(read.value).length > 0) return false;
    const graphic = inLook(read.value, format, style);
    return (footage || covers(graphic, format)) && misfit(graphic, format) === null && unreadable(graphic, format, Number.MAX_VALUE) === null;
  };
  const wanted = (g: LibraryGraphic): boolean =>
    // Read here, so one without them is dropped.
    g.id.length > 0 && g.updatedAt.length > 0 &&
    (g.brandId === null || g.brandId === brandId) &&
    Boolean(g.editorial?.purpose && g.editorial.useWhen) &&
    !g.content.design.inputs.flatMap((i): MotionInput[] => (i.type === "list" ? i.item : [i])).some((i) => i.type === "image" && !i.optional) &&
    g.category !== "transition" &&
    !never.includes(g.category) &&
    fits(g);
  const rank = (g: LibraryGraphic) => (g.favourite ? 0 : g.brandId === brandId ? 1 : 2);
  return library
    .flatMap((g) => {
      try {
        const own = atPace(g, pace);
        return wanted(own) ? [own] : [];
      } catch {
        // A damaged file is left out alone, as in the library.
        return [];
      }
    })
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    .slice(0, MOST_OFFERED);
}
