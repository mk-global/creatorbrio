"use client";

/** Searching the library (#609): typing looks for the words at once; asking has Claude look for the meaning. */
import { useEffect, useRef, useState } from "react";
import { Loader2, Search, Sparkles, X } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import type { Answer } from "@/lib/video/thumbnails/ask";
import { LIMITS } from "@/lib/video/thumbnails/types";
import { problemOf } from "../motion/useMotion";
import { Choice } from "./parts";
import type { Thumbnails } from "./useThumbnails";

const EXAMPLES = ["Very little text", "Curiosity without showing a face", "Show a financial disaster", "Make an ordinary object fascinating"];

export function AskBar({ query, onQuery, thumbnails, asked, onAnswer, note }: { query: string; onQuery: (query: string) => void; thumbnails: Thumbnails; asked: string | null; onAnswer: (answer: { request: string; answer: Answer } | null) => void; note: string | null }) {
  const { brands } = useApp();
  const [brandId, setBrandId] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const ask = async (request: string) => {
    if (!request.trim() || asking) return;
    setAsking(true);
    setError(null);
    try {
      const answer = await thumbnails.calls.ask(request.trim(), brandId || null);
      if (here.current) onAnswer({ request: request.trim(), answer });
    } catch (e) {
      if (here.current) setError(problemOf(e));
    } finally {
      if (here.current) setAsking(false);
    }
  };
  return (
    <div className="mt-9">
      <form
        className="flex flex-wrap items-center gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(query);
        }}
      >
        <div className="relative min-w-0 flex-1 basis-[280px]">
          <label htmlFor="thumbnail-search" className="sr-only">
            Search the library, or ask for something
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-graphite" aria-hidden />
          <input
            id="thumbnail-search"
            value={query}
            maxLength={LIMITS.request}
            onChange={(e) => {
              onQuery(e.target.value);
              setError(null);
              if (asked) onAnswer(null);
            }}
            placeholder="Search, or ask: a way to show loneliness without a face"
            className="field !pl-10"
          />
        </div>
        {brands.length > 0 && <Choice label="For which brand to ask" value={brandId} onChange={setBrandId} options={brands.map((b) => [b.id, `For ${b.name}`])} all="For any brand" />}
        <button type="submit" className="btn btn-primary" disabled={!query.trim() || asking} title="Claude reads the library's words, never its pictures, and picks what fits">
          {asking ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
          {asking ? "Looking" : "Ask"}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-[14px] text-alert">
          {error}
        </p>
      )}
      {asked ? (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink">
          <span>
            What fits <strong className="font-semibold">&ldquo;{asked}&rdquo;</strong>
          </span>
          <button type="button" className="inline-flex min-h-8 items-center gap-1 font-medium text-graphite hover:text-ink" onClick={() => onAnswer(null)}>
            <X className="size-3.5" aria-hidden />
            Show everything
          </button>
          {note && <span className="w-full text-graphite">{note}</span>}
        </div>
      ) : (
        !query && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[13px] text-graphite">Ask for</span>
            {EXAMPLES.map((e) => (
              <button key={e} type="button" disabled={asking} className="h-8 rounded-full bg-sheet px-3 text-[13px] font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)]" onClick={() => void ask(e)}>
                {e}
              </button>
            ))}
          </div>
        )
      )}
    </div>
  );
}
