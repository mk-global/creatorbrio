/**
 * `graphics.episode-label` 1.0.0 (#587): where in a series the picture is
 * from, small at the top left of the safe zone, clear of captions, lower
 * thirds and faces in most pictures.
 *
 * Parameters: `text` 1 to 60 characters, room for a series' name. Text rules as for captions.
 *
 * Motion: it fades in over 8 frames and out over the clip's final 10.
 */
import type { JsonValue } from "@/types/production";
import { animation, escapeHtml, fitFontSize, inOut, showKeyframes, showWindow, unit, zoneSize } from "./emit";
import { Reader, textLength } from "./params";
import type { CapabilityDefinition, EmitContext, Emitted, ParseResult } from "./types";

export const EPISODE_LABEL_LIMIT = 60;
const IN_FRAMES = 8;
const OUT_FRAMES = 10;

export interface EpisodeLabel {
  text: string;
}

function parse(params: JsonValue): ParseResult<EpisodeLabel> {
  const r = new Reader();
  const o = r.object(params, "", ["text"]);
  const text = o && "text" in o ? r.text(o.text, "/text", 1, EPISODE_LABEL_LIMIT) : null;
  return r.ok && text !== null ? { ok: true, value: { text } } : { ok: false, issues: r.issues };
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
  const css = [
    showKeyframes(`${c}-show`),
    `@keyframes ${c}-in { from { opacity: 0 } to { opacity: 1 } }`,
    `@keyframes ${c}-out { from { opacity: 1 } to { opacity: 0 } }`,
    `.${c} { position: absolute; left: ${ctx.safeZone.left}px; top: ${ctx.safeZone.top}px; max-width: ${width}px; visibility: hidden; animation: ${showWindow(`${c}-show`, startFrame, durationFrames, fps)} }`,
    `.${c}-p { padding: ${unit(ctx.canvas, 8)}px ${padX}px; background: rgba(12, 12, 16, 0.62); border-radius: ${unit(ctx.canvas, 6)}px; color: #ffffff; font-family: ${ctx.fontFamily}; font-weight: 700; font-size: ${px}px; line-height: ${Math.ceil(px * 1.25)}px; white-space: nowrap; overflow: hidden${moves.length ? `; animation: ${moves.join(", ")}` : ""} }`,
  ];
  return { css: css.join("\n"), html: `<div class="${c}"><div class="${c}-p">${escapeHtml(params.text)}</div></div>` };
}

export const EPISODE_LABEL: CapabilityDefinition<EpisodeLabel> = {
  id: "graphics.episode-label",
  version: "1.0.0",
  kind: "graphic",
  describe: "The season and episode a picture is from, small at the top left.",
  parse,
  emit,
};
