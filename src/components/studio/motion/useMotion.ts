"use client";

/** What the Motion Graphics section reads (#528): the library, the requests being worked on, and documents to show. */
import { useCallback, useEffect, useRef, useState } from "react";

import { useApp } from "@/components/app/AppContext";
import type { GraphicSummary, LibraryTechnique, MotionByHand, MonthUsage, MotionJob, MotionPreviewView } from "@/lib/video/motion/library-types";
import type { CanvasLayout } from "@/lib/video/motion/types";
import { StudioApiError, type MotionAsk, type StudioApi } from "@/lib/video/studio/api";
import { againOf } from "@/lib/video/studio/motion-library";
import { useStudioApi } from "../workspace";

/** How often requests being worked on are asked about. */
const POLL_MS = 1500;

export const problemOf = (error: unknown): string => (error instanceof StudioApiError && error.message ? error.message : "Something went wrong in the page. Try again.");

export interface MotionLibraryState {
  graphics: GraphicSummary[] | null;
  /** The techniques the library describes and has no template of (#608). */
  techniques: LibraryTechnique[];
  jobs: MotionJob[];
  /** What this month's requests used of the person's Claude plan. */
  usage: MonthUsage | null;
  unreadable: number;
  error: string | null;
  /** Reads everything again; resolves once the newest reading is shown. */
  reload(): Promise<void>;
  /** Shows the requests as something the person did left them, and reads again. */
  setJobs(jobs: MotionJob[]): void;
}

/** The library, read again whenever a request saves something. */
export function useMotionLibrary(): MotionLibraryState {
  const api = useStudioApi();
  const { toast } = useApp();
  const [state, setState] = useState<{ graphics: GraphicSummary[] | null; techniques: LibraryTechnique[]; unreadable: number; error: string | null; usage: MonthUsage | null }>({ graphics: null, techniques: [], unreadable: 0, error: null, usage: null });
  const [jobs, setJobs] = useState<MotionJob[]>([]);

  const working = useRef(new Set<string>());

  // Answers can arrive out of order; only the newest reading is shown, so one from before a request was dismissed never brings it back.
  const newest = useRef<Promise<void> | null>(null);

  const reload = useCallback((): Promise<void> => {
    const show = (read: Awaited<ReturnType<StudioApi["motionLibrary"]>>) => {
      // One that ended since it was last read is told wherever in the section the person is.
      for (const job of read.jobs) {
        if (job.status === "running") working.current.add(job.id);
        else if (working.current.delete(job.id) && job.status === "done") {
          if ((job.kind === "search" || job.kind === "research" || job.kind === "techniques") && job.note) toast(job.note);
          const name = read.graphics.find((g) => g.id === job.resultId)?.name;
          if (name) toast(`${name} is ready.`);
        }
      }
      setState({ graphics: read.graphics, techniques: read.techniques, unreadable: read.unreadable, error: null, usage: read.usage });
      setJobs(read.jobs);
    };
    const reading: Promise<void> = api.motionLibrary().then(
      (read) => (reading === newest.current ? show(read) : newest.current!),
      (error) => (reading === newest.current ? setState((s) => ({ ...s, error: problemOf(error) })) : newest.current!)
    );
    newest.current = reading;
    return reading;
  }, [api, toast]);
  const changed = useCallback(
    (now: MotionJob[]) => {
      setJobs(now);
      void reload();
    },
    [reload]
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const running = jobs.some((j) => j.status === "running");
  // A saved draft, a better one in its place and an end each change what the library holds.
  const seen = useRef("");
  useEffect(() => {
    if (!running) return;
    for (const j of jobs) if (j.status === "running") working.current.add(j.id);
    const timer = setInterval(() => {
      const before = newest.current;
      api.motionJobs().then(
        (next) => {
          if (newest.current !== before) return;
          const now = next.map((j) => `${j.id}${j.status}${j.resultId}${j.note}${j.progress?.done}`).join();
          if (now !== seen.current) void reload();
          else setJobs(next);
          seen.current = now;
        },
        () => undefined
      );
    }, POLL_MS);
    return () => clearInterval(timer);
    // The jobs themselves change with every answer; only whether one is running matters to the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, running, reload]);

  return { ...state, jobs, reload, setJobs: changed };
}

/** Asking the designer, and what can be done about a request, for every page of the section. */
export function useMotionRequests(library: MotionLibraryState) {
  const api = useStudioApi();
  const { toast } = useApp();
  const ask = async (request: MotionAsk) => {
    const job = await api.startMotionJob(request);
    library.setJobs([job, ...library.jobs.filter((j) => j.id !== job.id)]);
  };
  return {
    ask,
    again: async (job: MotionJob) => {
      try {
        await ask(againOf(job));
        library.setJobs(await api.controlMotionJob(job.id, "dismiss"));
      } catch (e) {
        toast(problemOf(e), { tone: "alert" });
      }
    },
    cancel: (job: MotionJob) => void api.controlMotionJob(job.id, "cancel").then(library.reload, (e) => toast(problemOf(e), { tone: "alert" })),
    dismiss: (job: MotionJob) => void api.controlMotionJob(job.id, "dismiss").then(library.setJobs, (e) => toast(problemOf(e), { tone: "alert" })),
  };
}

const shown = new Map<string, Promise<MotionPreviewView>>();
/** A stored graphic's document, kept for the page by what identifies its state. */
export function storedPreview(api: StudioApi, id: string, state: string, layout: CanvasLayout): Promise<MotionPreviewView> {
  const key = `${id}@${state}@${layout}`;
  let preview = shown.get(key);
  if (!preview) {
    preview = api.motionPreview(id, layout);
    shown.set(key, preview);
    preview.catch(() => shown.delete(key));
    if (shown.size > 80) shown.delete(shown.keys().next().value!);
  }
  return preview;
}

/** The document of a graphic as it is being set: read a moment after the last change, the newest answer only. */
export function useDraftPreview(id: string, state: string, layout: CanvasLayout, draft: MotionByHand | null): { preview: MotionPreviewView | null; error: string | null; busy: boolean } {
  const api = useStudioApi();
  const [result, setResult] = useState<{ key: string; preview: MotionPreviewView | null; error: string | null }>({ key: "", preview: null, error: null });
  const key = `${id}@${state}@${layout}@${draft ? JSON.stringify(draft) : ""}`;
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        (draft ? api.motionPreview(id, layout, draft) : storedPreview(api, id, state, layout)).then(
          (preview) => current && setResult({ key, preview, error: null }),
          // What was shown stays while something is half typed.
          (error) => current && setResult((r) => ({ key, preview: r.key.startsWith(`${id}@`) && r.key.includes(`@${layout}@`) ? r.preview : null, error: problemOf(error) }))
        );
      },
      draft ? 250 : 0
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // `key` stands for everything read here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);
  const sameShape = result.key.startsWith(`${id}@`) && result.key.includes(`@${layout}@`);
  return { preview: sameShape ? result.preview : null, error: result.key === key ? result.error : null, busy: result.key !== key };
}

/** Opens a video that animations are learned from: at a moment its address named, or with one of its animations in view. */
export type OnLearn = (referenceId: string, to?: { replace?: boolean; atUs?: number | null; animationId?: string }) => void;
