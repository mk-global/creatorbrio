"use client";

/**
 * A picture a graphic shows (#528): an image or one frame of a video from the
 * media library, or a photograph added here from this computer. The point to
 * keep in view is chosen on the picture itself.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, ImagePlus, Loader2, Search, Upload } from "lucide-react";

import type { ImageValue } from "@/lib/video/motion/types";
import { mediaFileUrl, pictureUrl } from "@/lib/video/studio/api";
import { thumbnailFile } from "@/lib/video/studio/media-library";
import { mediaName } from "@/lib/video/studio/media-placement";
import type { MediaView } from "@/lib/video/studio/types";
import { FramePickerBody } from "../FramePicker";
import { Modal } from "../library/Modal";
import { useStudioApi } from "../workspace";
import { problemOf } from "./useMotion";

export function PictureField({ label, optional, value, onChange }: { label: string; optional: boolean; value: ImageValue | null; onChange: (value: ImageValue | null) => void }) {
  const [choosing, setChoosing] = useState(false);
  const focus = value?.focus ?? [50, 50];
  return (
    <div role="group" aria-label={label}>
      <p className="mb-1 text-[12.5px] font-medium text-ink">
        {label}
        {optional && <span className="font-normal text-graphite"> (optional)</span>}
      </p>
      <div className="flex items-start gap-3">
        {value ? (
          <button
            type="button"
            title="Click what must stay in view"
            aria-label={`Keep in view: ${Math.round(focus[0])} percent across, ${Math.round(focus[1])} percent down. Click the picture, or use the arrow keys, to move it.`}
            onClick={(e) => {
              if (e.detail === 0) return;
              const box = e.currentTarget.getBoundingClientRect();
              onChange({ ...value, focus: [Math.round(((e.clientX - box.left) / box.width) * 100), Math.round(((e.clientY - box.top) / box.height) * 100)] });
            }}
            onKeyDown={(e) => {
              const by = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[e.key];
              if (!by) return;
              e.preventDefault();
              onChange({ ...value, focus: [Math.min(100, Math.max(0, focus[0] + by[0])), Math.min(100, Math.max(0, focus[1] + by[1]))] });
            }}
            className="relative block max-w-[150px] shrink-0 cursor-crosshair overflow-hidden rounded-[8px] bg-ink"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- a local picture, served by the app itself */}
            <img src={pictureUrl(value)} alt="" className="block max-h-[110px] min-h-[50px] max-w-full min-w-[60px]" />
            <span className="absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sheet bg-crop shadow" style={{ left: `${focus[0]}%`, top: `${focus[1]}%` }} aria-hidden />
          </button>
        ) : (
          <span className="grid h-[68px] w-[96px] shrink-0 place-items-center rounded-[8px] bg-hover text-graphite" aria-hidden>
            <ImagePlus className="size-5" />
          </span>
        )}
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setChoosing(true)}>
            {value ? "Change" : "Choose a picture"}
          </button>
          {value && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(null)}>
              Remove
            </button>
          )}
          {value && <p className="w-full text-[12px] leading-snug text-graphite">Click the picture where it must stay in view.</p>}
        </div>
      </div>
      {choosing && (
        <PictureChooser
          onClose={() => setChoosing(false)}
          onChoose={(picture) => {
            setChoosing(false);
            onChange(picture);
          }}
        />
      )}
    </div>
  );
}

const SHOWN = 60;

export function PictureChooser({ onChoose, onClose }: { onChoose: (picture: ImageValue) => void; onClose: () => void }) {
  const api = useStudioApi();
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [media, setMedia] = useState<MediaView[] | null>(null);
  const [query, setQuery] = useState("");
  const [video, setVideo] = useState<MediaView | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.listMedia().then(
      (list) => current && setMedia(list.filter((m) => m.kind !== "audio")),
      (e) => current && (setMedia([]), setError(problemOf(e)))
    );
    return () => {
      current = false;
    };
  }, [api]);
  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const list = (media ?? []).filter((m) => words.every((w) => mediaName(m).toLowerCase().includes(w)));
    // Pictures first, the newest first; then videos.
    return list.sort((a, b) => Number(b.kind === "image") - Number(a.kind === "image") || b.importedAt.localeCompare(a.importedAt));
  }, [media, query]);

  const add = async (picked: File | undefined) => {
    if (!picked) return;
    setAdding(true);
    setError(null);
    try {
      onChoose({ mediaId: (await api.addPicture(picked)).mediaId });
    } catch (e) {
      setError(problemOf(e));
      setAdding(false);
    }
  };

  if (video) {
    return (
      <Modal title="Choose the moment" description={mediaName(video)} onClose={onClose} width={760}>
        <button type="button" className="btn btn-ghost btn-sm mt-2 -ml-2" onClick={() => setVideo(null)}>
          <ArrowLeft className="size-4" aria-hidden />
          All pictures
        </button>
        <FramePickerBody media={video} fps={30} confirmLabel="Use this moment" startUs={Math.round((video.facts.durationUs ?? 0) / 3)} busy={false} onChoose={(frameUs) => onChoose({ mediaId: video.mediaId, frameUs })} />
      </Modal>
    );
  }
  return (
    <Modal title="Choose a picture" description="A photograph from this computer, or a picture or a moment of a video in your library." onClose={onClose} width={860}>
      <div className="mt-4 flex flex-wrap gap-2">
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-label="Photograph" onChange={(e) => void add(e.target.files?.[0])} />
        <button type="button" className="btn btn-primary" disabled={adding} onClick={() => file.current?.click()}>
          {adding ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Upload className="size-4" aria-hidden />}
          Add a photograph
        </button>
        <div className="relative min-w-[200px] flex-1">
          <label htmlFor={id} className="sr-only">
            Search your library by name
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-graphite" aria-hidden />
          <input id={id} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your library by name" className="field !h-10 !pl-9 !text-[14px]" />
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {error}
        </p>
      )}
      {!media && (
        <p role="status" className="mt-6 flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Reading your library…
        </p>
      )}
      {media && found.length === 0 && !error && <p className="mt-6 text-[14px] text-graphite">{query ? "Nothing in your library has that name." : "Your library has no pictures or videos yet. Add a photograph to begin."}</p>}
      <ul className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4" aria-label="Pictures and videos">
        {found.slice(0, SHOWN).map((m) => {
          const thumbnail = thumbnailFile(m);
          return (
            <li key={m.mediaId}>
              <button type="button" className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4" onClick={() => (m.kind === "video" ? setVideo(m) : onChoose({ mediaId: m.mediaId }))} aria-label={m.kind === "video" ? `Choose a moment of ${mediaName(m)}` : `Use ${mediaName(m)}`}>
                <span className="paper block aspect-video w-full bg-ink">
                  {/* eslint-disable-next-line @next/next/no-img-element -- a local derived file, served by the app itself */}
                  {(thumbnail || m.kind === "image") && <img src={thumbnail ? mediaFileUrl(m.mediaId, thumbnail) : pictureUrl(m)} alt="" loading="lazy" className="h-full w-full object-cover" />}
                </span>
                <span className="mt-1.5 line-clamp-1 text-[13px] text-ink group-hover:underline">{mediaName(m)}</span>
                <span className="block text-[12px] text-graphite">{m.kind === "video" ? "Video: choose a moment" : "Picture"}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {found.length > SHOWN && <p className="mt-4 text-[13px] text-graphite">Showing {SHOWN} of {found.length}. Search by name to find another.</p>}
    </Modal>
  );
}
