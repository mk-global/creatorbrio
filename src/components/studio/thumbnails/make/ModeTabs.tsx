"use client";

import { cn } from "@/lib/utils";
import type { OpenThumbnail } from "../ThumbnailLibrary";

/** The two sides of Thumbnails (#614): making your own, and what was learned from others. */
export function ModeTabs({ mode, onOpen }: { mode: "make" | "library"; onOpen: OpenThumbnail }) {
  const modes = [
    ["make", "Make", () => onOpen({ view: "make" })],
    ["library", "Library", () => onOpen({ view: "patterns" })],
  ] as const;
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="type-title">Thumbnails</h1>
      <nav aria-label="Thumbnails" className="inline-flex rounded-[10px] bg-hover p-1">
        {modes.map(([id, label, open]) => (
          <button key={id} type="button" aria-current={id === mode ? "page" : undefined} onClick={open} className={cn("h-9 rounded-[8px] px-5 text-[14.5px]", id === mode ? "bg-sheet font-semibold text-ink shadow-sm" : "font-medium text-graphite hover:text-ink")}>
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
