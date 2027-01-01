"use client";

/** One piece of work beside the conversation (#634): how it looks or reads now, its editor, and its versions. */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { History, MessageSquarePlus, PenLine } from "lucide-react";

import { claudeApi, pictureUrl, type ItemView } from "@/lib/workspace/projects/client";
import { KIND_WORDS } from "@/lib/workspace/projects/talk";
import { cn } from "@/lib/utils";
import { DocumentEditor } from "./DocumentEditor";
import { Versions } from "./Versions";

/** `version` is what the conversation last knew of it: a newer one is read at once. */
export function ItemPane({ id, version, onAsk, onChanged, onWriting }: { id: string; version: string | null; onAsk: (item: { id: string; name: string }) => void; onChanged: () => void; onWriting: () => void }) {
  const [read, setRead] = useState<{ view: ItemView } | { problem: string } | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const ended = new AbortController();
    claudeApi.item(id, ended.signal).then(
      (view) => setRead({ view }),
      (error: unknown) => ended.signal.aborted || setRead({ problem: error instanceof Error ? error.message : "It could not be read." })
    );
    return () => ended.abort();
  }, [id, version, turn]);
  const changed = useCallback(() => {
    setTurn((t) => t + 1);
    onChanged();
  }, [onChanged]);

  if (read === null) return <p className="text-graphite" aria-busy="true">Opening…</p>;
  if ("problem" in read) return <p role="alert" className="text-alert">{read.problem}</p>;
  const { item, document } = read.view;
  return (
    <section aria-label={item.name} className={cn("flex min-h-0 flex-col", document && "flex-1")}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <h2 className="type-section break-words">{item.name}</h2>
          <p className="mt-1 text-[13px] text-graphite">{KIND_WORDS[item.kind]}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAsk({ id: item.id, name: item.name })}>
            <MessageSquarePlus className="size-4" aria-hidden="true" /> Ask about this
          </button>
          {item.kept && (
            <button type="button" className="btn btn-ghost btn-sm" aria-expanded={showVersions} onClick={() => setShowVersions((s) => !s)}>
              <History className="size-4" aria-hidden="true" /> Versions
            </button>
          )}
          {item.editor && (
            <Link href={item.editor} className="btn btn-quiet btn-sm">
              <PenLine className="size-4" aria-hidden="true" /> Open in editor
            </Link>
          )}
        </div>
      </div>
      {showVersions && (
        <div className="mt-3 max-h-64 overflow-y-auto rounded-lg bg-ground px-3 py-1">
          <Versions id={item.id} version={item.version} onRestored={changed} />
        </div>
      )}
      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        {document ? (
          <DocumentEditor key={item.id} id={item.id} version={item.version} text={document.text} onSaved={changed} onWriting={onWriting} />
        ) : item.drawn && broken !== item.version ? (
          // eslint-disable-next-line @next/next/no-img-element -- drawn by this app for this page
          <img src={pictureUrl(item.id, item.version)} alt={`${item.name}, as it is now`} className="max-h-[70vh] w-full rounded-lg bg-ground object-contain" onError={() => setBroken(item.version)} />
        ) : (
          <p className="text-graphite">{broken === item.version ? (item.editor ? "It cannot be drawn just now. Open it in its editor to see it." : "It cannot be drawn just now.") : item.note}</p>
        )}
      </div>
    </section>
  );
}
