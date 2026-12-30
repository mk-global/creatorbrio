/**
 * `graphics.episode-label` 1.0.0 (#587): where in a series the picture is
 * from, small at the top left of the safe zone, clear of captions, lower
 * thirds and faces in most pictures.
 *
 * Parameters: `text` 1 to 60 characters, room for a series' name; optional
 * `title`, the episode's own, 1 to 48; optional `look` (`look.ts`). Text rules
 * as for captions. With a look (#602) it is the brand's name label in small: a
 * bar of the accent, and the title over the season and episode on a ground
 * that runs out to the right.
 *
 * Motion: it fades in over 8 frames and out over the clip's final 10.
 */
import type { JsonValue } from "@/types/production";
import { animation, escapeHtml, fitFontSize, inOut, showKeyframes, showWindow, unit, zoneSize } from "./emit";
import { face, lookFonts, readLook, type ClipLook } from "./look";
import { Reader, textLength } from "./params";
import type { CapabilityDefinition, EmitContext, Emitted, ParseResult } from "./types";

export const EPISODE_LABEL_LIMIT = 60;
export const EPISODE_TITLE_LIMIT = 48;
const IN_FRAMES = 8;
const OUT_FRAMES = 10;

export interface EpisodeLabel {
  text: string;
  title?: string;
  look?: ClipLook;
}

function parse(params: JsonValue): ParseResult<EpisodeLabel> {
  const r = new Reader();
  const o = r.object(params, "", ["text"], ["title", "look"]);
  const text = o && "text" in o ? r.text(o.text, "/text", 1, EPISODE_LABEL_LIMIT) : null;
  const title = o && "title" in o ? r.text(o.title, "/title", 1, EPISODE_TITLE_LIMIT) : undefined;
  const look = o && "look" in o ? readLook(r, o.look, "/look") : undefined;
  return r.ok && text !== null ? { ok: true, value: { text, ...(title ? { title } : {}), ...(look ? { look } : {}) } } : { ok: false, issues: r.issues };
}

function emit(params: EpisodeLabel, ctx: EmitContext): Emitted {
  const { prefix: c, fps, startFrame, durationFrames } = ctx;
  const width = Math.floor(zoneSize(ctx.safeZone).width * 0.6);
  const padX = unit(ctx.canvas, 16);
  const px = fitFontSize(textLength(params.text), 1, width - 2 * padX, unit(ctx.canvas, 30));
  const motion = inOut(durationFrames, IN_FRAMES, OUT_FRAMES);
  const moves = [
    motion.in > 0 ? animation(`${c}-in`, startFrame, motion.in, fps, "linear", "both") : "",
    motion.out > 0 ? animation(`${c}-out`, startFrame + durationFrames - motion.out, motion.out, fps, "linear", "forwards") : "",
  ].filter((m) => m !== "");
  if (params.look) return emitInLook(params, params.look, ctx, moves);
  const css = [
    showKeyframes(`${c}-show`),
    `@keyframes ${c}-in { from { opacity: 0 } to { opacity: 1 } }`,
    `@keyframes ${c}-out { from { opacity: 1 } to { opacity: 0 } }`,
    `.${c} { position: absolute; left: ${ctx.safeZone.left}px; top: ${ctx.safeZone.top}px; max-width: ${width}px; visibility: hidden; animation: ${showWindow(`${c}-show`, startFrame, durationFrames, fps)} }`,
    `.${c}-p { padding: ${unit(ctx.canvas, 8)}px ${padX}px; background: rgba(12, 12, 16, 0.62); border-radius: ${unit(ctx.canvas, 6)}px; color: #ffffff; font-family: ${ctx.fontFamily}; font-weight: 700; font-size: ${px}px; line-height: ${Math.ceil(px * 1.25)}px; white-space: nowrap; overflow: hidden${moves.length ? `; animation: ${moves.join(", ")}` : ""} }`,
  ];
  return { css: css.join("\n"), html: `<div class="${c}"><div class="${c}-p">${escapeHtml(params.text)}</div></div>` };
}

/** The label in a brand's look: on one line the season and episode, or under the episode's title. */
function emitInLook(params: EpisodeLabel, look: ClipLook, ctx: EmitContext, moves: string[]): Emitted {
  const { prefix: c, fps, startFrame, durationFrames } = ctx;
  const u = (px: number) => unit(ctx.canvas, px);
  const width = Math.floor(zoneSize(ctx.safeZone).width * (ctx.canvas.width > ctx.canvas.height ? 0.62 : 0.84));
  const [left, right] = [u(24), u(56)];
  const inner = width - left - right;
  const [heading, body] = [face(look.heading), face(look.body)];
  const main = params.title ?? params.text;
  // A long title goes over two lines before it is set smaller than it can be read.
  const lines = params.title && textLength(main) > 24 ? 2 : 1;
  const mainPx = Math.round(fitFontSize(textLength(main), lines, inner, u(params.title ? 44 : 38)) * (params.title ? heading : body).scale);
  const subPx = Math.round(fitFontSize(textLength(params.text), textLength(params.text) > 32 ? 2 : 1, inner, u(28)) * body.scale);
  const line = (px: number) => `font-size: ${px}px; line-height: ${Math.ceil(px * 1.2)}px; max-height: ${2 * Math.ceil(px * 1.2)}px; text-wrap: balance; overflow: hidden`;
  const css = [
    showKeyframes(`${c}-show`),
    `@keyframes ${c}-in { from { opacity: 0 } to { opacity: 1 } }`,
    `@keyframes ${c}-out { from { opacity: 1 } to { opacity: 0 } }`,
    `.${c} { position: absolute; left: ${ctx.safeZone.left}px; top: ${ctx.safeZone.top}px; max-width: ${width}px; visibility: hidden; animation: ${showWindow(`${c}-show`, startFrame, durationFrames, fps)} }`,
    `.${c}-p { box-sizing: border-box; padding: ${u(14)}px ${right}px ${u(14)}px ${left}px; border-left: ${u(6)}px solid ${look.accent}; background: linear-gradient(90deg, ${look.ground}eb 0%, ${look.ground}e0 calc(100% - ${right}px), ${look.ground}00 100%); color: ${look.text}${moves.length ? `; animation: ${moves.join(", ")}` : ""} }`,
    `.${c}-t { font-family: ${params.title ? heading.css : body.css}; font-weight: 700; ${line(mainPx)} }`,
    ...(params.title ? [`.${c}-s { margin-top: ${u(2)}px; font-family: ${body.css}; font-weight: 700; color: ${look.accent}; ${line(subPx)} }`] : []),
  ];
  const under = params.title ? `<div class="${c}-s">${escapeHtml(params.text)}</div>` : "";
  return { css: css.join("\n"), html: `<div class="${c}"><div class="${c}-p"><div class="${c}-t">${escapeHtml(main)}</div>${under}</div></div>` };
}

export const EPISODE_LABEL: CapabilityDefinition<EpisodeLabel> = {
  id: "graphics.episode-label",
  version: "1.0.0",
  kind: "graphic",
  describe: "The season and episode a picture is from, small at the top left.",
  parse,
  fonts: ({ look }) => lookFonts(look),
  emit,
};
