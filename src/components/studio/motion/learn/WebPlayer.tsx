"use client";

/**
 * Seconds of a public video in YouTube's own player (#530). Nothing is asked of
 * YouTube before the person presses play.
 */
import { useState } from "react";
import { Play } from "lucide-react";

import { clock } from "@/lib/video/studio/motion-library";

interface Props {
  videoId: string;
  width: number;
  height: number;
  stretch: { startUs: number; endUs: number };
  label: string;
}

export function WebPlayer({ videoId, width, height, stretch, label }: Props) {
  const start = Math.floor(stretch.startUs / 1e6);
  const end = Math.max(start + 1, Math.ceil(stretch.endUs / 1e6));
  const src = `https://www.youtube-nocookie.com/embed/${videoId}?start=${start}&end=${end}&autoplay=1&mute=1&playsinline=1&rel=0`;
  // It plays what was asked for: other seconds are asked for again.
  const [playing, setPlaying] = useState("");
  return (
    <div>
      <div className="relative mx-auto w-full overflow-hidden rounded-[10px] bg-ink" style={{ aspectRatio: `${width} / ${height}`, maxWidth: `calc(56dvh * ${width / height})` }}>
        {playing === src ? (
          <iframe src={src} title={label} allow="autoplay; encrypted-media" referrerPolicy="strict-origin-when-cross-origin" className="absolute inset-0 size-full border-0" />
        ) : (
          <button type="button" aria-label={`Play ${label}`} onClick={() => setPlaying(src)} className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center text-[14px] text-sheet hover:bg-sheet/10">
            <span className="grid size-12 place-items-center rounded-full bg-sheet/15">
              <Play className="size-5 fill-current" aria-hidden />
            </span>
            Play {clock(stretch.startUs)} to {clock(stretch.endUs)} from YouTube
          </button>
        )}
      </div>
      {playing === src && (
        <button
          type="button"
          className="btn btn-ghost btn-sm mt-1.5 -ml-3"
          onClick={() => {
            setPlaying("");
            requestAnimationFrame(() => setPlaying(src));
          }}
        >
          Play it again
        </button>
      )}
    </div>
  );
}
