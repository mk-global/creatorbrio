"use client";

/**
 * A collection's AI scene summaries in Media Library (#507): the existing paid
 * run (#419), started only by a person who typed a limit and confirmed it. The
 * limit covers everything scene summaries ever spend here, all collections
 * together, so the panel always says what is spent already.
 */
import { useState, type FormEvent } from "react";
import { Loader2, Sparkles } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StudioApiError } from "@/lib/video/studio/api";
import { CALL_CAP_USD, dollars, MAX_CAP_USD, readCap, runSummary, sceneCounts } from "@/lib/video/studio/scene-summaries";
import { scenesErrorMessage } from "@/lib/video/studio/studio-messages";
import type { CollectionScenesView } from "@/lib/video/studio/types";
import { useStudioApi } from "../workspace";

export function ScenesPanel({ collectionId, ready, scenes, onStarted }: { collectionId: string; ready: boolean; scenes: CollectionScenesView | null; onStarted: () => void }) {
  const api = useStudioApi();
  const [typed, setTyped] = useState("");
  const [asking, setAsking] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spent = scenes?.spentUsd ?? null;
  const counts = scenes ? sceneCounts(scenes) : null;
  const running = scenes?.run?.state === "running";
  const summary = scenes ? runSummary(scenes) : null;

  function ask(event: FormEvent) {
    event.preventDefault();
    if (spent === null) return;
    const read = readCap(typed, spent);
    setError("problem" in read ? read.problem : null);
    if ("cap" in read) setAsking(read.cap);
  }

  async function start(cap: number) {
    setSending(true);
    try {
      await api.startScenes(collectionId, cap);
      setTyped("");
      onStarted();
    } catch (e) {
      setError(scenesErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel p-5" aria-labelledby="scenes-title">
      <h2 id="scenes-title" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
        {running ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> : <Sparkles className="size-4 shrink-0" aria-hidden />}
        AI scene summaries
      </h2>
      <p className="mt-1 text-[14px] text-graphite">Optional and paid. Claude describes each scene, which helps a video find the right footage.</p>
      {!counts || counts.indexed === 0 ? (
        <p className="mt-3 text-[14px] text-graphite">{ready && !counts ? "Reading what is summarised\u2026" : "Available once a video with dialogue is indexed."}</p>
      ) : (
        <>
          <p className="mt-3 text-[14px] text-ink" role="status">
            {running ? summary : `${counts.summarised} of ${counts.indexed} indexed ${counts.indexed === 1 ? "video has" : "videos have"} summaries.`}
          </p>
          {!running && summary && <p className="mt-1 text-[13px] text-graphite">{summary}</p>}
          {!running && counts.cutShort > 0 && (
            <p className="mt-2 text-[13px] text-graphite">{counts.cutShort === 1 ? "The call for 1 video was" : `The calls for ${counts.cutShort} videos were`} cut short and may have been charged, so each counts as {dollars(CALL_CAP_USD)}. The next start only clears that; start once more to summarise {counts.cutShort === 1 ? "it" : "them"}.</p>
          )}
          {spent === null && <p className="mt-2 text-[14px] text-alert">The record of what was spent cannot be read, so none can be started.</p>}
          {!running && spent !== null && counts.left > 0 && spent + CALL_CAP_USD > MAX_CAP_USD && (
            <p className="mt-2 text-[14px] text-graphite">
              {dollars(spent)} is spent, and scene summaries stop at {dollars(MAX_CAP_USD)} on this computer, so no more can be started.
            </p>
          )}
          {!running && spent !== null && counts.left > 0 && spent + CALL_CAP_USD <= MAX_CAP_USD && (
            <form onSubmit={ask} noValidate className="mt-4">
              <label htmlFor="scenes-cap" className="mb-1.5 block text-[13px] font-semibold text-graphite">
                Spending limit, in US dollars
              </label>
              <div className="flex gap-2">
                <input id="scenes-cap" inputMode="decimal" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} aria-describedby="scenes-cap-hint" className="field meta h-9 min-w-0 flex-1 px-3" />
                <button type="submit" className="btn btn-quiet btn-sm h-9" disabled={sending}>
                  {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  Start
                </button>
              </div>
              <p id="scenes-cap-hint" className="mt-2 text-[13px] text-graphite">
                {dollars(spent)} spent so far. The limit covers every scene summary ever made on this computer, that amount included. Each video is planned at up to {dollars(CALL_CAP_USD)}, but one can cost more, so the total can end a little past the limit.
              </p>
            </form>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 text-[14px] text-alert">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title="Start paid scene summaries?"
        description={`${counts?.left === 1 ? "1 video has" : `${counts?.left ?? 0} videos have`} no summary yet. The limit leaves ${dollars(Math.max(0, (asking ?? 0) - (spent ?? 0)))} to spend on your Claude account, and the last video can go past it. Videos the limit has no room for are left out.`}
        confirmLabel="Start and spend"
        onConfirm={() => asking !== null && void start(asking)}
      />
    </section>
  );
}
