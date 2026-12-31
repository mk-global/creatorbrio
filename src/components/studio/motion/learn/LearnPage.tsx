"use client";

/**
 * Learn from a video (#529), on this computer or public on YouTube (#530): choose it, have its best graphics found or point
 * at one, then compare each with the graphic made from it, correct and refine.
 */
import { useEffect, useState } from "react";
import { ArrowLeft, Loader2, Trash2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import type { MotionAsk } from "@/lib/video/studio/api";
import { clock } from "@/lib/video/studio/motion-library";
import { Modal, ModalFooter } from "../../library/Modal";
import { SectionPage } from "../../StudioNav";
import { useStudioApi } from "../../workspace";
import { JobList } from "../JobList";
import { problemOf, useMotionRequests, type MotionLibraryState, type OnLearn } from "../useMotion";
import { AnimationCard } from "./AnimationCard";
import { ChooseVideo } from "./ChooseVideo";
import { SearchPanel } from "./SearchPanel";
import { StretchPicker } from "./StretchPicker";
import { useReference } from "./useReference";
import { allLookedThrough, lookedThrough, webLookedThrough } from "./sent";
import { WebStretchPicker } from "./WebStretchPicker";
import { callsLeft, foundReport, isLeft } from "@/lib/video/motion/reference-types";
import { addressOf } from "@/lib/video/motion/youtube-address";

interface Props {
  /** The video, or `new` to choose one. */
  id: string;
  /** The moment its address named. */
  atUs: number | null;
  /** The animation to show first. */
  animationId: string | null;
  library: MotionLibraryState;
  onLibrary: () => void;
  onLearn: OnLearn;
  onOpen: (graphicId: string) => void;
}

export function LearnPage(props: Props) {
  const { id, onLibrary, onLearn } = props;
  if (id !== "new") return <Studied {...props} />;
  return (
    <SectionPage>
      <Back onClick={onLibrary}>Motion Graphics</Back>
      <h1 className="type-title mt-3">Learn from a video</h1>
      <p className="mt-2 max-w-[70ch] text-[15px] text-graphite">CreatorBrio studies how the graphics in it are built and how they move, and makes original ones for you that work the same way.</p>
      <ChooseVideo onChosen={(chosen, moment) => onLearn(chosen, { atUs: moment })} />
    </SectionPage>
  );
}

function Studied({ id, atUs, animationId, library, onLibrary, onLearn, onOpen }: Props) {
  const api = useStudioApi();
  const { toast } = useApp();
  const { reference, corrected, error, reload, jobs } = useReference(id, library.jobs);
  const { ask, again, cancel, dismiss } = useMotionRequests(library);
  const [sending, setSending] = useState<"search" | "study" | "resume" | null>(null);
  const [problem, setProblem] = useState<{ at: "search" | "study" | "resume"; message: string } | null>(null);
  // The person's choice, or the newest there is.
  const [chosen, setChosen] = useState<string | null | undefined>(animationId ?? undefined);
  const opened = reference !== null;
  useEffect(() => {
    if (opened && animationId) document.querySelector(`[data-animation="${CSS.escape(animationId)}"]`)?.scrollIntoView({ block: "start" });
  }, [opened, animationId]);
  const [forgetting, setForgetting] = useState(false);
  const [forgetError, setForgetError] = useState<string | null>(null);

  if (!reference) {
    return (
      <SectionPage>
        <Back onClick={onLibrary}>Motion Graphics</Back>
        {error ? (
          <div role="alert" className="panel mt-6 flex flex-wrap items-center gap-3 px-5 py-4 text-[15px] text-ink">
            <span className="min-w-0 flex-1">{error.missing ? "This video is not among the ones you studied any more." : error.message}</span>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => (error.missing ? onLearn("new", { replace: true }) : void reload())}>
              {error.missing ? "Choose a video" : "Try again"}
            </button>
          </div>
        ) : (
          <p role="status" className="mt-6 flex items-center gap-2 text-[14px] text-graphite">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Opening the video…
          </p>
        )}
      </SectionPage>
    );
  }

  const { search } = reference;
  const Picker = reference.web ? WebStretchPicker : StretchPicker;
  const running = jobs.filter((j) => j.status === "running");
  const searching = running.some((j) => j.kind === "search");
  const found = search?.found ?? [];
  // What a search found comes in its own order, the best first, before what the person pointed at, the newest first.
  const animations = [...found.flatMap((a) => reference.animations.find((x) => x.id === a) ?? []), ...reference.animations.filter((a) => !found.includes(a.id)).reverse()];
  const graphicOf = (graphicId: string | null) => library.graphics?.find((g) => g.id === graphicId) ?? null;
  const left = animations.filter((a) => found.includes(a.id) && isLeft(a));
  const stopped = search !== null && !searching && (!search.looked || left.length > 0) && !jobs.some((j) => j.kind === "search" && j.status === "failed");
  const goingOn = !search ? undefined : search.looked && left.length === 0 ? "Nothing of it is left to make." : search.count === null ? allLookedThrough(reference.web !== null, search.looked ? left.length : null) : reference.web ? webLookedThrough(search.looked ? left.length : search.count, search.looked) : lookedThrough(callsLeft({ count: search.count, looked: search.looked }, left.length));
  // How the last search ended, for a person who was not here when it did.
  const ended = !searching && found.length > 0 ? (jobs.find((j) => j.kind === "search" && j.status === "done")?.note ?? null) : null;
  // A search for all of them says how far it is at any time, also when its request is no longer kept.
  const closing = search?.count === null && found.length > 0 ? foundReport(search, reference.animations) : ended;
  const nothing = search?.looked === true && found.length === 0 && !searching;
  const changing = library.jobs.filter((j) => j.kind === "change" && j.status !== "done" && j.status !== "cancelled" && animations.some((a) => a.graphicId === j.graphicId));
  const told = [...jobs, ...changing.filter((j) => !jobs.includes(j))].filter((j) => j.status === "running" || j.status === "failed");
  const shown = chosen === undefined || (chosen && !animations.some((a) => a.id === chosen)) ? (animations.find((a) => a.technique || a.graphicId)?.id ?? animations[0]?.id ?? null) : chosen;

  const request = async (at: "search" | "study" | "resume", body: Omit<MotionAsk, "referenceId">) => {
    setSending(at);
    setProblem(null);
    try {
      await ask({ ...body, referenceId: id });
      await reload();
      setChosen(undefined);
      document.querySelector("[data-learn-top]")?.scrollIntoView({ block: "start" });
    } catch (e) {
      setProblem({ at, message: problemOf(e) });
    } finally {
      setSending(null);
    }
  };

  return (
    <SectionPage>
      <div data-learn-top />
      <Back onClick={() => onLearn("new")}>Learn from a video</Back>
      <div className="mt-3 flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="type-title break-words">{reference.name}</h1>
          <p className="mt-2 text-[15px] text-graphite">
            {reference.web ? (
              <>
                <a href={addressOf(reference.web.videoId)} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline underline-offset-4">
                  {reference.web.channel || "On YouTube"}
                </a>
                {reference.durationUs !== null && `, about ${clock(reference.durationUs)} long`}. It is watched on YouTube and never downloaded, and nothing of it goes into a graphic.
              </>
            ) : (
              `${clock(reference.durationUs!)} long. It stays where it is, and nothing of it goes into a graphic.`
            )}
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-icon" aria-label="Forget this video" onClick={() => setForgetting(true)}>
          <Trash2 className="size-[18px]" aria-hidden />
        </button>
      </div>

      <div className="mt-5 space-y-2">
        <JobList jobs={told} onCancel={cancel} onDismiss={dismiss} onAgain={again} onOpen={onOpen} goingOn={goingOn} />
        {stopped && (
          <div className="flex flex-wrap items-center gap-3 rounded-[12px] bg-early-bg px-4 py-3 text-[14px] text-ink">
            <span className="min-w-0 flex-1 basis-[240px]">{search.looked ? `${left.length === 1 ? "One graphic that was found is" : `${left.length} graphics that were found are`} not made yet.` : "Looking through this video stopped before it was done."} What is done already is not done again. {goingOn}</span>
            <button type="button" className="btn btn-quiet btn-sm" disabled={sending !== null} onClick={() => void request("resume", { kind: "search", instruction: "", resume: true })}>
              Go on
            </button>
            {problem?.at === "resume" && (
              <p role="alert" className="basis-full text-alert">
                {problem.message}
              </p>
            )}
          </div>
        )}
        {nothing && (
          <p role="status" className="rounded-[12px] bg-early-bg px-4 py-3 text-[14px] text-ink">
            {search.count === null ? foundReport(search, []) : search.ask ? "What you described was not found in this video. Go to its moment below and study that." : "No motion graphic worth learning from was found in this video. If you know of one, go to its moment below."}
          </p>
        )}
      </div>

      {animations.length > 0 && (
        <section aria-labelledby="learned" className="mt-7">
          <h2 id="learned" className="type-section">
            What was found
          </h2>
          {closing && <p className="mt-1.5 max-w-[80ch] text-[14px] text-graphite">{closing}</p>}
          <ul className="mt-4 space-y-3">
            {animations.map((a) => (
              <AnimationCard
                key={a.id}
                reference={reference}
                animation={a}
                graphic={graphicOf(a.graphicId)}
                working={running.some((j) => j.reference?.animationId === a.id) || changing.some((j) => j.graphicId === a.graphicId && j.status === "running") || (searching && left[0]?.id === a.id)}
                waiting={searching && left.includes(a)}
                open={shown === a.id}
                onToggle={() => setChosen(shown === a.id ? null : a.id)}
                onAsk={ask}
                onCorrected={corrected}
                onReload={reload}
                onOpenGraphic={onOpen}
                coveredBy={graphicOf(a.covered?.graphicId ?? null)}
              />
            ))}
          </ul>
        </section>
      )}

      <section aria-label="What to learn" className="mt-8 grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="panel p-5 sm:p-6">
          <h2 className="mb-1 text-[17px] font-semibold text-ink">Its best graphics</h2>
          <SearchPanel web={reference.web !== null} busy={searching} sending={sending === "search"} error={problem?.at === "search" ? problem.message : null} onSearch={({ count, ask: words, brandId }) => void request("search", { kind: "search", instruction: words, count, brandId })} />
        </div>
        <div className="panel p-5 sm:p-6">
          <h2 className="mb-3 text-[17px] font-semibold text-ink">One you have in mind</h2>
          <Picker reference={reference} atUs={atUs} sending={sending === "study"} error={problem?.at === "study" ? problem.message : null} onStudy={(stretch, words) => void request("study", { kind: "study", instruction: words, ...stretch })} />
        </div>
      </section>

      {forgetting && (
        <Modal title="Forget this video?" description={`What was read from it is removed. The video${reference.web ? "" : " file"} stays where it is, and so do the graphics made from it.`} onClose={() => setForgetting(false)} width={480}>
          <ModalFooter error={forgetError} onCancel={() => setForgetting(false)}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                void api.forgetReference(id).then(
                  () => {
                    toast("The video was forgotten.");
                    onLearn("new", { replace: true });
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
