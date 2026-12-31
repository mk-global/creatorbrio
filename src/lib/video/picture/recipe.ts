/**
 * Reading a treatment (#615). Whoever wrote it, Claude, a person or a stored
 * file, it is untrusted until it has come through here, and every message says
 * how to put it right, because that is what a repair is asked with.
 *
 * A transition begins as the outgoing picture exactly as it is and ends as the
 * incoming one exactly as it is, so neither side ever jumps as it starts or
 * stops, whatever happens between.
 */
import { EASINGS } from "@/types/production";
import { MIX_SHAPES, PICTURE_EDGES, type EffectRecipe, type PictureChannels, type PictureKey, type PictureLayer, type PictureRecipe, type TransitionRecipe } from "@/types/picture";
import { array, at, bool, has, isPlainObject, Issues, num, oneOf, pattern, shape, text } from "@/lib/video/production/primitives";
import { LAYER_CHANNELS, MIX_CHANNELS, type ChannelRule } from "./channels";

export const RECIPE_LIMITS = { name: 60, keys: 12, seconds: { min: 0.1, max: 4 }, comes: { min: 0, max: 3 }, count: { min: 2, max: 24 } } as const;
const COLOR = /^#[0-9a-fA-F]{6}$/;
/** How far from the value that changes nothing still counts as it, as a share of the channel's range. */
const CLOSE = 0.005;

const ownRule = (rules: Readonly<Record<string, ChannelRule>>, name: string): ChannelRule | null => (Object.hasOwn(rules, name) ? rules[name] : null);

function checkChannels(issues: Issues, value: unknown, path: string, rules: Readonly<Record<string, ChannelRule>>): void {
  if (!isPlainObject(value)) return issues.add(path, "not_object", "expected an object of channels");
  for (const [name, track] of Object.entries(value)) {
    const rule = ownRule(rules, name);
    const p = at(path, name);
    if (!rule) {
      issues.add(path, "unknown_field", `there is no such channel here; the channels are: ${Object.keys(rules).join(", ")}`);
      continue;
    }
    if (typeof track === "number") {
      num(issues, track, p, rule.min, rule.max);
      continue;
    }
    const keys = array(issues, track, p, RECIPE_LIMITS.keys);
    if (!keys) continue;
    if (keys.length === 0) issues.add(p, "out_of_range", "needs at least one key");
    let last = -1;
    keys.forEach((k, i) => {
      const kp = at(p, i);
      const o = shape(issues, k, kp, ["t", "v"], ["ease"]);
      if (!o) return;
      if (num(issues, o.t, at(kp, "t"), 0, 1)) {
        if (o.t <= last) issues.add(at(kp, "t"), "inconsistent", "keys must go forward in time");
        last = o.t;
      }
      num(issues, o.v, at(kp, "v"), rule.min, rule.max);
      if (has(o, "ease")) oneOf(issues, o.ease, at(kp, "ease"), EASINGS);
    });
  }
}

function checkLayer(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["channels"], ["edge", "tint"]);
  if (!o) return;
  checkChannels(issues, o.channels, at(path, "channels"), LAYER_CHANNELS);
  if (has(o, "edge")) oneOf(issues, o.edge, at(path, "edge"), PICTURE_EDGES);
  if (has(o, "tint")) {
    const t = shape(issues, o.tint, at(path, "tint"), ["dark", "light"]);
    if (t) for (const key of ["dark", "light"]) pattern(issues, t[key], at(at(path, "tint"), key), COLOR, "a colour such as #2b1a0e");
  }
  if (isPlainObject(o.channels) && has(o.channels, "tint") && !has(o, "tint")) issues.add(at(path, "tint"), "missing_field", "the tint channel needs the layer's two tint colours");
}

/** A channel's value at `t`, by the rule the timeline's keyframes travel by. */
export function channelAt(track: number | readonly PictureKey[] | undefined, neutral: number, t: number): number {
  if (track === undefined) return neutral;
  if (typeof track === "number") return track;
  if (t <= track[0].t) return track[0].v;
  for (let i = 1; i < track.length; i++) {
    const [a, b] = [track[i - 1], track[i]];
    if (t >= b.t) continue;
    const u = (t - a.t) / (b.t - a.t);
    const eased = { linear: u, "ease-in": u * u, "ease-out": 1 - (1 - u) * (1 - u), "ease-in-out": u * u * (3 - 2 * u), hold: 0 }[b.ease ?? "linear"];
    return a.v + (b.v - a.v) * eased;
  }
  return track[track.length - 1].v;
}

/** The channels that are not at rest at a moment. */
function moving(channels: PictureChannels, rules: Readonly<Record<string, ChannelRule>>, t: number): string[] {
  return Object.entries(channels).flatMap(([name, track]) => {
    const rule = ownRule(rules, name)!;
    if (name === "region" || name === "feather") return [];
    return Math.abs(channelAt(track, rule.neutral, t) - rule.neutral) > (rule.max - rule.min) * CLOSE ? [name] : [];
  });
}

