"use client";

/**
 * The Video Studio page (#150, #498). The address says where the person is,
 * so Back, Forward and a reload keep their place:
 *
 * - no parameter: the Studio home, with its three ways to make a video and
 *   the recent productions;
 * - `?create=library`, then `&step=direction`: a video from footage;
 *   `?create=topic`: a video from a topic; `?create=blank`: a blank timeline;
 * - `?production=<id>`: one production, on its progress (`&view=progress`) or
 *   in the editor (`&view=edit`). Without a view, a production whose automatic
 *   run is working or has no rendered draft opens on its progress.
 *
 * What the person has entered while making a video is kept for the tab
 * (`creation-prefs.ts`), so going back loses nothing. It opens without
 * pairing or a key: the server treats a request from this app's own pages on
 * this computer as the person (#493). The page needs no Claude CLI.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, MonitorSmartphone } from "lucide-react";

import { clearDraft, readDraft, writeDraft, type CreationDraft } from "@/lib/video/studio/creation-prefs";
import { draftRendered } from "@/lib/video/studio/generation-stages";
import { BlankScreen } from "./create/BlankScreen";
import { DirectionScreen } from "./create/DirectionScreen";
import { GenerationView } from "./create/GenerationView";
import { LibraryScreen } from "./create/LibraryScreen";
import { StudioHome, type CreationRoute } from "./create/StudioHome";
import { StudioWorkspace } from "./StudioWorkspace";
import { useStudioApi } from "./workspace";

type Place = Record<string, string>;

export function StudioApp() {
  const params = useSearchParams();
  const productionId = params.get("production");
  const view = params.get("view");
  const create = params.get("create");
  const step = params.get("step");

  // Every move is a history entry; `replace` corrects the address without one (a view decided for the person).
  const go = useCallback((place: Place, replace = false) => {
    const url = new URL(window.location.href);
    url.search = new URLSearchParams(place).toString();
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }, []);
  const home = useCallback(() => go({}), [go]);
  const openProduction = useCallback((id: string, as?: "edit" | "progress") => go(as ? { production: id, view: as } : { production: id }), [go]);

  const wide = useWideScreen();
  const chooseView = useCallback((as: "edit" | "progress") => productionId && go({ production: productionId, view: as }, true), [go, productionId]);

  if (productionId) {
    if (view === "progress") return <GenerationView key={productionId} productionId={productionId} onHome={home} onOpenEditor={() => openProduction(productionId, "edit")} onNoRun={() => chooseView("edit")} />;
    if (view === "edit") {
      if (!wide) return <NarrowNotice onHome={home} />;
      return <StudioWorkspace key={productionId} productionId={productionId} onClose={home} onProgress={() => openProduction(productionId, "progress")} />;
    }
    return <ChooseView key={productionId} productionId={productionId} onChosen={chooseView} />;
  }

  if (create === "library" || create === "topic") return <Creation key={create} kind={create === "library" ? "source" : "topic"} step={step} go={go} onStarted={(id) => openProduction(id, "progress")} />;
  if (create === "blank") return <BlankScreen onBack={home} onCreated={(id) => openProduction(id, "edit")} />;

  return <StudioHome onCreate={(route: CreationRoute) => go({ create: route })} onOpen={(id) => openProduction(id)} />;
}

/** Making a video from footage or a topic: the draft kept for the tab, and its screens in order. */
function Creation({ kind, step, go, onStarted }: { kind: "source" | "topic"; step: string | null; go: (place: Place, replace?: boolean) => void; onStarted: (id: string) => void }) {
  // The page renders only in the browser (it reads the address under a Suspense boundary), so the tab's draft is read at once.
  const [draft, setDraft] = useState<CreationDraft>(() => readDraft(kind));
  const change = useCallback((next: CreationDraft) => {
    setDraft(next);
    writeDraft(next);
  }, []);
  if (kind === "source" && step !== "direction") {
    return <LibraryScreen draft={draft} onChange={change} onBack={() => go({})} onContinue={() => go({ create: "library", step: "direction" })} />;
  }
  return (
    <DirectionScreen
      draft={draft}
      onChange={change}
      onBack={() => go(kind === "source" ? { create: "library" } : {})}
      onStarted={(id) => {
        clearDraft();
        onStarted(id);
      }}
    />
  );
}

/** A production opened without a view: its progress while its run works or has no rendered draft, else the editor. */
function ChooseView({ productionId, onChosen }: { productionId: string; onChosen: (view: "edit" | "progress") => void }) {
  const api = useStudioApi();
  useEffect(() => {
    let current = true;
    api.autopilot(productionId).then(
      (run) => current && onChosen(run && (run.active || run.state === "running" || !draftRendered(run)) ? "progress" : "edit"),
      () => current && onChosen("edit")
    );
    return () => {
      current = false;
    };
  }, [api, productionId, onChosen]);
  return (
    <p className="m-auto flex items-center gap-2 text-[15px] text-graphite">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      Opening the video…
    </p>
  );
}

function NarrowNotice({ onHome }: { onHome: () => void }) {
  return (
    <div className="m-auto flex max-w-lg flex-col items-start gap-3 px-6">
      <p className="flex items-start gap-2 text-graphite">
        <MonitorSmartphone className="mt-0.5 size-4 shrink-0" aria-hidden />
        The editor needs a larger screen. Open this video on a computer or a tablet held sideways.
      </p>
      <button type="button" className="btn btn-quiet btn-sm" onClick={onHome}>
        Video Studio
      </button>
    </div>
  );
}

/** Whether the window is at least 768 px wide, the Studio editor's minimum. */
function useWideScreen(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(min-width: 48rem)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(min-width: 48rem)").matches,
    () => true
  );
}
