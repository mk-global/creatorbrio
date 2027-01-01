"use client";

/** The collections being studied, and the ones there are (#609): how far, what came of them, and what was left out and why. */
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { effortOf, leftOutSaid, outcomeOf, stageOf } from "@/lib/video/studio/thumbnails";
import type { Source } from "@/lib/video/thumbnails/types";
import { AskVideo } from "./AskVideo";
import type { Thumbnails } from "./useThumbnails";

const KINDS: Record<Source["kind"], string> = { videos: "Videos", channel: "Channel", pictures: "Pictures", folder: "Folder", video_file: "Video file", research: "Research" };

export function SourceList({ sources, thumbnails, onShow, onLessons, label }: { sources: readonly Source[]; thumbnails: Thumbnails; onShow: (sourceId: string) => void; onLessons: (sourceId: string) => void; label: string }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState<Source | null>(null);
  if (sources.length === 0) return null;
  return (
    <>
      <ul className="space-y-3" aria-label={label}>
        {sources.map((s) => {
          const going = s.status === "running";
          return (
            <li key={s.id} className="panel px-5 py-4">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                <div className="min-w-0 flex-1 basis-[280px]">
                  <p className="line-clamp-2 text-[15px] font-semibold break-words text-ink">{s.name}</p>
                  {s.wish && s.wish !== s.name && <p className="mt-0.5 line-clamp-2 text-[14px] break-words text-ink">&ldquo;{s.wish}&rdquo;</p>}
                  <p className="mt-0.5 flex items-center gap-2 text-[14px] text-graphite" role={going ? "status" : undefined}>
                    {going && <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />}
                    <span>
                      {going ? `${stageOf(s)}${s.found > 0 ? ` · ${(s.studied + s.known).toLocaleString("en-US")} of ${s.found.toLocaleString("en-US")} known` : ""}` : `${KINDS[s.kind]} · ${outcomeOf(s)}`}
                    </span>
                  </p>
                  {s.note && <p className="mt-1.5 text-[14px] text-graphite">{s.note}</p>}
                  {s.error && <p className="mt-1.5 text-[14px] text-alert">{s.error.message}</p>}
                  {!going && (s.leftOut.length > 0 || s.usage.calls > 0) && (
                    <details className="mt-1.5 text-[13px] text-graphite">
                      <summary className="cursor-pointer font-medium text-ink">{s.leftOut.length > 0 ? "What was left out, and what it took" : "What it took"}</summary>
                      {s.leftOut.length > 0 && (
                        <ul className="mt-2 list-disc space-y-1 pl-5">
                          {s.leftOut.map((l, i) => (
                            <li key={i} className="break-words">
                              {leftOutSaid(l)}
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="mt-2">{effortOf(s)}</p>
                    </details>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {s.found > 0 && (
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => onShow(s.id)}>
                      Show them
                    </button>
                  )}
                  {!!s.lessons && (
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => onLessons(s.id)}>
                      Lessons
                    </button>
                  )}
                  {s.status === "done" && s.viewing && asking !== s.id && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsking(s.id)}>
                      Ask it something else
                    </button>
                  )}
                  {going && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void thumbnails.act((c) => c.control(s.id, "stop"))}>
                      Stop
                    </button>
                  )}
                  {(s.status === "stopped" || s.status === "failed") && (
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void thumbnails.act((c) => c.control(s.id, "go_on"))}>
                      {s.found > 0 ? "Go on" : "Try again"}
                    </button>
                  )}
                  {s.status === "done" && !!s.unstudied && (
                    <button type="button" className="btn btn-primary btn-sm" title="Only the ones that could not be studied" onClick={() => void thumbnails.act((c) => c.control(s.id, "go_on"))}>
                      Try them again
                    </button>
                  )}
                  {s.status === "done" && ["channel", "folder", "research"].includes(s.kind) && (
                    <button type="button" className="btn btn-ghost btn-sm" title="Only what is new is studied" onClick={() => void thumbnails.act((c) => c.control(s.id, "look_again"))}>
                      Look for new ones
                    </button>
                  )}
                  {!going && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => (s.found > 0 || s.lessons ? setForgetting(s) : void thumbnails.act((c) => c.forgetSource(s.id)))}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
              {asking === s.id && <AskVideo sourceId={s.id} thumbnails={thumbnails} onClose={() => setAsking(null)} />}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={forgetting !== null}
        onOpenChange={(open) => !open && setForgetting(null)}
        title={`Remove ${forgetting?.name ?? ""} from the list?`}
        description="Its references and lessons, and everything learned from them, stay in the library. Only the entry in this list goes."
        confirmLabel="Remove from the list"
        onConfirm={() => {
          const { id } = forgetting!;
          setForgetting(null);
          void thumbnails.act((c) => c.forgetSource(id));
        }}
      />
    </>
  );
}
