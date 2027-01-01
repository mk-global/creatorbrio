"use client";

/**
 * Claude beside the editor (#622): the same conversation the video was made
 * in. What the person looks at goes along with what they write, and is shown,
 * so they see what "this" will be taken to mean. In a video made by hand,
 * the first message asks Claude to help with it.
 */
import { useEffect, useMemo, useRef } from "react";
import { Pause, Play, X } from "lucide-react";

import { directedControl, directedLine, HELP_SUGGESTIONS, unanswered } from "@/lib/video/studio/director";
import { frameTime, sceneAt, sceneRanges } from "@/lib/video/studio/story";
import { useWorkspace } from "../workspace";
import { Allowances } from "./Allowances";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import type { Directed } from "./useDirected";

const CHIP = "inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-foreground";

export function DirectedPanel({ directed, words, onWordsUsed }: { directed: Directed; words: string | null; onWordsUsed: () => void }) {
  const { state, playhead, playheadState, selectedClipId, select } = useWorkspace();
  const production = state.view.production;
  const { read, problem, sending, say, work } = directed;
  const view = read.status === "ready" ? read.view : null;
  const foot = useRef<HTMLDivElement>(null);
  const ranges = useMemo(() => sceneRanges(production), [production]);
  const here = production.storyboard?.scenes.find((s) => s.id === sceneAt(ranges, playheadState.frame));
  const last = view?.messages.at(-1)?.id;
  useEffect(() => {
    foot.current?.scrollIntoView({ block: "end" });
  }, [last, view?.working]);

  if (read.status === "loading") return <p className="px-4 py-3 text-xs text-muted-foreground">Reading the conversation…</p>;
  if (read.status === "error") return <p role="alert" className="px-4 py-3 text-[13px] text-destructive">{read.message}</p>;
  const control = view && directedControl(view);
  // What it finished with is the last thing it said; why it stands still is not.
  const line = view && !view.working && (view.held || !view.finished || unanswered(view)) ? directedLine(view) : null;
  const send = async (text: string) => {
    const sent = await say(text, { frame: playhead.getSnapshot().frame, ...(selectedClipId ? { clipId: selectedClipId } : {}), ...(words ? { words } : {}) });
    if (sent) onWordsUsed();
    return sent;
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {view ? (
          <Conversation view={view} />
        ) : (
          <div className="text-[13px]">
            <p className="font-semibold">Ask Claude for anything in this video</p>
            <p className="mt-1 text-muted-foreground">Say it as you would to an editor: find footage, write, narrate, cut, title, or look at what you made. What you placed yourself is left alone unless you say otherwise, and every change is one step to undo.</p>
          </div>
        )}
        {line && <p role="status" className="mt-4 rounded-md bg-muted px-3 py-2 text-[13px]">{line}</p>}
        {view?.held?.code === "allowance" ? (
          <Allowances view={view} disabled={sending} onContinue={work} />
        ) : view && (
          <details className="mt-4 text-[13px]">
            <summary className="cursor-pointer text-xs text-muted-foreground">What Claude may use</summary>
            <Allowances view={view} disabled={sending} onContinue={work} />
          </details>
        )}
        <div ref={foot} />
      </div>
      <div className="shrink-0 border-t border-border px-3 py-2.5">
        {control && (
          <div className="mb-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>{control === "stop" ? "Claude is working. You can edit and write meanwhile." : "Claude has paused."}</span>
            {!(view?.held?.code === "allowance") && (
              <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void work({ action: control })}>
                {control === "stop" ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                {control === "stop" ? "Stop" : "Continue"}
              </button>
            )}
          </div>
        )}
        <Composer
          placeholder={view ? "Write to Claude…" : "Ask Claude…"}
          disabled={sending}
          problem={problem}
          suggestions={view ? undefined : HELP_SUGGESTIONS}
          onSend={send}
          goesAlong={
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5" aria-label="What goes along with your message">
              <span className={CHIP}>
                <span className="tabular-nums">{frameTime(playheadState.frame, production.format.fps)}</span>
                {here && <span className="truncate">{here.title}</span>}
              </span>
              {selectedClipId && (
                <span className={CHIP}>
                  Selected clip
                  <button type="button" aria-label="Leave out the selected clip" onClick={() => select(null)}>
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </span>
              )}
              {words && (
                <span className={CHIP}>
                  <span className="truncate">“{words}”</span>
                  <button type="button" aria-label="Leave out the highlighted words" onClick={onWordsUsed}>
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </span>
              )}
            </div>
          }
        />
        <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">Your words, this video and what it is made from, its transcripts and still pictures included, go to Claude on your plan. No sound does.</p>
      </div>
    </div>
  );
}
