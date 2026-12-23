"use client";

/** My Videos (#507): every production, newest change first, each opened where its work is: its progress or the editor. */
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { SectionPage } from "../StudioNav";
import { ProductionGrid } from "./ProductionGrid";
import { useProductionCards } from "./useProductionCards";

/** How many more are read in full at a time: each card reads its production and its run. */
const PAGE = 24;

export function MyVideos({ onOpen }: { onOpen: (id: string) => void }) {
  const [count, setCount] = useState(PAGE);
  const { cards, reload } = useProductionCards(count);
  const ready = cards.status === "ready" ? cards : null;
  return (
    <SectionPage>
      <h1 className="type-title">My Videos</h1>
      <p className="mt-2 text-[15px] text-graphite">{ready ? (ready.total === 1 ? "1 video. Open it to review, edit or export it." : `${ready.total} videos. Open one to review, edit or export it.`) : "Open a video to review, edit or export it."}</p>
      <section aria-label="Your videos" aria-busy={cards.status === "loading"} className="mt-8">
        <ProductionGrid cards={cards} onOpen={onOpen} onReload={reload} empty="No videos yet. Choose Create video to make your first." />
        {ready && ready.total > ready.entries.length && (
          <div className="mt-10 flex justify-center">
            <button type="button" className="btn btn-quiet" disabled={ready.loadingMore} onClick={() => setCount((c) => c + PAGE)}>
              {ready.loadingMore && <Loader2 className="size-4 animate-spin" aria-hidden />}
              Show more videos
            </button>
          </div>
        )}
      </section>
    </SectionPage>
  );
}
