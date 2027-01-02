"use client";

/** Every state something had in CreatorBrio (#630), who made it and why, and going back to one. Going back is a new state, so nothing is lost by it. */
import { useEffect, useState } from "react";

import { editedPhrase } from "@/lib/relative-time";
import type { Entry } from "@/lib/workspace/history";
import { workspaceApi } from "@/lib/workspace/client";

export function Versions({ id, version, onRestored }: { id: string; version: string; onRestored: () => void }) {
  const [read, setRead] = useState<{ versions: Entry[]; of: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const ended = new AbortController();
    workspaceApi.versions(id, ended.signal).then(
      (v) => setRead({ versions: v.versions, of: v.version }),
      (error: unknown) => ended.signal.aborted || setProblem(error instanceof Error ? error.message : "The versions could not be read.")
    );
    return () => ended.abort();
  }, [id, version]);
  const restore = async (to: string) => {
    setBusy(to);
    setProblem(null);
    try {
      await workspaceApi.restore(id, to);
      onRestored();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="text-[13.5px]">
      {problem && <p role="alert" className="mb-2 text-alert">{problem}</p>}
      {read === null ? (
        !problem && <p className="text-graphite">Reading the versions…</p>
      ) : read.versions.length === 0 ? (
        <p className="text-graphite">There is only the version you see.</p>
      ) : (
        <ol className="divide-y divide-rule" aria-label="Versions, the newest first">
          {read.versions.map((v, i) => {
            const now = v.version === read.of && read.versions.findIndex((x) => x.version === read.of) === i;
            return (
              <li key={`${v.version}-${v.at}`} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block break-words">{v.reason || "Saved"}</span>
                  <span className="block truncate text-[12.5px] text-graphite">{v.by === "you" ? "You" : v.by}, {editedPhrase(v.at)}</span>
                </span>
                {now ? <span className="tag tag-neutral">Now</span> : (
                  <button type="button" className="btn btn-quiet btn-sm shrink-0" disabled={busy !== null} onClick={() => void restore(v.version)}>
                    {busy === v.version ? "Going back…" : "Go back to this"}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
