"use client";

/**
 * One animation of a studied video (#529): the original beside the graphic
 * made from it, how it works in words that can be corrected, and what to ask
 * next. Only the open one plays: each video holds a connection to the server.
 */
import { useEffect, useId, useState } from "react";
import { ChevronDown, Loader2, Sparkles } from "lucide-react";

import type { GraphicSummary, LibraryTechnique, MotionPreviewView } from "@/lib/video/motion/library-types";
import type { ReferenceAnimation, ReferenceView } from "@/lib/video/motion/reference-types";
import type { MotionAsk } from "@/lib/video/studio/api";
import { AREA_LABELS, clock } from "@/lib/video/studio/motion-library";
import { cn } from "@/lib/utils";
import { useStudioApi } from "../../workspace";
import { AskBox } from "../AskBox";
import { GraphicPlayer } from "../GraphicPlayer";
import { Settings } from "../TechniqueCard";
import { problemOf, storedPreview } from "../useMotion";
import { BrandLook } from "./BrandLook";
import { ReferencePlayer } from "./ReferencePlayer";
import { TechniqueForm, type TechniqueWords } from "./TechniqueForm";
import { COMPARED, learnSends, STUDIED, WATCHED } from "./sent";

interface Props {
  reference: ReferenceView;
  animation: ReferenceAnimation;
  /** The graphic made from it, when it is still in the library. */
  graphic: GraphicSummary | null;
  /** The graphic that already moves this way, when it is still in the library. */
  coveredBy: GraphicSummary | LibraryTechnique | null;
  /** The technique the library keeps it as, when it is no template. */
  described: LibraryTechnique | null;
  /** Something about this animation is being worked on. */
  working: boolean;
  /** A search will come to it by itself. */
  waiting: boolean;
  open: boolean;
  onToggle: () => void;
  onAsk: (request: MotionAsk) => Promise<void>;
  onCorrected: (reference: ReferenceView) => void;
  onReload: () => Promise<void>;
  onOpenGraphic: (id: string) => void;
}

/** Enter in a sentence is a space: a line of the description is one line. */
const inOneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const same = (a: TechniqueWords, b: TechniqueWords) => a.summary === b.summary && a.steps.join("\n") === b.steps.join("\n");

