"use client";

/**
 * The draft once it is rendered (#498): the newest render of the production
 * that succeeded and passed its checks, played from the render's own file.
 * While nothing is rendered yet, a quiet placeholder says what will appear.
 */
import { useEffect, useState } from "react";
import { Clapperboard, PenLine } from "lucide-react";

import { renderFileUrl } from "@/lib/video/studio/api";
import { sortRenders } from "@/lib/video/studio/render-status";
import type { RenderView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../workspace";

export function DraftPreview({ productionId, rendered, landscape, onOpenEditor }: { productionId: string; rendered: boolean; landscape: boolean; onOpenEditor: () => void }) {
  const api = useStudioApi();
  const [render, setRender] = useState<RenderView | null>(null);

  useEffect(() => {
    if (!rendered) return;
    let current = true;
    api.listRenders(productionId).then(
      (renders) => current && setRender(sortRenders(renders).find((r) => r.state === "succeeded" && r.verification?.ok !== false && r.files.includes("video.mp4")) ?? null),
      () => current && setRender(null)
    );
    return () => {
      current = false;
    };
  }, [api, productionId, rendered]);

  return (
    <section aria-label="Your draft" className="panel overflow-hidden">
      <div className={cn("flex items-center justify-center bg-ink", landscape ? "aspect-video" : "aspect-video")}>
        {rendered && render ? (
          <video src={renderFileUrl(productionId, render.renderId, "video.mp4")} controls playsInline preload="metadata" className={cn("h-full", landscape ? "w-full" : "aspect-[9/16]")} />
        ) : (
          <div className="flex flex-col items-center gap-3 px-6 text-center text-sheet/70">
            <Clapperboard className="size-8" aria-hidden />
            <p className="text-[14.5px]">Your draft plays here once it is rendered.</p>
          </div>
        )}
      </div>
      {rendered && render && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <p className="text-[14.5px] text-ink">
            <span className="font-semibold">Your draft is ready.</span> <span className="text-graphite">Review the narration, dialogue and footage, then edit and export.</span>
          </p>
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenEditor}>
            <PenLine className="size-4" aria-hidden />
            Review and edit
          </button>
        </div>
      )}
    </section>
  );
}
