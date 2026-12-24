"use client";

/**
 * Who is in a video, its storylines, the moments that mean more together and
 * what is stated that matters later (#534): each folded away until asked for,
 * with the times that play them.
 */
import type { ReactNode } from "react";

import { personFaceUrl } from "@/lib/video/studio/api";
import { runningTime } from "@/lib/video/studio/media-labels";
import type { MomentView } from "@/lib/video/studio/types";
import { speakers, STATEMENT_LABELS } from "@/lib/video/studio/understanding-view";
import type { VideoStory } from "@/types/understanding";

export function StoryDetails({ mediaId, story, moments, onPlay }: { mediaId: string; story: VideoStory; moments: readonly MomentView[]; onPlay: (atUs: number) => void }) {
  const times = (ids: readonly string[]) => (
    <p className="mt-1 flex flex-wrap gap-1.5">
      {moments
        .filter((m) => ids.includes(m.id))
        .map((m) => (
          <button key={m.id} type="button" className="meta rounded-[4px] bg-ground px-1.5 py-0.5 text-ink hover:bg-blush" title={m.seen} aria-label={`Play from ${runningTime(m.startUs)}`} onClick={() => onPlay(m.startUs)}>
            {runningTime(m.startUs)}
          </button>
        ))}
    </p>
  );
  return (
    <>
      <Folded items={story.people} one="person" many="people">
        {(person, i) => (
          <div className="flex gap-3">
            {person.faceUs !== null && (
              /* eslint-disable-next-line @next/next/no-img-element -- a picture served by the app itself, never cached */
              <img src={personFaceUrl(mediaId, i)} alt="" loading="lazy" className="aspect-video w-24 shrink-0 self-start rounded-[4px] bg-ink object-contain" />
            )}
            <div className="min-w-0">
              <p className="text-ink">
                <span className="font-semibold">{person.name}</span>
                {person.role && `: ${person.role}`}
              </p>
              {person.arc && <p className="mt-1 text-graphite">{person.arc}</p>}
            </div>
          </div>
        )}
      </Folded>
      <Folded items={story.threads} one="storyline" many="storylines">
        {(thread) => (
          <>
            {thread.title && <p className="font-semibold text-ink">{thread.title}</p>}
            <p className="mt-1 text-ink">{thread.story}</p>
            {times(thread.moments)}
          </>
        )}
      </Folded>
      <Folded items={story.links} one="connection between moments" many="connections between moments">
        {(link) => (
          <>
            <p className="text-ink">{link.why}</p>
            {times(link.moments)}
          </>
        )}
      </Folded>
      <Folded items={story.statements} one="statement that matters later" many="statements that matter later">
        {(statement) => (
          <>
            <p className="text-[13px] text-graphite">{[STATEMENT_LABELS[statement.kind], ...(statement.serious ? [] : ["Not meant seriously"]), ...(statement.sure ? [] : ["Not certain who says it"])].join(" \u00b7 ")}</p>
            <p className="text-ink">
              <span className="font-semibold">{speakers(statement.who, statement.to)}</span>: {statement.says}
            </p>
            {times(statement.moments)}
          </>
        )}
      </Folded>
    </>
  );
}

function Folded<T>({ items, one, many, children }: { items: readonly T[]; one: string; many: string; children: (item: T, index: number) => ReactNode }) {
  if (items.length === 0) return null;
  return (
    <details className="mt-3 text-[14px]">
      <summary className="cursor-pointer font-medium text-ink">{items.length === 1 ? `1 ${one}` : `${items.length} ${many}`}</summary>
      <ul className="mt-2 space-y-3">
        {items.map((item, i) => (
          <li key={i} className="break-words">
            {children(item, i)}
          </li>
        ))}
      </ul>
    </details>
  );
}
