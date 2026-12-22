"use client";

/**
 * Add footage to a collection (#498): one video, by the file's absolute path
 * on this computer, through the existing import and collection membership; or
 * a whole folder, indexed where it is (#505), whose progress the library shows.
 * The film takes the collection's rights and, until #433, cannot be moved out
 * again, so the form says so before it is sent. Its transcript and shots are
 * prepared on their own after import. The typed path is never shown elsewhere.
 */
import { useState, type FormEvent } from "react";
import { FolderInput, Loader2, X } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { folderErrorMessage, importErrorMessage } from "@/lib/video/studio/studio-messages";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../workspace";
import { FolderChooser } from "./FolderChooser";

type Kind = "folder" | "file";
const KINDS: ReadonlyArray<{ kind: Kind; label: string }> = [
  { kind: "folder", label: "A whole folder" },
  { kind: "file", label: "One video" },
];

export function LibraryImport({ collection, onDone, onFolder, onClose }: { collection: { id: string; title: string }; onDone: () => void; onFolder: () => void; onClose: () => void }) {
  const api = useStudioApi();
  const [kind, setKind] = useState<Kind>("folder");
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
      if (kind === "folder") {
        const folder = await api.indexFolder(collection.id, trimmed);
        setOutcome({ tone: "done", text: folder.total === 1 ? "Found 1 video. Indexing has started." : `Found ${folder.total} videos. Indexing has started, and each one can be used as soon as it is ready.` });
        onFolder();
        return;
      }
      const imported = await api.importMedia(trimmed);
      await api.addToCollection(collection.id, imported.media.mediaId);
      setOutcome({ tone: "done", text: `Added ${imported.media.originalName}. Its transcript and shots are being prepared.` });
      setPath("");
      onDone();
    } catch (e) {
      setOutcome({ tone: "error", text: (kind === "folder" ? folderErrorMessage : importErrorMessage)(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")) });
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
      <div role="group" aria-label="What to add" className="mt-4 flex gap-2">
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
              setOutcome(null);
            }}
            className={cn("btn btn-sm", kind === k.kind ? "btn-primary" : "btn-quiet")}
          >
            {k.label}
          </button>
        ))}
      </div>
      <p className="mt-4 max-w-[70ch] text-[14px] text-graphite">
        {kind === "folder"
          ? "Choose a folder, such as a whole series. Every video in it and its subfolders is read where it is, never copied or changed, and what CreatorBrio makes from them is kept beside the folder on the same drive. "
          : "Give the full path of a video file on this computer. CreatorBrio copies it and never changes the original. "}
        {kind === "folder" ? "They take this collection\u2019s rights, and once added they stay in this collection." : "It takes this collection\u2019s rights, and once added it stays in this collection."}
      </p>
      {kind === "folder" && <FolderChooser onOpen={setPath} />}
      <div className="mt-4 flex flex-wrap gap-2">
        <label htmlFor="add-footage-path" className="sr-only">
          {kind === "folder" ? "Path of the folder" : "Path of the video file"}
        </label>
        <input
          id="add-footage-path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder={kind === "folder" ? "/Volumes/Your drive/Series" : "/Users/you/Movies/episode.mkv"}
          autoComplete="off"
          spellCheck={false}
          className="meta h-10 min-w-[260px] flex-1 rounded-[8px] bg-sheet px-3 text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-offset-1"
        />
        <button type="submit" className="btn btn-primary" disabled={sending || path.trim() === ""}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FolderInput className="size-4" aria-hidden />}
          {kind === "folder" ? "Index this folder" : "Add footage"}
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
