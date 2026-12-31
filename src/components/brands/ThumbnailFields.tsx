"use client";

/** What a brand wants of its thumbnails (#609), beside its colours, fonts and style words above. */
import { X } from "lucide-react";
import Link from "next/link";

import { THUMBNAIL_LIMITS, withPattern } from "@/lib/brand-thumbnails";
import type { BrandThumbnails } from "@/types/brand";

export function ThumbnailFields({ value, onChange }: { value: BrandThumbnails | undefined; onChange: (value: BrandThumbnails) => void }) {
  const lists = [
    ["prefer", "Prefers"],
    ["avoid", "Avoids"],
  ] as const;
  return (
    <div className="mt-4 space-y-4">
      <div>
        <label htmlFor="thumbnail-direction" className="mb-1.5 block text-[14px] font-semibold">
          What makes a thumbnail yours
        </label>
        <textarea
          id="thumbnail-direction"
          rows={3}
          maxLength={THUMBNAIL_LIMITS.direction}
          value={value?.direction ?? ""}
          placeholder="One face, close and serious. At most three words. Dark, with one warm light."
          onChange={(e) => onChange({ ...value, direction: e.target.value })}
          className="field max-w-[560px]"
        />
      </div>
      {lists.map(([key, label]) => (
        <div key={key}>
          <p className="text-[14px] font-semibold">{label}</p>
          <ul className="mt-1.5 flex flex-wrap gap-2">
            {(value?.[key] ?? []).map((p) => (
              <li key={p.id} className="inline-flex h-8 items-center gap-1 rounded-full bg-hover pr-1 pl-3 text-[13px] text-ink">
                {p.name}
                <button type="button" className="grid size-6 place-items-center rounded-full hover:bg-sheet" aria-label={`Remove ${p.name}`} onClick={() => onChange(withPattern(value, p, null))}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
            {!value?.[key]?.length && <li className="text-[14px] text-graphite">No pattern chosen.</li>}
          </ul>
        </div>
      ))}
      {Boolean(value?.kept?.length) && (
        <div>
          <p className="text-[14px] font-semibold">Decided while making them</p>
          <ul className="mt-1.5 max-w-[560px] space-y-1">
            {value?.kept?.map((k) => (
              <li key={k} className="flex items-start gap-2 text-[14px] text-ink">
                <span className="min-w-0 flex-1">{k}</span>
                <button type="button" className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-hover" aria-label={`Forget: ${k}`} onClick={() => onChange({ ...value, kept: value.kept?.filter((o) => o !== k) })}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="flex max-w-[560px] cursor-pointer items-start gap-2.5 text-[14px]">
        <input type="checkbox" checked={value?.automatic ?? false} onChange={(e) => onChange({ ...value, automatic: e.target.checked || undefined })} className="mt-0.5 size-4 accent-[var(--color-ink)]" />
        <span>
          Prepare thumbnails and titles when a video is finished
          <span className="block text-[13px] text-graphite">Three concepts, once for each video, on your Claude subscription. Nothing is published.</span>
        </span>
      </label>
      <p className="text-[13px] text-graphite">
        Choose patterns for a brand on their pages in the{" "}
        <Link href="/studio?section=thumbnails&view=patterns" className="font-medium text-ink underline underline-offset-4">
          Thumbnail Library
        </Link>
        .
      </p>
    </div>
  );
}
