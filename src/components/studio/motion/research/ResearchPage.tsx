"use client";

/**
 * Researching a subject for motion graphics (#530): name it, see which channels
 * and videos were chosen and why, and keep or discard each graphic made from
 * what they do.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Loader2, Trash2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { nothingMade, unfinished, type ResearchView } from "@/lib/video/motion/research-types";
import { addressOf } from "@/lib/video/motion/youtube-address";
import { StudioApiError } from "@/lib/video/studio/api";
import { Modal, ModalFooter } from "../../library/Modal";
import { SectionPage } from "../../StudioNav";
import { useStudioApi } from "../../workspace";
import { JobList } from "../JobList";
import { researched } from "../learn/sent";
import { problemOf, useMotionRequests, type MotionLibraryState, type OnLearn } from "../useMotion";
import { ResearchPicks } from "./ResearchPicks";
import { SubjectForm } from "./SubjectForm";

interface Props {
  /** The research, or `new` to begin one. */
  id: string;
  library: MotionLibraryState;
  onLibrary: () => void;
  onResearch: (id: string, replace?: boolean) => void;
  onLearn: OnLearn;
  onOpen: (graphicId: string) => void;
}

export function ResearchPage(props: Props) {
  if (props.id !== "new") return <Researched {...props} />;
  return (
    <SectionPage>
      <Back onClick={props.onLibrary}>Creative Library</Back>
      <h1 className="type-title mt-3">Research a subject</h1>
      <p className="mt-2 max-w-[70ch] text-[15px] text-graphite">CreatorBrio finds successful channels on your subject, sees which motion graphics their videos use, and makes original ones for you that work the same way.</p>
      <SubjectForm library={props.library} onResearch={props.onResearch} />
    </SectionPage>
  );
}

