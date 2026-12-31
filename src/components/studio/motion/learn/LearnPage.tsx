"use client";

/**
 * Learn from a video (#529), on this computer or public on YouTube (#530): choose it, say what to learn from it (#608) or point
 * at a moment, then compare each technique with what was made of it, correct and refine.
 */
import { useEffect, useState } from "react";
import { ArrowLeft, Loader2, Trash2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import type { MotionAsk } from "@/lib/video/studio/api";
import { AREA_LABELS, clock } from "@/lib/video/studio/motion-library";
import { cn } from "@/lib/utils";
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
import { learnSends } from "./sent";
import { WebStretchPicker } from "./WebStretchPicker";
import { AREAS, foundReport, isLeft, type Area } from "@/lib/video/motion/reference-types";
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
      <Back onClick={onLibrary}>Creative Library</Back>
      <h1 className="type-title mt-3">Learn from a video</h1>
      <p className="mt-2 max-w-[70ch] text-[15px] text-graphite">CreatorBrio studies its motion graphics, transitions, effects and editing, and turns them into original templates and techniques you can use again.</p>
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
  const [picked, setPicked] = useState<Area | "asked" | null>(null);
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
        <Back onClick={onLibrary}>Creative Library</Back>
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
  // What was asked for comes in its own order, the best first, then what the person pointed at, the newest first, then what else the video holds.
  const all = [...found.flatMap((a) => reference.animations.find((x) => x.id === a) ?? []), ...reference.animations.filter((a) => !found.includes(a.id) && !a.found).reverse(), ...reference.animations.filter((a) => !found.includes(a.id) && a.found).sort((a, b) => b.found!.worth - a.found!.worth)];
  const kindOf = (a: (typeof all)[number]): Area => a.found?.area ?? "graphic";
  // What was asked for has a view of its own when the video holds more.
  const partly = found.length > 0 && found.length < all.length;
  const kind = picked === "asked" && !partly ? null : picked;
  const inKind = (a: (typeof all)[number], k: typeof picked) => k === null || (k === "asked" ? found.includes(a.id) : kindOf(a) === k);
  const kinds = [...(partly ? (["asked"] as const) : []), ...AREAS.filter((k) => all.some((a) => kindOf(a) === k))];
  const animations = all.filter((a) => inKind(a, kind) || a.id === animationId);
  // What the button beside the kinds makes, those of a search that failed among them: all that is left of the kind shown.
  const rest = all.filter((a) => a.found && isLeft(a) && (kind === "asked" || inKind(a, kind)));
  const graphicOf = (graphicId: string | null) => library.graphics?.find((g) => g.id === graphicId) ?? null;
  const techniqueOf = (techniqueId?: string) => library.techniques.find((t) => t.id === techniqueId) ?? null;
  const left = all.filter((a) => found.includes(a.id) && isLeft(a));
  const stopped = search !== null && !searching && (!search.looked || left.length > 0) && !jobs.some((j) => j.kind === "search" && j.status === "failed");
  // How long the video is while nobody looked through it: that is done once.
  const unseen = reference.film ? null : (reference.durationUs ?? 0) / 1e6;
  const goingOn = !search ? undefined : search.looked && reference.film && left.length === 0 ? "Nothing of it is left to make." : learnSends(reference.web !== null, unseen, search.looked && reference.film ? left.length : search.count);
  const rhythm = reference.film?.rhythm;
  const closing = !searching && found.length > 0 ? foundReport(search!, reference.animations) : null;
  const nothing = search?.looked === true && found.length === 0 && !searching;
  const changing = library.jobs.filter((j) => j.kind === "change" && j.status !== "done" && j.status !== "cancelled" && all.some((a) => a.graphicId === j.graphicId));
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
            <span className="min-w-0 flex-1 basis-[240px]">{search.looked ? `${left.length === 1 ? "One technique that was found is" : `${left.length} techniques that were found are`} not made yet.` : "Looking through this video stopped before it was done."} What is done already is not done again. {goingOn}</span>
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
            {foundReport(search, [])}
          </p>
        )}
      </div>

      {all.length > 0 && (
        <section aria-labelledby="learned" className="mt-7">
          <h2 id="learned" className="type-section">
            What was found
          </h2>
          {closing && <p className="mt-1.5 max-w-[80ch] text-[14px] text-graphite">{closing}</p>}
          {rhythm && rhythm.longShot > rhythm.shortShot && (
            <p className="mt-1.5 max-w-[80ch] text-[14px] text-graphite">
              Its pace: something new fills the picture about every {rhythm.medianShot.toFixed(1)} seconds, mostly after {rhythm.shortShot.toFixed(1)} to {rhythm.longShot.toFixed(1)}.
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {kinds.length > 1 &&
              [null, ...kinds].map((k) => (
                <button key={k ?? "all"} type="button" aria-pressed={kind === k} onClick={() => setPicked(k)} className={cn("h-8 rounded-full px-3 text-[13px] font-medium", kind === k ? "bg-ink text-sheet" : "bg-sheet text-ink shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}>
                  {k === null ? "All" : k === "asked" ? "What you asked for" : AREA_LABELS[k]} {all.filter((a) => inKind(a, k)).length}
                </button>
              ))}
            {rest.length > 0 && !searching && !stopped && (
              <button type="button" className="btn btn-quiet btn-sm ml-auto" disabled={sending !== null} onClick={() => void request("resume", { kind: "search", instruction: "", count: "all", ...(kind && kind !== "asked" ? { areas: [kind] } : {}), brandId: search?.brandId ?? null })}>
                {rest.length === 1 ? "Make the one that is left" : `Make all ${rest.length} that are left`}
              </button>
            )}
          </div>
          {rest.length > 0 && !searching && !stopped && <p className="mt-2 text-right text-[13px] text-graphite">{learnSends(reference.web !== null, null, rest.length)}</p>}
          {problem?.at === "resume" && !stopped && (
            <p role="alert" className="mt-2 text-right text-[14px] text-alert">
              {problem.message}
            </p>
          )}
          <ul className="mt-4 space-y-3">
            {animations.map((a) => (
              <AnimationCard
                key={a.id}
                reference={reference}
                animation={a}
                graphic={graphicOf(a.graphicId)}
                working={running.some((j) => j.reference?.animationId === a.id) || changing.some((j) => j.graphicId === a.graphicId && j.status === "running") || false}
                waiting={searching && left.includes(a)}
                open={shown === a.id}
                onToggle={() => setChosen(shown === a.id ? null : a.id)}
                onAsk={ask}
                onCorrected={corrected}
                onReload={reload}
                onOpenGraphic={onOpen}
                coveredBy={graphicOf(a.covered?.graphicId ?? null) ?? techniqueOf(a.covered?.techniqueId)}
                described={techniqueOf(a.techniqueId)}
              />
            ))}
          </ul>
        </section>
      )}

      <section aria-label="What to learn" className="mt-8 grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="panel p-5 sm:p-6">
          <h2 className="mb-3 text-[17px] font-semibold text-ink">What do you want to learn from it?</h2>
          <SearchPanel web={reference.web !== null} seconds={unseen} busy={searching} sending={sending === "search"} error={problem?.at === "search" ? problem.message : null} onLearn={({ ask: words, ...asked }) => void request("search", { kind: "search", instruction: words, ...asked })} />
        </div>
        <div className="panel p-5 sm:p-6">
          <h2 className="mb-3 text-[17px] font-semibold text-ink">A moment you have in mind</h2>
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
