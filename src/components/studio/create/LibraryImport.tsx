"use client";

/**
 * Add footage to a collection (#498): the existing import, by the file's
 * absolute path on this computer, then the existing collection membership.
 * The film takes the collection's rights and, until #433, cannot be moved out
 * again, so the form says so before it is sent. Its transcript and shots are
 * prepared on their own after import. The typed path is never shown elsewhere.
 */
import { useState, type FormEvent } from "react";
import { FolderInput, Loader2, X } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { importErrorMessage } from "@/lib/video/studio/studio-messages";
import { useStudioApi } from "../workspace";

export function LibraryImport({ collection, onDone, onClose }: { collection: { id: string; title: string }; onDone: () => void; onClose: () => void }) {
  const api = useStudioApi();
  const [path, setPath] = useState("");
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<{ tone: "done" | "error"; text: string } | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = path.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setOutcome(null);
    try {
      const imported = await api.importMedia(trimmed);
      await api.addToCollection(collection.id, imported.media.mediaId);
      setOutcome({ tone: "done", text: `Added ${imported.media.originalName}. Its transcript and shots are being prepared.` });
      setPath("");
      onDone();
    } catch (e) {
      setOutcome({ tone: "error", text: importErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")) });
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="panel relative p-5" aria-labelledby="add-footage-title">
      <button type="button" onClick={onClose} className="btn btn-ghost btn-sm btn-icon absolute top-3 right-3" aria-label="Close">
        <X className="size-4" aria-hidden />
      </button>
      <h3 id="add-footage-title" className="text-[16px] font-semibold text-ink">
        Add footage to {collection.title}
      </h3>
      <p className="mt-1 max-w-[70ch] text-[14px] text-graphite">
        Give the full path of a video file on this computer. CreatorBrio copies it and never changes the original. It takes this collection&apos;s rights, and once added it stays in this collection.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <label htmlFor="add-footage-path" className="sr-only">
          Path of the video file
        </label>
        <input
          id="add-footage-path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/Users/you/Movies/episode.mkv"
          autoComplete="off"
          spellCheck={false}
          className="meta h-10 min-w-[260px] flex-1 rounded-[8px] bg-sheet px-3 text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-offset-1"
        />
        <button type="submit" className="btn btn-primary" disabled={sending || path.trim() === ""}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FolderInput className="size-4" aria-hidden />}
          Add footage
        </button>
      </div>
      {outcome && (
        <p role={outcome.tone === "error" ? "alert" : "status"} className={outcome.tone === "error" ? "mt-3 text-[14px] text-alert" : "mt-3 text-[14px] text-ok"}>
          {outcome.text}
        </p>
      )}
    </form>
  );
}
