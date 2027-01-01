/** The newest whole version Claude rendered of the video (#622), played from its file, and whether the video has changed since. */
import { Clapperboard, PenLine } from "lucide-react";

import type { DirectorView } from "@/lib/video/director/types";
import { renderFileUrl } from "@/lib/video/studio/api";
import { cn } from "@/lib/utils";

export function DirectedDraft({ productionId, view, landscape, onOpenEditor }: { productionId: string; view: DirectorView; landscape: boolean; onOpenEditor: () => void }) {
  const { whole } = view;
  const current = whole !== null && whole.revision === view.revision;
  return (
    <section aria-label="The video so far" className="panel overflow-hidden">
      <div className="flex aspect-video items-center justify-center bg-ink">
        {whole ? (
          <video key={whole.renderId} src={renderFileUrl(productionId, whole.renderId, "video.mp4")} controls playsInline preload="metadata" className={cn("h-full", landscape ? "w-full" : "aspect-[9/16]")} />
        ) : (
          <div className="flex flex-col items-center gap-3 px-6 text-center text-sheet/70">
            <Clapperboard className="size-8" aria-hidden />
            <p className="text-[14.5px]">The video plays here once Claude renders it to watch it itself.</p>
          </div>
        )}
      </div>
      {whole && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <p className="min-w-0 flex-1 text-[14.5px] text-graphite">
            <span className="font-semibold text-ink">{whole.draft ? "A quick draft, in low quality." : "The finished file."}</span> {current ? "It shows the video as it is now." : "The video has changed since; the editor shows it as it is now."}
          </p>
          <button type="button" className="btn btn-quiet btn-sm" onClick={onOpenEditor}>
            <PenLine className="size-4" aria-hidden />
            Review and edit
          </button>
        </div>
      )}
    </section>
  );
}
