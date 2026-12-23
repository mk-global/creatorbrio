"use client";

/**
 * Chooses one frame of a library video (#513): its preview copy with a slider
 * over the whole video, steps of a frame, a second and ten seconds, and play.
 * The moment is counted in the video's own frames, so what is confirmed is the
 * frame on screen. Used to place a frame from Media and to change the moment a
 * held frame shows.
 */
import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import { Pause, Play, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { mediaFileUrl } from "@/lib/video/studio/api";
import { mediaName } from "@/lib/video/studio/media-placement";
import { HELD_TOLERANCE_US } from "@/lib/video/studio/preview-plan";
import { mediaReadiness } from "@/lib/video/studio/preview-status";
import { frameIndexAt, frameStartUs, momentLabel, sourceFrames, type SourceFrames } from "@/lib/video/studio/source-frames";
import type { MediaView } from "@/lib/video/studio/types";

export interface FramePickerProps {
  media: MediaView;
  /** The timeline's rate, for a video whose own is not known. */
  fps: number;
  title: string;
  confirmLabel: string;
  /** The source time shown first. */
  startUs: number;
  busy: boolean;
  onChoose(frameUs: number): void;
  onClose(): void;
}

export function FramePicker({ title, onClose, ...rest }: FramePickerProps) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay data-oc-overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm" />
        <Dialog.Content
          data-oc-dialog
          // The editor's own shortcuts (Space, undo) are not meant for the timeline behind the dialog.
          onKeyDown={(e) => e.stopPropagation()}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-xl border border-border bg-surface shadow-2xl"
        >
          <div className="flex items-start gap-3 border-b border-border px-5 py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-sm font-semibold">{title}</Dialog.Title>
              <Dialog.Description className="mt-0.5 truncate text-xs text-muted-foreground">{mediaName(rest.media)}</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" className="-mr-2 h-7 w-7" aria-label="Close">
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </Dialog.Close>
          </div>
          <FramePickerBody {...rest} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function FramePickerBody({ media, fps, confirmLabel, startUs, busy, onChoose }: Omit<FramePickerProps, "title" | "onClose">) {
  const frames = sourceFrames(media, fps);
  const ready = mediaReadiness([media], media.mediaId, "proxy.mp4");
  if (!frames || ready.state !== "ready") {
    return (
      <p role="status" className="px-5 py-8 text-center text-xs text-muted-foreground">
        {!frames ? "This video has no length or picture to choose from." : ready.state === "failed" ? ready.message : "Its preview is still being prepared. Try again in a moment."}
      </p>
    );
  }
  return <Scrubber media={media} frames={frames} confirmLabel={confirmLabel} startUs={startUs} busy={busy} onChoose={onChoose} />;
}

function Scrubber({ media, frames, confirmLabel, startUs, busy, onChoose }: Omit<FramePickerProps, "title" | "fps" | "onClose"> & { frames: SourceFrames }) {
  const player = useRef<HTMLVideoElement>(null);
  const [index, setIndex] = useState(() => frameIndexAt(frames, startUs));
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const second = Math.max(1, Math.round(frames.rate.num / frames.rate.den));
  const atUs = frameStartUs(frames, index);

  /** Shows a frame: the player at the moment the held frame is drawn at. */
  const show = (to: number) => {
    const next = Math.min(Math.max(0, to), frames.last);
    setIndex(next);
    const video = player.current;
    if (!video) return;
    video.pause();
    video.currentTime = (frameStartUs(frames, next) + HELD_TOLERANCE_US) / 1e6;
  };
  const step = (by: number, label: string, text: string) => (
    <Button variant="outline" size="sm" className="h-8 px-2 tabular-nums" aria-label={label} disabled={by < 0 ? index === 0 : index === frames.last} onClick={() => show(index + by)}>
      {text}
    </Button>
  );

  return (
    <div className="px-5 py-4">
      <div className="flex items-center justify-center overflow-hidden rounded-lg bg-neutral-900">
        <video
          ref={player}
          src={mediaFileUrl(media.mediaId, "proxy.mp4")}
          preload="auto"
          playsInline
          disablePictureInPicture
          disableRemotePlayback
          tabIndex={-1}
          aria-label="The frame chosen"
          className="block max-h-[52dvh] max-w-full"
          onLoadedMetadata={() => show(index)}
          onPlay={() => setPlaying(true)}
          onPause={(e) => {
            // Paused by its own button or its end: settle on the frame it stopped at.
            if (playing) show(frameIndexAt(frames, e.currentTarget.currentTime * 1e6));
            setPlaying(false);
          }}
          onTimeUpdate={(e) => {
            if (!e.currentTarget.paused) setIndex(frameIndexAt(frames, e.currentTarget.currentTime * 1e6));
          }}
          onError={() => setFailed(true)}
        />
      </div>
      {failed && (
        <p role="alert" className="mt-3 text-xs text-destructive">
          The video could not be shown. If it is on a drive, connect the drive and try again.
        </p>
      )}
      <input
        type="range"
        min={0}
        max={frames.last}
        step={1}
        value={index}
        onChange={(e) => show(Number(e.target.value))}
        aria-label="Moment"
        aria-valuetext={momentLabel(atUs)}
        className="mt-4 block w-full accent-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="sm" className="h-8 gap-1.5 px-2.5" onClick={() => (playing ? player.current?.pause() : void player.current?.play().catch(() => undefined))}>
          {playing ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
          {playing ? "Pause" : "Play"}
        </Button>
        <div role="group" aria-label="Step through the video" className="flex items-center gap-1">
          {step(-10 * second, "Ten seconds back", "-10 s")}
          {step(-second, "One second back", "-1 s")}
          {step(-1, "One frame back", "-1 frame")}
          {step(1, "One frame forward", "+1 frame")}
          {step(second, "One second forward", "+1 s")}
          {step(10 * second, "Ten seconds forward", "+10 s")}
        </div>
        <span className="ml-auto text-xs tabular-nums text-foreground">{momentLabel(atUs)}</span>
      </div>
      <div className="mt-4 flex justify-end">
        <Button variant="accent" size="sm" disabled={busy || failed} onClick={() => onChoose(atUs)}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}
