"use client";

/** Choosing a folder of pictures, or a video to look inside, on this computer (#609, #613). */
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { LIMITS } from "@/lib/video/thumbnails/types";
import { FolderChooser, PlaceField } from "../library/FolderChooser";
import { Modal, ModalFooter } from "../library/Modal";
import { problemOf } from "../motion/useMotion";
import { Choice } from "./parts";

export function FromComputer({ kind, wish: first, onClose, onChosen }: { kind: "folder" | "file"; wish: string; onClose: () => void; onChosen: (path: string, limit: number, wish: string) => Promise<void> }) {
  const [path, setPath] = useState("");
  const [limit, setLimit] = useState<number>(LIMITS.perRequest);
  const [wish, setWish] = useState(first);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folder = kind === "folder";
  const send = async () => {
    setSending(true);
    setError(null);
    try {
      await onChosen(path.trim(), limit, wish.trim());
    } catch (e) {
      setError(problemOf(e));
      setSending(false);
    }
  };
  return (
    <Modal
      title={folder ? "Study a folder of pictures" : "Learn from a video"}
      description={folder ? "Every picture in the folder and in the folders inside it, five levels deep. CreatorBrio keeps a copy of each; your files are not changed." : "Every thumbnail the video shows is taken from its clearest moment, and what it teaches about them is kept as lessons. If it shows none, its own cover is studied, or else a few of its frames."}
      onClose={onClose}
    >
      <div className="mt-4">
        <FolderChooser kind={kind} chosen={path} onChoose={setPath} />
        <PlaceField value={path} onChange={setPath} example={folder ? "/Users/Shared/my-thumbnails" : "/Users/Shared/my-video.mp4"} />
      </div>
      {folder ? (
        <label className="mt-4 flex items-center gap-2 text-[14px] text-graphite">
          Up to
          <Choice label="How many pictures" value={String(limit)} onChange={(v) => setLimit(Number(v))} options={LIMITS.choices.map((n) => [String(n), `${n} pictures`])} />
        </label>
      ) : (
        <div className="mt-4">
          <label htmlFor="video-wish" className="block text-[14px] font-semibold text-ink">
            What do you want from it? <span className="font-normal text-graphite">If you leave this empty: everything</span>
          </label>
          <textarea id="video-wish" rows={2} maxLength={LIMITS.request} value={wish} onChange={(e) => setWish(e.target.value)} placeholder="The before and after examples, and what the presenter recommends" className="field mt-1.5 !min-h-[64px]" />
        </div>
      )}
      <p className="mt-4 text-[13px] text-graphite">
        {folder ? "Small copies of the pictures go to Claude on your plan. Their names and places stay on this computer." : "Pictures from the video, and what is said in it as text, go to Claude on your plan. The sound, the file's name and its place stay on this computer. You can ask it something else later without it being looked through again."}
      </p>
      <ModalFooter error={error} onCancel={onClose}>
        <button type="button" className="btn btn-primary" disabled={!path.trim().startsWith("/") || sending} onClick={() => void send()}>
          {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Study it
        </button>
      </ModalFooter>
    </Modal>
  );
}
