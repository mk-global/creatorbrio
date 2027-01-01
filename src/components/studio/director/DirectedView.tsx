"use client";

/**
 * A video Claude makes (#622): the conversation with it, what it is doing
 * now, and beside it the latest whole draft with what was measured on it,
 * Claude's own notes, what its facts rest on and what was used. The person
 * can write, stop, go on and open the editor at any time; leaving the page
 * changes nothing.
 */
import { useEffect, useRef } from "react";
import { ArrowLeft, Download, Loader2, Pause, PenLine, Play } from "lucide-react";

import { renderFileUrl } from "@/lib/video/studio/api";
import { directedControl, directedLine, directedStatus } from "@/lib/video/studio/director";
import { StatusPill } from "../create/ProductionCardView";
import { ThumbnailButton } from "../thumbnails/make/ThumbnailButton";
import { useProductionSession, useStudioApi } from "../workspace";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import { DirectedDraft } from "./DirectedDraft";
import { DirectedRecord } from "./DirectedRecord";
import { useDirected } from "./useDirected";

export function DirectedView({ productionId, onHome, onOpenEditor }: { productionId: string; onHome: () => void; onOpenEditor: () => void }) {
  const api = useStudioApi();
  const { session, state } = useProductionSession(api, productionId);
  const { read, problem, sending, say, work } = useDirected(api, session, productionId);
  const production = state.view?.production ?? null;
  const view = read.status === "ready" ? read.view : null;
  const scroll = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  // Follows what is new only while the person is at the end, so reading what was said before is never interrupted, and
  // only within the conversation: on a narrow page somebody may be watching the video below it.
  const atEnd = useRef(true);
  const newest = `${view?.messages.length}|${view?.activity.at(-1)?.at}`;
  useEffect(() => {
    if (atEnd.current) scroll.current?.scrollTo({ top: scroll.current.scrollHeight });
  }, [newest]);

  if (!production || !view) {
    const message = read.status === "error" ? read.message : state.status === "error" ? state.error?.message : null;
    return (
      <div className="m-auto flex flex-col items-center gap-3 text-center text-[15px] text-graphite">
        {message ? (
          <>
            <p>{message}</p>
            <button type="button" className="btn btn-quiet btn-sm" onClick={onHome}>
              Video Studio
            </button>
          </>
        ) : (
          <p className="flex items-center gap-2">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Opening the video…
          </p>
        )}
      </div>
    );
  }

  const control = directedControl(view);
  // Going on takes an amount first: Continue leads to where it is given, which a narrow page has further down.
  const toAllowance = () => {
    const field = page.current?.querySelector<HTMLInputElement>("[data-allowance]");
    const part = field?.closest("details");
    if (part) part.open = true;
    field?.focus();
    field?.scrollIntoView({ block: "center" });
  };
  const line = directedLine(view);
  const final = !view.working && view.whole && !view.whole.draft && view.whole.revision === view.revision ? view.whole : null;
  return (
    <div ref={page} className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-rule bg-sheet px-4 py-2 sm:px-6">
        <button type="button" onClick={onHome} className="btn btn-ghost btn-sm -ml-2 gap-1.5 text-graphite">
          <ArrowLeft className="size-4" aria-hidden />
          Video Studio
        </button>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {control && (
            <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => (view.held?.code === "allowance" ? toAllowance() : void work({ action: control }))}>
              {control === "stop" ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
              {control === "stop" ? "Stop" : "Continue"}
            </button>
          )}
          {final && (
            <>
              <ThumbnailButton productionId={productionId} />
              <a className="btn btn-quiet btn-sm" href={renderFileUrl(productionId, final.renderId, "video.mp4")} download>
                <Download className="size-4" aria-hidden />
                Download
              </a>
            </>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenEditor}>
            <PenLine className="size-4" aria-hidden />
            Open editor
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto lg:overflow-hidden">
        <div className="mx-auto grid w-full max-w-[1400px] gap-8 px-4 py-6 sm:px-8 lg:h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:grid-rows-[minmax(0,1fr)] xl:gap-12 xl:px-12">
          <section aria-label="Claude" className="flex min-h-0 min-w-0 flex-col">
            <div className="flex flex-wrap items-center gap-3">
              <StatusPill {...directedStatus({ ...view, task: view.brief.task, finished: view.finished?.revision ?? null }, view.revision)} />
              {view.working && <span className="text-[13px] text-graphite">You can leave this page; Claude keeps working while CreatorBrio runs.</span>}
            </div>
            <h1 className="type-title mt-3 break-words">{production.name}</h1>
            {line && (
              <p role="status" className="mt-2 text-[14.5px] break-words text-graphite">
                {line}
              </p>
            )}
            <div
              ref={scroll}
              onScroll={(e) => {
                const el = e.currentTarget;
                atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
              className="mt-5 min-h-40 flex-1 overflow-y-auto border-t border-rule py-5 pr-2"
            >
              {view.brief.instruction.trim() !== "" && (
                <details className="mb-5 text-[13px] text-graphite">
                  <summary className="cursor-pointer font-medium hover:text-ink">What you asked for</summary>
                  <p className="mt-2 break-words whitespace-pre-wrap">{view.brief.instruction}</p>
                </details>
              )}
              <Conversation view={view} />
            </div>
            <div className="shrink-0 border-t border-rule pt-3">
              <Composer placeholder={view.working ? "Write at any time; Claude reads it at its next step…" : "Say what you would change, or what to do next…"} disabled={sending} problem={problem} onSend={(text) => say(text)} />
            </div>
          </section>
          <div className="min-h-0 min-w-0 space-y-6 lg:overflow-y-auto lg:pb-8">
            <DirectedDraft productionId={productionId} view={view} landscape={production.format.width >= production.format.height} onOpenEditor={onOpenEditor} />
            <DirectedRecord view={view} fps={production.format.fps} disabled={sending} onContinue={work} />
          </div>
        </div>
      </div>
    </div>
  );
}
