"use client";

/**
 * The Video Studio page (#150): the production list, then the workspace. It
 * opens without pairing or a key: the server treats a request from this app's
 * own pages on this computer as the person (#493). The open production is kept in the address (`?production=`), so
 * a reload, or a server restart, reopens it where the person left off. The
 * page needs no Claude CLI or AI provider.
 */
import { useCallback, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { MonitorSmartphone } from "lucide-react";

import { ProductionPicker } from "./ProductionPicker";
import { StudioWorkspace } from "./StudioWorkspace";

export function StudioApp() {
  // The open production is the URL's `?production=`, read through the router:
  // a link from Home, Back and Forward, and the pushes below all update it.
  // Reading window.location at first render missed client-side navigation
  // from Home, which writes the URL only after the page renders (#175).
  const productionId = useSearchParams().get("production");

  const open = useCallback((id: string | null) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("production", id);
    else url.searchParams.delete("production");
    window.history.pushState(null, "", url);
  }, []);

  const wide = useWideScreen();
  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="type-title">Video Studio</h1>
        <span className="tag tag-early h-6 px-2.5 text-[13px]">Early</span>
      </div>
    </div>
  );

  // An open production is a workspace that fills the window; it needs a wide
  // screen (#175, docs/architecture/app-shell.md).
  if (productionId && wide) {
    return <StudioWorkspace key={productionId} productionId={productionId} onClose={() => open(null)} />;
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1240px] px-4 pt-6 pb-10 sm:px-6 md:px-10 md:pt-10 xl:px-12">
        {header}
        <p className="mt-2 max-w-[62ch] text-[17px] text-ink/85">
          Make a video from one instruction, or edit one by hand: bring in your clips and music, cut them on a timeline, add titles and captions, and export an MP4.
        </p>
        {productionId && !wide && (
          <div className="mt-10 flex max-w-lg flex-col items-start gap-3">
            <p className="flex items-start gap-2 text-graphite">
              <MonitorSmartphone className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              The timeline needs a larger screen. Open this production on a computer or a tablet held sideways.
            </p>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => open(null)}>
              All productions
            </button>
          </div>
        )}
        {!productionId && (
          <div className="mt-6">
            <ProductionPicker onOpen={open} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Whether the window is at least 768 px wide, the Studio workspace's minimum. */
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
