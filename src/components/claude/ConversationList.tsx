"use client";

/** The conversations with Claude (#634), the newest first. */
import Link from "next/link";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { Swatches } from "@/components/app/BrandSwitcher";
import { PageNotice } from "@/components/app/PageNotice";
import { brandDisplayName } from "@/lib/brand-display";
import { editedPhrase } from "@/lib/relative-time";
import { claudeApi } from "@/lib/workspace/projects/client";
import type { ProjectSummary } from "@/lib/workspace/projects/types";

const AGAIN_MS = 5_000;
const stands = (p: ProjectSummary): string | null => (p.working ? "Working" : p.state === "held" ? "Waiting for you" : p.state === "stopped" ? "Stopped" : null);

/** Every conversation as it stands, read again while one is at work. */
export function useConversations(): { read: { projects: ProjectSummary[]; unreadable: number } | { problem: string } | null; retry: () => void } {
  const [read, setRead] = useState<{ projects: ProjectSummary[]; unreadable: number } | { problem: string } | null>(null);
  const [turn, setTurn] = useState(0);
  const working = read !== null && "projects" in read && read.projects.some((p) => p.working);
  useEffect(() => {
    const ended = new AbortController();
    claudeApi.list(ended.signal).then(setRead, (error: unknown) => ended.signal.aborted || setRead((r) => (r && "projects" in r ? r : { problem: error instanceof Error ? error.message : "They could not be read." })));
    return () => ended.abort();
  }, [turn]);
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => document.hidden || setTurn((t) => t + 1), AGAIN_MS);
    return () => clearInterval(timer);
  }, [working]);
  return { read, retry: () => setTurn((t) => t + 1) };
}

export function ConversationRows({ projects }: { projects: readonly ProjectSummary[] }) {
  const { brands } = useApp();
  return (
    <ul className="divide-y divide-rule border-y border-rule">
      {projects.map((p) => {
        const brand = brands.find((b) => b.id === p.brandId);
        const state = stands(p);
        return (
          <li key={p.id}>
            <Link href={`/claude/${encodeURIComponent(p.id)}`} className="-mx-3 block rounded-lg px-3 py-3.5 hover:bg-hover">
              <span className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate text-[15.5px] font-semibold">{p.name}</span>
                {state && (
                  <span className={`tag ${p.state === "held" ? "tag-early" : "tag-neutral"} gap-1 self-center`}>
                    {p.working && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                    {state}
                  </span>
                )}
                <span className="num shrink-0 text-[13px] text-graphite">{editedPhrase(p.updatedAt)}</span>
              </span>
              {p.last && <span className="mt-0.5 line-clamp-1 text-[14px] text-graphite">{p.last}</span>}
              {(brand || p.items.length > 0) && (
                <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-graphite">
                  {brand && <span className="inline-flex items-center gap-1.5"><Swatches brand={brand} size={9} />{brandDisplayName(brand)}</span>}
                  {p.items.length > 0 && <span className="min-w-0 truncate">{p.items.slice(-3).reverse().map((i) => i.name).join(", ")}</span>}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function ConversationList() {
  const { read, retry } = useConversations();
  if (read === null) return <p className="text-graphite" aria-busy="true">Reading your conversations…</p>;
  if ("problem" in read) return <PageNotice tone="alert" title="Your conversations couldn’t be loaded" action={<button type="button" className="btn btn-quiet btn-sm" onClick={retry}>Try again</button>}>{read.problem}</PageNotice>;
  return (
    <>
      {read.unreadable > 0 && <p role="alert" className="mb-3 text-[14px] text-alert">{read.unreadable === 1 ? "One conversation" : `${read.unreadable} conversations`} could not be read. Nothing was deleted.</p>}
      {read.projects.length === 0 ? <p className="max-w-[60ch] text-graphite">Conversations stay here. Come back to one in a day or a month, and Claude goes on where you were.</p> : <ConversationRows projects={read.projects} />}
    </>
  );
}
