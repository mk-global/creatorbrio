/**
 * What is drawn at a frame that is treated (#615): which clips' pictures, at
 * which of their frames, and every number the shaders need. Worked out from
 * the render plan alone, so the preview and the export draw the same frame.
 * Pure.
 */
import { MIX_SHAPES, PICTURE_EDGES, type EffectRecipe, type PictureChannels, type PictureLayer, type TransitionRecipe } from "@/types/picture";
import type { PlanEffect, PlanTransition, RenderPlan } from "@/lib/video/render/plan";
import { LAYER_CHANNELS, LAYER_ORDER, MIX_CHANNELS, MIX_ORDER, type ChannelRule, type LayerChannel } from "./channels";
import { channelAt } from "./recipe";

export interface LayerPass {
  /** Every layer channel, in `LAYER_ORDER`. */
  c: number[];
  /** Zoom, x, y and rotation as the shutter closes: the same as at its opening when nothing is smeared. */
  to: number[];
  edge: number;
  box: number;
  point: [number, number];
  dark: number[];
  light: number[];
  ring: number[];
  seed: number;
  tick: number;
}

export interface DrawnLayer {
  clipId: string;
  /** The frame of the clip that is shown: before 0 or past its end while it is seen beyond its own cut. */
  frame: number;
  passes: LayerPass[];
}

export interface Drawing {
  /** The outgoing and the incoming picture; without a mix, only the first. */
  layers: [DrawnLayer | null, DrawnLayer | null];
  mix: { shape: number; c: number[]; angle: number; count: number; feather: number; light: number[]; point: [number, number]; seed: number } | null;
}

type Pictured = Pick<RenderPlan, "video" | "picture" | "canvas">;

/** How far each side of a frame its shutter is open, in frames. */
const SHUTTER = 0.4;
/** How often specks, tears and flicker change, a second. */
const TICKS = 12;

