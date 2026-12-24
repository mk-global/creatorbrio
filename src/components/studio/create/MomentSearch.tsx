"use client";

/**
 * Find a moment (#498, #535): a person describes what happens, what is shown
 * or what it means and gets the moments of the watched videos that answer it,
 * or looks for a line exactly as it is said. A result is played in the
 * video's existing preview file. An exact line spends nothing; a description
 * uses the person's Claude sign-in.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, Search } from "lucide-react";

import { mediaFileUrl, StudioApiError } from "@/lib/video/studio/api";
import { runningTime } from "@/lib/video/studio/media-labels";
import { findErrorMessage, readErrorMessage } from "@/lib/video/studio/studio-messages";
import type { FindView, MediaView, TranscriptHitView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../workspace";
import { FoundMoments, LineHits, type Played } from "./MomentResults";

type Way = "meaning" | "line";
type Results = { status: "idle" } | { status: "searching" } | { status: "lines"; query: string; hits: TranscriptHitView[] } | { status: "moments"; view: FindView } | { status: "error"; message: string };

/** Seconds of lead-in before a line, so it is heard from its start. */
const LEAD_IN_S = 1.5;

const WAYS: Record<Way, { label: string; placeholder: string; max: number }> = {
  meaning: { label: "Describe it", placeholder: "Someone shows concern without admitting it", max: 600 },
  line: { label: "Exact line", placeholder: "A line someone says", max: 200 },
};

export function MomentSearch({ collectionId, media }: { collectionId: string; media: ReadonlyMap<string, MediaView> }) {
  const api = useStudioApi();
  const [way, setWay] = useState<Way>("meaning");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results>({ status: "idle" });
  const [playing, setPlaying] = useState<Played | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  // Only the last search is shown, whichever answers first.
  const latest = useRef(0);

  useEffect(() => {
    const video = player.current;
    if (!video || !playing) return;
    const seek = () => {
      video.currentTime = Math.max(0, playing.startUs / 1_000_000 - (playing.line ? LEAD_IN_S : 0));
      void video.play().catch(() => {});
    };
    if (video.readyState >= 1) seek();
    else video.addEventListener("loadedmetadata", seek, { once: true });
    return () => video.removeEventListener("loadedmetadata", seek);
  }, [playing]);

  function choose(next: Way) {
    latest.current++;
    setWay(next);
    setQuery((q) => q.slice(0, WAYS[next].max));
    setResults({ status: "idle" });
    setPlaying(null);
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    const q = query.replace(/\s+/g, " ").trim();
    if (!q) return;
    const mine = ++latest.current;
    setResults({ status: "searching" });
    setPlaying(null);
    let next: Results;
    try {
      next = way === "line" ? { status: "lines", query: q, hits: await api.searchCollection(collectionId, q) } : { status: "moments", view: await api.findMoments(collectionId, q) };
    } catch (e) {
      const error = e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page");
      next = { status: "error", message: way === "line" ? readErrorMessage(error, "The search") : findErrorMessage(error) };
    }
    if (latest.current === mine) setResults(next);
  }

  const some = (results.status === "lines" && results.hits.length > 0) || (results.status === "moments" && results.view.found.length > 0);
  return (
    <section aria-labelledby="find-a-moment" className="panel @container p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="find-a-moment" className="text-[17px] font-semibold text-ink">
          Find a moment
        </h3>
        <div role="radiogroup" aria-label="How to search" className="flex rounded-[8px] bg-ground p-0.5 text-[13.5px]">
          {(Object.keys(WAYS) as Way[]).map((w) => (
            <label key={w} className={cn("cursor-pointer rounded-[6px] px-3 py-1 has-[:focus-visible]:outline-2", way === w ? "bg-sheet font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-rule)]" : "text-graphite hover:text-ink")}>
              <input type="radio" name="moment-way" value={w} checked={way === w} onChange={() => choose(w)} className="sr-only" />
              {WAYS[w].label}
            </label>
          ))}
        </div>
      </div>
      <p className="mt-1 text-[14px] text-graphite">{way === "line" ? "Search the dialogue for a line and play the moment." : "Say what happens, what is shown or what it should mean, or paste a line of narration it should carry."}</p>
      <form onSubmit={(e) => void search(e)} className="mt-4 flex gap-2" role="search">
        <label htmlFor="moment-query" className="sr-only">
          {way === "line" ? "Search the dialogue" : "Describe the moment"}
        </label>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-graphite" aria-hidden />
          <input
            id="moment-query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={WAYS[way].max}
            placeholder={WAYS[way].placeholder}
            className="h-10 w-full rounded-[8px] bg-sheet pr-3 pl-9 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-offset-1"
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={results.status === "searching" || query.trim() === ""}>
          {results.status === "searching" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Search
        </button>
      </form>

      <div className="mt-4 grid gap-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div aria-live="polite" className="min-w-0">
          {results.status === "searching" && way === "meaning" && <p className="text-[14px] text-graphite">Reading what was seen in the videos. This takes some ten seconds.</p>}
          {results.status === "error" && <p className="text-[14px] text-alert">{results.message}</p>}
          {results.status === "lines" && <LineHits hits={results.hits} query={results.query} media={media} playing={playing} onPlay={setPlaying} />}
          {results.status === "moments" && <FoundMoments view={results.view} media={media} playing={playing} onPlay={setPlaying} />}
        </div>
        <div className={cn("min-w-0", !playing && (some ? "hidden @2xl:block" : "hidden"))}>
          <div className="paper aspect-video w-full bg-ink">
            {playing ? (
              <video ref={player} key={playing.mediaId} src={mediaFileUrl(playing.mediaId, "proxy.mp4")} controls playsInline preload="metadata" className="h-full w-full" aria-label={`The moment at ${runningTime(playing.startUs)}`} />
            ) : (
              <div className="flex h-full items-center justify-center px-6 text-center text-[14px] text-sheet/60">Choose a moment to play it here</div>
            )}
          </div>
          {playing?.line && (
            <p className="mt-2 text-[13px] text-graphite">
              Plays from <span className="meta">{runningTime(Math.max(0, playing.startUs - LEAD_IN_S * 1_000_000))}</span>; the line starts at <span className="meta">{runningTime(playing.startUs)}</span>.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
