"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useStudioStatus } from "@/components/app/useStudioStatus";
import { editedPhrase } from "@/lib/relative-time";

/** Home's Video Studio panel: honest about what exists, and the recent videos. */
export function StudioPanel() {
  const status = useStudioStatus();
  const productions = status.state === "ready" ? status.productions.flatMap((p) => (p.status === "ok" ? [p] : [])) : [];
  return (
    <section aria-labelledby="home-studio" className="panel flex flex-col p-5 sm:p-7">
      <h2 id="home-studio" className="type-section flex flex-wrap items-center gap-2">
        Video Studio <span className="tag tag-early">Early</span>
      </h2>
      <p className="mt-1 text-[14px] text-graphite">Make a narrated video from your footage or a topic, or cut one by hand on a timeline.</p>
      {status.state === "ready" ? (
        <>
          <h3 className="mt-5 text-[13px] text-graphite">Recent productions</h3>
          {productions.length === 0 ? (
            <p className="mt-2 text-[14px]">No productions yet. Start one in the Studio.</p>
          ) : (
            <ul className="mt-1 divide-y divide-rule">
              {productions.slice(0, 3).map((v) => (
                <li key={v.productionId}>
                  <Link
                    href={`/studio?production=${encodeURIComponent(v.productionId)}`}
                    className="-mx-2 flex min-h-12 items-center gap-3 rounded-md px-2 py-2 hover:bg-ground"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-semibold">{v.name}</span>
                      <span className="num block text-[13px] text-graphite">Edited {editedPhrase(v.updatedAt)}</span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-graphite" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-auto pt-4">
            <Link href="/studio" className="btn btn-quiet btn-sm">
              All productions
            </Link>
          </div>
        </>
      ) : (
        <>
          <p className="mt-5 text-[14px]">Choose footage from your library or a topic, give your creative direction, and review, edit and export the MP4 for YouTube or Reels.</p>
          <div className="mt-auto pt-5">
            {status.state === "unreachable" && <p className="text-[14px] text-graphite">The Studio didn&apos;t answer. It may still be starting.</p>}
            <Link href="/studio" className="btn btn-quiet btn-sm mt-3">
              Open the Studio
            </Link>
          </div>
        </>
      )}
    </section>
  );
}
