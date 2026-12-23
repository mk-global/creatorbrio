"use client";

/**
 * Find a moment (#498): a search of the collection's transcripts for a line,
 * each match shown in its sentence with its time and scene, and the moment
 * played in the film's existing preview file from just before it. Searching
 * spends nothing and changes nothing.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, Play, Search } from "lucide-react";

import { mediaFileUrl, StudioApiError } from "@/lib/video/studio/api";
import { mediaLabel, runningTime } from "@/lib/video/studio/media-labels";
import { readErrorMessage } from "@/lib/video/studio/studio-messages";
import type { MediaView, TranscriptHitView } from "@/lib/video/studio/types";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../workspace";

type Results = { status: "idle" } | { status: "searching" } | { status: "ready"; query: string; hits: TranscriptHitView[] } | { status: "error"; message: string };

/** Seconds of lead-in before a match, so the line is heard from its start. */
const LEAD_IN_S = 1.5;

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

export function MomentSearch({ collectionId, media }: { collectionId: string; media: ReadonlyMap<string, MediaView> }) {
  const api = useStudioApi();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results>({ status: "idle" });
  const [playing, setPlaying] = useState<TranscriptHitView | null>(null);
  const player = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = player.current;
    if (!video || !playing) return;
    const seek = () => {
      video.currentTime = Math.max(0, playing.startUs / 1_000_000 - LEAD_IN_S);
      void video.play().catch(() => {});
    };
    if (video.readyState >= 1) seek();
    else video.addEventListener("loadedmetadata", seek, { once: true });
    return () => video.removeEventListener("loadedmetadata", seek);
  }, [playing]);

  async function search(event: FormEvent) {
    event.preventDefault();
    const q = query.replace(/\s+/g, " ").trim();
    if (!q) return;
    setResults({ status: "searching" });
    try {
      setResults({ status: "ready", query: q, hits: await api.searchCollection(collectionId, q) });
    } catch (e) {
      const error = e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page");
      setResults({ status: "error", message: readErrorMessage(error, "The search") });
    }
  }

  return (
    <section aria-labelledby="find-a-moment" className="panel @container p-5 sm:p-6">
      <h3 id="find-a-moment" className="text-[17px] font-semibold text-ink">
        Find a moment
      </h3>
      <p className="mt-1 text-[14px] text-graphite">Search the dialogue for a line and play the moment.</p>
      <form onSubmit={(e) => void search(e)} className="mt-4 flex gap-2" role="search">
        <label htmlFor="moment-query" className="sr-only">
          Search the dialogue
        </label>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-graphite" aria-hidden />
          <input
            id="moment-query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={200}
            placeholder="A line someone says"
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
          {results.status === "error" && <p className="text-[14px] text-alert">{results.message}</p>}
          {results.status === "ready" && results.hits.length === 0 && <p className="text-[14px] text-graphite">No line says &ldquo;{results.query}&rdquo;.</p>}
          {results.status === "ready" && results.hits.length > 0 && (
            <ul className="max-h-[340px] space-y-1 overflow-y-auto pr-1" aria-label={`${results.hits.length} matching moments`}>
              {results.hits.map((hit) => {
                const active = playing?.mediaId === hit.mediaId && playing.startUs === hit.startUs;
                const label = mediaLabel(media.get(hit.mediaId)?.originalName ?? "");
                return (
                  <li key={`${hit.mediaId}-${hit.startUs}`}>
                    <button
                      type="button"
                      onClick={() => setPlaying(hit)}
                      aria-pressed={active}
                      className={cn("flex w-full items-start gap-3 rounded-[8px] px-3 py-2.5 text-left hover:bg-ground", active && "bg-ground shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}
                    >
                      <Play className={cn("mt-0.5 size-4 shrink-0", active ? "text-create" : "text-graphite")} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] leading-snug text-ink">
                          &ldquo;
                          <Highlighted sentence={hit.sentence} match={results.query} />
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
          )}
        </div>
        <div className={cn("min-w-0", !playing && (results.status === "ready" && results.hits.length > 0 ? "hidden @2xl:block" : "hidden"))}>
          <div className="paper aspect-video w-full bg-ink">
            {playing ? (
              <video ref={player} key={playing.mediaId} src={mediaFileUrl(playing.mediaId, "proxy.mp4")} controls playsInline preload="metadata" className="h-full w-full" aria-label={`The moment at ${runningTime(playing.startUs)}`} />
            ) : (
              <div className="flex h-full items-center justify-center px-6 text-center text-[14px] text-sheet/60">Choose a moment to play it here</div>
            )}
          </div>
          {playing && (
            <p className="mt-2 text-[13px] text-graphite">
              Plays from <span className="meta">{runningTime(Math.max(0, playing.startUs - LEAD_IN_S * 1_000_000))}</span>; the line starts at <span className="meta">{runningTime(playing.startUs)}</span>.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
