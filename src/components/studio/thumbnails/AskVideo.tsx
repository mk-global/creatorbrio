"use client";

/** Another question about a video that was looked inside (#613): answered from what was kept of it. */
import { useId, useState } from "react";
import { Loader2 } from "lucide-react";

import { LIMITS } from "@/lib/video/thumbnails/types";
import type { Thumbnails } from "./useThumbnails";

export function AskVideo({ sourceId, thumbnails, onClose }: { sourceId: string; thumbnails: Thumbnails; onClose: () => void }) {
  const id = useId();
  const [wish, setWish] = useState("");
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    if (await thumbnails.act((c) => c.askVideo(sourceId, wish.trim()))) onClose();
    else setSending(false);
  };
  return (
    <form
      className="mt-3 w-full border-t border-rule pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (wish.trim() && !sending) void send();
      }}
    >
      <label htmlFor={id} className="block text-[14px] font-semibold text-ink">
        What else do you want from this video?
      </label>
      <textarea id={id} autoFocus rows={2} maxLength={LIMITS.request} value={wish} onChange={(e) => setWish(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} placeholder="Only the techniques we do not have yet" className="field mt-1.5 !min-h-[64px]" />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={!wish.trim() || sending}>
          {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Ask
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Cancel
        </button>
        <span className="text-[13px] text-graphite">Claude reads what was kept of it. The video is not looked through again.</span>
      </div>
    </form>
  );
}
