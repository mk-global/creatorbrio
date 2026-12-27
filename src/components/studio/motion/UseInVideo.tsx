"use client";

/**
 * Puts a graphic in a video (#528): in one that exists, by opening its editor
 * with the graphic ready to place at the playhead, or in a new one that starts
 * with it.
 */
import { useEffect, useState } from "react";
import { Loader2, Plus } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { editedPhrase } from "@/lib/relative-time";
import { inBrandOf } from "@/lib/video/motion/brand";
import type { GraphicView } from "@/lib/video/motion/library-types";
import type { CanvasLayout } from "@/lib/video/motion/types";
import { newEditProduction } from "@/lib/video/production/new-production";
import { freshClipId } from "@/lib/video/studio/clip-placement";
import { placeGraphic } from "@/lib/video/studio/motion-library";
import { cryptoRandom, newProductionId, sortProductions } from "@/lib/video/studio/production-ids";
import type { ProductionSummary } from "@/lib/video/studio/types";
import { Modal } from "../library/Modal";
import { useStudioApi } from "../workspace";
import { problemOf } from "./useMotion";

/** Opens a video in the editor, on a clip of it or with a graphic to place. */
export type OpenVideo = (productionId: string, on: { clip: string } | { place: string }) => void;

type Readable = Extract<ProductionSummary, { status: "ok" }>;

export function UseInVideo({ graphic, layout, beforeOpening, onClose, onOpenVideo }: { graphic: GraphicView; layout: CanvasLayout; beforeOpening: () => Promise<boolean>; onClose: () => void; onOpenVideo: OpenVideo }) {
  const api = useStudioApi();
  const { brands, selectedBrandId, defaultBrandId } = useApp();
  const [videos, setVideos] = useState<Readable[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.listProductions().then(
      (list) => current && setVideos(sortProductions(list).filter((p): p is Readable => p.status === "ok")),
      (e) => current && (setVideos([]), setError(problemOf(e)))
    );
    return () => {
      current = false;
    };
  }, [api]);

  const saved = async () => (await beforeOpening()) || (setError("What you set by hand could not be saved. Look at its properties first."), false);

  const start = async (shape: CanvasLayout) => {
    setBusy(true);
    setError(null);
    try {
      if (!(await saved())) return;
      const latest = await api.motionGraphic(graphic.id);
      const production = newEditProduction({ id: newProductionId(Date.now(), cryptoRandom), name: graphic.name, at: new Date().toISOString(), format: shape === "wide" ? "youtube" : "instagram-reel", brandId: graphic.brandId ?? selectedBrandId ?? defaultBrandId ?? undefined });
      const placed = placeGraphic(production, latest, inBrandOf(latest, brands.find((b) => b.id === production.brandId)), 0, freshClipId(production), await api.listMedia());
      if (!placed.ok) return setError(placed.reason);
      const made = await api.createProduction(production);
      await api.change(made.productionId, { baseRevision: made.revision, summary: placed.summary, ops: placed.ops });
      onOpenVideo(made.productionId, { clip: placed.clipId });
    } catch (e) {
      setError(problemOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Use in a video" description="The video gets its own copy, so changing the graphic here later does not change the video. One for every brand takes the look of the video's brand." onClose={onClose} width={620}>
      {error && (
        <p role="alert" className="mt-4 text-[14px] text-alert">
          {error}
        </p>
      )}
      <h3 className="mt-5 text-[14px] font-semibold text-ink">A new video that starts with it</h3>
      <div className="mt-2 flex flex-wrap gap-2">
        {(layout === "wide" ? (["wide", "tall"] as const) : (["tall", "wide"] as const)).map((shape) => (
          <button key={shape} type="button" className="btn btn-quiet" disabled={busy} onClick={() => void start(shape)}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
            {shape === "wide" ? "YouTube, 16:9" : "Reel, 9:16"}
          </button>
        ))}
      </div>
      <h3 className="mt-6 text-[14px] font-semibold text-ink">One of your videos</h3>
      <p className="mt-0.5 text-[13px] text-graphite">Its editor opens, where you choose the moment.</p>
      {!videos && (
        <p role="status" className="mt-3 flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Reading your videos…
        </p>
      )}
      {videos?.length === 0 && <p className="mt-3 text-[14px] text-graphite">You have no videos yet.</p>}
      <ul className="mt-2 max-h-[300px] divide-y divide-rule overflow-y-auto" aria-label="Your videos">
        {videos?.map((v) => (
          <li key={v.productionId}>
            <button
              type="button"
              disabled={busy}
              className="flex w-full items-baseline gap-3 rounded-[6px] px-2 py-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2"
              onClick={() => {
                setBusy(true);
                void saved().then((ok) => (ok ? onOpenVideo(v.productionId, { place: graphic.id }) : setBusy(false)));
              }}
            >
              <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium text-ink">{v.name}</span>
              <span className="shrink-0 text-[13px] text-graphite">{editedPhrase(v.updatedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
