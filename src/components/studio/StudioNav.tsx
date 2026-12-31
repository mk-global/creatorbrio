"use client";

/**
 * The Video Studio's own navigation (#507): its sections as links, and Create
 * video, on every section. A section is one entry of `SECTIONS` and one page
 * in `StudioApp`. The creation screens and the editor have headers of their
 * own and do not show it.
 */
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { Plus } from "lucide-react";

import { Menu } from "@/components/app/Menu";
import { cn } from "@/lib/utils";
import { CHOICES, type CreationRoute } from "./create/choices";

export const SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "videos", label: "My Videos" },
  { id: "library", label: "Media Library" },
  { id: "motion", label: "Creative Library" },
  { id: "thumbnails", label: "Thumbnails" },
] as const;
export type StudioSection = (typeof SECTIONS)[number]["id"];

/** The section an address names; anything unknown is the Overview. */
export const sectionOf = (value: string | null): StudioSection => SECTIONS.find((s) => s.id === value)?.id ?? "overview";

const WIDTH = "mx-auto w-full max-w-[1480px] px-4 sm:px-6 md:px-10 xl:px-14";

export function StudioNav({ current, onSection, onCreate }: { current: StudioSection; onSection: (section: StudioSection) => void; onCreate: (route: CreationRoute) => void }) {
  // On a narrow screen the sections scroll; the one that is open is never cut off.
  const open = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    // Not returned: newer browsers answer with a promise, which React would call as the effect's cleanup.
    open.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);
  const follow = (event: MouseEvent, section: StudioSection) => {
    // A new tab or window is the browser's to open.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onSection(section);
  };
  return (
    <div className="shrink-0 border-b border-rule bg-sheet">
      <div className={cn(WIDTH, "flex h-14 items-stretch gap-3")}>
        <nav aria-label="Video Studio" className="min-w-0 flex-1 overflow-x-auto">
          <ul className="flex h-full gap-5 sm:gap-7">
            {SECTIONS.map((s) => {
              const active = s.id === current;
              return (
                <li key={s.id} className="flex">
                  <a
                    ref={active ? open : undefined}
                    href={s.id === "overview" ? "/studio" : `/studio?section=${s.id}`}
                    onClick={(e) => follow(e, s.id)}
                    aria-current={active ? "page" : undefined}
                    className={cn("relative flex items-center text-[14.5px] whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-4", active ? "font-semibold text-ink" : "font-medium text-graphite hover:text-ink")}
                  >
                    {s.label}
                    {active && <span className="absolute inset-x-0 bottom-0 h-[3px] rounded-t-full bg-crop" aria-hidden />}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
        <Menu
          label="Create video"
          trigger={
            <>
              <Plus className="size-4" aria-hidden />
              <span className="max-sm:sr-only">Create video</span>
            </>
          }
          triggerClassName="btn btn-create btn-sm"
          wrapperClassName="relative inline-flex shrink-0 items-center"
          width={320}
          items={CHOICES.map((c) => ({ id: c.route, label: c.title, hint: c.makes, icon: <c.icon />, onSelect: () => onCreate(c.route) }))}
        />
      </div>
    </div>
  );
}

/** A section's page: it scrolls under the navigation, on the navigation's column. */
export function SectionPage({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={cn(WIDTH, "pt-8 pb-14 md:pt-10")}>{children}</div>
    </div>
  );
}
