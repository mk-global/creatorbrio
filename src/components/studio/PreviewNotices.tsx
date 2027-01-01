"use client";

/**
 * What the preview leaves out without refusing the export: a narration take
 * that is not heard (#348), a graphic that is not shown (#531) or a transition
 * or effect that is on nothing (#615), with why, and for a clip a way to select
 * it. A treatment is no clip and its shot may be gone, so it is taken away
 * right here (#627). Shown under the picture, so a silent scene is never
 * unexplained.
 */
import { EyeOff, VolumeX } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { CompileNotice } from "@/lib/video/render/plan";

interface Props {
  notices: readonly CompileNotice[];
  /** This browser cannot draw transitions and effects, so the film shows without them. */
  undrawn?: boolean;
  onSelectClip: (clipId: string) => void;
  /** Takes a transition or effect that is on nothing out of the video. */
  onRemoveTreatment: (editId: string) => void;
  busy?: boolean;
}

export function PreviewNotices({ notices, undrawn = false, onSelectClip, onRemoveTreatment, busy = false }: Props) {
  if (notices.length === 0 && !undrawn) return null;
  return (
    <ul role="status" aria-label="Left out of the preview" className="max-h-24 shrink-0 space-y-1 overflow-y-auto border-t border-border bg-surface px-3 py-2">
      {undrawn && (
        <li className="flex items-center gap-x-2 text-xs text-muted-foreground">
          <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 break-words">This browser cannot show transitions and effects, so the film plays without them here. The finished video has them. Reload the page, or turn on graphics acceleration in the browser&apos;s settings.</span>
        </li>
      )}
      {notices.map((notice) => (
        <li key={notice.clipId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {notice.code === "narration_not_heard" ? <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden />}
          <span className="min-w-0 flex-1 break-words">{notice.message[0].toUpperCase() + notice.message.slice(1)}.</span>
          {notice.code === "picture_edit_idle" ? (
            <Button variant="outline" size="sm" className="h-6 shrink-0 px-2 text-xs" disabled={busy} onClick={() => onRemoveTreatment(notice.clipId)}>
              Remove it
            </Button>
          ) : (
            <Button variant="outline" size="sm" className="h-6 shrink-0 px-2 text-xs" onClick={() => onSelectClip(notice.clipId)}>
              Select clip
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
