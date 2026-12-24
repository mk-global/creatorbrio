"use client";

/**
 * Who is in a video, its storylines and the moments that mean more together
 * (#534): each folded away until asked for, with the times that play them.
 */
import type { ReactNode } from "react";

import { runningTime } from "@/lib/video/studio/media-labels";
import type { Moment, VideoStory } from "@/types/understanding";

export function StoryDetails({ story, moments, onPlay }: { story: VideoStory; moments: readonly Moment[]; onPlay: (moment: Moment) => void }) {
  const times = (ids: readonly string[]) => (
    <p className="mt-1 flex flex-wrap gap-1.5">
      {moments
        .filter((m) => ids.includes(m.id))
        .map((m) => (
          <button key={m.id} type="button" className="meta rounded-[4px] bg-ground px-1.5 py-0.5 text-ink hover:bg-blush" title={m.seen} aria-label={`Play from ${runningTime(m.startUs)}`} onClick={() => onPlay(m)}>
            {runningTime(m.startUs)}
          </button>
        ))}
    </p>
  );
  return (
    <>
      <Folded items={story.people} one="person" many="people">
        {(person) => (
          <>
            <p className="text-ink">
              <span className="font-semibold">{person.name}</span>
              {person.role && `: ${person.role}`}
            </p>
            {person.arc && <p className="mt-1 text-graphite">{person.arc}</p>}
          </>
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
    </>
  );
}

function Folded<T>({ items, one, many, children }: { items: readonly T[]; one: string; many: string; children: (item: T) => ReactNode }) {
  if (items.length === 0) return null;
  return (
    <details className="mt-3 text-[14px]">
      <summary className="cursor-pointer font-medium text-ink">{items.length === 1 ? `1 ${one}` : `${items.length} ${many}`}</summary>
      <ul className="mt-2 space-y-3">
        {items.map((item, i) => (
          <li key={i} className="break-words">
            {children(item)}
          </li>
        ))}
      </ul>
    </details>
  );
}
