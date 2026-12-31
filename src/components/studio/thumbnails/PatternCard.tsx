"use client";

/** A pattern among others (#609): its name, what it does, and the pictures it was seen in. */
import { ThumbsDown, ThumbsUp } from "lucide-react";

import { cn } from "@/lib/utils";
import { references } from "@/lib/video/studio/thumbnails";
import type { Pattern, ThumbnailReference } from "@/lib/video/thumbnails/types";
import { Picture } from "./parts";

export function PatternCard({ pattern, members, note, onOpen }: { pattern: Pattern; members: readonly ThumbnailReference[]; note?: string; onOpen: () => void }) {
  const [first, ...others] = members;
  return (
    <button type="button" className="panel group flex h-full w-full flex-col items-stretch justify-start overflow-hidden text-left hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)] focus-visible:outline-2 focus-visible:outline-offset-4" onClick={onOpen}>
      {/* One large picture and two small ones keep the shape of a thumbnail each, so nothing of them is cut off. */}
      <span className={cn("grid gap-px bg-ground", others.length > 0 && "grid-cols-3")} aria-hidden>
        {first ? <Picture reference={first} className={cn("rounded-none shadow-none", others.length > 0 && "col-span-2 row-span-2")} /> : <span className="block aspect-video" />}
        {others.slice(0, 2).map((r) => (
          <Picture key={r.id} reference={r} className="rounded-none shadow-none" />
        ))}
      </span>
      <span className="block p-4">
        <span className="flex items-start gap-2">
          <span className="min-w-0 flex-1 text-[15px] font-semibold text-ink group-hover:underline">{pattern.name}</span>
          {pattern.preference === "preferred" && <ThumbsUp className="mt-0.5 size-4 shrink-0 text-ok" aria-label="You prefer it" />}
          {pattern.preference === "avoided" && <ThumbsDown className="mt-0.5 size-4 shrink-0 text-alert" aria-label="You avoid it" />}
        </span>
        <span className="mt-1 line-clamp-3 text-[14px] text-graphite">{pattern.what}</span>
        {note && <span className="mt-2 block border-l-2 border-crop pl-2.5 text-[14px] text-ink">{note}</span>}
        <span className="mt-2.5 block text-[13px] text-graphite">
          {pattern.family} · {references(members.length)}
        </span>
      </span>
    </button>
  );
}
