"use client";

/** What to learn from a whole video (#608): in the person's own words or by a suggestion, how many, and for whom. */
import { useId, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";

import { cn } from "@/lib/utils";
import { DEFAULT_FINDS, REFERENCE_LIMITS, type Area } from "@/lib/video/motion/reference-types";
import { BrandLook } from "./BrandLook";
import { learnSends } from "./sent";

export interface LearnAsk {
  count: number | "all";
  ask: string;
  areas?: Area[];
  brandId: string | null;
}
interface Idea {
  label: string;
  areas?: Area[];
  ask?: string;
  /** `DEFAULT_FINDS` when it says nothing. */
  count?: number | "all";
}
/** The first is there until something else is chosen, and is a small number: only what says "all" or "every" has no total. Those with `areas` are exact and need nobody to interpret them. */
const IDEAS: readonly Idea[] = [
  { label: "The most useful" },
  { label: "Every useful technique", count: "all" },
  { label: "All motion graphics", areas: ["graphic"], count: "all" },
  { label: "All transitions", areas: ["transition"], count: "all" },
  { label: "All visual effects", areas: ["effect"], count: "all" },
  { label: "All editing techniques", areas: ["editing"], count: "all" },
  { label: "Financial animations", ask: "Animations about money, figures and charts" },
  { label: "Best for documentaries", ask: "The best techniques for a documentary" },
];

interface Props {
  web: boolean;
  /** How long the video is while it was not looked through yet; null once it was. */
  seconds: number | null;
  busy: boolean;
  sending: boolean;
  error: string | null;
  onLearn: (ask: LearnAsk) => void;
}

export function SearchPanel({ web, seconds, busy, sending, error, onLearn }: Props) {
  const id = useId();
  const [idea, setIdea] = useState<Idea | null>(IDEAS[0]);
  const [ask, setAsk] = useState("");
  const [count, setCount] = useState<number | "all">(DEFAULT_FINDS);
  const [brandId, setBrandId] = useState("");
  // Gemini looks for motion graphics only, so of a video on the web nothing else is offered.
  const ideas = web ? [IDEAS[0], { label: "Every motion graphic", count: "all" as const }, ...IDEAS.filter((i) => i.ask)] : IDEAS;
  const chosen = idea && ideas.find((i) => i.label === idea.label) ? idea : ask ? null : ideas[0];
  const take = (next: Idea) => {
    setIdea(next);
    setAsk(next.ask ?? "");
    setCount(next.count ?? DEFAULT_FINDS);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !sending) onLearn({ count, ask: ask.trim(), ...(chosen?.areas ? { areas: chosen.areas } : {}), brandId: brandId || null });
      }}
    >
      <div className="flex flex-wrap gap-2" role="group" aria-label="Suggestions">
        {ideas.map((i) => {
          const on = chosen?.label === i.label;
          return (
            <button key={i.label} type="button" aria-pressed={on} onClick={() => take(i)} className={cn("h-8 rounded-full px-3 text-[13px] font-medium", on ? "bg-ink text-sheet" : "bg-ground text-ink hover:bg-hover")}>
              {i.label}
            </button>
          );
        })}
      </div>
      <label htmlFor={`${id}-ask`} className="mt-5 block text-[14px] font-medium text-ink">
        Or say it in your own words
      </label>
      <textarea
        id={`${id}-ask`}
        rows={2}
        value={ask}
        maxLength={REFERENCE_LIMITS.ask}
        onChange={(e) => {
          setAsk(e.target.value);
          setIdea(e.target.value.trim() ? null : IDEAS[0]);
          // Without words it is the first suggestion again, which never means all.
          if (!e.target.value.trim() && count === "all") setCount(DEFAULT_FINDS);
        }}
        placeholder="Only what would suit my educational channel"
        className="field mt-1.5 !min-h-[64px] !text-[14px]"
      />
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
        <label className="flex items-center gap-2 text-[14px] text-graphite">
          Make
          <select value={count} onChange={(e) => setCount(e.target.value === "all" ? "all" : Number(e.target.value))} className="h-9 rounded-[8px] bg-sheet px-2.5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)]">
            {Array.from({ length: REFERENCE_LIMITS.finds }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "only the best one" : `the best ${n}`}
              </option>
            ))}
            <option value="all">all that fit</option>
          </select>
        </label>
        <BrandLook value={brandId} onChange={setBrandId} />
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {error}
        </p>
      )}
      <p className="mt-4 text-[13px] text-graphite">
        {learnSends(web, seconds, count === "all" ? null : count)} You can leave this page meanwhile.
      </p>
      <div className="mt-4 flex justify-end">
        <button type="submit" className="btn btn-primary" disabled={busy || sending}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
          {busy ? "Learning from it" : "Learn it"}
        </button>
      </div>
    </form>
  );
}
