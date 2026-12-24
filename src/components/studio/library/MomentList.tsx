"use client";

/**
 * One video's moments and story, beside its player (#534). Choosing a moment
 * plays it. What is seen and what it may mean are shown apart, and a person
 * the footage does not name is described, never guessed at.
 */
import { useEffect, useMemo, useState } from "react";

import { momentStillUrl } from "@/lib/video/studio/api";
import { runningTime } from "@/lib/video/studio/media-labels";
import type { MediaUnderstandingView } from "@/lib/video/studio/types";
import { KIND_LABELS, kindsIn, momentsShown } from "@/lib/video/studio/understanding-view";
import type { Moment, MomentKind } from "@/types/understanding";
import { useStudioApi } from "../workspace";

export function MomentList({ mediaId, onPlay }: { mediaId: string; onPlay: (moment: Moment) => void }) {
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
      {story.links.length > 0 && (
        <details className="mt-3 text-[14px]">
          <summary className="cursor-pointer font-medium text-ink">{story.links.length === 1 ? "1 connection between moments" : `${story.links.length} connections between moments`}</summary>
          <ul className="mt-2 space-y-3">
            {story.links.map((link, i) => (
              <li key={i}>
                <p className="text-ink">{link.why}</p>
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {moments
                    .filter((m) => link.moments.includes(m.id))
                    .map((m) => (
                      <TimeButton key={m.id} moment={m} onPlay={onPlay} />
                    ))}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[15px] font-semibold text-ink" role="status">
          {shown.length === moments.length ? "" : `${shown.length} of `}
          {moments.length === 1 ? "1 moment" : `${moments.length} moments`}
        </h3>
        <div className="flex flex-wrap items-center gap-4 text-[14px]">
          <label className="flex items-center gap-2 text-ink">
            <input type="checkbox" checked={strongest} onChange={(e) => setStrongest(e.target.checked)} />
            Strongest only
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
      {shown.length === 0 && <p className="mt-4 text-[14px] text-graphite">No moment is both.</p>}
      <ul className="mt-4 divide-y divide-rule" aria-label="Moments">
        {shown.map((m) => (
          <MomentRow key={m.id} mediaId={mediaId} moment={m} onPlay={onPlay} />
        ))}
      </ul>
    </div>
  );
}

function TimeButton({ moment, onPlay }: { moment: Moment; onPlay: (moment: Moment) => void }) {
  return (
    <button type="button" className="meta rounded-[4px] bg-ground px-1.5 py-0.5 text-ink hover:bg-blush" title={moment.seen} aria-label={`Play from ${runningTime(moment.startUs)}`} onClick={() => onPlay(moment)}>
      {runningTime(moment.startUs)}
    </button>
  );
}

function MomentRow({ mediaId, moment: m, onPlay }: { mediaId: string; moment: Moment; onPlay: (moment: Moment) => void }) {
  return (
    <li className="grid grid-cols-[112px_minmax(0,1fr)] gap-4 py-4 sm:grid-cols-[176px_minmax(0,1fr)]">
      <button type="button" className="paper relative block aspect-video w-full self-start bg-ink" aria-label={`Play ${runningTime(m.startUs)} to ${runningTime(m.endUs)}`} onClick={() => onPlay(m)}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a still served by the app itself, never cached */}
        <img src={momentStillUrl(mediaId, m.id)} alt="" loading="lazy" className="h-full w-full object-contain" />
        <span className="meta absolute right-1.5 bottom-1.5 rounded-[4px] bg-ink/80 px-1.5 py-0.5 text-sheet">{runningTime(m.startUs)}</span>
      </button>
      <div className="min-w-0 text-[14px]">
        <p className="text-[13px] text-graphite">
          {[m.place, ...m.kinds.map((k) => KIND_LABELS[k]), ...(m.worth === 3 ? ["Strong"] : [])].filter(Boolean).join(" \u00b7 ")}
        </p>
        <p className="mt-1 break-words text-ink">{m.seen}</p>
        {m.reading && (
          <p className="mt-1.5 break-words text-graphite">
            <span className="font-semibold">Reading: </span>
            {m.reading}
          </p>
        )}
        {m.people.length > 0 && <p className="mt-1.5 text-[13px] break-words text-graphite">With {m.people.map((p) => p.who).join(", ")}</p>}
      </div>
    </li>
  );
}
