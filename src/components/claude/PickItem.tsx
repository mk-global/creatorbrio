"use client";

/** Something CreatorBrio has, found by words, to bring into a conversation (#634). */
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import { X } from "lucide-react";

import { workspaceApi, type FoundItem } from "@/lib/workspace/client";
import type { Kind } from "@/lib/workspace/types";
import { KIND_WORDS } from "@/lib/workspace/words";

export function PickItem({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: (item: { id: string; name: string; brandId: string | null }) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-ink/35" />
        <Dialog.Content aria-describedby={undefined} className="fixed top-1/2 left-1/2 z-[61] flex h-[min(620px,calc(100dvh-32px))] w-[calc(100vw-32px)] max-w-[560px] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[14px] bg-sheet p-5 shadow-[0_24px_60px_-20px_color-mix(in_srgb,var(--color-ink)_50%,transparent)]">
          <div className="flex items-start gap-4">
            <Dialog.Title className="type-section flex-1">Add from CreatorBrio</Dialog.Title>
            <Dialog.Close className="btn btn-ghost btn-sm btn-icon -mt-1 -mr-2" aria-label="Close">
              <X className="size-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Search
            onPick={(i) => {
              onPick({ id: i.id, name: i.name, brandId: i.brandId });
              onOpenChange(false);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Search({ onPick }: { onPick: (item: FoundItem) => void }) {
  const [words, setWords] = useState("");
  const [found, setFound] = useState<{ words: string; items: FoundItem[]; unread: Kind[] } | { words: string; problem: string } | null>(null);
  useEffect(() => {
    const ended = new AbortController();
    const timer = setTimeout(() => {
      workspaceApi.find(words, { signal: ended.signal }).then(
        ({ items, unread }) => setFound({ words, items, unread }),
        (error: unknown) => ended.signal.aborted || setFound({ words, problem: error instanceof Error ? error.message : "That did not work." })
      );
    }, words === "" ? 0 : 200);
    return () => {
      clearTimeout(timer);
      ended.abort();
    };
  }, [words]);
  return (
    <>
      <input className="field mt-4 shrink-0" type="search" autoFocus aria-label="Find by name or what is in it" placeholder="A carousel, document, graphic, scene…" value={words} maxLength={200} onChange={(e) => setWords(e.target.value)} />
      <div className="-mx-2 mt-3 min-h-0 flex-1 overflow-y-auto" aria-live="polite" aria-busy={found?.words !== words}>
        {found && "problem" in found && <p role="alert" className="px-2 text-[14px] text-alert">{found.problem}</p>}
        {found && "items" in found && found.unread.length > 0 && <p role="alert" className="mb-2 px-2 text-[14px] text-alert">Not everything could be read, so some things may be missing here: {found.unread.map((k) => KIND_WORDS[k]).join(", ")}. Nothing was deleted.</p>}
        {found && "items" in found && (found.items.length === 0 ? found.unread.length === 0 && (
          <p className="px-2 text-[14px] text-graphite">{found.words ? "Nothing matches. Try other words." : "There is nothing here yet."}</p>
        ) : (
          <ul>
            {found.items.map((i) => (
              <li key={i.id}>
                <button type="button" className="w-full rounded-lg px-2 py-2 text-left hover:bg-hover" onClick={() => onPick(i)}>
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate font-semibold">{i.name}</span>
                    <span className="shrink-0 text-[12.5px] text-graphite">{KIND_WORDS[i.kind]}</span>
                  </span>
                  {i.note && <span className="line-clamp-1 text-[13px] text-graphite">{i.note}</span>}
                </button>
              </li>
            ))}
          </ul>
        ))}
      </div>
    </>
  );
}