function Researched({ id, library, onResearch, onLearn, onOpen }: Props) {
  const api = useStudioApi();
  const { toast } = useApp();
  const { again, ask, cancel, dismiss } = useMotionRequests(library);
  const [research, setResearch] = useState<ResearchView | null>(null);
  const [error, setError] = useState<{ missing: boolean; message: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [forgetError, setForgetError] = useState<string | null>(null);

  const jobs = library.jobs.filter((j) => j.researchId === id);
  const stamp = jobs.map((j) => `${j.status}${j.stage}${j.progress?.of}${j.progress?.done}`).join();
  // Answers can arrive out of order; only the newest question's is shown.
  const asked = useRef(0);
  const reload = useCallback((): Promise<void> => {
    const turn = ++asked.current;
    return api.research(id).then(
      (r) => {
        if (turn !== asked.current) return;
        setResearch(r);
        setError(null);
      },
      (e) => {
        if (turn === asked.current) setError({ missing: e instanceof StudioApiError && e.status === 404, message: problemOf(e) });
      }
    );
  }, [api, id]);
  useEffect(() => {
    void reload();
  }, [reload, stamp]);
  // Reading again after a decision keeps an answer from before it from being shown.
  const decided = (now: ResearchView) => {
    setResearch(now);
    void reload();
  };

  if (!research) {
    return (
      <SectionPage>
        <Back onClick={() => onResearch("new")}>Research a subject</Back>
        {error ? (
          <div role="alert" className="panel mt-6 flex flex-wrap items-center gap-3 px-5 py-4 text-[15px] text-ink">
            <span className="min-w-0 flex-1">{error.missing ? "This research is not kept any more." : error.message}</span>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => (error.missing ? onResearch("new", true) : void reload())}>
              {error.missing ? "Research a subject" : "Try again"}
            </button>
          </div>
        ) : (
          <p role="status" className="mt-6 flex items-center gap-2 text-[14px] text-graphite">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Opening the research…
          </p>
        )}
      </SectionPage>
    );
  }

  const { videos, picks } = research;
  const running = jobs.some((j) => j.status === "running");
  const failed = jobs.some((j) => j.status === "failed");
  const stopped = !running && !failed && unfinished(research);
  // How it ended, for a person who was not here when it did.
  const closing = !running && !failed && !stopped ? (jobs.find((j) => j.status === "done")?.note ?? nothingMade(research)) : null;
  const goOn = async () => {
    setSending(true);
    setProblem(null);
    try {
      await ask({ kind: "research", instruction: research.subject, researchId: id, resume: true });
    } catch (e) {
      setProblem(problemOf(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <SectionPage>
      <Back onClick={() => onResearch("new")}>Research a subject</Back>
      <div className="mt-3 flex items-start gap-4">
        <h1 className="type-title min-w-0 flex-1 break-words">{research.subject}</h1>
        <button type="button" className="btn btn-ghost btn-icon" aria-label="Forget this research" onClick={() => setForgetting(true)}>
          <Trash2 className="size-[18px]" aria-hidden />
        </button>
      </div>

      <div className="mt-5 space-y-2">
        <JobList jobs={jobs.filter((j) => j.status === "running" || j.status === "failed")} onCancel={cancel} onDismiss={dismiss} onAgain={again} goingOn={researched(research.count)} />
        {stopped && (
          <div className="flex flex-wrap items-center gap-3 rounded-[12px] bg-early-bg px-4 py-3 text-[14px] text-ink">
            <span className="min-w-0 flex-1 basis-[240px]">This stopped before it was done. What is done already is not done again. {researched(research.count)}</span>
            <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void goOn()}>
              Go on
            </button>
            {problem && (
              <p role="alert" className="basis-full text-alert">
                {problem}
              </p>
            )}
          </div>
        )}
        {closing && (
          <p role="status" className="max-w-[80ch] text-[14px] text-graphite">
            {closing}
          </p>
        )}
      </div>

      {picks && picks.length > 0 && !library.graphics && library.error && (
        <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 rounded-[12px] bg-alert-bg px-4 py-3 text-[14px] text-ink">
          <span className="min-w-0 flex-1">{library.error}</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => void library.reload()}>
            Try again
          </button>
        </div>
      )}
      {picks && picks.length > 0 && <ResearchPicks research={research} library={library} running={running} onDecided={decided} onLearn={onLearn} onOpen={onOpen} />}

      {videos && videos.length > 0 && (
        <section aria-labelledby="videos-found" className="mt-10">
          <h2 id="videos-found" className="type-section">
            Where it looked
          </h2>
          <ul className="mt-3 divide-y divide-rule">
            {videos.map((v) => (
              <li key={v.videoId} className="py-4">
                <p className="text-[15px] font-semibold break-words text-ink">
                  <a href={addressOf(v.videoId)} target="_blank" rel="noopener noreferrer" className="hover:underline hover:underline-offset-4">
                    {v.title}
                  </a>
                </p>
                <p className="mt-0.5 text-[13px] text-graphite">
                  {v.channel}
                  {v.seen !== null && ` · ${v.seen === 0 ? "no graphics worth learning from" : v.seen === 1 ? "one graphic seen" : `${v.seen} graphics seen`}`}
                </p>
                <p className="mt-1.5 max-w-[80ch] text-[14px] text-graphite">{[v.channelWhy, v.why].filter(Boolean).join(" ")}</p>
                {v.problem && <p className="mt-1.5 max-w-[80ch] text-[14px] text-alert">{v.problem}</p>}
                {(!v.problem || v.again) && (
                  <button type="button" className="btn btn-ghost btn-sm mt-1.5 -ml-3" onClick={() => onLearn(v.referenceId)}>
                    Study more of it
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {forgetting && (
        <Modal title="Forget this research?" description="The list of videos and choices is removed. The graphics made from it stay in your library." onClose={() => setForgetting(false)} width={480}>
          <ModalFooter error={forgetError} onCancel={() => setForgetting(false)}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                void api.forgetResearch(id).then(
                  () => {
                    toast("The research was forgotten.");
                    onResearch("new", true);
                  },
                  (e) => setForgetError(problemOf(e))
                )
              }
            >
              Forget it
            </button>
          </ModalFooter>
        </Modal>
      )}
    </SectionPage>
  );
}

function Back({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" className="btn btn-ghost btn-sm -ml-3" onClick={onClick}>
      <ArrowLeft className="size-4" aria-hidden />
      {children}
    </button>
  );
}
