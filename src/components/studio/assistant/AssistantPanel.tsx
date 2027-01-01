"use client";

/**
 * The editor's Assistant tab (#556): changes to the open video asked for in
 * ordinary words. What is sent along is what the person is looking at (where
 * the player is, the selected clip, words highlighted in the story) and is
 * shown over the field, so they see what "this" will be taken to mean. The
 * change is an ordinary edit: it is undone, previewed and exported like one
 * made by hand, and the timeline stays there to go on from.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, X } from "lucide-react";
import { cn } from "@/lib/utils";

import { ASSISTANT_LIMITS, type AssistantContext } from "@/lib/video/assistant/types";
import { followLabel, SUGGESTIONS, type TurnAction } from "@/lib/video/studio/assistant";
import { frameTime, sceneAt, sceneRanges } from "@/lib/video/studio/story";
import type { AutopilotRunState } from "../useAutopilotRun";
import { useWorkspace } from "../workspace";
import { Turns } from "./Turns";
import { useAssistant } from "./useAssistant";

const CHIP = "inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-foreground";

export function AssistantPanel({ run, refreshRun, words, onWordsUsed }: { run: AutopilotRunState; refreshRun: () => Promise<void>; words: string | null; onWordsUsed: () => void }) {
  const { api, session, state, playhead, playheadState, selectedClipId, select } = useWorkspace();
  const production = state.view.production;
  const { view, problem, busy, sending, ask, review, answer } = useAssistant(api, session, production.id, state.view.revision, refreshRun);
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const ranges = useMemo(() => sceneRanges(production), [production]);
  const scenes = production.storyboard?.scenes ?? [];
  const here = scenes.find((s) => s.id === sceneAt(ranges, playheadState.frame));
  const turns = view?.turns;
  const lastTurn = turns?.at(-1);
  const onAnswer = useCallback((turnId: string, action: TurnAction, ideas?: string[]) => void answer(turnId, action, ideas), [answer]);

  // The newest answer is brought into view when it comes, not while an older one is being read again.
  useEffect(() => {
    foot.current?.scrollIntoView({ block: "end" });
  }, [lastTurn?.id, lastTurn?.state]);

  const send = async () => {
    const asked = text.trim();
    if (asked === "" || busy || sending) return;
    const context: AssistantContext = { frame: playhead.getSnapshot().frame, ...(selectedClipId ? { clipId: selectedClipId } : {}), ...(words ? { words } : {}) };
    if (await ask(asked, context)) {
      setText("");
      onWordsUsed();
    }
    field.current?.focus();
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void send();
  };

  // Until the creator asks for something: what automatic production did by itself (#615) is no conversation yet.
  const invites = turns !== undefined && turns.every((t) => t.automatic) && !busy;

  const reviewButtons = (
    <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" className="btn btn-quiet btn-sm" disabled={busy || sending} onClick={() => void review(false)}>
        Review my video
      </button>
      <button type="button" className="btn btn-quiet btn-sm" disabled={busy || sending} onClick={() => void review(true)}>
        Improve it for me
      </button>
    </div>
  );

  if (run.status === "loading") return <p className="px-4 py-3 text-xs text-muted-foreground">Reading the conversation…</p>;
  if (run.status === "none" || scenes.length === 0) {
    return <p className="px-4 py-3 text-[13px] text-muted-foreground">The assistant edits videos CreatorBrio made, once their script is written. This one has nothing for it to change yet.</p>;
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {view && view.turns.length > 0 && (
          <Turns turns={view.turns} undoable={view.undoable} brandId={production.brandId} following={followLabel(run.status === "ready" ? run.run : null, lastTurn?.narration != null)} disabled={sending} busy={busy} onAnswer={onAnswer} />
        )}
        {invites && (
          <div className={cn("text-[13px]", turns!.length > 0 && "mt-5 border-t border-border pt-3")}>
            <p className="font-semibold">What would you like to change?</p>
            <p className="mt-1 text-muted-foreground">Say it as you would to an editor. It knows where the player is, and only what you ask for changes.</p>
            <ul className="mt-3 space-y-1.5">
              {SUGGESTIONS.map((s) => (
                <li key={s}>
                  <button
                    type="button"
                    className="w-full rounded-md border border-border px-2.5 py-1.5 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setText(s);
                      field.current?.focus();
                    }}
                  >
                    {s}
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-4 font-semibold">Or have all of it looked at</p>
            <p className="mt-1 text-muted-foreground">A review goes through the whole video as a creative director would and says what would make it better. You choose what is made, or have all of it made at once. The video as it is now is kept.</p>
            {reviewButtons}
          </div>
        )}
        {turns && !invites && !busy && <div className="mt-5 border-t border-border pt-3">{reviewButtons}</div>}
        <div ref={foot} />
      </div>
      <form onSubmit={onSubmit} className="shrink-0 border-t border-border px-3 py-2.5">
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5" aria-label="What goes along with your request">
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
        {problem && <p role="alert" className="mb-1.5 text-xs text-destructive">{problem}</p>}
        <div className="flex items-end gap-2">
          <textarea
            ref={field}
            className="field max-h-40 min-h-16 resize-none text-[13px]"
            rows={2}
            maxLength={ASSISTANT_LIMITS.text}
            aria-label="Ask for a change"
            placeholder="Ask for a change…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="submit" className="btn btn-primary btn-icon btn-sm" disabled={text.trim() === "" || busy || sending} aria-label="Send">
            <ArrowUp className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
          Your words, the script and the words on screen, what the video was asked to be, your brand&apos;s Video Playbook, notes on the footage, the transitions, effects and editing techniques of your library and the names and lengths of your music files go to Claude on your subscription. No sound does. When an effect is to lie on one thing in a shot, three small still pictures of that shot from your own footage are sent to find it, for at most eight things in a request. This also happens when a review is made and by itself when a new video is directed.
        </p>
      </form>
    </div>
  );
}
