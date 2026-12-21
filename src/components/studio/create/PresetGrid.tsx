"use client";

/**
 * The video types on the creative direction screen (#498): large, distinct
 * choices, one selected, each a direction the instruction carries to every
 * stage of production (`creative-presets.ts`).
 */
import { BookOpen, Clapperboard, Film, GraduationCap, Layers, Lightbulb, MessagesSquare, PenLine, ScanSearch, UserRound, type LucideIcon } from "lucide-react";

import type { VideoPreset } from "@/lib/video/studio/creative-presets";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  "episode-recap": Film,
  "character-analysis": UserRound,
  "scene-breakdown": ScanSearch,
  "video-essay": BookOpen,
  compilation: Layers,
  explainer: Lightbulb,
  documentary: Clapperboard,
  educational: GraduationCap,
  storytelling: MessagesSquare,
  custom: PenLine,
};

export function PresetGrid({ presets, value, onChange }: { presets: readonly VideoPreset[]; value: string; onChange: (id: string) => void }) {
  return (
    <fieldset>
      <legend className="type-section">What kind of video?</legend>
      <div className="mt-5 grid grid-cols-2 gap-4 xl:grid-cols-3">
        {presets.map((preset) => {
          const Icon = ICONS[preset.id] ?? PenLine;
          const selected = preset.id === value;
          return (
            <label key={preset.id} className="group cursor-pointer">
              <input type="radio" name="video-type" value={preset.id} checked={selected} onChange={() => onChange(preset.id)} className="sr-only" />
              <span
                className={cn(
                  "crop flex h-full min-h-[112px] items-start gap-3 rounded-[12px] bg-sheet p-4 transition-shadow group-has-[:focus-visible]:outline-2 group-has-[:focus-visible]:outline-offset-2",
                  selected ? "shadow-[inset_0_0_0_2px_var(--color-ink)]" : "shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)]"
                )}
                data-selected={selected}
              >
                <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-[10px]", selected ? "bg-create text-sheet" : "bg-blush text-create")}>
                  <Icon className="size-5" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block text-[15.5px] font-semibold text-ink">{preset.label}</span>
                  <span className="mt-1 block text-[13.5px] leading-snug text-graphite">{preset.blurb}</span>
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
