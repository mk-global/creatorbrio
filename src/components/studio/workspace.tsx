"use client";

/**
 * What every Studio panel shares (#150): the API client, the production
 * session (the stored production, its preview and the only way to change it),
 * the playhead, the selected clip and the media library. Panels read it with
 * `useWorkspace()`; none of them keeps a copy of the timeline.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { StudioApi } from "@/lib/video/studio/api";
import { browserScheduler, Playhead, type PlayheadState } from "@/lib/video/studio/playhead";
import { ProductionSession, type ProductionSessionState } from "@/lib/video/studio/production-session";
import type { MediaView, PreviewView, ProductionView } from "@/lib/video/studio/types";

export interface Workspace {
  api: StudioApi;
  session: ProductionSession;
  /** The session's state once the production has loaded. */
  state: ProductionSessionState & { view: ProductionView; preview: PreviewView };
  playhead: Playhead;
  playheadState: PlayheadState;
  selectedClipId: string | null;
  /** Selects a clip and opens its properties, or with `keepPanel` leaves the left panel as it is (#499); with `show` the playhead goes to where a graphic is at its fullest (#528). */
  select(clipId: string | null, options?: { keepPanel?: boolean; show?: boolean }): void;
  media: MediaView[];
  /** False until the media library has been read once, so a panel can tell loading from empty. */
  mediaLoaded: boolean;
  /** Reads the media library again, e.g. after an import; false when it could not be read. */
  refreshMedia(): Promise<boolean>;
  /** A graphic of the Motion Graphics Library the person came here to place (#528), by id. */
  placing: string | null;
  /** Placed, or not after all. */
  donePlacing(): void;
}

const WorkspaceContext = createContext<Workspace | null>(null);

export const WorkspaceProvider = WorkspaceContext.Provider;

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("useWorkspace must be used inside the Studio workspace");
  return workspace;
}

let sharedApi: StudioApi | null = null;
export function useStudioApi(): StudioApi {
  if (!sharedApi) sharedApi = new StudioApi();
  return sharedApi;
}

/** One production session for `productionId`, loaded on mount. */
export function useProductionSession(api: StudioApi, productionId: string): { session: ProductionSession; state: ProductionSessionState } {
  const session = useMemo(() => new ProductionSession(api, productionId), [api, productionId]);
  useEffect(() => {
    void session.load();
  }, [session]);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  return { session, state };
}

/** The master clock, following the compiled plan's frame rate and length. */
export function usePlayhead(fps: number, durationFrames: number): { playhead: Playhead; playheadState: PlayheadState } {
  const [playhead] = useState(() => new Playhead(fps, durationFrames, browserScheduler()));
  useEffect(() => playhead.setTimeline(fps, durationFrames), [playhead, fps, durationFrames]);
  useEffect(() => () => playhead.stop(), [playhead]);
  const playheadState = useSyncExternalStore(playhead.subscribe, playhead.getSnapshot, playhead.getSnapshot);
  return { playhead, playheadState };
}

/** How often the media library is read again while a preview job is still running, or after a read for missing media failed. */
const MEDIA_POLL_MS = 1_500;

/** The media a production's timeline and its compiled preview use. */
function mediaInUse(view: ProductionSessionState["view"], preview: ProductionSessionState["preview"]): string[] {
  const clips = view?.production.timeline.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === "graphics" ? [] : [c.kind === "still" ? c.mediaId : c.source.mediaId]))) ?? [];
  const inputs = preview?.preview.ok ? preview.preview.plan.inputs.map((i) => i.mediaId) : [];
  return [...clips, ...inputs];
}

/**
 * The media library, read again while any derived-files job is unfinished, and
 * whenever the production on screen uses media it does not hold: an automatic
 * run, another window or an undo can bring in media made since the page
 * opened, which would otherwise play as silence (#392). That read is tried
 * again until it succeeds, then made once for each state of the production, so
 * media the library really lacks is not asked for without end.
 */
export function useMediaLibrary(api: StudioApi, { view, preview }: Pick<ProductionSessionState, "view" | "preview">): { media: MediaView[]; mediaLoaded: boolean; refreshMedia(): Promise<boolean> } {
  const [media, setMedia] = useState<MediaView[]>([]);
  const [mediaLoaded, setMediaLoaded] = useState(false);
  const refreshMedia = useCallback(async () => {
    try {
      setMedia(await api.listMedia());
      setMediaLoaded(true);
      return true;
    } catch {
      // Panels show their own errors; a failed refresh keeps the last list.
      return false;
    }
  }, [api]);
  useEffect(() => {
    let current = true;
    api.listMedia().then(
      (list) => {
        if (!current) return;
        setMedia(list);
        setMediaLoaded(true);
      },
      () => current && setMediaLoaded(true)
    );
    return () => {
      current = false;
    };
  }, [api]);
  const unfinished = media.some((m) => m.derived.state === "queued" || m.derived.state === "running");
  useEffect(() => {
    if (!unfinished) return;
    const timer = setInterval(() => void refreshMedia(), MEDIA_POLL_MS);
    return () => clearInterval(timer);
  }, [unfinished, refreshMedia]);
  // Kept between renders: the workspace draws again on every frame while it plays.
  const missing = useMemo(() => {
    const held = new Set(media.map((m) => m.mediaId));
    return mediaLoaded && mediaInUse(view, preview).some((id) => !held.has(id));
  }, [media, mediaLoaded, view, preview]);
  const generation = view?.generation;
  useEffect(() => {
    if (!missing) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      if ((await refreshMedia()) || !current) return;
      timer = setTimeout(() => void read(), MEDIA_POLL_MS);
    };
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [missing, generation, refreshMedia]);
  return { media, mediaLoaded, refreshMedia };
}
