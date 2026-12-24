"use client";

/** One video's moments and story, beside its player (#534). Choosing a moment plays it. */
import { useEffect, useMemo, useState } from "react";

import type { MediaUnderstandingView } from "@/lib/video/studio/types";
import { KIND_LABELS, kindsIn, momentsShown } from "@/lib/video/studio/understanding-view";
import type { MomentKind } from "@/types/understanding";
import { useStudioApi } from "../workspace";
import { MomentRow } from "./MomentRow";
import { StoryDetails } from "./StoryDetails";

export function MomentList({ mediaId, onPlay }: { mediaId: string; onPlay: (atUs: number) => void }) {
  const api = useStudioApi();
  const [view, setView] = useState<MediaUnderstandingView | "failed" | null>(null);
  const [strongest, setStrongest] = useState(false);
  const [kind, setKind] = useState<MomentKind | "">("");
  useEffect(() => {
    let current = true;
    api.mediaUnderstanding(mediaId).then(
      (v) => current && setView(v),
      () => current && setView("failed")
    );
    return () => {
      current = false;
    };
  }, [api, mediaId]);

  const moments = useMemo(() => (view && view !== "failed" ? view.moments : []), [view]);
  const shown = useMemo(() => momentsShown(moments, { strongest, kind }), [moments, strongest, kind]);
  if (view === null) return <p className="mt-5 text-[14px] text-graphite">Reading its moments.</p>;
  if (view === "failed") return <p className="mt-5 text-[14px] text-alert">Its moments could not be read. Is its drive connected?</p>;

  const { story } = view;
  return (
    <div className="mt-6 border-t border-rule pt-5">
      <h3 className="text-[15px] font-semibold text-ink">What happens</h3>
      <p className="mt-2 text-[14.5px] text-ink">{story.synopsis}</p>
      <StoryDetails mediaId={mediaId} story={story} moments={moments} onPlay={onPlay} />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[15px] font-semibold text-ink" role="status">
          {shown.length === moments.length ? "" : `${shown.length} of `}
          {moments.length === 1 ? "1 moment" : `${moments.length} moments`}
        </h3>
        <div className="flex flex-wrap items-center gap-4 text-[14px]">
          <label className="flex items-center gap-2 text-ink">
            <input type="checkbox" checked={strongest} onChange={(e) => setStrongest(e.target.checked)} />
            Key moments only
          </label>
          <select className="field w-auto py-1.5 text-[14px]" aria-label="Kind of moment" value={kind} onChange={(e) => setKind(e.target.value as MomentKind | "")}>
            <option value="">Every kind</option>
            {kindsIn(moments).map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {shown.length === 0 && <p className="mt-4 text-[14px] text-graphite">No moment matches.</p>}
      <ul className="mt-4 divide-y divide-rule" aria-label="Moments">
        {shown.map((m) => (
          <MomentRow key={m.id} mediaId={mediaId} moment={m} onPlay={onPlay} />
        ))}
      </ul>
    </div>
  );
}
