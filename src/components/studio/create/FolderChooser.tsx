"use client";

/**
 * Choose a folder on this computer (#505): the connected drives and the home
 * folder first, then the folders inside the one opened. A page cannot learn a
 * folder's path from the browser's own picker, so the app lists them.
 */
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Folder, HardDrive, Loader2 } from "lucide-react";

import { StudioApiError } from "@/lib/video/studio/api";
import { folderErrorMessage } from "@/lib/video/studio/studio-messages";
import type { FolderListingView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";

export function FolderChooser({ onOpen }: { onOpen: (path: string) => void }) {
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

  const open = (path: string | null) => {
    setAsked({ path });
    if (path !== null) onOpen(path);
  };

  return (
    <div className="mt-4 rounded-[10px] bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule-strong)]">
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
      <ul className="max-h-[240px] overflow-y-auto p-1" aria-label="Folders">
        {listing?.folders.map((f) => (
          <li key={f.path}>
            <button type="button" onClick={() => open(f.path)} className="flex w-full items-center gap-2 rounded-[8px] px-2 py-2 text-left text-[14px] text-ink hover:bg-ground">
              {listing.path === null ? <HardDrive className="size-4 shrink-0 text-graphite" aria-hidden /> : <Folder className="size-4 shrink-0 text-graphite" aria-hidden />}
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <ChevronRight className="size-4 shrink-0 text-graphite" aria-hidden />
            </button>
          </li>
        ))}
        {listing && listing.folders.length === 0 && <li className="px-2 py-2 text-[14px] text-graphite">No folders inside this one.</li>}
      </ul>
      {error && (
        <p role="alert" className="border-t border-rule px-3 py-2 text-[14px] text-alert">
          {error}
        </p>
      )}
    </div>
  );
}
