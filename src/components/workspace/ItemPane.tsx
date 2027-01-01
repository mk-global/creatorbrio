"use client";

/** One thing CreatorBrio keeps (#630): how it looks or reads now, its editor, and its versions. */
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { History, PenLine } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { brandDisplayName } from "@/lib/brand-display";
import { AskFailed, pictureUrl, workspaceApi, type ItemView } from "@/lib/workspace/client";
import { DOCUMENT_WORDS, KIND_WORDS } from "@/lib/workspace/words";
import { cn } from "@/lib/utils";
import { DocumentEditor } from "./DocumentEditor";
import { Versions } from "./Versions";

interface Props {
  id: string;
  /** Changes when it may have changed elsewhere: it is read again. */
  version: string | number | null;
  heading?: "h1" | "h2";
  /** What else can be done with it where it is shown. */
  actions?: (item: ItemView["item"]) => ReactNode;
  onChanged?: () => void;
  /** The person writes in it: it is to stay open. */
  onWriting?: () => void;
}

export function ItemPane({ id, version, heading: Heading = "h2", actions, onChanged, onWriting }: Props) {
  const { brands } = useApp();
  const [read, setRead] = useState<{ view: ItemView } | { problem: string } | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const ended = new AbortController();
    workspaceApi.item(id, ended.signal).then(
      (view) => setRead({ view }),
      (error: unknown) => {
        if (ended.signal.aborted) return;
        // What is open stays open when it could not be read again just now: the person may be writing in it.
        setRead((now) => (now && "view" in now && !(error instanceof AskFailed && error.code === "not_found") ? now : { problem: error instanceof Error ? error.message : "It could not be read." }));
      }
    );
    return () => ended.abort();
  }, [id, version, turn]);
  const changed = useCallback(() => {
    setTurn((t) => t + 1);
    onChanged?.();
  }, [onChanged]);

  if (read === null) return <p className="text-graphite" aria-busy="true">Opening…</p>;
  if ("problem" in read) return <p role="alert" className="text-alert">{read.problem}</p>;
  const { item, document } = read.view;
  const brand = brands.find((b) => b.id === item.brandId);
  return (
    <section aria-label={item.name} className={cn("flex min-h-0 flex-col", document && "flex-1")}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <Heading className={cn("break-words", Heading === "h1" ? "type-title" : "type-section")}>{item.name}</Heading>
          <p className="mt-1 text-[13px] text-graphite">
            {document ? (DOCUMENT_WORDS[document.type] ?? KIND_WORDS.document) : KIND_WORDS[item.kind]}
            {brand ? `, ${brandDisplayName(brand)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {item.kept && (
            <button type="button" className="btn btn-ghost btn-sm" aria-expanded={showVersions} onClick={() => setShowVersions((s) => !s)}>
              <History className="size-4" aria-hidden="true" /> Versions
            </button>
          )}
          {/* A document is edited here, and a picture never changes. */}
          {item.editor && item.kind !== "document" && item.kind !== "picture" && (
            <Link href={item.editor} className="btn btn-quiet btn-sm">
              <PenLine className="size-4" aria-hidden="true" /> Open in editor
            </Link>
          )}
          {actions?.(item)}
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
          <img src={pictureUrl(item.id, item.version)} alt={`${item.name}, as it is now`} className="max-h-[70vh] w-full rounded-lg bg-hover object-contain" onError={() => setBroken(item.version)} />
        ) : (
          <p className="text-graphite">{broken === item.version ? (item.editor ? "It cannot be drawn just now. Open it in its editor to see it." : "It cannot be drawn just now.") : item.note}</p>
        )}
        {item.kind === "picture" && item.note && <p className="mt-3 text-[14px] text-graphite">{item.note}</p>}
      </div>
    </section>
  );
}
