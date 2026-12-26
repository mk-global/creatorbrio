"use client";

/** Beginning a research (#530): the subject, how many graphics and for whom; and the ones there were. */
import { useEffect, useState } from "react";
import { ChevronRight, Loader2, Search } from "lucide-react";

import { useAppStatus } from "@/components/app/useAppStatus";
import { editedPhrase } from "@/lib/relative-time";
import { DEFAULT_RESEARCH_GRAPHICS, RESEARCH_LIMITS, unfinished, type ResearchView } from "@/lib/video/motion/research-types";
import { useStudioApi } from "../../workspace";
import { BrandLook } from "../learn/BrandLook";
import { NeedsGemini } from "../learn/NeedsGemini";
import { researched } from "../learn/sent";
import { problemOf, type MotionLibraryState } from "../useMotion";

const saidOf = (r: ResearchView): string => {
  const made = r.picks?.filter((p) => p.graphicId && p.verdict !== "discarded").length ?? 0;
  return `${made === 0 ? "No graphics" : made === 1 ? "One graphic" : `${made} graphics`}${unfinished(r) ? " so far" : ""} · ${editedPhrase(r.updatedAt)}`;
};

export function SubjectForm({ library, onResearch }: { library: MotionLibraryState; onResearch: (id: string) => void }) {
  const api = useStudioApi();
  const status = useAppStatus();
  const [subject, setSubject] = useState("");
  const [count, setCount] = useState<number>(DEFAULT_RESEARCH_GRAPHICS);
  const [brandId, setBrandId] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [earlier, setEarlier] = useState<ResearchView[]>([]);
  useEffect(() => {
    let current = true;
    // The list is a convenience: without it a subject can still be researched.
    api.researches().then((list) => current && setEarlier(list), () => undefined);
    return () => {
      current = false;
    };
  }, [api]);

  const begin = async () => {
    setSending(true);
    setError(null);
    try {
      const job = await api.startMotionJob({ kind: "research", instruction: subject, count, brandId: brandId || null });
      library.setJobs([job, ...library.jobs]);
      onResearch(job.researchId!);
    } catch (e) {
      setError(problemOf(e));
      setSending(false);
    }
  };

  return (
    <div className="mt-7 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <form
        className="panel p-5 sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (subject.trim() && !sending) void begin();
        }}
      >
        <label htmlFor="research-subject" className="block text-[15px] font-semibold text-ink">
          What are your videos about?
        </label>
        <input id="research-subject" value={subject} maxLength={RESEARCH_LIMITS.subject} onChange={(e) => setSubject(e.target.value)} placeholder="Film analysis essays" className="field mt-2" />
        {status?.webVideos?.configured === false ? (
          <NeedsGemini />
        ) : (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
              <label className="flex items-center gap-2 text-[14px] text-graphite">
                At most
                <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="h-9 rounded-[8px] bg-sheet px-2.5 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-field)]">
                  {Array.from({ length: RESEARCH_LIMITS.graphics }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? "1 graphic" : `${n} graphics`}
                    </option>
                  ))}
                </select>
              </label>
              <BrandLook value={brandId} onChange={setBrandId} />
            </div>
            {error && (
              <p role="alert" className="mt-3 text-[14px] text-alert">
                {error}
              </p>
            )}
            <p className="mt-4 text-[13px] text-graphite">{researched(count)} It can take an hour or more, and you can leave this page meanwhile.</p>
            <div className="mt-4 flex justify-end">
              <button type="submit" className="btn btn-primary" disabled={!subject.trim() || sending}>
                {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Search className="size-4" aria-hidden />}
                Research it
              </button>
            </div>
          </>
        )}
      </form>
      {earlier.length > 0 && (
        <section aria-labelledby="earlier-research">
          <h2 id="earlier-research" className="type-section">
            Subjects you researched
          </h2>
          <ul className="mt-3 divide-y divide-rule">
            {earlier.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => onResearch(r.id)} className="flex w-full items-center gap-3 rounded-[8px] px-2 py-3 text-left hover:bg-hover">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-medium text-ink">{r.subject}</span>
                    <span className="block text-[13px] text-graphite">{saidOf(r)}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-graphite" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
