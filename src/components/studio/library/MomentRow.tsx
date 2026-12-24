"use client";

/**
 * One moment of a watched video (#534): its best picture, which plays it, and
 * what is seen. What it may mean is kept apart, and a person the footage does
 * not name is described, never guessed at. Its other pictures and who says what
 * are folded away; a line whose speaker is in doubt is left out there.
 */
import { momentPictureUrl } from "@/lib/video/studio/api";
import { runningTime } from "@/lib/video/studio/media-labels";
import type { MomentView } from "@/lib/video/studio/types";
import { KIND_LABELS, saidShown, TOLD_LABELS, USE_LABELS } from "@/lib/video/studio/understanding-view";

export function MomentRow({ mediaId, moment: m, onPlay }: { mediaId: string; moment: MomentView; onPlay: (atUs: number) => void }) {
  const said = saidShown(m.said);
  const pictures = m.pictures.map((p, i) => ({ ...p, src: momentPictureUrl(mediaId, m.id, i) })).filter((p) => p.shows !== "");
  return (
    <li className="grid grid-cols-[112px_minmax(0,1fr)] gap-4 py-4 sm:grid-cols-[176px_minmax(0,1fr)]">
      <button type="button" className="paper relative block aspect-video w-full self-start bg-ink" aria-label={`Play ${runningTime(m.startUs)} to ${runningTime(m.endUs)}`} onClick={() => onPlay(m.startUs)}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a picture served by the app itself, never cached */}
        <img src={momentPictureUrl(mediaId, m.id, 0)} alt="" loading="lazy" className="h-full w-full object-contain" />
        <span className="meta absolute right-1.5 bottom-1.5 rounded-[4px] bg-ink/80 px-1.5 py-0.5 text-sheet">{runningTime(m.startUs)}</span>
      </button>
      <div className="min-w-0 text-[14px]">
        <p className="text-[13px] text-graphite">
          {[...(m.told === "now" ? [] : [TOLD_LABELS[m.told]]), m.place, ...m.kinds.map((k) => KIND_LABELS[k]), ...(m.worth === 3 ? ["Key moment"] : [])].filter(Boolean).join(" \u00b7 ")}
        </p>
        <p className="mt-1 break-words text-ink">{m.seen}</p>
        {m.reading && (
          <p className="mt-1.5 break-words text-graphite">
            <span className="font-semibold">Reading: </span>
            {m.reading}
          </p>
        )}
        {m.people.length > 0 && <p className="mt-1.5 text-[13px] break-words text-graphite">With {m.people.map((p) => p.who).join(", ")}</p>}
        {said.length > 0 && (
          <details className="mt-2 text-[13.5px]">
            <summary className="cursor-pointer font-medium text-ink">Who says what</summary>
            <ul className="mt-2 space-y-1.5">
              {said.map((s, i) => (
                <li key={i} className="break-words text-ink">
                  <span className="text-graphite">{s.who}: </span>
                  {s.words}
                </li>
              ))}
            </ul>
          </details>
        )}
        {pictures.length > 0 && (
          <details className="mt-2 text-[13.5px]">
            <summary className="cursor-pointer font-medium text-ink">{pictures.length === 1 ? "1 picture to use" : `${pictures.length} pictures to use`}</summary>
            <ul className="mt-2 grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              {pictures.map((p) => (
                <li key={p.atUs} className="min-w-0">
                  <button type="button" className="paper block aspect-video w-full bg-ink" aria-label={`Play from ${runningTime(p.atUs)}: ${p.shows}`} onClick={() => onPlay(p.atUs)}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
                    <img src={p.src} alt="" loading="lazy" className="h-full w-full object-contain" />
                  </button>
                  <p className="mt-1.5 break-words text-ink">{p.shows}</p>
                  {(p.use.length > 0 || p.means) && <p className="text-[13px] break-words text-graphite">{[...p.use.map((u) => USE_LABELS[u]), ...(p.means ? [`could mean \u201c${p.means}\u201d`] : [])].join(" \u00b7 ")}</p>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </li>
  );
}
