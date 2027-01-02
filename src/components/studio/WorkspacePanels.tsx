"use client";

/**
 * The editor below its header (#499): the automatic run's status, then the
 * left panel (Story, Media, Properties and the conversation, one at a time)
 * beside the player, over the timeline. All tabs stay mounted, so an unsaved draft, a
 * message or a scroll position is there when the person comes back; the ones
 * not shown are invisible, which takes them out of reach of the keyboard and
 * assistive technology. The conversation is with Claude (#622), except in a
 * video of automatic production, which keeps its own assistant (#556).
 */
import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { AssistantPanel } from "./assistant/AssistantPanel";
import { useHighlight } from "./assistant/useHighlight";
import { AutopilotPanel } from "./AutopilotPanel";
import { DirectedPanel } from "./director/DirectedPanel";
import { useDirected } from "./director/useDirected";
import { Inspector } from "./Inspector";
import { MediaBin } from "./MediaBin";
import { Preview } from "./Preview";
import { StoryPanel } from "./StoryPanel";
import { Timeline } from "./Timeline";
import { useAutopilotRun } from "./useAutopilotRun";
import { useWorkspace } from "./workspace";

export type PanelTab = "story" | "media" | "properties" | "assistant";

const TABS: { id: PanelTab; label: string }[] = [
  { id: "story", label: "Story" },
  { id: "media", label: "Media" },
  { id: "properties", label: "Properties" },
  { id: "assistant", label: "Assistant" },
];

/** The tab a key moves to from `tab`, as a tab list's arrow keys do; null for any other key. */
export function tabForKey(tab: PanelTab, key: string): PanelTab | null {
  const at = TABS.findIndex((t) => t.id === tab);
  const to = key === "ArrowRight" ? (at + 1) % TABS.length : key === "ArrowLeft" ? (at + TABS.length - 1) % TABS.length : key === "Home" ? 0 : key === "End" ? TABS.length - 1 : null;
  return to === null ? null : TABS[to].id;
}

export function WorkspacePanels({ tab, onTab }: { tab: PanelTab; onTab: (tab: PanelTab) => void }) {
  const { api, session, state } = useWorkspace();
  const autopilot = useAutopilotRun(api, session, state.view.production.id);
  // A video of automatic production keeps its own assistant; every other is worked on with Claude. Both are asked at
  // once and either answer settles it, so a run that cannot be read never hides Claude's conversation.
  const directed = useDirected(api, session, state.view.production.id, autopilot.state.status === "ready");
  const automatic = autopilot.state.status !== "none" && directed.read.status !== "ready";
  const working = directed.read.status === "ready" && directed.read.view.working;
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  // Words highlighted in the story go along with what the person asks next.
  const highlight = useHighlight();
  const panels: Record<PanelTab, ReactNode> = {
    story: (
      <div className="grid min-h-0 min-w-0" onSelect={highlight.onSelect} onMouseUp={highlight.onSelect}>
        <StoryPanel run={autopilot.state} />
      </div>
    ),
    media: <MediaBin run={autopilot.state} />, properties: <Inspector />,
    assistant: automatic ? <AssistantPanel run={autopilot.state} refreshRun={autopilot.refresh} words={highlight.words} onWordsUsed={highlight.clear} /> : <DirectedPanel directed={directed} words={highlight.words} onWordsUsed={highlight.clear} />,
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const next = tabForKey(tab, e.key);
    if (!next) return;
    e.preventDefault();
    onTab(next);
    list.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };

  return (
    <>
      <AutopilotPanel autopilot={autopilot} />
      {/* The left panel is 27rem, or 40% of a narrower row, and gives up more only when the player would be narrower than its transport (#368). */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,min(27rem,40%))_minmax(14.5rem,1fr)]">
        <div className="flex min-h-0 min-w-0 flex-col border-r border-border bg-surface">
          <div ref={list} role="tablist" aria-label="Editor panels" onKeyDown={onKeyDown} className="flex h-10 shrink-0 items-stretch gap-1 border-b border-border px-2">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`${id}-${t.id}-tab`}
                data-tab={t.id}
                aria-selected={tab === t.id}
                aria-controls={`${id}-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => onTab(t.id)}
                className={cn(
                  "-mb-px border-b-2 px-2.5 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  tab === t.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                {t.id === "assistant" && !automatic ? "Claude" : t.label}
                {t.id === "assistant" && working && <Loader2 className="ml-1.5 inline size-3 animate-spin" aria-label="Claude is working" />}
              </button>
            ))}
          </div>
          <div className="relative min-h-0 flex-1">
            {TABS.map((t) => (
              <div key={t.id} role="tabpanel" id={`${id}-${t.id}`} aria-labelledby={`${id}-${t.id}-tab`} className={cn("absolute inset-0 grid overflow-hidden", tab !== t.id && "invisible")}>
                {panels[t.id]}
              </div>
            ))}
          </div>
        </div>
        <Preview />
      </div>
      <Timeline />
    </>
  );
}
