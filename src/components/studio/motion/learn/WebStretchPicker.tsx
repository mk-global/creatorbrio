"use client";

/** Saying which seconds of a public video to study (#530): its moment is typed, and seen in YouTube's own player. */
import { useId, useState } from "react";
import { Loader2, ScanSearch } from "lucide-react";

import { REFERENCE_LIMITS, type ReferenceView } from "@/lib/video/motion/reference-types";
import { clock, momentOf, stretchAt } from "@/lib/video/studio/motion-library";
import { WATCHED } from "./sent";
import type { Stretch } from "./StretchPicker";
import { WebPlayer } from "./WebPlayer";

export function WebStretchPicker({ reference, atUs, sending, error, onStudy }: { reference: ReferenceView; atUs: number | null; sending: boolean; error: string | null; onStudy: (stretch: Stretch, ask: string) => void }) {
  const id = useId();
  const [typed, setTyped] = useState(atUs === null ? "" : clock(atUs));
  const [ask, setAsk] = useState("");
  const at = momentOf(typed);
  const beyond = at !== null && reference.durationUs !== null && at >= reference.durationUs;
  // How long the video is, only Gemini said, so it is told and stops nothing.
  const stretch = at === null ? null : stretchAt(at, Number.MAX_SAFE_INTEGER);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (stretch && !sending) onStudy(stretch, ask.trim());
      }}
    >
      <label htmlFor={`${id}-at`} className="block text-[14px] font-medium text-ink">
        When does it begin?
      </label>
      <div className="mt-1.5 flex flex-wrap items-center gap-3">
        <input id={`${id}-at`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="1:23" autoComplete="off" className="field !h-10 !w-[110px] !text-[14px] tabular-nums" />
        <p className="min-w-0 flex-1 basis-[200px] text-[14px] text-graphite" aria-live="polite">
          {stretch ? (
            <>
              Studies <span className="font-semibold text-ink tabular-nums">{clock(stretch.startUs)}</span> to <span className="font-semibold text-ink tabular-nums">{clock(stretch.endUs)}</span>
              {beyond && `. Gemini took the video to be about ${clock(reference.durationUs!)} long, so check the time.`}
            </>
          ) : (
            "The time in the video, as its player shows it."
          )}
        </p>
      </div>
      {stretch && (
        <div className="mt-4">
          <WebPlayer videoId={reference.web!.videoId} width={reference.width} height={reference.height} stretch={stretch} label="These seconds" />
        </div>
      )}
      <label htmlFor={`${id}-ask`} className="mt-4 block text-[14px] font-medium text-ink">
        What should it look at? <span className="font-normal text-graphite">(optional)</span>
      </label>
      <input id={`${id}-ask`} value={ask} maxLength={REFERENCE_LIMITS.ask} onChange={(e) => setAsk(e.target.value)} placeholder="The way the title comes in" className="field mt-1.5 !text-[14px]" />
      {error && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-[240px] text-[13px] text-graphite">{WATCHED}</p>
        <button type="submit" className="btn btn-primary ml-auto" disabled={sending || !stretch}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ScanSearch className="size-4" aria-hidden />}
          Study this
        </button>
      </div>
    </form>
  );
}
