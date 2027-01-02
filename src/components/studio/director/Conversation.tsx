"use client";

/**
 * What the person and Claude said about the video, and what Claude did in
 * between (#622). What it does now is listed as it happens; what it did
 * before is one line that opens. Drawn apart from what is around it, which in
 * the editor is drawn again on every frame while the video plays.
 */
import { memo } from "react";
import { Check, Eye, Loader2 } from "lucide-react";

import type { DirectorActivity, DirectorMessage, DirectorView } from "@/lib/video/director/types";
import { conversationOf, workWords } from "@/lib/video/studio/director";
import { cn } from "@/lib/utils";

/** How much of what it does now is in view; the rest is above, folded. */
const LIVE = 7;

function Step({ item, now }: { item: DirectorActivity; now: boolean }) {
  const Icon = item.kind === "changed" ? Check : item.kind === "looked" ? Eye : null;
  return (
    <li className={cn("flex gap-2", item.kind === "changed" ? "text-foreground" : "text-muted-foreground")}>
      <span aria-hidden className="mt-[3px] flex size-3.5 shrink-0 items-center justify-center">
        {now ? <Loader2 className="size-3.5 animate-spin" /> : Icon ? <Icon className="size-3.5" /> : <span className="size-1 rounded-full bg-current opacity-50" />}
      </span>
      <span className="min-w-0 break-words whitespace-pre-line">{item.text}</span>
    </li>
  );
}

function Work({ items, live }: { items: readonly DirectorActivity[]; live: boolean }) {
  const shown = live ? items.slice(-LIVE) : [];
  const folded = live ? items.slice(0, -LIVE) : items;
  return (
    <div className="text-[12.5px] leading-snug">
      {folded.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{live ? `Earlier: ${workWords(folded)}` : workWords(folded)}</summary>
          <ul className="mt-2 space-y-1.5 border-l border-border pl-3">
            {folded.map((item, i) => (
              <Step key={i} item={item} now={false} />
            ))}
          </ul>
        </details>
      )}
      {shown.length > 0 && (
        <ul className={cn("space-y-1.5", folded.length > 0 && "mt-2")}>
          {shown.map((item, i) => (
            <Step key={folded.length + i} item={item} now={i === shown.length - 1} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Said({ message, working }: { message: DirectorMessage; working: boolean }) {
  if (message.from === "claude") return <p className="break-words whitespace-pre-wrap">{message.text}</p>;
  return (
    <div className="ml-8 rounded-lg bg-muted px-3 py-2">
      {message.context?.words && <p className="mb-1 truncate text-xs text-muted-foreground">“{message.context.words}”</p>}
      <p className="break-words whitespace-pre-wrap">{message.text}</p>
      {message.waiting && <p className="mt-1 text-xs text-muted-foreground">{working ? "Claude reads this at its next step." : "Claude reads this when it goes on."}</p>}
    </div>
  );
}

export const Conversation = memo(function Conversation({ view }: { view: Pick<DirectorView, "messages" | "activity" | "working"> }) {
  const entries = conversationOf(view);
  // Something said while it works stands below what it is doing, which goes on above it.
  // Once Claude has answered, what it did before that is over.
  const work = entries.findLastIndex((e) => e.kind === "work");
  const live = view.working && work > entries.findLastIndex((e) => e.kind === "message" && e.message.from === "claude") ? work : -1;
  return (
    <>
    <p className="sr-only" aria-live="polite">{view.messages.findLast((m) => m.from === "claude")?.text}</p>
    <ol className="space-y-4 text-[13.5px] leading-relaxed" aria-label="Conversation with Claude">
      {entries.map((entry, i) => (
        <li key={entry.id}>{entry.kind === "message" ? <Said message={entry.message} working={view.working} /> : <Work items={entry.items} live={i === live} />}</li>
      ))}
      {view.working && live === -1 && (
        <li className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {entries.length > 0 ? "Thinking…" : "Reading what you asked for…"}
        </li>
      )}
    </ol>
    </>
  );
});
