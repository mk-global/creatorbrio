"use client";

/** A conversation with Claude and its work (#634), side by side; on narrow screens one at a time. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Ellipsis, Play, Square, Trash2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { Menu } from "@/components/app/Menu";
import { PageNotice } from "@/components/app/PageNotice";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { brandDisplayName } from "@/lib/brand-display";
import { claudeApi, send } from "@/lib/workspace/projects/client";
import { PROJECT_LIMITS, type ProjectView } from "@/lib/workspace/projects/types";
import { cn } from "@/lib/utils";
import { Composer, type Along } from "./Composer";
import { Talk } from "./Talk";
import { useConversation } from "./useConversation";
import { WorkPanel } from "./WorkPanel";

/** Nearer to the end than this, and what is new is scrolled to. */
const NEAR = 120;

function Name({ view, onNamed }: { view: ProjectView; onNamed: (name: string) => Promise<void> }) {
  const [typed, setTyped] = useState<string | null>(null);
  const leaving = useRef(false);
  return (
    <input
      aria-label="Name of this conversation"
      value={typed ?? view.name}
      maxLength={PROJECT_LIMITS.name}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={() => {
        const name = typed?.trim();
        if (!leaving.current && name && name !== view.name) void onNamed(name).finally(() => setTyped(null));
        else setTyped(null);
        leaving.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") leaving.current = true;
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
      className="w-full min-w-0 truncate rounded-md bg-transparent px-2 py-1 text-[16px] font-semibold outline-none hover:bg-ground focus-visible:shadow-[inset_0_0_0_2px_var(--color-ink)]"
    />
  );
}

export function ConversationScreen({ id }: { id: string }) {
  const router = useRouter();
  const { brands, toast } = useApp();
  const { read, did, retry } = useConversation(id);
  const [pane, setPane] = useState<"talk" | "work">("talk");
  const [chosen, setChosen] = useState<string | null>(null);
  const [along, setAlong] = useState<Along[]>([]);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const view = read.status === "ready" ? read.view : null;

  const marks = view ? `${view.messages.length} ${view.activity.length} ${view.writing.length} ${view.state}` : "";
  useEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [marks, pane]);

  const act = async (what: () => Promise<ProjectView>) => {
    setBusy(true);
    try {
      did(await what());
    } catch (error) {
      toast(error instanceof Error ? error.message : "That did not work. Try again.", { tone: "alert" });
    } finally {
      setBusy(false);
    }
  };
  const show = useCallback((item: string) => {
    setChosen(item);
    setPane("work");
  }, []);

  if (read.status !== "ready" || !view) {
    return (
      <div className="p-6 md:p-10">
        {read.status === "loading" && <p className="text-graphite" aria-busy="true">Opening the conversation…</p>}
        {read.status === "missing" && <PageNotice tone="alert" title="This conversation isn’t here any more" action={<Link href="/claude" className="btn btn-primary btn-sm">All conversations</Link>}>What was made in it is still in CreatorBrio.</PageNotice>}
        {read.status === "error" && <PageNotice tone="alert" title="The conversation couldn’t be opened" action={<button type="button" className="btn btn-quiet btn-sm" onClick={retry}>Try again</button>}>{read.message}</PageNotice>}
      </div>
    );
  }
  const waits = view.messages.some((m) => m.waiting);
  const canGoOn = !view.working && (view.state === "held" || view.state === "stopped" || waits);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-rule bg-sheet">
        <div className="flex h-14 items-center gap-1.5 px-2 sm:px-4">
          <Link href="/claude" className="btn btn-ghost btn-icon shrink-0" aria-label="All conversations">
            <ArrowLeft className="size-[18px]" aria-hidden="true" />
          </Link>
          <h1 className="min-w-0 flex-1">
            <span className="sr-only">{view.name}</span>
            <Name view={view} onNamed={(name) => act(() => claudeApi.change(id, { name }))} />
          </h1>
          <label className="sr-only" htmlFor="conversation-brand">Brand new work is for</label>
          <select id="conversation-brand" className="field h-9 w-auto max-w-[38vw] shrink-0 pr-7 text-[13.5px] sm:max-w-[220px]" value={view.brandId ?? ""} disabled={busy} onChange={(e) => void act(() => claudeApi.change(id, { brandId: e.target.value || null }))}>
            <option value="">No brand</option>
            {brands.map((b) => <option key={b.id} value={b.id}>{brandDisplayName(b)}</option>)}
          </select>
          <Menu
            label="More actions"
            trigger={<Ellipsis className="size-[18px]" aria-hidden="true" />}
            header={<p className="px-2.5 py-2 text-[12.5px] leading-snug text-graphite">Used so far: about ${view.usedUsd.toFixed(2)} at API prices. It runs on your Claude plan, and nothing is charged.</p>}
            items={[{ label: "Delete conversation", icon: <Trash2 />, danger: true, onSelect: () => setRemoving(true) }]}
          />
        </div>
        <div className="grid grid-cols-2 border-t border-rule lg:hidden" role="group" aria-label="Show">
          {(["talk", "work"] as const).map((p) => (
            <button key={p} type="button" aria-pressed={pane === p} onClick={() => setPane(p)} className={cn("relative h-11 text-[14px] font-semibold", pane === p ? "text-ink" : "text-graphite")}>
              {p === "talk" ? "Conversation" : `Work${view.items.length > 0 ? ` (${view.items.length})` : ""}`}
              {pane === p && <span className="absolute inset-x-6 bottom-0 h-[2px] bg-crop" aria-hidden="true" />}
            </button>
          ))}
        </div>
      </header>
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <section aria-label="Conversation" className={cn("min-h-0 min-w-0 flex-col lg:flex", pane === "talk" ? "flex" : "hidden")}>
          <div
            ref={scroller}
            className="min-h-0 flex-1 overflow-y-auto"
            onScroll={(e) => {
              const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
              atEnd.current = scrollHeight - scrollTop - clientHeight < NEAR;
            }}
          >
            <div className="mx-auto max-w-[720px] px-4 py-6 sm:px-6">
              <Talk view={view} onShow={show} />
              {(read.offline || canGoOn) && (
                <div role="status" className="mt-5 flex flex-wrap items-center gap-3 rounded-xl bg-sheet px-4 py-3 text-[14px] shadow-[inset_0_0_0_1px_var(--color-rule)]">
                  <p className="min-w-0 flex-1 basis-56">{read.offline ? "CreatorBrio does not answer just now. This page goes on when it does." : (view.held?.message ?? (view.state === "stopped" ? "You stopped Claude. Everything made so far is here." : "Claude has not read your last message yet."))}</p>
                  {!read.offline && (
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void act(() => claudeApi.work(id, "continue"))}>
                      <Play className="size-3.5" aria-hidden="true" /> Continue
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="shrink-0 px-3 pb-3 sm:px-6 sm:pb-4">
            <div className="mx-auto max-w-[720px]">
              {view.working && (
                <div className="mb-2 flex items-center justify-between gap-3 pl-1 text-[13px] text-graphite">
                  <span>Claude is working. Write any time; you can also leave this page.</span>
                  <button type="button" className="btn btn-quiet btn-sm shrink-0" disabled={busy} onClick={() => void act(() => claudeApi.work(id, "stop"))}>
                    <Square className="size-3" fill="currentColor" aria-hidden="true" /> Stop
                  </button>
                </div>
              )}
              <Composer
                draft={id}
                label="Write to Claude"
                placeholder="Write to Claude…"
                items={along}
                onItems={setAlong}
                onSend={async ({ text, files, items }) => {
                  atEnd.current = true;
                  await send(id, { text, files, items: items.map((i) => i.id) });
                  retry();
                }}
              />
            </div>
          </div>
        </section>
        <section aria-label="Work" className={cn("min-h-0 min-w-0 overflow-y-auto border-rule bg-sheet lg:block lg:border-l", pane === "work" ? "block" : "hidden")}>
          <WorkPanel
            view={view}
            chosen={chosen}
            onChoose={setChosen}
            onAsk={(i) => {
              setAlong((a) => [...a.filter((x) => x.id !== i.id), i]);
              setPane("talk");
            }}
            onLeaveOut={(w) => {
              if (chosen === w.id) setChosen(null);
              void act(() => claudeApi.change(id, { leaveOut: w.id }));
            }}
          />
        </section>
      </div>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Delete "${view.name}"?`}
        description="What was said, Claude’s notes and the files in this conversation are removed from this computer. The work made in it stays in CreatorBrio."
        confirmLabel="Delete conversation"
        cancelLabel="Keep it"
        variant="destructive"
        onConfirm={() =>
          void claudeApi.remove(id).then(
            () => router.push("/claude"),
            (error: unknown) => toast(error instanceof Error ? error.message : "It was not deleted.", { tone: "alert" })
          )
        }
      />
    </div>
  );
}
