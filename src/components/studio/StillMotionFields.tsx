"use client";

/**
 * How a still moves (#513): a named motion, how close it gets and the point it
 * looks at. The document holds only crops, so the choice shown is read back
 * from them (`motionOf`); crops no named motion makes are "Custom" and stay as
 * they are until the person picks another.
 */
import { useId } from "react";

import { cn } from "@/lib/utils";
import { FOCUS_POINTS, motionOf, type Closeness, type FocusPoint, type PictureSize, type StillMotion, type StillMove } from "@/lib/video/still-motion";
import type { StillClip } from "@/types/production";
import { ChoiceField, FieldLabel } from "./InspectorFields";

const MOVES: { value: StillMove; label: string }[] = [
  { value: "none", label: "None" },
  { value: "push-in", label: "Gentle push-in" },
  { value: "pull-out", label: "Pull-out" },
  { value: "pan-left", label: "Pan left" },
  { value: "pan-right", label: "Pan right" },
  { value: "detail", label: "Steady crop on a detail" },
];
const CLOSENESS_LABELS: { value: Closeness; label: string }[] = [
  { value: "gentle", label: "Gentle" },
  { value: "closer", label: "Closer" },
  { value: "close", label: "Close" },
];
const POINT_NAMES = ["Top left", "Top", "Top right", "Left", "Centre", "Right", "Bottom left", "Bottom", "Bottom right"];
const CUSTOM = "custom";
/** What a still without a named motion starts from when one is picked. */
const PLAIN: StillMotion = { move: "none", closeness: "gentle", focus: { x: 0.5, y: 0.5 } };

interface Props {
  clip: StillClip;
  /** The picture's upright size, or null while its media is not read. */
  picture: PictureSize | null;
  canvas: PictureSize;
  onChange(motion: StillMotion): void;
}

export function StillMotionFields({ clip, picture, canvas, onChange }: Props) {
  const id = useId();
  const named = picture ? motionOf(clip.framing, picture, canvas, clip.duration) : null;
  const motion = named ?? PLAIN;

  return (
    <fieldset disabled={!picture} className="flex min-w-0 flex-col gap-3 px-4 py-3 disabled:opacity-60">
      <legend className="sr-only">Motion</legend>
      <div>
        <FieldLabel htmlFor={`${id}-move`}>Motion</FieldLabel>
        <select
          id={`${id}-move`}
          value={named ? named.move : CUSTOM}
          onChange={(e) => {
            const move = MOVES.find((m) => m.value === e.target.value)?.value;
            // A crop as wide as a gentle push shows no detail, so a detail starts closer.
            if (move) onChange({ ...motion, move, closeness: move === "detail" && motion.move !== "detail" && motion.closeness === "gentle" ? "closer" : motion.closeness });
          }}
          className="h-8 w-full rounded-lg border border-border bg-surface px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {!named && (
            <option value={CUSTOM} disabled>
              Custom
            </option>
          )}
          {MOVES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        {!picture && <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">Its picture is not in the library right now, so its motion cannot be changed.</p>}
        {picture && !named && <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">This still has framing of its own. It is kept until you choose another motion.</p>}
      </div>
      {named && named.move !== "none" && picture && (
        <>
          <ChoiceField label="How close" value={named.closeness} options={CLOSENESS_LABELS} onChange={(closeness) => onChange({ ...named, closeness })} />
          <PointPicker picture={picture} focus={named.focus} onChange={(focus) => onChange({ ...named, focus })} />
        </>
      )}
    </fieldset>
  );
}

/** Where the motion looks: nine points over the picture's own shape, one radio group that the arrow keys move through. */
function PointPicker({ picture, focus, onChange }: { picture: PictureSize; focus: FocusPoint; onChange(focus: FocusPoint): void }) {
  const name = useId();
  const away = (p: FocusPoint) => Math.hypot(p.x - focus.x, p.y - focus.y);
  // A picture without a chosen point looks a little above the centre: it shows as the nearest point.
  const chosen = FOCUS_POINTS.reduce((best, p, i) => (away(p) < away(FOCUS_POINTS[best]) ? i : best), 0);
  return (
    <fieldset>
      <legend className="mb-1 text-xs font-medium text-foreground">Look at</legend>
      <div className="inline-grid h-24 min-w-24 grid-cols-3 overflow-hidden rounded-lg border border-border bg-muted" style={{ aspectRatio: `${picture.width} / ${picture.height}` }}>
        {FOCUS_POINTS.map((point, i) => (
          <label key={POINT_NAMES[i]} title={POINT_NAMES[i]} className="flex cursor-pointer items-center justify-center hover:bg-surface has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring">
            <input type="radio" name={name} checked={i === chosen} onChange={() => onChange(point)} className="sr-only" aria-label={POINT_NAMES[i]} />
            <span className={cn("rounded-full", i === chosen ? "h-3 w-3 bg-foreground" : "h-1.5 w-1.5 bg-muted-foreground")} aria-hidden />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
