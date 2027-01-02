"use client";

/**
 * The Video Studio page (#150, #498). The address says where the person is,
 * so Back, Forward and a reload keep their place:
 *
 * - `?section=`: one of the Studio's sections (#507), under its own navigation
 *   (`StudioNav.tsx`): the Overview without one, with its three ways to make a
 *   video and the recent productions; `videos`, every production; `library`,
 *   the Media Library, on one collection with `&collection=<id>`; `motion`,
 *   the Creative Library (#528, #608), on one graphic with `&graphic=<id>`; `thumbnails`,
 *   making thumbnails (#614), on one with `&project=` or beginning with a
 *   pattern with `&with=`, and the Thumbnail Library (#609), on one of its views with `&view=` or on one
 *   thing with `&pattern=`, `&reference=` or `&compare=`;
 * - `?create=library`, then `&step=direction`: a video from footage;
 *   `?create=topic`: a video from a topic; `?create=blank`: a blank timeline;
 * - `?production=<id>`: one production, on its progress (`&view=progress`) or
 *   in the editor (`&view=edit`). The progress of a video Claude makes is the
 *   conversation with it (#622), that of an older one its automatic run.
 *   Without a view, a video Claude makes, and a production whose automatic
 *   run is working or has no rendered draft, opens on its progress. In the
 *   editor, `&place=<id>` brings a graphic to place in it,
 *   and `&clip=<id>` opens it on a clip.
 *
 * What the person has entered while making a video is kept for the tab
 * (`creation-prefs.ts`), so going back loses nothing. It opens without
 * pairing or a key: the server treats a request from this app's own pages on
 * this computer as the person (#493). The page needs no Claude CLI.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2, MonitorSmartphone, TriangleAlert } from "lucide-react";

import { clearDraft, readDraft, writeDraft, type CreationDraft } from "@/lib/video/studio/creation-prefs";
import { readDirected } from "@/lib/video/studio/director";
import { draftRendered } from "@/lib/video/studio/generation-stages";
import { BlankScreen } from "./create/BlankScreen";
import type { CreationRoute } from "./create/choices";
import { DirectionScreen } from "./create/DirectionScreen";
import { GenerationView } from "./create/GenerationView";
import { LibraryScreen } from "./create/LibraryScreen";
import { MyVideos } from "./create/MyVideos";
import { StudioHome } from "./create/StudioHome";
import { DirectedView } from "./director/DirectedView";
import { MediaLibrary } from "./library/MediaLibrary";
import { MotionLibrary } from "./motion/MotionLibrary";
import { ThumbnailLibrary, VIEWS, type ThumbnailPlace } from "./thumbnails/ThumbnailLibrary";
import { sectionOf, StudioNav, type StudioSection } from "./StudioNav";
import { StudioWorkspace } from "./StudioWorkspace";
import { useStudioApi } from "./workspace";

type Place = Record<string, string>;

export function StudioApp() {
  // Footage still being added when its dialog was closed: a refusal is told wherever in the Studio the person is by then.
  const [notAdded, setNotAdded] = useState<string | null>(null);
  // And when it was added, whichever library page is open by then reads again.
  const [added, setAdded] = useState(0);
  const onAddedAway = useCallback(() => setAdded((n) => n + 1), []);
  return (
    <>
      <Screens onNotAdded={setNotAdded} added={added} onAddedAway={onAddedAway} />
      {notAdded && (
        <div role="alert" className="fixed inset-x-4 bottom-20 z-[70] mx-auto flex max-w-[560px] items-start gap-3 rounded-[12px] bg-sheet p-4 text-[14px] text-ink shadow-[0_24px_60px_-20px_color-mix(in_srgb,var(--color-ink)_50%,transparent),inset_0_0_0_1px_var(--color-rule-strong)] md:bottom-6">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-alert" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">The footage was not added</span>
            {notAdded}
          </span>
          <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={() => setNotAdded(null)}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

function Screens({ onNotAdded, added, onAddedAway }: { onNotAdded: (message: string) => void; added: number; onAddedAway: () => void }) {
  const params = useSearchParams();
  const productionId = params.get("production");
  const view = params.get("view");
  const create = params.get("create");
  const step = params.get("step");
  const section = sectionOf(params.get("section"));

  // Every move is a history entry; `replace` corrects the address without one (a view decided for the person).
  const go = useCallback((place: Place, replace = false) => {
    const url = new URL(window.location.href);
    url.search = new URLSearchParams(place).toString();
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }, []);
  const home = useCallback(() => go({}), [go]);
  const openProduction = useCallback((id: string, as?: "edit" | "progress") => go(as ? { production: id, view: as } : { production: id }), [go]);

  const openSection = useCallback((id: StudioSection) => go(id === "overview" ? {} : { section: id }), [go]);
  const openLibrary = useCallback((collectionId: string | null) => go(collectionId ? { section: "library", collection: collectionId } : { section: "library" }), [go]);
  // The collection a person was managing is the one its footage step opens on; the videos the person chose in it are kept.
  const makeFrom = useCallback(
    (collectionId: string) => {
      const draft = readDraft("source");
      if (draft.collectionId !== collectionId || !draft.picked) writeDraft({ ...draft, collectionId, mediaIds: [], picked: false });
      go({ create: "library" });
    },
    [go]
  );

  const wide = useWideScreen();
  const placed = useCallback(() => productionId && go({ production: productionId, view: "edit" }, true), [go, productionId]);
  const chooseView = useCallback((as: "edit" | "progress") => productionId && go({ production: productionId, view: as }, true), [go, productionId]);

  if (productionId) {
    if (view === "progress") return <Progress key={productionId} productionId={productionId} onHome={home} onOpenEditor={() => openProduction(productionId, "edit")} onNoRun={() => chooseView("edit")} />;
    if (view === "edit") {
      if (!wide) return <NarrowNotice onHome={home} />;
      return <StudioWorkspace key={productionId} productionId={productionId} onClose={home} placing={params.get("place")} clip={params.get("clip")} onPlaced={placed} onProgress={() => openProduction(productionId, "progress")} />;
    }
    return <ChooseView key={productionId} productionId={productionId} onChosen={chooseView} />;
  }

  if (create === "library" || create === "topic") return <Creation key={create} kind={create === "library" ? "source" : "topic"} step={step} added={added} go={go} onManage={openLibrary} onStarted={(id) => openProduction(id, "progress")} />;
  if (create === "blank") return <BlankScreen onBack={home} onCreated={(id) => openProduction(id, "edit")} />;

  const make = (route: CreationRoute) => go({ create: route });
  return (
    <>
      <StudioNav current={section} onSection={openSection} onCreate={make} />
      {section === "overview" && <StudioHome onCreate={make} onOpen={(id) => openProduction(id)} onViewAll={() => openSection("videos")} />}
      {section === "videos" && <MyVideos onOpen={(id) => openProduction(id)} />}
      {section === "library" && <MediaLibrary collectionId={params.get("collection")} onOpen={openLibrary} onMakeVideo={makeFrom} onNotAdded={onNotAdded} added={added} onAddedAway={onAddedAway} />}
      {section === "motion" && (
        <MotionLibrary
          graphicId={params.get("graphic")}
          learnFrom={params.get("learn")}
          learnAtUs={/^\d{1,6}$/.test(params.get("at") ?? "") ? Number(params.get("at")) * 1e6 : null}
          learnAnimation={params.get("animation")}
          onLearn={(id, { replace, atUs, animationId } = {}) => go({ section: "motion", learn: id, ...(atUs ? { at: String(Math.floor(atUs / 1e6)) } : {}), ...(animationId ? { animation: animationId } : {}) }, replace)}
          researchId={params.get("research")}
          onResearch={(id, replace) => go({ section: "motion", research: id }, replace)}
          onOpen={(id) => go(id ? { section: "motion", graphic: id } : { section: "motion" })}
          onOpenVideo={(id, on) => go({ production: id, view: "edit", ...on })}
        />
      )}
      {section === "thumbnails" && <ThumbnailLibrary place={thumbnailPlace(params)} onOpen={(place) => go({ section: "thumbnails", ...("view" in place && place.view === "make" && !place.with ? {} : place) })} />}
    </>
  );
}

/** What of the Thumbnails section an address opens; making one unless it names something. */
function thumbnailPlace(params: { get(name: string): string | null }): ThumbnailPlace {
  for (const kind of ["project", "pattern", "reference", "compare"] as const) {
    const id = params.get(kind);
    if (id) return { [kind]: id } as ThumbnailPlace;
  }
  const view = VIEWS.find((v) => v === params.get("view"));
  return view ? { view } : { view: "make", with: params.get("with") ?? undefined };
}

