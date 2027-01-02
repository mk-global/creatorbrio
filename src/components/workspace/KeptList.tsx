"use client";

/** The documents and pictures there are (#630), found by their name or by what is in them, the newest first. */
import Link from "next/link";
import { useEffect, useState } from "react";
import { FileText, Search } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { PageNotice } from "@/components/app/PageNotice";
import { brandDisplayName } from "@/lib/brand-display";
import { editedPhrase } from "@/lib/relative-time";
import { pictureUrl, workspaceApi, type FoundItem } from "@/lib/workspace/client";
import { DOCUMENT_WORDS, KIND_WORDS } from "@/lib/workspace/words";
import type { Kind } from "@/lib/workspace/types";
import { useFresh } from "./useFresh";

const SHOWN = ["all", "document", "picture"] as const;
type Shown = (typeof SHOWN)[number];
const WORDS: Record<Shown, string> = { all: "All", document: "Documents", picture: "Pictures" };
const STEP = 100;

type Read = { of: string; items: FoundItem[]; count: number; unread: Kind[] } | { of: string; problem: string };

export function KeptList() {
  const { brands } = useApp();
  const [words, setWords] = useState("");
  const [shown, setShown] = useState<Shown>("all");
  const [limit, setLimit] = useState(STEP);
  const [again, setAgain] = useState(0);
  const [read, setRead] = useState<Read | null>(null);
  const fresh = useFresh();
  const of = `${shown} ${words.trim()}`;
  useEffect(() => {
    const ended = new AbortController();
    const timer = setTimeout(() => {
      workspaceApi.find(words, { kinds: shown === "all" ? ["document", "picture"] : [shown], limit, signal: ended.signal }).then(
        ({ items, of: count, unread }) => setRead({ of, items, count, unread }),
        (error: unknown) => ended.signal.aborted || setRead((now) => (now && "items" in now && now.of === of ? now : { of, problem: error instanceof Error ? error.message : "That did not work." }))
      );
    }, 150);
    return () => {
      clearTimeout(timer);
      ended.abort();
    };
  }, [words, shown, limit, of, fresh, again]);

  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1 sm:max-w-[360px]">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-graphite" aria-hidden="true" />
          <input type="search" className="field pl-10" aria-label="Find by name or by what is in it" placeholder="Search names and words" value={words} maxLength={200} onChange={(e) => setWords(e.target.value)} />
        </div>
        <div role="group" aria-label="What to show" className="inline-flex self-start rounded-lg bg-hover p-1">
          {SHOWN.map((s) => (
            <button key={s} type="button" aria-pressed={shown === s} onClick={() => setShown(s)} className={`h-8 rounded-md px-3 text-[13.5px] font-medium ${shown === s ? "bg-sheet shadow-[0_1px_2px_color-mix(in_srgb,var(--color-ink)_15%,transparent)]" : "text-graphite"}`}>
              {WORDS[s]}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-6" aria-busy={read?.of !== of}>
        {read === null ? (
          <p className="text-graphite">Reading what there is…</p>
        ) : "problem" in read ? (
          <PageNotice tone="alert" title="This couldn't be read" action={<button type="button" className="btn btn-quiet btn-sm" onClick={() => setAgain((n) => n + 1)}>Try again</button>}>
            {read.problem} Nothing was deleted.
          </PageNotice>
        ) : read.unread.length > 0 && read.items.length === 0 ? (
          <Unread kinds={read.unread} onRetry={() => setAgain((n) => n + 1)} />
        ) : read.items.length > 0 ? (
          <>
            {read.unread.length > 0 && <div className="mb-4"><Unread kinds={read.unread} onRetry={() => setAgain((n) => n + 1)} /></div>}
            <ul className="divide-y divide-rule overflow-hidden rounded-[14px] bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule)]">
              {read.items.map((i) => (
                <Row key={i.id} item={i} brand={brands.find((b) => b.id === i.brandId)} />
              ))}
            </ul>
            {read.count > read.items.length && (
              <div className="mt-4 flex items-center gap-3">
                <span className="text-[13.5px] text-graphite">{read.items.length} of {read.count}</span>
                {limit < 500 ? <button type="button" className="btn btn-quiet btn-sm" onClick={() => setLimit((n) => n + STEP)}>Show more</button> : <span className="text-[13.5px] text-graphite">Search to find the others.</span>}
              </div>
            )}
          </>
        ) : words.trim() || shown !== "all" ? (
          <p className="text-graphite">{words.trim() ? "Nothing matches. Try other words." : `There are no ${WORDS[shown].toLowerCase()} yet.`}</p>
        ) : (
          <div className="max-w-[640px] rounded-[14px] bg-blush p-6 sm:p-8">
            <h2 className="type-section">Nothing here yet</h2>
            <p className="mt-2 text-graphite">Scripts, notes, research and pictures that Claude saves for you are kept here. You can read them, change them and go back to earlier versions.</p>
            <Link href="/claude" className="btn btn-quiet mt-5">Start with Claude</Link>
          </div>
        )}
      </div>
    </div>
  );
}

const Unread = ({ kinds, onRetry }: { kinds: readonly Kind[]; onRetry: () => void }) => (
  <PageNotice tone="alert" title={kinds.length > 1 ? "Your documents and pictures couldn't be read" : kinds[0] === "picture" ? "Your pictures couldn't be read" : "Your documents couldn't be read"} action={<button type="button" className="btn btn-quiet btn-sm" onClick={onRetry}>Try again</button>}>
    Nothing was deleted. Some may be missing here until they can be read again.
  </PageNotice>
);

function Row({ item, brand }: { item: FoundItem; brand: Parameters<typeof brandDisplayName>[0] }) {
  const [broken, setBroken] = useState(false);
  // A document's note begins with its type.
  const [, type, text] = (item.kind === "document" && /^(\w+): ([\s\S]*)$/.exec(item.note)) || ["", "", item.note];
  return (
    <li>
      <Link href={`/projects/documents?item=${encodeURIComponent(item.id)}`} className="flex items-center gap-4 px-4 py-3 hover:bg-ground">
        <span className="flex h-12 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-hover text-graphite">
          {item.kind === "picture" && !broken ? (
            // eslint-disable-next-line @next/next/no-img-element -- drawn by this app for this page
            <img src={pictureUrl(item.id, "1")} alt="" loading="lazy" className="size-full object-cover" onError={() => setBroken(true)} />
          ) : (
            <FileText className="size-5" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{item.name}</span>
          <span className="line-clamp-1 text-[13.5px] break-words text-graphite">{text}</span>
        </span>
        <span className="hidden shrink-0 text-right text-[13px] text-graphite sm:block">
          <span className="block">{(type && DOCUMENT_WORDS[type]) || KIND_WORDS[item.kind]}{brand ? `, ${brandDisplayName(brand)}` : ""}</span>
          {item.at && <span className="num block">{editedPhrase(item.at)}</span>}
        </span>
      </Link>
    </li>
  );
}
