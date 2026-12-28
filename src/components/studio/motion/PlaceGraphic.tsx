"use client";

/** Adds a motion graphic at the playhead (#528): the one the person came with from the library, or one chosen here. */
import { useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Search, Sparkles, X } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { inBrandOf } from "@/lib/video/motion/brand";
import { layoutFor } from "@/lib/video/motion/layout";
import type { GraphicSummary } from "@/lib/video/motion/library-types";
import { freshClipId } from "@/lib/video/studio/clip-placement";
import { formatTimecode } from "@/lib/video/studio/frames";
import { matching, NO_FILTER, placeGraphic } from "@/lib/video/studio/motion-library";
import { Modal } from "../library/Modal";
import { useWorkspace } from "../workspace";
import { GraphicCard } from "./GraphicCard";
import { problemOf } from "./useMotion";

export function PlaceGraphic() {
  const { api, session, state, playhead, playheadState, select, placing, donePlacing } = useWorkspace();
  const { brands } = useApp();
  const production = state.view.production;
  const [choosing, setChoosing] = useState(false);
  const [brought, setBrought] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!placing) return;
    let current = true;
    api.motionGraphic(placing).then(
      (g) => current && setBrought(g.name),
      (e) => current && (setProblem(problemOf(e)), donePlacing())
    );
    return () => {
      current = false;
    };
  }, [api, placing, donePlacing]);

  const add = async (id: string) => {
    setAdding(true);
    setProblem(null);
    playhead.pause();
    try {
      const [graphic, media] = await Promise.all([api.motionGraphic(id), api.listMedia()]);
      const placed = placeGraphic(production, graphic, inBrandOf(graphic, brands.find((b) => b.id === production.brandId)), playhead.currentFrame(), freshClipId(production), media);
      if (!placed.ok) return setProblem(placed.reason);
      if ((await session.apply(placed.summary, placed.ops)) !== "applied") return;
      setChoosing(false);
      if (placing) donePlacing();
      select(placed.clipId, { show: true });
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setAdding(false);
    }
  };

  const at = formatTimecode(playheadState.frame, production.format.fps);
  return (
    <div>
      {placing && brought && (
        <div className="mb-3 rounded-[10px] bg-blush p-3.5">
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1 text-[13px] text-ink">
              <span className="font-semibold">{brought}</span> is ready to place. Move the playhead to where it should start.
            </p>
            <button type="button" className="btn btn-ghost btn-sm btn-icon !size-7" aria-label="Do not place it" onClick={donePlacing}>
              <X className="size-4" aria-hidden />
            </button>
          </div>
          <button type="button" className="btn btn-primary btn-sm mt-3" disabled={adding || state.busy} onClick={() => void add(placing)}>
            {adding ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
            Place it at {at}
          </button>
        </div>
      )}
      <button type="button" disabled={state.busy} onClick={() => setChoosing(true)} className="group flex w-full items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 text-left transition-colors hover:border-foreground/20 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-blush text-create">
          <Sparkles className="h-4 w-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-medium text-foreground">Motion graphic</span>
          <span className="block text-[11px] leading-4 text-muted-foreground">Choose one from your Motion Graphics library</span>
        </span>
      </button>
      {problem && !choosing && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {problem}
        </p>
      )}
      {choosing && <Chooser layout={layoutFor(production.format)} brandId={production.brandId} at={at} busy={adding} problem={problem} onChoose={(id) => void add(id)} onClose={() => setChoosing(false)} />}
    </div>
  );
}

function Chooser({ layout, brandId, at, busy, problem, onChoose, onClose }: { layout: "wide" | "tall"; brandId: string; at: string; busy: boolean; problem: string | null; onChoose: (id: string) => void; onClose: () => void }) {
  const { api } = useWorkspace();
  const [graphics, setGraphics] = useState<GraphicSummary[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.motionLibrary().then(
      (l) => current && setGraphics(l.graphics),
      (e) => current && setError(problemOf(e))
    );
    return () => {
      current = false;
    };
  }, [api]);
  // This video's brand comes first; nothing is hidden.
  const found = useMemo(() => matching(graphics ?? [], { ...NO_FILTER, query }).sort((a, b) => Number(b.brandId === brandId) - Number(a.brandId === brandId) || Number(b.favourite) - Number(a.favourite)), [graphics, query, brandId]);
  return (
    <Modal title="Choose a motion graphic" description={`It is added at the playhead, ${at}. One for every brand takes the look of this video's brand. You set its words and pictures afterwards.`} onClose={onClose} width={920}>
      <div className="relative mt-4">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-graphite" aria-hidden />
        <input aria-label="Search your graphics" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="field !h-10 !pl-9 !text-[14px]" />
      </div>
      {(problem ?? error) && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {problem ?? error}
        </p>
      )}
      {!graphics && !error && (
        <p role="status" className="mt-6 flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Reading your graphics…
        </p>
      )}
      {graphics && found.length === 0 && <p className="mt-6 text-[14px] text-graphite">None of your graphics match.</p>}
      <ul className="mt-5 grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-3" aria-label="Graphics" aria-busy={busy}>
        {found.map((g) => (
          <li key={g.id} className={busy ? "pointer-events-none opacity-60" : undefined}>
            <GraphicCard graphic={g} layout={layout} action="Add" onOpen={() => onChoose(g.id)} />
          </li>
        ))}
      </ul>
    </Modal>
  );
}
