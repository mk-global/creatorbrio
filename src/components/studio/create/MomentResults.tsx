"use client";

/** What Find a moment found (#498, #535): lines as they are said, or moments with why they answer. */
import { Play } from "lucide-react";

import { momentPictureUrl } from "@/lib/video/studio/api";
import { mediaLabel, runningTime } from "@/lib/video/studio/media-labels";
import type { FindView, FoundMomentView, MediaView, TranscriptHitView } from "@/lib/video/studio/types";
import { TOLD_LABELS } from "@/lib/video/studio/understanding-view";
import { cn } from "@/lib/utils";

/** What the player beside the results plays, a moment or one of its pictures from `startUs`; a line is given a moment of lead-in. */
export interface Played {
  mediaId: string;
  startUs: number;
  line: boolean;
}

interface Shared {
  media: ReadonlyMap<string, MediaView>;
  playing: Played | null;
  onPlay: (played: Played) => void;
}

/** The sentence with the matched words in bold, matched case- and space-insensitively. */
function Highlighted({ sentence, match }: { sentence: string; match: string }) {
  const at = sentence.toLowerCase().indexOf(match.toLowerCase());
  if (at < 0) return <>{sentence}</>;
  return (
    <>
      {sentence.slice(0, at)}
      <mark className="rounded-[2px] bg-blush px-0.5 font-semibold text-ink">{sentence.slice(at, at + match.length)}</mark>
      {sentence.slice(at + match.length)}
    </>
  );
}

export function LineHits({ hits, query, media, playing, onPlay }: Shared & { hits: TranscriptHitView[]; query: string }) {
  if (hits.length === 0) return <p className="text-[14px] text-graphite">No line says &ldquo;{query}&rdquo;.</p>;
  return (
    <ul className="max-h-[340px] space-y-1 overflow-y-auto pr-1" aria-label={`${hits.length} matching moments`}>
      {hits.map((hit) => {
        const active = playing?.mediaId === hit.mediaId && playing.startUs === hit.startUs;
        const label = mediaLabel(media.get(hit.mediaId)?.originalName ?? "");
        return (
          <li key={`${hit.mediaId}-${hit.startUs}`}>
            <button
              type="button"
              onClick={() => onPlay({ mediaId: hit.mediaId, startUs: hit.startUs, line: true })}
              aria-pressed={active}
              className={cn("flex w-full items-start gap-3 rounded-[8px] px-3 py-2.5 text-left hover:bg-ground", active && "bg-ground shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}
            >
              <Play className={cn("mt-0.5 size-4 shrink-0", active ? "text-create" : "text-graphite")} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] leading-snug text-ink">
                  &ldquo;
                  <Highlighted sentence={hit.sentence} match={query} />
                  &rdquo;
                </span>
                <span className="mt-1 flex flex-wrap gap-x-2 text-[12.5px] text-graphite">
                  <span className="meta">{runningTime(hit.startUs)}</span>
                  {label.episode && <span className="meta">{label.episode}</span>}
                  {hit.scene && <span className="line-clamp-1 min-w-0">{hit.scene.summary}</span>}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function FoundMoments({ view, media, playing, onPlay }: Shared & { view: FindView }) {
  const searched = view.watched < view.videos && `${view.watched} of ${view.videos} videos were searched; the others have not been watched yet, or their drive is away.`;
  if (view.found.length === 0) return <p className="text-[14px] text-graphite">No moment answers that. {searched}</p>;
  return (
    <>
      {view.inOrder && view.found.length > 1 && <p className="mb-2 text-[13px] text-graphite">In the order of the story.</p>}
      <ul className="max-h-[520px] space-y-1 overflow-y-auto pr-1" aria-label={`${view.found.length} ${view.found.length === 1 ? "moment" : "moments"} found`}>
        {view.found.map((found) => (
          <li key={`${found.mediaId}-${found.moments.map((m) => m.id).join("-")}`}>
            <Found found={found} media={media} playing={playing} onPlay={onPlay} />
          </li>
        ))}
      </ul>
      {searched && <p className="mt-3 text-[13px] text-graphite">{searched}</p>}
    </>
  );
}

/** One result: its picture, which plays from where that is, why it answers, and each of its moments to play from its start. */
function Found({ found, media, playing, onPlay }: Shared & { found: FoundMomentView }) {
  const label = mediaLabel(media.get(found.mediaId)?.originalName ?? "");
  const { moments, picture, part } = found;
  const [first] = moments;
  const opensAt = picture?.atUs ?? first.startUs;
  const isPlaying = (startUs: number) => playing?.mediaId === found.mediaId && playing.startUs === startUs;
  const active = isPlaying(opensAt) || moments.some((m) => isPlaying(m.startUs));
  const play = (startUs: number) => onPlay({ mediaId: found.mediaId, startUs, line: false });
  const people = [...new Set(moments.flatMap((m) => m.people))];
  return (
    <div className={cn("grid grid-cols-[104px_minmax(0,1fr)] gap-3 rounded-[8px] p-2.5", active && "bg-ground shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}>
      <button type="button" onClick={() => play(opensAt)} aria-pressed={isPlaying(opensAt)} aria-label={`Play ${label.episode ?? label.title} from ${runningTime(opensAt)}`} className="paper relative block aspect-video w-full self-start bg-ink">
        {/* eslint-disable-next-line @next/next/no-img-element -- a picture served by the app itself, never cached */}
        <img src={momentPictureUrl(found.mediaId, first.id, (picture?.n ?? 1) - 1)} alt="" loading="lazy" className="h-full w-full object-contain" />
        {picture && <span className="meta absolute right-1 bottom-1 rounded-[4px] bg-ink/80 px-1 text-sheet">{runningTime(opensAt)}</span>}
      </button>
      <div className="min-w-0 text-[14px]">
        <p className="leading-snug text-ink">{found.why}</p>
        {picture && <p className="mt-1 text-[13px] text-ink">Picture: {picture.shows}</p>}
        <p className="mt-1 line-clamp-3 text-[13px] text-graphite" title={part ? part.says : first.seen}>
          {part ? part.says : first.seen}
        </p>
        {people.length > 0 && <p className="mt-1 line-clamp-2 text-[13px] text-graphite">With {people.join(", ")}</p>}
        <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-graphite">
          <span className="meta">{label.episode ?? label.title}</span>
          {moments.map((m) => (
            <span key={m.id} className="inline-flex items-center gap-1">
              <button type="button" onClick={() => play(m.startUs)} title={m.seen} aria-label={`Play from ${runningTime(m.startUs)}`} className={cn("meta rounded-[4px] px-1.5 py-0.5 text-ink hover:bg-blush", isPlaying(m.startUs) ? "bg-blush" : "bg-ground")}>
                {runningTime(m.startUs)}
              </button>
              {m.told !== "now" && <span className="font-medium text-ink">{TOLD_LABELS[m.told]}</span>}
            </span>
          ))}
          {moments.length > 1 && <span>{moments.length} moments together</span>}
        </p>
      </div>
    </div>
  );
}
