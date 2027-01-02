/**
 * What of a design that was asked for would not be drawn as it was asked
 * (#630). `readDesign` keeps what it understands and puts a default for the
 * rest, which is right for an editor and wrong for somebody who cannot see
 * that it happened. Each place is named with what stands in the way. Pure.
 */
import { colour, DESIGN_LIMITS, isObject, paint, readLayer, saysNone, TAKES, WITHIN, type LayerKind, type Loose } from "./design";

const PLACE = ["id", "kind", "name", "x", "y", "w", "h", "turn", "opacity", "blend", "hidden", "held", "outline", "shadow", "glow"];
const SETTINGS: Record<LayerKind, readonly string[]> = {
  picture: [...PLACE, "picture", "wanted", "fit", "zoom", "at", "flip", "round", "brightness", "contrast", "saturation", "warmth", "blur", "tint", "fade"],
  text: [...PLACE, "text", "font", "weight", "size", "colour", "align", "valign", "line", "spacing", "caps", "italic", "marks", "box"],
  shape: [...PLACE, "shape", "fill", "stroke", "width", "round", "flip"],
  light: [...PLACE, "light", "colour", "strength", "angle", "reach", "at"],
  drawing: [...PLACE, "paper", "items"],
};
const ITEM = ["form", "d", "x", "y", "w", "h", "round", "fill", "stroke", "width", "opacity", "turn", "repeat"];
/** Without these a setting made of settings is none. */
const NEEDS: Record<string, readonly string[]> = { outline: ["colour", "width"], glow: ["colour", "size"], tint: ["colour", "strength"], box: ["colour"] };
const shown = (v: unknown): string => (JSON.stringify(v) ?? "nothing").slice(0, 60);
const none = (v: unknown): boolean => v === undefined || v === null || saysNone(v);

/** A number, or two, that was brought into what is possible. */
function moved(at: string, asked: unknown, read: unknown): string[] {
  const [a, b] = [asked, read].map((v) => (Array.isArray(v) ? v : [v]));
  const same = a.length === b.length && a.every((n, i) => typeof n !== "number" || typeof b[i] !== "number" || Math.abs(n - b[i]) < 0.02);
  return same ? [] : [`${at}: ${shown(asked)} is outside what is possible; it would be ${shown(read)}`];
}

function painted(at: string, asked: unknown): string[] {
  if (none(asked)) return [];
  const read = paint(asked);
  if (!read) return [`${at}: ${shown(asked)} is not a colour or a gradient as the format has them`];
  if (!isObject(asked) || typeof read === "string") return [];
  return Object.entries(asked).flatMap(([k, v]) => (!Object.hasOwn(read, k) ? [`${at}/${k}: is not a setting of this gradient`] : ["from", "to", "centre", "edge"].includes(k) || v === null ? [] : WITHIN.fill[k](v, new Set()) ? moved(`${at}/${k}`, v, (read as unknown as Loose)[k]) : [`${at}/${k}: ${shown(v)} cannot be used`]));
}

/** A setting made of settings, such as a shadow. */
function inside(at: string, key: string, asked: unknown, read: unknown): string[] {
  if (none(asked)) return [];
  if (!isObject(asked)) return [`${at}: must be an object`];
  const wrong = Object.entries(asked).flatMap(([k, v]) => {
    if (!Object.hasOwn(WITHIN[key], k)) return [`${at}/${k}: there is no such setting`];
    if (v === null || v === undefined) return [];
    if (!WITHIN[key][k](v, new Set())) return [`${at}/${k}: ${shown(v)} cannot be used`];
    return isObject(read) && typeof v === "number" && read[k] !== undefined ? moved(`${at}/${k}`, v, read[k]) : [];
  });
  const missing = (NEEDS[key] ?? []).filter((k) => asked[k] === undefined || asked[k] === null);
  return [...wrong, ...(missing.length > 0 ? [`${at}: needs ${missing.join(" and ")}`] : [])];
}

/** How often an item is drawn again, each time a little further. */
function repeatWrong(at: string, v: unknown, read: unknown): string[] {
  if (!isObject(v) || typeof v.times !== "number" || !Number.isFinite(v.times)) return [`${at}: needs "times"`];
  const kept = isObject(read) ? read : { times: 1 };
  return Object.entries(v).flatMap(([k, value]) => {
    if (!["times", "turn", "about", "dx", "dy"].includes(k)) return [`${at}/${k}: there is no such setting`];
    const list = Array.isArray(value) ? value : [value];
    if (list.length !== (k === "about" ? 2 : 1) || list.some((n) => typeof n !== "number" || !Number.isFinite(n))) return [`${at}/${k}: ${shown(value)} cannot be used`];
    return kept[k] === undefined ? [] : moved(`${at}/${k}`, value, kept[k]);
  });
}

