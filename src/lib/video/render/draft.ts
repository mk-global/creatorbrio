/**
 * A draft of a video (#603): the same plan, timing and sound at a third of the
 * size, encoded quickly, for the one who looks at a video before it is
 * finished. A look reads small pictures of it, so a full export was minutes of
 * drawing nobody saw. It goes through the same render jobs and is marked in
 * its request and its record; it is never an export, so nothing that lists,
 * serves or reuses exports knows of it. Pure.
 */
import type { CoverPlacement, RenderPlan } from "./plan";
import type { ExportProfile } from "./profile";

/** Named in the fingerprint of a draft, so a change here makes a new one. */
export const DRAFT_VERSION = 1;
/** Every canvas an export has divides by this into whole, even sides: 640x360 for a wide video. */
const SMALLER = 3;

function placed({ scaledWidth, scaledHeight, offsetX, offsetY }: CoverPlacement, canvas: { width: number; height: number }): CoverPlacement {
  const width = Math.max(canvas.width, Math.round(scaledWidth / SMALLER));
  const height = Math.max(canvas.height, Math.round(scaledHeight / SMALLER));
  return { scaledWidth: width, scaledHeight: height, offsetX: Math.min(Math.round(offsetX / SMALLER), width - canvas.width), offsetY: Math.min(Math.round(offsetY / SMALLER), height - canvas.height) };
}

/** The plan of a draft: what is shown and heard, and when, is the export's own. */
export function draftPlan(plan: RenderPlan): RenderPlan {
  const canvas = { ...plan.canvas, width: plan.canvas.width / SMALLER, height: plan.canvas.height / SMALLER };
  if (canvas.width % 2 !== 0 || canvas.height % 2 !== 0) throw new Error("this canvas has no draft size");
  return {
    ...plan,
    canvas,
    video: plan.video.map((layer) => {
      const placement = placed(layer.placement, canvas);
      // Within the smaller picture, whatever rounding made of its size.
      const inside = (at: number, size: number, whole: number) => Math.max(0, Math.min(at, whole - size));
      return {
        ...layer,
        placement,
        ...(layer.framing
          ? {
              framing: layer.framing.map((w) => {
                const width = Math.min(w.width / SMALLER, placement.scaledWidth, (placement.scaledHeight * canvas.width) / canvas.height);
                const height = (width * canvas.height) / canvas.width;
                return { ...w, width, height, x: inside(w.x / SMALLER, width, placement.scaledWidth), y: inside(w.y / SMALLER, height, placement.scaledHeight) };
              }),
            }
          : {}),
      };
    }),
  };
}

/**
 * The export's profile, encoded quickly: a file for looking at, with the same sound. With `anyLoudness` how loud it
 * came out is measured and not required (#622): whoever watches it is there to find such things, and a few seconds of a
 * video often cannot be brought to the loudness of the whole.
 */
export function draftProfile(profile: ExportProfile, anyLoudness = false): ExportProfile {
  return { ...profile, ...(anyLoudness ? { loudness: { ...profile.loudness, toleranceLu: 100 } } : {}), video: { ...profile.video, preset: "veryfast", crf: 26 } };
}
