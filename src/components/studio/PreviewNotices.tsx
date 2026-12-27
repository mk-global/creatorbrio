"use client";

/**
 * What the preview leaves out without refusing the export: a narration take
 * that is not heard (#348) or a graphic that is not shown (#531), with why, and
 * a way to select its clip. Shown under the picture, so a silent scene is never
 * unexplained.
 */
import { EyeOff, VolumeX } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { CompileNotice } from "@/lib/video/render/plan";

export function PreviewNotices({ notices, onSelectClip }: { notices: readonly CompileNotice[]; onSelectClip: (clipId: string) => void }) {
  if (notices.length === 0) return null;
  return (
    <ul role="status" aria-label="Left out of the preview" className="max-h-24 shrink-0 space-y-1 overflow-y-auto border-t border-border bg-surface px-3 py-2">
      {notices.map((notice) => (
        <li key={notice.clipId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {notice.code === "graphic_withheld" ? <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden />}
          <span className="min-w-0 flex-1 break-words">{notice.message[0].toUpperCase() + notice.message.slice(1)}.</span>
          <Button variant="outline" size="sm" className="h-6 shrink-0 px-2 text-xs" onClick={() => onSelectClip(notice.clipId)}>
            Select clip
          </Button>
        </li>
      ))}
    </ul>
  );
}
