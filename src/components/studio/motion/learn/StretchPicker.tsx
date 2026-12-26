"use client";

/** Going to a moment of the video and setting the seconds to study (#529): by looking, by stepping, or by typing the time. */
import { useId, useRef, useState } from "react";
import { Loader2, Pause, Play, ScanSearch } from "lucide-react";

import { REFERENCE_LIMITS, type ReferenceView } from "@/lib/video/motion/reference-types";
import { clock, momentOf, stretchAt } from "@/lib/video/studio/motion-library";
import { ReferencePlayer } from "./ReferencePlayer";
import { STUDIED } from "./sent";

export interface Stretch {
  startUs: number;
  endUs: number;
}

const STEPS = [
  [-10e6, "Ten seconds back", "-10 s"],
  [-1e6, "One second back", "-1 s"],
  [-1e5, "A tenth of a second back", "-0.1 s"],
  [1e5, "A tenth of a second forward", "+0.1 s"],
  [1e6, "One second forward", "+1 s"],
  [10e6, "Ten seconds forward", "+10 s"],
] as const;

export function StretchPicker({ reference, sending, error, onStudy }: { reference: ReferenceView; sending: boolean; error: string | null; onStudy: (stretch: Stretch, ask: string) => void }) {
  const id = useId();
  // One on this computer was measured when it was chosen.
  const durationUs = reference.durationUs!;
  const player = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState(0);
  const [typed, setTyped] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playable, setPlayable] = useState(true);
  // It follows the moment looked at until the person sets an end of it.
  const [byHand, setByHand] = useState<Stretch | null>(null);
  const [ask, setAsk] = useState("");
  const stretch = byHand ?? stretchAt(at, durationUs);

  const go = (to: number) => {
    const next = Math.round(Math.min(Math.max(0, to), durationUs));
    setAt(next);
    setTyped(null);
    const video = player.current;
    if (!video) return;
    video.pause();
    video.currentTime = next / 1e6;
  };
  const start = () => {
    const startUs = Math.min(at, durationUs - REFERENCE_LIMITS.shortestUs);
    const endUs = Math.min(stretch.endUs > startUs ? stretch.endUs : durationUs, startUs + REFERENCE_LIMITS.stretchUs, durationUs);
    setByHand({ startUs, endUs: Math.max(endUs, startUs + REFERENCE_LIMITS.shortestUs) });
  };
  const end = () => {
    const endUs = Math.max(at, REFERENCE_LIMITS.shortestUs);
    const startUs = Math.max(stretch.startUs < endUs ? stretch.startUs : 0, endUs - REFERENCE_LIMITS.stretchUs);
    setByHand({ startUs: Math.min(startUs, endUs - REFERENCE_LIMITS.shortestUs), endUs });
  };
  const share = (us: number) => `${(us / durationUs) * 100}%`;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!sending) onStudy(stretch, ask.trim());
      }}
    >
      <ReferencePlayer reference={reference} stretch={stretch} player={player} label="The video" onTime={(us) => playing && setAt(us)} onPlaying={setPlaying} onUnplayable={() => setPlayable(false)} />
      <div className="relative mt-4">
        <span aria-hidden className="pointer-events-none absolute top-1/2 h-3 -translate-y-1/2 rounded-full bg-create/25" style={{ left: share(stretch.startUs), width: `max(4px, ${share(stretch.endUs - stretch.startUs)})` }} />
        <input type="range" min={0} max={durationUs} step={1e5} value={at} onChange={(e) => go(Number(e.target.value))} aria-label="Moment" aria-valuetext={clock(at)} className="relative block w-full accent-[var(--accent)]" />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {playable && (
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            onClick={() => {
              const video = player.current;
              if (!video) return;
              if (video.paused) void video.play().catch(() => undefined);
              else go(video.currentTime * 1e6);
            }}
          >
            {playing ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
            {playing ? "Pause" : "Play"}
          </button>
        )}
        <div role="group" aria-label="Step through the video" className="flex flex-wrap items-center gap-1">
          {STEPS.map(([by, label, text]) => (
            <button key={by} type="button" className="btn btn-ghost btn-sm !px-2 tabular-nums" aria-label={label} disabled={by < 0 ? at === 0 : at >= durationUs} onClick={() => go(at + by)}>
              {text}
            </button>
          ))}
        </div>
        <label htmlFor={`${id}-at`} className="ml-auto text-[13px] text-graphite">
          Time
        </label>
        <input
          id={`${id}-at`}
          value={typed ?? clock(at)}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => typed !== null && go(momentOf(typed) ?? at)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            go(momentOf(typed ?? "") ?? at);
          }}
          className="field !h-8 !w-[92px] !px-2 text-right !text-[13.5px] tabular-nums"
        />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-[10px] bg-ground px-3 py-2.5">
        <p className="mr-auto text-[14px] text-ink" aria-live="polite">
          Studies <span className="font-semibold tabular-nums">{clock(stretch.startUs)}</span> to <span className="font-semibold tabular-nums">{clock(stretch.endUs)}</span>
        </p>
        <button type="button" className="btn btn-quiet btn-sm" onClick={start}>
          Start here
        </button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={end}>
          End here
        </button>
      </div>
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
        <p className="min-w-0 flex-1 basis-[240px] text-[13px] text-graphite">{STUDIED} At most {REFERENCE_LIMITS.stretchUs / 1e6} seconds, because it looks closely.</p>
        <button type="submit" className="btn btn-primary ml-auto" disabled={sending}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ScanSearch className="size-4" aria-hidden />}
          Study this
        </button>
      </div>
    </form>
  );
}
