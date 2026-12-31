"use client";

/** The small parts the Thumbnails section is made of (#609). */
import { useState, type ReactNode } from "react";
import { ArrowLeft, ImageOff } from "lucide-react";

import { nameOf, pictureOf } from "@/lib/video/studio/thumbnails";
import { hasWords, type Slot, type ThumbnailReference } from "@/lib/video/thumbnails/types";
import { cn } from "@/lib/utils";

/** A reference's picture, in the shape of a thumbnail; one that is gone is told as that. */
export function Picture({ reference, large = false, className }: { reference: ThumbnailReference; large?: boolean; className?: string }) {
  const [tried, setTried] = useState<"large" | "usual" | "gone">(large ? "large" : "usual");
  return (
    <span className={cn("paper relative block aspect-video overflow-hidden bg-ink", className)}>
      {tried === "gone" ? (
        <span className="absolute inset-0 grid place-items-center text-sheet/70">
          <span className="flex flex-col items-center gap-1 text-[12px]">
            <ImageOff className="size-5" aria-hidden />
            Not there any more
          </span>
        </span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- YouTube's own picture at its own address, or a local one the app serves
        <img
          src={pictureOf(reference, tried === "large")}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className={cn("h-full w-full", reference.videoId ? "object-cover" : "object-contain")}
          onError={() => setTried(tried === "large" && reference.videoId ? "usual" : "gone")}
          // YouTube answers a picture it does not have with a small grey one.
          onLoad={(e) => tried === "large" && reference.videoId && e.currentTarget.naturalWidth <= 120 && setTried("usual")}
        />
      )}
    </span>
  );
}

export function ReferenceCard({ reference, note, onOpen, choosing, chosen, onChoose }: { reference: ThumbnailReference; note?: string; onOpen: () => void; choosing?: boolean; chosen?: boolean; onChoose?: () => void }) {
  const r = reference;
  return (
    <button type="button" aria-pressed={choosing ? chosen : undefined} className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4" onClick={choosing ? onChoose : onOpen}>
      <span className="relative block">
        <Picture reference={r} className={cn(chosen && "outline-3 outline-offset-2 outline-create", r.verdict === "discarded" && "opacity-50")} />
        {r.kind !== "published" && <span className="tag tag-neutral absolute top-2 left-2">{{ picture: "Your picture", cover: "Cover", frame: "Video frame", shown: "From a video" }[r.kind]}</span>}
        {r.verdict === "kept" && <span className="tag tag-ok absolute top-2 right-2">Kept</span>}
      </span>
      <span className="mt-2 line-clamp-2 text-[14px] font-medium text-ink group-hover:underline">{nameOf(r)}</span>
      {r.channel && <span className="mt-0.5 block truncate text-[13px] text-graphite">{r.channel}</span>}
      {note && <span className="mt-1 block text-[13px] text-ink">{note}</span>}
      {r.problem && !r.study && <span className="mt-1 block text-[13px] text-alert">Not studied</span>}
    </button>
  );
}

export function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium", on ? "bg-ink text-sheet" : "bg-sheet text-ink shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}>
      {children}
    </button>
  );
}

export function Choice({ label, value, onChange, options, all }: { label: string; value: string; onChange: (value: string) => void; options: readonly (readonly [string, string])[]; all?: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="h-9 max-w-[220px] rounded-[8px] bg-sheet px-2.5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)]">
      {all !== undefined && <option value="">{all}</option>}
      {options.map(([id, name]) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  );
}

export function BackLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="inline-flex min-h-8 items-center gap-1.5 text-[14px] font-medium text-graphite hover:text-ink" onClick={onClick}>
      <ArrowLeft className="size-4" aria-hidden />
      {children}
    </button>
  );
}

const SLOT_LABELS: Record<Slot["role"], string> = { background: "Background", subject: "Subject", second: "Second subject", object: "Object", headline: "Words", number: "Number", label: "Label", mark: "Mark" };
export const slotLabel = (role: Slot["role"]): string => SLOT_LABELS[role];

/** Where a pattern's parts stand: a sketch of boxes, and said to be one. */
export function LayoutSketch({ layout, label }: { layout: readonly Slot[]; label: string }) {
  return (
    <div role="img" aria-label={label} className="relative aspect-video w-full overflow-hidden rounded-[10px] bg-hover">
      {layout.map((s, i) => (
        <span
          key={i}
          title={s.note}
          className={cn("absolute grid place-items-center overflow-hidden rounded-[4px] p-1 text-center text-[11px] leading-tight font-semibold", s.role === "background" ? "text-transparent" : hasWords(s.role) ? "bg-ink text-sheet" : s.role === "mark" ? "border-2 border-create text-create" : "border-2 border-rule-strong bg-sheet/80 text-graphite")}
          style={{ left: `${s.x}%`, top: `${s.y}%`, width: `${s.w}%`, height: `${s.h}%` }}
        >
          {slotLabel(s.role)}
        </span>
      ))}
    </div>
  );
}
