/**
 * `graphics.motion` 1.0.0 (#528): a motion graphic in a video. Its parameters
 * hold the whole design with its content, style, pace and place
 * (`readMotionGraphic`), so a video never depends on the library: changing or
 * deleting the graphic there changes no video that uses it.
 *
 * Unlike the other capabilities it may draw over the whole canvas, because a
 * graphic can be the whole picture; its designs are asked to keep their words
 * inside the safe zone.
 */
import type { CapabilityDefinition, CapabilityIssue, ClipFrame, EmitContext } from "@/lib/video/capabilities/types";
import { Issues, jsonValue } from "@/lib/video/production/primitives";
import { safeZoneFor } from "@/lib/video/capabilities/safe-zone";
import { coverage } from "./coverage";
import { imagesOf, readMotionGraphic } from "./design";
import { emitMotion } from "./emit";
import { MOTION_FONTS, type MotionFontId } from "./fonts";
import { styleOf, TooHeavy } from "./layout";
import { REFERENCE, type MotionGraphic } from "./types";

export const MOTION_CAPABILITY = { id: "graphics.motion", version: "1.0.0" } as const;

const context = (clip: ClipFrame): EmitContext => ({ ...clip, prefix: "c0", startFrame: 0, safeZone: safeZoneFor(clip.canvas), fontFamily: MOTION_FONTS.sans.css });

export function motionFonts(graphic: Pick<MotionGraphic, "design" | "style">): MotionFontId[] {
  const { heading, body } = styleOf(graphic).fonts;
  return heading === body ? [heading] : [heading, body];
}

function drawnIssues(graphic: MotionGraphic, ctx: EmitContext): CapabilityIssue[] {
  try {
    emitMotion(graphic, ctx);
    return [];
  } catch (error) {
    if (error instanceof TooHeavy) return [{ path: "/design/layers", message: error.message }];
    throw error;
  }
}

/** Why no video could hold this graphic, in either shape: it is too much to draw, or too much for a production's document. Empty when one can. */
export function undrawable(graphic: MotionGraphic): CapabilityIssue[] {
  const size = new Issues();
  if (!jsonValue(size, graphic, "")) return size.list.slice(0, 1).map(({ message }) => ({ path: "/design", message: `it is too large: ${message}` }));
  const durationFrames = Math.max(1, Math.round((graphic.design.duration / graphic.speed) * 30));
  return (["wide", "tall"] as const).flatMap((layout) => drawnIssues(graphic, context({ durationFrames, fps: 30, canvas: REFERENCE[layout] }))).slice(0, 1);
}

export const MOTION: CapabilityDefinition<MotionGraphic> = {
  ...MOTION_CAPABILITY,
  kind: "graphic",
  describe: "An animated graphic from the Motion Graphics Library: its whole design with the content, style, pace and place this video gives it.",
  parse(params, clip) {
    const read = readMotionGraphic(params);
    if (!read.ok) return read;
    // What is admitted can be drawn: a list can hold more than its design was made with.
    const issues = drawnIssues(read.value, context(clip));
    return issues.length > 0 ? { ok: false, issues } : read;
  },
  pictures: (graphic) => imagesOf(graphic).map(({ mediaId, frameUs }) => ({ mediaId, ...(frameUs === undefined ? {} : { frameUs }) })),
  fonts: motionFonts,
  covers: coverage,
  emit: emitMotion,
};
