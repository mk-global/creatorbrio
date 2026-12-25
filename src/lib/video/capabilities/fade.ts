/**
 * `graphics.fade` 1.0.0 (#554): the picture fading to black over the clip's
 * whole length and staying there, for the end of a video. It covers the whole
 * canvas, so it sits on a track above every other.
 *
 * Parameters: `to` "black".
 */
import type { JsonValue } from "@/types/production";
import { animation, showKeyframes, showWindow } from "./emit";
import { Reader } from "./params";
import type { CapabilityDefinition, EmitContext, Emitted, ParseResult } from "./types";

export interface Fade {
  to: "black";
}

function parse(params: JsonValue): ParseResult<Fade> {
  const r = new Reader();
  const o = r.object(params, "", ["to"]);
  const to = o && "to" in o ? r.oneOf(o.to, "/to", ["black"] as const) : null;
  return r.ok && to !== null ? { ok: true, value: { to } } : { ok: false, issues: r.issues };
}

function emit(_params: Fade, ctx: EmitContext): Emitted {
  const { prefix: c, fps, startFrame, durationFrames, canvas } = ctx;
  // The last frame shown is fully black, so the video never ends on a trace of the picture.
  const toBlack = Math.max(1, durationFrames - 1);
  const css = [
    showKeyframes(`${c}-show`),
    `@keyframes ${c}-in { from { opacity: 0 } to { opacity: 1 } }`,
    `.${c} { position: absolute; left: 0; top: 0; width: ${canvas.width}px; height: ${canvas.height}px; background: #000000; visibility: hidden; animation: ${showWindow(`${c}-show`, startFrame, durationFrames, fps)}, ${animation(`${c}-in`, startFrame, toBlack, fps, "linear", "both")} }`,
  ];
  return { css: css.join("\n"), html: `<div class="${c}"></div>` };
}

export const FADE: CapabilityDefinition<Fade> = {
  id: "graphics.fade",
  version: "1.0.0",
  kind: "graphic",
  describe: "The picture fades to black over the clip's length.",
  parse,
  emit,
};
