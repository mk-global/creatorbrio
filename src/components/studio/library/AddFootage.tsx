"use client";

/**
 * Add footage to the library (#498, #507): a whole folder, indexed where it
 * is (#505), or one video, copied through the existing import; into a
 * collection that exists or one made here. Footage takes the collection's
 * rights and, until #433, cannot be moved out again, so the form says so
 * before it is sent.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FolderInput, Loader2 } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { collectionProblem, collectionRequest, EMPTY_COLLECTION } from "@/lib/video/studio/collection-form";
import { collectionErrorMessage, folderErrorMessage, importErrorMessage } from "@/lib/video/studio/studio-messages";
import type { SourceCollectionView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../workspace";
import { CollectionFields } from "./CollectionFields";
import { FolderChooser } from "./FolderChooser";
import { Modal, ModalFooter } from "./Modal";

type Kind = "folder" | "file";
const KINDS: ReadonlyArray<{ kind: Kind; label: string }> = [
  { kind: "folder", label: "A whole folder" },
  { kind: "file", label: "One video" },
];
const NEW = "";

const failed = (e: unknown) => (e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page"));

export function AddFootage({ collections, into, onClose, onChanged, onAdded, onNotAdded, onAddedAway }: { collections: readonly SourceCollectionView[]; into: string | null; onClose: () => void; onChanged: () => void; onAdded: (collectionId: string) => void; onNotAdded: (message: string) => void; onAddedAway: () => void }) {
  const api = useStudioApi();
  const [target, setTarget] = useState(into ?? NEW);
  const [form, setForm] = useState(EMPTY_COLLECTION);
  const [kind, setKind] = useState<Kind>("folder");
  const [path, setPath] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A long copy goes on in the server when the dialog is closed; it must not then move the person from where they are.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const chosen = path.trim();
    const problem = (target === NEW ? collectionProblem(form, collections.map((c) => c.title)) : null) ?? (chosen ? null : kind === "folder" ? "Choose a folder." : "Choose a video.");
    setError(problem);
    if (problem) return;
    setSending(true);
    let message = collectionErrorMessage;
    try {
      let id = target;
      if (id === NEW) {
        id = (await api.createCollection(collectionRequest(form, new Set(collections.map((c) => c.id))))).id;
        // The collection exists from here on, so a folder that is refused is tried again into it, not into another new one.
        setTarget(id);
        onChanged();
      }
      message = kind === "folder" ? folderErrorMessage : importErrorMessage;
      if (kind === "folder") await api.indexFolder(id, chosen);
      else {
        const { media } = await api.importMedia(chosen);
        // The import also takes sounds and stills, which a collection of footage has no use for and could never let go of.
        if (media.kind !== "video") throw new StudioApiError(0, "not_a_video", "that file is not a video");
        await api.addToCollection(id, media.mediaId);
      }
      if (open.current) onAdded(id);
      else onAddedAway();
    } catch (e) {
      if (!open.current) return onNotAdded(message(failed(e)));
      setError(message(failed(e)));
      setSending(false);
    }
  }

  return (
    <Modal title="Add footage" onClose={onClose} width={680}>
      <form onSubmit={(e) => void submit(e)} noValidate className="mt-5">
        <label htmlFor="add-footage-target" className="mb-2 block text-[13.5px] font-semibold text-ink">
          Collection
        </label>
        <select id="add-footage-target" className="field" value={target} disabled={sending} onChange={(e) => setTarget(e.target.value)}>
          <option value={NEW}>New collection</option>
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        {target === NEW && (
          <div className="mt-4 rounded-[12px] p-4 shadow-[inset_0_0_0_1px_var(--color-rule)]">
            <CollectionFields value={form} onChange={setForm} />
          </div>
        )}

        <div role="group" aria-label="What to add" className="mt-6 flex gap-2">
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              aria-pressed={kind === k.kind}
              disabled={sending}
              onClick={() => {
                if (k.kind === kind) return;
                setKind(k.kind);
                setPath("");
                setError(null);
              }}
              className={cn("btn btn-sm", kind === k.kind ? "btn-primary" : "btn-quiet")}
            >
              {k.label}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[14px] text-graphite">
          {kind === "folder"
            ? "Every video in the folder and its subfolders is read where it is, never copied or changed. The index is kept beside the folder, on the same drive."
            : "CreatorBrio copies the video into its own library on this computer and never changes the original. To leave a video where it is, add its folder."}{" "}
          Footage stays in the collection it is added to.
        </p>
        <div className="mt-4">
          <FolderChooser key={kind} kind={kind} chosen={path} onChoose={setPath} />
        </div>
        <label htmlFor="add-footage-path" className="mt-4 mb-2 block text-[13.5px] font-semibold text-ink">
          {kind === "folder" ? "Folder" : "Video file"} <span className="font-normal text-graphite">(chosen above, or its full path)</span>
        </label>
        <input id="add-footage-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder={kind === "folder" ? "/Volumes/Your drive/Series" : "/Volumes/Your drive/episode.mkv"} autoComplete="off" spellCheck={false} className="field meta" />
        {sending && (
          <p role="status" className="mt-4 rounded-[10px] bg-ground px-4 py-3 text-[14px] text-graphite">
            {kind === "folder" ? "Looking for videos in the folder. You can close this and go on in the Studio: indexing starts by itself." : "Copying the video, which can take minutes for a long one. You can close this and go on in the Studio, but keep this page open until the video is in the collection."}
          </p>
        )}
        <ModalFooter error={error} cancelLabel={sending ? "Close" : "Cancel"} onCancel={onClose}>
          <button type="submit" className="btn btn-primary" disabled={sending}>
            {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FolderInput className="size-4" aria-hidden />}
            {kind === "folder" ? "Index this folder" : "Add video"}
          </button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
