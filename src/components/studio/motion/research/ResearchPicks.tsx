"use client";

/** The graphics a research made (#530), each with where its technique was seen, to keep or discard. */
import { useEffect, useState } from "react";
import { Check, Loader2, Trash2 } from "lucide-react";

import type { ResearchPick, ResearchView } from "@/lib/video/motion/research-types";
import { addressOf } from "@/lib/video/motion/youtube-address";
import { clock } from "@/lib/video/studio/motion-library";
import { useStudioApi } from "../../workspace";
import { GraphicCard } from "../GraphicCard";
import { Modal, ModalFooter } from "../../library/Modal";
import { problemOf, type MotionLibraryState, type OnLearn } from "../useMotion";

interface Props {
  research: ResearchView;
  library: MotionLibraryState;
  running: boolean;
  onDecided: (research: ResearchView) => void;
  onLearn: OnLearn;
  onOpen: (graphicId: string) => void;
}

export function ResearchPicks({ research, library, running, onDecided, onLearn, onOpen }: Props) {
  const api = useStudioApi();
  const [deciding, setDeciding] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  // One that was changed since it was made is asked about before it goes.
  const [asking, setAsking] = useState<{ pick: ResearchPick; name: string } | null>(null);
  const picks = research.picks!;
  // A graphic the library as it was last read does not hold may be newer than that reading, so it is gone only when a reading after it was named lacks it too.
  const missing = library.graphics ? picks.flatMap((p) => (p.graphicId && p.verdict !== "discarded" && !library.graphics!.some((g) => g.id === p.graphicId) ? [p.graphicId] : [])).join() : "";
  const [lookedFor, setLookedFor] = useState("");
  const { reload } = library;
  useEffect(() => {
    if (!missing) return;
    let current = true;
    void reload().then(() => current && setLookedFor(missing));
    return () => {
      current = false;
    };
  }, [missing, reload]);
  const next = running ? picks.find((p) => !p.graphicId && !p.problem) : undefined;

  const decide = async (pick: ResearchPick, verdict: "kept" | "discarded") => {
    setDeciding(pick.animationId);
    setError(null);
    try {
      onDecided(await api.decideResearch(research.id, pick.animationId, verdict));
      if (verdict === "discarded") await library.reload();
    } catch (e) {
      setError({ id: pick.animationId, message: problemOf(e) });
    } finally {
      setDeciding(null);
    }
  };
  const place = (referenceId: string, atUs: number) => {
    const video = research.videos?.find((v) => v.referenceId === referenceId);
    if (!video) return null;
    return (
      <a href={addressOf(video.videoId, atUs)} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline underline-offset-4">
        {video.channel || video.title} at {clock(atUs)}
      </a>
    );
  };

  return (
    <section aria-labelledby="picks" className="mt-8">
      <h2 id="picks" className="type-section">
        What was worth having
      </h2>
      <ul className="mt-5 grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
        {picks.map((pick) => {
          const graphic = library.graphics?.find((g) => g.id === pick.graphicId) ?? null;
          const gone = pick.verdict === "discarded" || (pick.graphicId !== null && !graphic && !library.error && lookedFor.split(",").includes(pick.graphicId));
          return (
            <li key={pick.animationId} className="flex min-w-0 flex-col">
              {graphic && !gone ? (
                <GraphicCard graphic={graphic} action="Open" onOpen={() => onOpen(graphic.id)} />
              ) : (
                <div className="grid aspect-video w-full place-items-center rounded-[12px] bg-hover px-5 text-center text-[14px] text-graphite">
                  {gone ? (
                    "Discarded"
                  ) : pick.problem ? (
                    pick.problem
                  ) : pick.graphicId ? (
                    library.error ? "Your library could not be read" : "Opening it…"
                  ) : pick === next ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                      Being made
                    </span>
                  ) : running ? (
                    "Next"
                  ) : (
                    "Not made yet"
                  )}
                </div>
              )}
              {(!graphic || gone) && <p className="mt-3 text-[15px] leading-snug font-semibold break-words text-ink first-letter:uppercase">{pick.kind}</p>}
              <p className="mt-2 text-[14px] text-graphite">{pick.why}</p>
              <p className="mt-1.5 text-[13px] text-graphite">
                Seen in {place(pick.referenceId, pick.startUs)}
                {pick.alsoIn.map((also, i) => (
                  <span key={i}>
                    {i === pick.alsoIn.length - 1 ? " and " : ", "}
                    {place(also.referenceId, also.atUs)}
                  </span>
                ))}
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                {graphic && !gone && (
                  <>
                    {pick.verdict === "kept" ? (
                      <span className="tag tag-ok">Kept</span>
                    ) : (
                      <>
                        <button type="button" className="btn btn-quiet btn-sm" disabled={deciding !== null} aria-label={`Keep ${graphic.name}`} onClick={() => void decide(pick, "kept")}>
                          <Check className="size-3.5" aria-hidden />
                          Keep
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={deciding !== null} aria-label={`Discard ${graphic.name}`} onClick={() => (graphic.revision > 1 ? setAsking({ pick, name: graphic.name }) : void decide(pick, "discarded"))}>
                          <Trash2 className="size-3.5" aria-hidden />
                          Discard
                        </button>
                      </>
                    )}
                  </>
                )}
                {(pick.graphicId || pick.problem) && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onLearn(pick.referenceId, { animationId: pick.animationId })}>
                    Show the original
                  </button>
                )}
              </div>
              {error?.id === pick.animationId && (
                <p role="alert" className="mt-2 text-[14px] text-alert">
                  {error.message}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {asking && (
        <Modal title={`Discard ${asking.name}?`} description="You changed it since it was made. It leaves the library with all its versions, and cannot be brought back. Videos that use it keep their own copy and do not change." onClose={() => setAsking(null)} width={480}>
          <ModalFooter error={null} cancelLabel="Keep it for now" onCancel={() => setAsking(null)}>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setAsking(null);
                void decide(asking.pick, "discarded");
              }}
            >
              Discard
            </button>
          </ModalFooter>
        </Modal>
      )}
    </section>
  );
}
