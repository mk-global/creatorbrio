"use client";

/** A picture for the thumbnail (#614): one that is here already, one of this computer, one from the video or the media library, or a new one. */
import { useRef, useState } from "react";
import { Film, Library, Loader2, Sparkles, Upload } from "lucide-react";

import { cn } from "@/lib/utils";
import type { TakePicture } from "@/lib/video/studio/making";
import { assetAddress, type Asset, type Project } from "@/lib/video/thumbnails/make/project";
import { Modal } from "../../library/Modal";
import { PictureChooser } from "../../motion/PictureField";

export interface PictureDialogProps {
  project: Project;
  makes: boolean;
  /** Each adds a picture and answers it, or null after saying why it could not. */
  onUpload: (files: File[]) => Promise<Asset | null>;
  onTake: (what: TakePicture) => Promise<Asset | null>;
  onChoose: (asset: Asset) => void;
  onClose: () => void;
}

const seconds = (text: string): number | null => {
  const parts = text.trim().split(":").map(Number);
  return parts.length > 0 && parts.length <= 3 && text.trim() !== "" && parts.every((p) => Number.isFinite(p) && p >= 0) ? parts.reduce((all, p) => all * 60 + p, 0) : null;
};

export function PictureDialog({ project, makes, onUpload, onTake, onChoose, onClose }: PictureDialogProps) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [from, setFrom] = useState<"library" | null>(null);
  const [moment, setMoment] = useState("");
  const [wish, setWish] = useState("");
  const hasVideo = Boolean(project.brief.video || project.brief.productionId);
  const get = async (what: string, work: () => Promise<Asset | null>) => {
    setBusy(what);
    const asset = await work();
    setBusy(null);
    if (asset) onChoose(asset);
  };
  if (from === "library")
    return (
      <PictureChooser
        onClose={() => setFrom(null)}
        onChoose={({ mediaId, frameUs }) => {
          setFrom(null);
          void get("Reading the picture", () => onTake({ mediaId, ...(frameUs === undefined ? {} : { frameUs }) }));
        }}
      />
    );
  const at = seconds(moment);
  return (
    <Modal title="Choose a picture" onClose={onClose} width={820}>
      <input ref={file} type="file" multiple accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-label="Pictures from this computer" onChange={(e) => e.target.files?.length && void get("Adding the picture", () => onUpload([...e.target.files!]))} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => file.current?.click()}>
          <Upload className="size-4" aria-hidden />
          From this computer
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} onClick={() => setFrom("library")}>
          <Library className="size-4" aria-hidden />
          From your media library
        </button>
        {hasVideo && (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (at !== null) void get("Reading the moment", () => onTake({ moment: Math.round(at * 1e6) }));
            }}
          >
            <label className="flex items-center gap-2 text-[13px] text-graphite">
              or the video at
              <input value={moment} onChange={(e) => setMoment(e.target.value)} placeholder="2:34" className="field !h-8 !w-20 !px-2 !text-[13px]" />
            </label>
            <button type="submit" className="btn btn-quiet btn-sm" disabled={at === null || busy !== null}>
              <Film className="size-4" aria-hidden />
              Take it
            </button>
          </form>
        )}
      </div>
      {makes && (
        <form
          className="mt-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (wish.trim()) void get("Making the picture; this takes one to four minutes", () => onTake({ make: wish.trim() }));
          }}
        >
          <input aria-label="A picture to make" value={wish} maxLength={1600} onChange={(e) => setWish(e.target.value)} placeholder="Or describe one to be made: a steel ball on a workshop bench, close, one lamp from the left" className="field !h-10 !text-[14px]" />
          <button type="submit" className="btn btn-quiet" disabled={!wish.trim() || busy !== null}>
            <Sparkles className="size-4" aria-hidden />
            Make it
          </button>
        </form>
      )}
      <p role="status" className={cn("mt-3 flex min-h-5 items-center gap-2 text-[14px] text-graphite", !busy && "invisible")}>
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {busy}
      </p>
      {project.assets.length > 0 && (
        <>
          <h3 className="mt-2 text-[14px] font-semibold text-ink">Here already</h3>
          <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[...project.assets].reverse().map((a) => (
              <li key={a.id}>
                <button type="button" className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-2" onClick={() => onChoose(a)}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- a local picture, served by the app itself */}
                  <img src={assetAddress(a.id, true)} alt="" loading="lazy" className="aspect-video w-full rounded-[8px] bg-hover object-contain shadow-[inset_0_0_0_1px_var(--color-rule)]" />
                  <span className="mt-1 block truncate text-[12.5px] text-graphite group-hover:text-ink">{a.kind === "cut" ? `Cut out: ${a.name}` : a.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
