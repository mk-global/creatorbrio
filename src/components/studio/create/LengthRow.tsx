import { runningTime } from "@/lib/video/studio/media-labels";
import type { VideoFormat } from "@/lib/video/studio/creation-prefs";
import { DEFAULT_LENGTH, LENGTHS, typedTime, type ChosenLength, type LengthChoice, type TypedTime } from "@/lib/video/studio/video-length";
import { cn } from "@/lib/utils";
import { controlClass, Row } from "./SummaryParts";

const CUSTOM = "custom";
const OPEN = "open";
const clock = (seconds: number) => runningTime(seconds * 1_000_000);
/** Puts the keyboard in a field the press that asked for it is about to show. */
const focusSoon = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

/** Minutes and seconds, side by side, under one name; `shown` is the words before them, none when they stand alone. */
function TimeFields({ id, label, shown, value, invalid, describedBy, onChange }: { id: string; label: string; shown?: string; value: TypedTime; invalid: boolean; describedBy: string; onChange: (next: TypedTime) => void }) {
  const part = (key: keyof TypedTime, unit: string) => (
    <label className="flex items-center gap-1.5">
      <input id={`${id}-${key}`} aria-label={`${label}, ${key}`} aria-invalid={invalid || undefined} aria-describedby={describedBy} inputMode="numeric" maxLength={3} autoComplete="off" value={value[key]} onChange={(e) => onChange({ ...value, [key]: e.target.value })} className={cn(controlClass, "w-14 px-2 text-center tabular-nums")} />
      {unit}
    </label>
  );
  return (
    <div role="group" aria-label={label} className="flex items-center gap-3 text-[14px] text-ink">
      {shown && <span className="w-16 shrink-0">{shown}</span>}
      {part("minutes", "min")}
      {part("seconds", "sec")}
    </div>
  );
}

/**
 * How long the video is (#558): a quick choice or a length typed in minutes
 * and seconds, and how far the story may run either side of it, the usual
 * spread unless the creator sets their own. What cannot be used stays as it
 * was typed, with the reason.
 */
export function LengthRow({ format, choice, chosen, onChange }: { format: VideoFormat; choice: LengthChoice; chosen: ChosenLength; onChange: (next: Partial<LengthChoice>) => void }) {
  const seconds = choice.seconds ?? DEFAULT_LENGTH[format];
  // A length remembered or kept from the other platform that is no quick choice here is shown as a typed one.
  const open = choice.open === true;
  const typed = open ? null : choice.typedLength ?? (LENGTHS[format].some((l) => l.seconds === seconds) ? null : typedTime(seconds));
  const own = open ? null : (choice.typedRange ?? null);
  const invalid = chosen.problem?.on ?? null;
  return (
    <Row label="Length">
      <label htmlFor="video-length" className="sr-only">
        Length
      </label>
      <select
        id="video-length"
        value={open ? OPEN : typed ? CUSTOM : seconds}
        onChange={(e) => {
          if (e.target.value === OPEN) return onChange({ open: true });
          if (e.target.value !== CUSTOM) return onChange({ open: false, seconds: Number(e.target.value), typedLength: null });
          onChange({ open: false, typedLength: typedTime(seconds) });
          focusSoon("video-length-minutes");
        }}
        className={controlClass}
      >
        {LENGTHS[format].map((l) => (
          <option key={l.seconds} value={l.seconds}>
            {l.label}
          </option>
        ))}
        <option value={CUSTOM}>Custom</option>
        <option value={OPEN}>Let Claude decide</option>
      </select>
      {typed && (
        <div className="mt-3">
          <TimeFields id="video-length" label="Custom length" shown={own ? "Length" : undefined} value={typed} invalid={invalid === "length"} describedBy="video-length-note" onChange={(typedLength) => onChange({ typedLength })} />
        </div>
      )}
      {own && (
        <div className={cn("space-y-2", typed ? "mt-2" : "mt-3")}>
          <TimeFields id="video-at-least" label="At least" shown="At least" value={own.atLeast} invalid={invalid === "range"} describedBy="video-length-note" onChange={(atLeast) => onChange({ typedRange: { ...own, atLeast } })} />
          <TimeFields id="video-at-most" label="At most" shown="At most" value={own.atMost} invalid={invalid === "range"} describedBy="video-length-note" onChange={(atMost) => onChange({ typedRange: { ...own, atMost } })} />
        </div>
      )}
      <p id="video-length-note" aria-live="polite" className={cn("mt-2 text-[13px]", !open && chosen.problem ? "text-alert" : "text-graphite")}>
        {open ? "As long as the story holds." : chosen.problem ? chosen.problem.message : own ? `The script is written for about ${clock(chosen.aim)}, the middle of this range.` : `It may run from ${clock(chosen.range.min)} to ${clock(chosen.range.max)}, as the story needs.`}
      </p>
      {open ? null : own ? (
        <button type="button" className="btn btn-ghost btn-sm mt-2 -ml-3" onClick={() => {
            onChange({ typedRange: null });
            focusSoon("video-length");
          }}>
          Use the usual range
        </button>
      ) : (
        !chosen.problem && (
          // The fields start from the usual range, so the person changes the end they care about and not both.
          <button type="button" className="btn btn-ghost btn-sm mt-2 -ml-3" onClick={() => {
              onChange({ typedRange: { atLeast: typedTime(chosen.range.min), atMost: typedTime(chosen.range.max) } });
              focusSoon("video-at-least-minutes");
            }}>
            Set my own range
          </button>
        )
      )}
    </Row>
  );
}