export const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/** A number from 0 to 1 for a whole number, always the same one. */
function chance(n: number, salt: number): number {
  let x = (Math.imul(n | 0, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 0xffffffff;
}
/** From -1 to 1, without jumps. */
function drift(at: number, salt: number): number {
  const i = Math.floor(at);
  const f = at - i;
  const k = f * f * (3 - 2 * f);
  return (chance(i, salt) * (1 - k) + chance(i + 1, salt) * k) * 2 - 1;
}

const within = (rule: ChannelRule, v: number) => Math.max(rule.min, Math.min(rule.max, v));

/** Channels at `t`, with how much of the treatment has come and how strong it is; `seconds` drives what is uneven by nature. */
function channelsAt(channels: PictureChannels, t: number, come: number, strength: number, seconds: number): Record<LayerChannel, number> {
  const out = {} as Record<LayerChannel, number>;
  for (const name of LAYER_ORDER) {
    const rule: ChannelRule = LAYER_CHANNELS[name];
    const v = channelAt(channels[name], rule.neutral, t);
    out[name] = name === "region" || name === "feather" ? v : within(rule, rule.neutral + (v - rule.neutral) * come * (rule.look ? strength : 1));
  }
  if (out.shake > 0) {
    const s = out.shake;
    const speed = 1.1 + s * 7;
    out.x += drift(seconds * speed, 1) * 0.03 * s;
    out.y += drift(seconds * speed, 2) * 0.04 * s;
    out.rotate += drift(seconds * speed * 0.8, 3) * 1.6 * s;
    // A little closer, so that what comes in at the edges is seldom seen.
    out.zoom *= 1 + 0.07 * s;
  }
  if (out.flicker > 0) out.exposure += drift(seconds * TICKS, 4) * 0.22 * out.flicker;
  return out;
}

function passOf(layer: PictureLayer, at: { t: number; open: number; close: number; seconds: number }, come: number, strength: number, motionBlur: boolean, point: { x: number; y: number } | undefined, region: EffectRecipe["region"], fps: number): LayerPass {
  const now = channelsAt(layer.channels, motionBlur ? at.open : at.t, come, strength, at.seconds);
  const mid = motionBlur ? channelsAt(layer.channels, at.t, come, strength, at.seconds) : now;
  const end = motionBlur ? channelsAt(layer.channels, at.close, come, strength, at.seconds) : now;
  const placing = new Set<LayerChannel>(["zoom", "x", "y", "rotate"]);
  return {
    c: LAYER_ORDER.map((name) => (placing.has(name) ? now[name] : mid[name])),
    to: [end.zoom, end.x, end.y, end.rotate],
    edge: PICTURE_EDGES.indexOf(layer.edge ?? "mirror"),
    box: region?.shape === "box" ? 1 : 0,
    point: [point?.x ?? 0.5, point?.y ?? 0.5],
    dark: rgb(layer.tint?.dark ?? "#000000"),
    light: rgb(layer.tint?.light ?? "#ffffff"),
    ring: rgb(region?.ring ?? "#ffffff"),
    seed: Math.max(0, Math.round(at.seconds * fps)),
    tick: Math.max(0, Math.floor(at.seconds * TICKS)),
  };
}

const eased = (u: number) => (u >= 1 ? 1 : u <= 0 ? 0 : u * u * (3 - 2 * u));

/** How much of an effect has come at a frame of it, counted from its first. */
export function comeAt(recipe: Pick<EffectRecipe, "comes" | "leaves">, frame: number, frames: number, fps: number): number {
  const fit = Math.min(1, frames / Math.max(1, (recipe.comes + recipe.leaves) * fps));
  const side = (seconds: number, from: number) => (seconds <= 0 ? 1 : eased((from + 0.5) / (seconds * fps * fit)));
  return Math.min(side(recipe.comes, frame), side(recipe.leaves, frames - 1 - frame));
}

function effectPass(e: PlanEffect, frame: number, seconds: number, fps: number): LayerPass {
  const at = Math.max(0, Math.min(e.durationFrames - 1, frame - e.startFrame));
  const t = (f: number) => (e.durationFrames <= 1 ? 1 : Math.max(0, Math.min(1, f / (e.durationFrames - 1))));
  return passOf(e.recipe.layer, { t: t(at), open: t(at - SHUTTER), close: t(at + SHUTTER), seconds }, comeAt(e.recipe, at, e.durationFrames, fps), e.strength, e.recipe.motionBlur === true, e.point, e.recipe.region, fps);
}

const covers = (e: { startFrame: number; durationFrames: number }, frame: number) => frame >= e.startFrame && frame < e.startFrame + e.durationFrames;

/** The effects a clip's picture has at a frame of the timeline; beyond its cut it keeps those of its nearest frame. */
function effectsOn(plan: Pictured, clip: { clipId: string; trackIndex: number; startFrame: number; durationFrames: number }, frame: number): LayerPass[] {
  const own = Math.max(clip.startFrame, Math.min(clip.startFrame + clip.durationFrames - 1, frame));
  const { fps } = plan.canvas;
  return (plan.picture?.effects ?? []).filter((e) => e.trackIndex === clip.trackIndex && (e.clipId === undefined || e.clipId === clip.clipId) && !e.not?.includes(clip.clipId) && covers(e, own)).map((e) => effectPass(e, own, frame / fps, fps));
}

export const transitionAt = (plan: Pictured, trackIndex: number, frame: number): PlanTransition | undefined => plan.picture?.transitions.find((t) => t.trackIndex === trackIndex && covers(t, frame));

function mixOf(t: PlanTransition, recipe: TransitionRecipe, at: number, seed: number): NonNullable<Drawing["mix"]> {
  return {
    shape: MIX_SHAPES.indexOf(recipe.mix.shape),
    c: MIX_ORDER.map((name) => {
      const rule: ChannelRule = MIX_CHANNELS[name];
      const v = channelAt(recipe.mix.channels[name], rule.neutral, at);
      return rule.look ? within(rule, v * t.strength) : v;
    }),
    angle: recipe.mix.angle ?? 0,
    count: recipe.mix.count ?? 8,
    feather: recipe.mix.feather ?? 0.1,
    light: rgb(recipe.mix.light ?? "#ffffff"),
    point: [t.point?.x ?? 0.5, t.point?.y ?? 0.5],
    seed,
  };
}

/** The frames of a clip a transition lies on, counted from the clip's start, and the last or first of its film that may be shown there. */
export interface Stretch {
  first: number;
  last: number;
  until?: number;
  since?: number;
  /** The pictures change at once: each is seen on its own side of the cut, and none has to reach beyond it. */
  atOnce?: true;
}

export function stretchOf(t: Pick<PlanTransition, "startFrame" | "durationFrames" | "from" | "to" | "recipe">, layer: { startFrame: number }, which: "out" | "in"): Stretch {
  const first = t.startFrame - layer.startFrame;
  return { first, last: first + t.durationFrames - 1, ...(which === "out" ? { until: t.from!.until } : { since: t.to.since }), ...(t.recipe.mix.shape === "cut" ? { atOnce: true as const } : {}) };
}

/**
 * The frame of its film a clip shows in a transition. Where the film has no more beyond the cut, what there is runs
 * slower under the transition and just reaches: a picture that stopped while the other moves would read as a fault.
 */
export function filmFrame(own: number, { first, last, until, since, atOnce }: Stretch): number {
  if (own < first || own > last) return own;
  if (atOnce) return Math.max(since ?? own, Math.min(until ?? own, own));
  if (until !== undefined && until < last) return until <= first ? until : Math.round(first + ((own - first) * (until - first)) / (last - first));
  if (since !== undefined && since > first) return since >= last ? since : Math.round(last - ((last - own) * (last - since)) / (last - first));
  return own;
}

/** What is drawn on a track at a frame, or null where its picture is shown as it is. */
export function drawingAt(plan: Pictured, trackIndex: number, frame: number): Drawing | null {
  const picture = plan.picture;
  if (!picture) return null;
  const { fps } = plan.canvas;
  const clip = (id: string) => plan.video.find((l) => l.clipId === id)!;
  const t = transitionAt(plan, trackIndex, frame);
  if (!t) {
    const layer = plan.video.find((l) => l.trackIndex === trackIndex && covers(l, frame));
    const passes = layer ? effectsOn(plan, layer, frame) : [];
    return layer && passes.length > 0 ? { layers: [{ clipId: layer.clipId, frame: frame - layer.startFrame, passes }, null], mix: null } : null;
  }
  const at = (f: number) => Math.max(0, Math.min(1, (f + 0.5) / t.durationFrames));
  const k = frame - t.startFrame;
  const when = { t: at(k), open: at(k - SHUTTER), close: at(k + SHUTTER), seconds: frame / fps };
  const side = (which: "out" | "in"): DrawnLayer | null => {
    const id = which === "out" ? t.from?.clipId : t.to.clipId;
    if (id === undefined) return null;
    const layer = clip(id);
    const own = frame - layer.startFrame;
    return {
      clipId: id,
      frame: filmFrame(own, stretchOf(t, layer, which)),
      passes: [...effectsOn(plan, layer, frame), passOf(t.recipe[which], when, 1, t.strength, t.recipe.motionBlur === true, t.point, undefined, fps)],
    };
  };
  const mix = mixOf(t, t.recipe, at(k), frame);
  // Where the pictures change at once, only the one that is seen is needed.
  const only = t.recipe.mix.shape === "cut" ? (mix.c[0] < 0.5 ? "out" : "in") : null;
  return { layers: [only === "in" ? null : side("out"), only === "out" ? null : side("in")], mix };
}

/** The frames of each track that are treated, in order; those that meet are one. */
export function treatedRanges(plan: Pictured): Array<{ trackIndex: number; startFrame: number; durationFrames: number }> {
  const picture = plan.picture;
  if (!picture) return [];
  const found: Array<{ track: number; from: number; to: number }> = picture.transitions.map((t) => ({ track: t.trackIndex, from: t.startFrame, to: t.startFrame + t.durationFrames }));
  for (const e of picture.effects) {
    for (const l of plan.video) {
      if (l.trackIndex !== e.trackIndex || (e.clipId !== undefined && e.clipId !== l.clipId) || e.not?.includes(l.clipId)) continue;
      const [from, to] = [Math.max(l.startFrame, e.startFrame), Math.min(l.startFrame + l.durationFrames, e.startFrame + e.durationFrames)];
      if (to > from) found.push({ track: l.trackIndex, from, to });
    }
  }
  const out: Array<{ track: number; from: number; to: number }> = [];
  for (const r of found.sort((a, b) => a.track - b.track || a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && last.track === r.track && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out.map((r) => ({ trackIndex: r.track, startFrame: r.from, durationFrames: r.to - r.from }));
}