/** Making a video from footage or a topic: the draft kept for the tab, and its screens in order. */
function Creation({ kind, step, added, go, onManage, onStarted }: { kind: "source" | "topic"; step: string | null; added: number; go: (place: Place, replace?: boolean) => void; onManage: (collectionId: string | null) => void; onStarted: (id: string) => void }) {
  // The page renders only in the browser (it reads the address under a Suspense boundary), so the tab's draft is read at once.
  const [draft, setDraft] = useState<CreationDraft>(() => readDraft(kind));
  const change = useCallback((next: CreationDraft) => {
    setDraft(next);
    writeDraft(next);
  }, []);
  if (kind === "source" && step !== "direction") {
    return <LibraryScreen added={added} draft={draft} onChange={change} onBack={() => go({})} onContinue={() => go({ create: "library", step: "direction" })} onManage={onManage} />;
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

/** The progress of a production: the conversation when Claude makes it (#622), else its automatic run. */
function Progress({ productionId, onHome, onOpenEditor, onNoRun }: { productionId: string; onHome: () => void; onOpenEditor: () => void; onNoRun: () => void }) {
  const api = useStudioApi();
  const [directed, setDirected] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    readDirected(api, productionId).then(
      (view) => current && setDirected(view !== null),
      // The view itself says what went wrong and offers the way back.
      () => current && setDirected(false)
    );
    return () => {
      current = false;
    };
  }, [api, productionId]);
  if (directed === null) return <Opening />;
  return directed ? <DirectedView productionId={productionId} onHome={onHome} onOpenEditor={onOpenEditor} /> : <GenerationView productionId={productionId} onHome={onHome} onOpenEditor={onOpenEditor} onNoRun={onNoRun} />;
}

/** A production opened without a view: its progress while it is made by Claude, or while its run works or has no rendered draft, else the editor. */
function ChooseView({ productionId, onChosen }: { productionId: string; onChosen: (view: "edit" | "progress") => void }) {
  const api = useStudioApi();
  useEffect(() => {
    let current = true;
    const directed = readDirected(api, productionId).catch(() => null);
    Promise.all([directed, api.autopilot(productionId).catch(() => null)]).then(
      ([claude, run]) => current && onChosen(claude?.brief.task === "make" || (run && (run.active || run.state === "running" || !draftRendered(run))) ? "progress" : "edit"),
      () => current && onChosen("edit")
    );
    return () => {
      current = false;
    };
  }, [api, productionId, onChosen]);
  return <Opening />;
}

function Opening() {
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