export function AnimationCard({ reference, animation, graphic, coveredBy, described, working, waiting, open, onToggle, onAsk, onCorrected, onReload, onOpenGraphic }: Props) {
  const api = useStudioApi();
  const id = useId();
  const { technique, problem, covered, found, use, alsoUs = [] } = animation;
  const area = found?.area ?? "graphic";
  // What is typed belongs to the reading it was typed over: a new study shows its own words.
  const [typed, setTyped] = useState<{ over: number; words: TechniqueWords } | null>(null);
  const words = typed?.over === animation.revision ? typed.words : null;
  const [saying, setSaying] = useState("");
  const [closer, setCloser] = useState("");
  const [brandId, setBrandId] = useState("");
  // Once there is a graphic, the two pictures say more than the words it was made from.
  const [explained, setExplained] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Keeps the corrections; what is made is made from them. */
  const save = async () => {
    if (!words) return;
    onCorrected(await api.correctAnimation(reference.id, { animationId: animation.id, revision: animation.revision, summary: inOneLine(words.summary), steps: words.steps.map(inOneLine).filter(Boolean) }));
    setTyped(null);
  };
  const doing = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(problemOf(e));
      void onReload();
    } finally {
      setBusy(false);
    }
  };
  const make = () =>
    doing(async () => {
      await save();
      await onAsk({ kind: "create", instruction: saying.trim() || "Make a reusable graphic with this technique.", brandId: brandId || null, referenceId: reference.id, animationId: animation.id });
      setSaying("");
    });

  const name = technique?.name ?? found?.name ?? (problem ? (problem.code === "no_graphic" ? "Nothing to learn from here" : "Could not be studied") : working ? "Being studied" : waiting ? "Next to be studied" : "Not studied");
  const state = graphic
    ? `Ready: ${graphic.name}`
    : animation.techniqueId
      ? described ? "Described in your library" : "Described"
      : covered
        ? `You have it: ${coveredBy?.name ?? covered.name}`
        : problem
          ? problem.code === "no_graphic" ? "Not there on a closer look" : "Could not be made"
          : waiting || working
            ? "Being worked on"
            : technique ? "No graphic made yet" : found ? "Not made" : "";
  return (
    <li className="panel scroll-mt-4" data-animation={animation.id}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle} className="flex w-full items-center gap-3 px-5 py-4 text-left">
          {working && <Loader2 className="size-4 shrink-0 animate-spin text-create" aria-hidden />}
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold break-words text-ink">{name}</span>
            <span className="mt-0.5 block text-[13px] text-graphite">
              {[...(found ? [AREA_LABELS[area]] : []), `${clock(animation.startUs)} to ${clock(animation.endUs)}`, ...(alsoUs.length > 0 ? [`Used ${alsoUs.length + 1} times`] : []), ...(state ? [state] : [])].join(" · ")}
            </span>
          </span>
          <ChevronDown className={cn("size-5 shrink-0 text-graphite transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </h3>
      {open && (
        <div id={id} className="border-t border-rule p-5">
          {animation.why && <p className="mb-4 max-w-[80ch] text-[14px] text-graphite">{animation.why}</p>}
          {found?.purpose && <p className="mb-4 max-w-[80ch] text-[14px] text-ink">{found.purpose}</p>}
          {alsoUs.length > 0 && <p className="mb-4 max-w-[80ch] text-[14px] text-graphite">Also at {alsoUs.map(clock).join(", ")}.</p>}
          {found && found.same.length > 0 && (
            <details className="mb-4 max-w-[80ch] text-[14px] text-graphite">
              <summary className="cursor-pointer font-medium text-ink">Taken for the same technique: {found.same.length} more</summary>
              <ul className="mt-2 space-y-1.5">
                {found.same.map((s, i) => (
                  <li key={i}>
                    {clock(s.atUs)}: {s.what}
                  </li>
                ))}
              </ul>
              <p className="mt-2">One of them that is different after all can be studied by itself: go to its moment below.</p>
            </details>
          )}
          {animation.techniqueId && !graphic && area !== "graphic" && <p className="mb-4 rounded-[10px] bg-early-bg px-4 py-3 text-[14px] text-ink">Kept in your library as a technique, where it says what the editor can do with it.</p>}
          {covered && !graphic && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-[10px] bg-ground px-4 py-3 text-[14px] text-ink">
              <span className="min-w-0 flex-1 basis-[240px]">
                {coveredBy ? `\u201c${coveredBy.name}\u201d in your library already works this way, so no second one was made.` : `\u201c${covered.name}\u201d worked this way when this was looked at. It is not in your library any more.`} To have one of its own, {found ? "make it anyway" : "study it"}.
              </span>
              {coveredBy && covered.graphicId && (
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => onOpenGraphic(coveredBy.id)}>
                  Open it
                </button>
              )}
            </div>
          )}
          <div className={cn("grid items-start gap-5", graphic && "lg:grid-cols-2")}>
            <figure className={cn(!graphic && "max-w-[640px]")}>
              <figcaption className="mb-2 text-[13px] font-medium text-graphite">The original</figcaption>
              <ReferencePlayer reference={reference} stretch={animation} loop label={`The original, ${clock(animation.startUs)} to ${clock(animation.endUs)}`} />
            </figure>
            {graphic && <Made graphic={graphic} tall={reference.height > reference.width} onOpen={() => onOpenGraphic(graphic.id)} />}
          </div>

          {(problem || (!technique && !working && !waiting)) && (
            <div role={problem ? "alert" : undefined} className="mt-5 flex flex-wrap items-center gap-3 rounded-[10px] bg-early-bg px-4 py-3 text-[14px] text-ink">
              <span className="min-w-0 flex-1 basis-[240px]">
                {problem?.message ?? (found ? "This was found and not made." : "This was not studied to the end.")}
                {!technique && <span className="mt-0.5 block text-[13px] text-graphite">{found ? learnSends(reference.web !== null, null, 1) : reference.web ? WATCHED : STUDIED}</span>}
              </span>
              {!technique && found && (
                <button type="button" className="btn btn-primary btn-sm" disabled={busy || working} onClick={() => void doing(() => onAsk({ kind: "search", instruction: "", referenceId: reference.id, animationIds: [animation.id], brandId: reference.search?.brandId ?? null }))}>
                  {problem ? "Try again" : covered ? "Make it anyway" : "Make it"}
                </button>
              )}
              {!technique && !found && (
                <button type="button" className="btn btn-quiet btn-sm" disabled={busy || working} onClick={() => void doing(() => onAsk({ kind: "study", instruction: "", referenceId: reference.id, animationId: animation.id }))}>
                  {problem ? "Study it again" : "Study it"}
                </button>
              )}
            </div>
          )}

          {graphic && (
            <div className="mt-6 border-t border-rule pt-5">
              <AskBox
                label="What should be closer?"
                placeholder="The panel should open faster and settle more softly, as in the original."
                value={closer}
                onChange={setCloser}
                onSend={() =>
                  void doing(async () => {
                    await onAsk({ kind: "change", instruction: closer, graphicId: graphic.id, brandId: graphic.brandId });
                    setCloser("");
                  })
                }
                sending={busy}
                error={null}
                action="Change it"
                rows={2}
              >
                {!reference.web && <span className="text-[13px] text-graphite">{COMPARED}</span>}
              </AskBox>
            </div>
          )}

          {technique && graphic && (
            <button type="button" className="btn btn-ghost btn-sm mt-4 -ml-3" aria-expanded={explained} onClick={() => setExplained(!explained)}>
              <ChevronDown className={cn("size-4 transition-transform", explained && "rotate-180")} aria-hidden />
              How it was understood
            </button>
          )}
          {use && (explained || !graphic) && use.settings.length > 0 && (
            <div className="mt-6 max-w-[640px]">
              <Settings settings={use.settings} />
            </div>
          )}
          {technique && (explained || !graphic) && (
            <div className="mt-4 grid gap-x-10 gap-y-6 border-t border-rule pt-5 lg:grid-cols-[minmax(0,1fr)_320px]">
              <TechniqueForm
                technique={technique}
                words={words ?? technique}
                onChange={(next) => {
                  setError(null);
                  setTyped(same(next, technique) ? null : { over: animation.revision, words: next });
                }}
              />
              <div className="self-start rounded-[12px] bg-ground p-4 lg:sticky lg:top-4">
                <label htmlFor={`${id}-saying`} className="block text-[14px] font-semibold text-ink">
                  {graphic ? "Make another from it" : "Make a graphic from it"}
                </label>
                <textarea id={`${id}-saying`} rows={3} value={saying} maxLength={1_000} onChange={(e) => setSaying(e.target.value)} placeholder="Optional: what it is for, or what should be different" className="field mt-2 !min-h-[76px] !text-[14px]" />
                <div className="mt-3">
                  <BrandLook value={brandId} onChange={setBrandId} />
                </div>
                <p className="mt-3 text-[13px] text-graphite">Your own graphic, with its own words, type and colours to set. Nothing written or shown in the video is copied. {!reference.web && COMPARED}</p>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  {words && (
                    <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void doing(save)}>
                      Save corrections
                    </button>
                  )}
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy || working} onClick={() => void make()}>
                    {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
                    Create it
                  </button>
                </div>
              </div>
            </div>
          )}
          {error && (
            <p role="alert" className="mt-4 text-[14px] text-alert">
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function Made({ graphic, tall, onOpen }: { graphic: GraphicSummary; tall: boolean; onOpen: () => void }) {
  const api = useStudioApi();
  const layout = tall ? "tall" : "wide";
  const [preview, setPreview] = useState<MotionPreviewView | null>(null);
  const state = `${graphic.revision}.${graphic.updatedAt}`;
  useEffect(() => {
    let current = true;
    // What was shown stays when the new state cannot be read; its own page says why.
    storedPreview(api, graphic.id, state, layout).then((p) => current && setPreview(p), () => undefined);
    return () => {
      current = false;
    };
  }, [api, graphic.id, state, layout]);
  return (
    <figure>
      <figcaption className="mb-2 flex items-center gap-3 text-[13px] font-medium text-graphite">
        <span className="min-w-0 flex-1 truncate">Yours: {graphic.name}</span>
        <button type="button" className="font-medium text-ink underline underline-offset-4" onClick={onOpen}>
          Open it
        </button>
      </figcaption>
      <GraphicPlayer preview={preview} layout={layout} />
    </figure>
  );
}
