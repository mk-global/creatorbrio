"use client";

/**
 * The editing workspace for one production (#150): the story, media and
 * properties beside the player, over the timeline (#499, `WorkspacePanels`),
 * with history and export in the header. It
 * owns the shared workspace (session, playhead, selection, media) and the
 * global shortcuts; every panel reads the workspace and changes the
 * production only through the session.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ListChecks, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { readDirected } from "@/lib/video/studio/director";
import { timelineEndFrame } from "@/lib/video/studio/frames";
import { fullestFrame } from "@/lib/video/studio/motion-library";
import { editRefusalMessage } from "@/lib/video/studio/studio-messages";
import { ExportPanel } from "./ExportPanel";
import { HistoryControls } from "./HistoryControls";
import { useMediaLibrary, usePlayhead, useProductionSession, useStudioApi, WorkspaceProvider, type Workspace } from "./workspace";
import { WorkspacePanels, type PanelTab } from "./WorkspacePanels";

/** True when a key press belongs to a text field rather than to the Studio. */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

const nothing = () => undefined;

export function StudioWorkspace({ productionId, placing = null, clip = null, onPlaced = nothing, onClose, onProgress }: { productionId: string; placing?: string | null; clip?: string | null; onPlaced?: () => void; onClose: () => void; onProgress?: () => void }) {
  const api = useStudioApi();
  const { session, state } = useProductionSession(api, productionId);
  const { media, mediaLoaded, refreshMedia } = useMediaLibrary(api, state);
  const [chosenClipId, choose] = useState<string | null>(clip);
  // The left panel's tab, once the person or a selection chose one; until then the story, or the media of a video without one.
  const [chosenTab, setTab] = useState<PanelTab | null>(placing || clip ? "properties" : null);
  // Selecting a clip opens its properties, except where the person is still placing media, or talks to the assistant about it (#556).
  const [toShow, setToShow] = useState(clip ? { clipId: clip } : null);
  const shown = useRef<object | null>(null);
  const select = useCallback((clipId: string | null, { keepPanel = false, show = false }: { keepPanel?: boolean; show?: boolean } = {}) => {
    choose(clipId);
    setToShow(show && clipId ? { clipId } : null);
    if (clipId && !keepPanel) setTab((tab) => (tab === "assistant" ? tab : "properties"));
  }, []);
  // Progress is offered only for a production Claude (#622) or an automatic run makes; one made by hand has none to show.
  const [hasRun, setHasRun] = useState(false);
  useEffect(() => {
    let current = true;
    Promise.all([readDirected(api, productionId).catch(() => null), api.autopilot(productionId).catch(() => null)]).then(
      ([claude, run]) => current && setHasRun(claude !== null || run !== null),
      () => undefined
    );
    return () => {
      current = false;
    };
  }, [api, productionId]);

  const production = state.view?.production;
  const fps = production?.format.fps ?? 30;
  const plan = state.preview?.preview.ok ? state.preview.preview.plan : null;
  const durationFrames = plan ? plan.durationFrames : production ? timelineEndFrame(production) : 0;
  const { playhead, playheadState } = usePlayhead(fps, durationFrames);

  // A clip that an undo or another writer removed is no longer selected.
  const selectedClipId = chosenClipId && production?.timeline.tracks.some((t) => t.clips.some((c) => c.id === chosenClipId)) ? chosenClipId : null;

  // A graphic that was just placed is shown at its fullest: at its first moment there is nothing to see yet.
  useEffect(() => {
    if (!production || !toShow || shown.current === toShow || selectedClipId !== toShow.clipId || durationFrames === 0) return;
    const frame = fullestFrame(production, selectedClipId);
    if (frame !== null && frame >= durationFrames) return;
    shown.current = toShow;
    if (frame !== null) playhead.seek(frame);
  }, [production, selectedClipId, toShow, durationFrames, playhead]);

  const onKey = useCallback(
    (event: KeyboardEvent) => {
      if (typing(event.target) || event.defaultPrevented) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        void (event.shiftKey ? session.redo() : session.undo());
      } else if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        void session.redo();
      } else if (event.key === " " && !mod) {
        event.preventDefault();
        playhead.toggle();
      }
    },
    [session, playhead]
  );
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  const workspace = useMemo<Workspace | null>(() => {
    if (!state.view || !state.preview) return null;
    return { api, session, state: state as Workspace["state"], playhead, playheadState, selectedClipId, select, media, mediaLoaded, refreshMedia, placing, donePlacing: onPlaced };
  }, [api, session, state, playhead, playheadState, selectedClipId, select, media, mediaLoaded, refreshMedia, placing, onPlaced]);

  if (!workspace) {
    return (
      <div className="m-auto flex flex-col items-center gap-3 text-center">
        <p className="text-sm text-muted-foreground">{state.status === "error" ? state.error?.message : "Opening the production…"}</p>
        {state.status === "error" && (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void session.load()}>
              Try again
            </Button>
            <Button variant="ghost" size="sm" onClick={onClose}>
              Video Studio
            </Button>
          </div>
        )}
      </div>
    );
  }

  const { view, refusal } = workspace.state;
  return (
    <WorkspaceProvider value={workspace}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-surface px-3">
          <Button variant="ghost" size="sm" onClick={onClose} className="gap-1.5 text-muted-foreground">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            Video Studio
          </Button>
          <span className="h-4 w-px bg-border" aria-hidden />
          {/* A long name is cut short with its whole text in a tooltip; the revision and the controls keep their size (#368). */}
          <h1 className="min-w-0 truncate text-sm font-semibold" title={view.production.name}>
            {view.production.name}
          </h1>
          <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground tabular-nums">Revision {view.revision}</span>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {onProgress && hasRun && (
              <Button variant="ghost" size="sm" onClick={onProgress} className="gap-1.5 text-muted-foreground">
                <ListChecks className="h-3.5 w-3.5" aria-hidden />
                Progress
              </Button>
            )}
            <HistoryControls />
            <ExportPanel />
          </div>
        </div>
        {refusal && (
          <div role="alert" className="flex shrink-0 items-start gap-3 border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-foreground">{refusal.summary} was not applied: {editRefusalMessage(refusal)}</p>
              {refusal.issues.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
                  {refusal.issues.slice(0, 5).map((issue, i) => (
                    <li key={i}>{issue.message}</li>
                  ))}
                </ul>
              )}
            </div>
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => session.dismissRefusal()} aria-label="Dismiss">
              <X className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
        )}
        <WorkspacePanels tab={chosenTab ?? ((view.production.storyboard?.scenes.length ?? 0) > 0 || hasRun ? "story" : "media")} onTab={setTab} />
      </div>
    </WorkspaceProvider>
  );
}
