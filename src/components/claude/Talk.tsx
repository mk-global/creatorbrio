"use client";

/** What the person and Claude said, and what Claude did in between (#634). What it does now is listed as it happens; what it did before is one line that opens. */
import { memo, useEffect, useState } from "react";
import { Check, Loader2, Paperclip } from "lucide-react";

import type { SessionActivity, SessionMessage } from "@/lib/claude-session/types";
import { claudeApi, fileUrl } from "@/lib/workspace/projects/client";
import { talkOf, workWords } from "@/lib/workspace/projects/talk";
import { kindWords } from "@/lib/workspace/words";
import type { ProjectContext, ProjectView } from "@/lib/workspace/projects/types";
import { cn } from "@/lib/utils";
import { Said } from "./Said";

/** How much of what it does now is in view; the rest is above, folded. */
const LIVE = 5;
const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

function Step({ item, now, onShow }: { item: SessionActivity; now: boolean; onShow: (id: string) => void }) {
  return (
    <li className={cn("flex gap-2", item.kind === "changed" ? "text-ink" : "text-graphite")}>
      <span aria-hidden="true" className="mt-[3px] flex size-3.5 shrink-0 items-center justify-center">
        {now ? <Loader2 className="size-3.5 animate-spin" /> : item.kind === "changed" ? <Check className="size-3.5" /> : <span className="size-1 rounded-full bg-current opacity-60" />}
      </span>
      {item.about ? (
        <button type="button" className="min-w-0 text-left break-words underline decoration-rule-strong underline-offset-4 hover:decoration-ink" onClick={() => onShow(item.about!)}>
          {item.text}
        </button>
      ) : (
        <span className="min-w-0 break-words whitespace-pre-line">{item.text}</span>
      )}
    </li>
  );
}

function Work({ items, live, onShow }: { items: readonly SessionActivity[]; live: boolean; onShow: (id: string) => void }) {
  const shown = live ? items.slice(-LIVE) : [];
  const folded = live ? items.slice(0, -LIVE) : items;
  return (
    <div className="text-[13px] leading-snug">
      {folded.length > 0 && (
        <details>
          <summary className="cursor-pointer text-graphite hover:text-ink">{live ? `Before that, ${workWords(folded)}` : workWords(folded)}</summary>
          <ul className="mt-2 space-y-1.5 border-l border-rule pl-3">{folded.map((item, i) => <Step key={i} item={item} now={false} onShow={onShow} />)}</ul>
        </details>
      )}
      {shown.length > 0 && <ul className={cn("space-y-1.5", folded.length > 0 && "mt-2")}>{shown.map((item, i) => <Step key={folded.length + i} item={item} now={i === shown.length - 1} onShow={onShow} />)}</ul>}
    </div>
  );
}

function Message({ id, message, working, onShow }: { id: string; message: SessionMessage<ProjectContext>; working: boolean; onShow: (id: string) => void }) {
  if (message.from === "claude") return <Said text={message.text} />;
  const { files = [], items = [] } = message.context ?? {};
  return (
    <div className="ml-6 rounded-xl bg-hover px-3.5 py-2.5 sm:ml-12">
      <p className="break-words whitespace-pre-wrap">{message.text}</p>
      {(files.length > 0 || items.length > 0) && (
        <ul className="mt-2 flex flex-wrap gap-2 text-[13px]" aria-label="What went along">
          {files.map((f) =>
            PICTURE.test(f) ? (
              <li key={f}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a local file served as it is */}
                <img src={fileUrl(id, f)} alt={f} className="h-20 max-w-full rounded-md object-contain shadow-[inset_0_0_0_1px_var(--color-rule)]" />
              </li>
            ) : (
              <li key={f} className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-sheet px-2 py-1">
                <Paperclip className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{f}</span>
              </li>
            )
          )}
          {items.map((i) => (
            <li key={i.id} className="max-w-full">
              <button type="button" className="max-w-full truncate rounded-md bg-sheet px-2 py-1 hover:underline" onClick={() => onShow(i.id)}>
                {kindWords(i.id)}: {i.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {message.waiting && <p className="mt-1.5 text-[12.5px] text-graphite">{working ? "Claude reads this at its next step." : "Claude reads this when it goes on."}</p>}
    </div>
  );
}

export const Talk = memo(function Talk({ view, onShow }: { view: Pick<ProjectView, "id" | "messages" | "earlier" | "activity" | "working" | "writing">; onShow: (id: string) => void }) {
  const { id, earlier } = view;
  /** How often the earlier messages were asked for. */
  const [asked, setAsked] = useState(0);
  const [before, setBefore] = useState<{ of: number; messages: ProjectView["messages"] } | { of: number; problem: string } | null>(null);
  useEffect(() => {
    if (asked === 0 || earlier === 0) return;
    const ended = new AbortController();
    claudeApi.earlier(id, ended.signal).then(
      (messages) => setBefore({ of: earlier, messages }),
      (error: unknown) => ended.signal.aborted || setBefore({ of: earlier, problem: error instanceof Error ? error.message : "They could not be read." })
    );
    return () => ended.abort();
  }, [asked, id, earlier]);
  const old = before && "messages" in before ? before.messages : [];
  const shown = new Set(view.messages.map((m) => m.id));
  const entries = talkOf({ messages: [...old.filter((m) => !shown.has(m.id)), ...view.messages], activity: view.activity });
  // Once Claude has answered, what it did before that is over.
  const work = entries.findLastIndex((e) => e.kind === "work");
  const live = view.working && work > entries.findLastIndex((e) => e.kind === "message" && e.message.from === "claude") ? work : -1;
  return (
    <>
      <p className="sr-only" aria-live="polite">{view.messages.findLast((m) => m.from === "claude")?.text}</p>
      {earlier > 0 && old.length === 0 && (
        <div className="mb-5 text-center text-[13px]">
          <button type="button" className="btn btn-ghost btn-sm" disabled={asked > 0 && before === null} onClick={() => {
            setBefore(null);
            setAsked((n) => n + 1);
          }}>{asked > 0 && before === null ? "Reading…" : `Show ${earlier.toLocaleString("en-US")} earlier ${earlier === 1 ? "message" : "messages"}`}</button>
          {before && "problem" in before && <p role="alert" className="mt-1 text-alert">{before.problem}</p>}
        </div>
      )}
      <ol className="space-y-5 text-[15px] leading-relaxed" aria-label="Conversation with Claude">
        {entries.map((e, i) => (
          <li key={e.id}>{e.kind === "message" ? <Message id={view.id} message={e.message} working={view.working} onShow={onShow} /> : <Work items={e.items} live={i === live && view.writing === ""} onShow={onShow} />}</li>
        ))}
        {view.working && view.writing !== "" ? (
          <li data-writing aria-hidden="true"><Said text={view.writing} /></li>
        ) : (
          view.working && live === -1 && (
            <li className="flex items-center gap-2 text-[13px] text-graphite">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> Thinking…
            </li>
          )
        )}
      </ol>
    </>
  );
});