function itemWrong(at: string, v: unknown): string[] {
  if (!isObject(v)) return [`${at}: must be an object`];
  // Read alone, as the one item of a drawing.
  const layer = readLayer({ kind: "drawing", items: [v] }, new Set());
  const read = layer?.kind === "drawing" ? (layer.items[0] as unknown as Loose) : null;
  return [
    ...Object.entries(v).flatMap(([k, value]) => {
      if (!ITEM.includes(k)) return [`${at}/${k}: there is no such setting`];
      if (k === "fill") return painted(`${at}/fill`, value);
      if (k === "stroke") return none(value) || colour(value) ? [] : [`${at}/stroke: ${shown(value)} is not a colour`];
      if (k === "repeat" && value !== null) return repeatWrong(`${at}/repeat`, value, read?.repeat);
      if (k === "form" || k === "d" || value === null) return [];
      if (typeof value !== "number" || !Number.isFinite(value)) return [`${at}/${k}: must be a number`];
      return read && read[k] !== undefined ? moved(`${at}/${k}`, value, read[k]) : [];
    }),
    ...(read ? [] : [`${at}: cannot be drawn; see that its form, its path and its fill or stroke are as the format has them`]),
  ];
}

function layerWrong(at: string, v: unknown, pictures: ReadonlySet<string>): string[] {
  if (!isObject(v)) return [`${at}: must be an object`];
  if (typeof v.kind !== "string" || !Object.hasOwn(SETTINGS, v.kind)) return [`${at}/kind: must be one of ${Object.keys(SETTINGS).join(", ")}`];
  const kind = v.kind as LayerKind;
  const layer = readLayer(v, pictures);
  const read = (layer ?? {}) as unknown as Loose;
  const wrong = Object.entries(v).flatMap(([k, value]): string[] => {
    const place = `${at}/${k}`;
    if (!SETTINGS[kind].includes(k)) return [`${place}: a ${kind} layer has no such setting`];
    if (value === undefined || value === null || ["id", "kind", "held"].includes(k)) return [];
    if (k === "fill") return painted(place, value);
    if (k === "stroke" && none(value)) return [];
    if (k === "picture" && !TAKES.picture(value, pictures)) return [`${place}: there is no picture ${shown(value)}`];
    if (k === "text" && typeof value === "string" && value.length > DESIGN_LIMITS.text) return [`${place}: is longer than ${DESIGN_LIMITS.text} characters`];
    if (k === "items") return !Array.isArray(value) ? [`${place}: must be a list`] : value.length > DESIGN_LIMITS.items ? [`${place}: are more than ${DESIGN_LIMITS.items}`] : value.flatMap((item, i) => itemWrong(`${place}/${i}`, item));
    if (k === "marks") {
      if (!Array.isArray(value) || value.length > DESIGN_LIMITS.marks) return [`${place}: must be a list of at most ${DESIGN_LIMITS.marks}`];
      return value.flatMap((m, i) => (isObject(m) && typeof m.words === "string" && m.words.trim() && colour(m.colour) ? [] : [`${place}/${i}: needs "words" and a "colour"`]));
    }
    if (Object.hasOwn(WITHIN, k)) return inside(place, k, value, read[k]);
    if (!TAKES[k](value, pictures)) return [`${place}: ${shown(value)} cannot be used`];
    const number = typeof value === "number" || Array.isArray(value);
    return number && read[k] !== undefined ? moved(place, value, read[k]) : [];
  });
  if (kind === "shape" && none(v.fill) && none(v.stroke)) wrong.push(`${at}: a shape needs a fill or a stroke`);
  return layer || wrong.length > 0 ? wrong : [`${at}: cannot be drawn; ${kind === "text" ? "it has no words" : "nothing in it can be used"}`];
}

/** Every place of a design that would be drawn otherwise than it says, in words; none when it can be taken as it is. A layer that is `there` already is left alone. */
export function misread(value: unknown, pictures: ReadonlySet<string>, there: (layer: unknown) => boolean = () => false): string[] {
  if (!isObject(value) || !Array.isArray(value.layers)) return ["design: has a ground and layers"];
  const { ground, layers, ...rest } = value;
  return [
    ...Object.keys(rest).map((k) => `design/${k}: there is no such setting`),
    ...(ground === undefined ? [] : none(ground) ? ["design/ground: a thumbnail always has one; give a colour or a gradient"] : painted("design/ground", ground)),
    ...(layers.length > DESIGN_LIMITS.layers ? [`design/layers: are more than ${DESIGN_LIMITS.layers}`] : []),
    ...layers.slice(0, DESIGN_LIMITS.layers).flatMap((l, i) => there(l) ? [] : layerWrong(`design/layers/${i}`, l, pictures)),
  ];
}
