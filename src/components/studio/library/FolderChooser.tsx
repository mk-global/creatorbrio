"use client";

/**
 * Choose a folder, or one video in a folder, on this computer (#505, #507):
 * the connected drives and the home folder first, then what is inside the
 * folder opened. A page cannot learn a path from the browser's own picker, so
 * the app lists them.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, FileVideo, Folder, HardDrive, Loader2 } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { folderErrorMessage } from "@/lib/video/studio/studio-messages";
import type { FolderListingView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../workspace";

/** The same place written out, for one the list does not reach, such as /Users/Shared. */
export function PlaceField({ value, onChange, example }: { value: string; onChange: (path: string) => void; example: string }) {
  return (
    <label className="mt-3 block text-[13px] text-graphite">
      Or paste where it is
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={example} className="field mt-1 !h-10 !text-[14px]" />
    </label>
  );
}

/** `kind` is what is being chosen: opening a folder chooses it, while a video is chosen from the ones listed. */
export function FolderChooser({ kind, chosen, onChoose }: { kind: "folder" | "file"; chosen: string; onChoose: (path: string) => void }) {
  const api = useStudioApi();
  const [asked, setAsked] = useState<{ path: string | null }>({ path: null });
  const [listing, setListing] = useState<FolderListingView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.browseFolders(asked.path).then(
      (value) => {
        if (!current) return;
        setListing(value);
        setError(null);
      },
      (e: unknown) => current && setError(folderErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")))
    );
    return () => {
      current = false;
    };
  }, [api, asked]);

  // Opening a folder takes away the button that had the focus: it goes to the new listing's first button, before the
  // dialog around it would send a keyboard back to its top.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (listing && document.activeElement === document.body) box.current?.querySelector("button")?.focus();
  }, [listing]);

  const open = (path: string | null) => {
    setAsked({ path });
    // Back at the drives nothing is chosen; opening a folder to look for a video chooses nothing either.
    onChoose(kind === "folder" && path !== null ? path : "");
  };

  return (
    <div ref={box} className="rounded-[10px] bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule-strong)]">
      <div className="flex min-h-11 items-center gap-2 border-b border-rule px-2">
        {listing && listing.path !== null && (
          <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => open(listing.parent)} aria-label={listing.parent === null ? "Back to the drives" : "Up one folder"}>
            <ChevronLeft className="size-4" aria-hidden />
          </button>
        )}
        <p className="min-w-0 flex-1 truncate px-1 text-[13px] font-semibold text-graphite" title={listing?.path ?? undefined}>
          {listing?.path ? (listing.path.split("/").pop() || listing.path) : "Drives and folders on this computer"}
        </p>
        {!listing && !error && <Loader2 className="mr-2 size-4 animate-spin text-graphite" aria-hidden />}
      </div>
      <ul className="h-[208px] overflow-y-auto p-1" aria-label={kind === "folder" ? "Folders" : "Folders and videos"}>
        {listing?.folders.map((f) => (
          <li key={f.path}>
            <button type="button" onClick={() => open(f.path)} className="flex w-full items-center gap-2 rounded-[8px] px-2 py-2 text-left text-[14px] text-ink hover:bg-ground">
              {listing.path === null ? <HardDrive className="size-4 shrink-0 text-graphite" aria-hidden /> : <Folder className="size-4 shrink-0 text-graphite" aria-hidden />}
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <ChevronRight className="size-4 shrink-0 text-graphite" aria-hidden />
            </button>
          </li>
        ))}
        {kind === "file" &&
          listing?.videos.map((v) => (
            <li key={v.path}>
              <button type="button" aria-pressed={v.path === chosen} onClick={() => onChoose(v.path)} className={cn("flex w-full items-center gap-2 rounded-[8px] px-2 py-2 text-left text-[14px] text-ink hover:bg-ground", v.path === chosen && "bg-ground font-semibold")}>
                <FileVideo className="size-4 shrink-0 text-graphite" aria-hidden />
                <span className="min-w-0 flex-1 truncate" title={v.name}>
                  {v.name}
                </span>
                {v.path === chosen && <Check className="size-4 shrink-0 text-create" aria-hidden />}
              </button>
            </li>
          ))}
        {listing && listing.folders.length === 0 && (kind === "folder" || listing.videos.length === 0) && <li className="px-2 py-2 text-[14px] text-graphite">{kind === "folder" ? "No folders inside this one." : "No folders or videos inside this one."}</li>}
      </ul>
      {kind === "folder" && listing && listing.videos.length > 0 && (
        <p className="border-t border-rule px-3 py-2 text-[13px] text-graphite">{listing.videos.length === 1 ? "1 video is directly in this folder." : `${listing.videos.length} videos are directly in this folder.`}</p>
      )}
      {error && (
        <p role="alert" className="border-t border-rule px-3 py-2 text-[14px] text-alert">
          {error}
        </p>
      )}
    </div>
  );
}