function checkEnds(issues: Issues, r: TransitionRecipe): void {
  const rest = (layer: PictureLayer, which: "out" | "in", t: 0 | 1) => {
    for (const name of moving(layer.channels, LAYER_CHANNELS, t)) {
      issues.add(at(at(which, "channels"), name), "inconsistent", `the ${which === "out" ? "outgoing picture must begin" : "incoming picture must end"} exactly as it is, so "${name}" must be ${LAYER_CHANNELS[name as keyof typeof LAYER_CHANNELS].neutral} at t ${t}`);
    }
  };
  rest(r.out, "out", 0);
  rest(r.in, "in", 1);
  const mix = r.mix.channels.mix;
  if (channelAt(mix, 0, 0) !== 0 || channelAt(mix, 0, 1) !== 1) issues.add("mix.channels.mix", "inconsistent", "mix must go from 0 at t 0 to 1 at t 1");
  for (const t of [0, 1]) for (const name of moving(r.mix.channels, MIX_CHANNELS, t)) if (name !== "mix") issues.add(at("mix.channels", name), "inconsistent", `"${name}" must be 0 at t 0 and at t 1`);
  // Over and under show both pictures by where they are, so one of them has to have left and the other to have covered it.
  if (r.mix.shape === "over" && moving(r.in.channels, LAYER_CHANNELS, 0).every((n) => !["x", "y"].includes(n))) issues.add("in.channels", "inconsistent", `with "over" the incoming picture must begin out of the frame: move x or y`);
  if (r.mix.shape === "under" && moving(r.out.channels, LAYER_CHANNELS, 1).every((n) => !["x", "y"].includes(n))) issues.add("out.channels", "inconsistent", `with "under" the outgoing picture must end out of the frame: move x or y`);
}

export type RecipeRead<R> = { ok: true; recipe: R } | { ok: false; issues: string[] };

export function checkRecipe(issues: Issues, value: unknown, path = ""): void {
  if (!isPlainObject(value)) return issues.add(path, "not_object", "expected a treatment");
  const own = new Issues();
  const kind = value.kind;
  const o = kind === "effect" ? shape(own, value, "", ["v", "kind", "name", "comes", "leaves", "layer"], ["motionBlur", "region"]) : shape(own, value, "", ["v", "kind", "name", "seconds", "out", "in", "mix"], ["motionBlur"]);
  if (oneOf(own, kind, "kind", ["transition", "effect"]) && o) {
    oneOf(own, o.v, "v", [1]);
    text(own, o.name, "name", RECIPE_LIMITS.name);
    if (has(o, "motionBlur")) bool(own, o.motionBlur, "motionBlur");
    if (kind === "effect") {
      num(own, o.comes, "comes", RECIPE_LIMITS.comes.min, RECIPE_LIMITS.comes.max);
      num(own, o.leaves, "leaves", RECIPE_LIMITS.comes.min, RECIPE_LIMITS.comes.max);
      checkLayer(own, o.layer, "layer");
      if (has(o, "region")) {
        const r = shape(own, o.region, "region", ["shape"], ["ring"]);
        if (r) oneOf(own, r.shape, "region.shape", ["circle", "box"]);
        if (r && has(r, "ring")) pattern(own, r.ring, "region.ring", COLOR, "a colour such as #ffffff");
      }
      if (isPlainObject(o.layer) && o.layer.edge === "clear") own.add("layer.edge", "invalid_value", "an effect has nothing under it to show, so its edge is mirror, repeat or black");
      if (own.empty && Object.keys((o.layer as PictureLayer).channels).every((n) => n === "region" || n === "feather")) own.add("layer.channels", "missing_field", "an effect needs a channel that changes the picture");
    } else {
      num(own, o.seconds, "seconds", RECIPE_LIMITS.seconds.min, RECIPE_LIMITS.seconds.max);
      checkLayer(own, o.out, "out");
      checkLayer(own, o.in, "in");
      const m = shape(own, o.mix, "mix", ["shape", "channels"], ["angle", "count", "feather", "light"]);
      if (m) {
        oneOf(own, m.shape, "mix.shape", MIX_SHAPES);
        checkChannels(own, m.channels, "mix.channels", MIX_CHANNELS);
        if (has(m, "angle")) num(own, m.angle, "mix.angle", -360, 360);
        if (has(m, "count")) num(own, m.count, "mix.count", RECIPE_LIMITS.count.min, RECIPE_LIMITS.count.max);
        if (has(m, "feather")) num(own, m.feather, "mix.feather", 0, 1);
        if (has(m, "light")) pattern(own, m.light, "mix.light", COLOR, "a colour such as #ffffff");
      }
      if (own.empty) checkEnds(own, o as unknown as TransitionRecipe);
    }
  }
  for (const issue of own.list) issues.add(path ? `${path}.${issue.path}` : issue.path, issue.code, issue.message);
}

export function readRecipe(value: unknown): RecipeRead<PictureRecipe>;
export function readRecipe(value: unknown, kind: "transition"): RecipeRead<TransitionRecipe>;
export function readRecipe(value: unknown, kind: "effect"): RecipeRead<EffectRecipe>;
export function readRecipe(value: unknown, kind?: PictureRecipe["kind"]): RecipeRead<PictureRecipe> {
  const issues = new Issues();
  checkRecipe(issues, value);
  if (issues.empty && kind && (value as PictureRecipe).kind !== kind) issues.add("kind", "invalid_value", `expected ${kind === "effect" ? "an effect" : "a transition"}`);
  return issues.empty ? { ok: true, recipe: JSON.parse(JSON.stringify(value)) as PictureRecipe } : { ok: false, issues: issues.list.map((i) => `${i.path || "the treatment"}: ${i.message}`) };
}
