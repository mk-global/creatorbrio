"use client";

/** A video that is studied, read again whenever a request about it gets further (#529). */
import { useCallback, useEffect, useRef, useState } from "react";

import type { MotionJob } from "@/lib/video/motion/library-types";
import type { ReferenceView } from "@/lib/video/motion/reference-types";
import { StudioApiError } from "@/lib/video/studio/api";
import { useStudioApi } from "../../workspace";
import { problemOf } from "../useMotion";

export function useReference(id: string, jobs: readonly MotionJob[]) {
  const api = useStudioApi();
  const [reference, setReference] = useState<ReferenceView | null>(null);
  const [error, setError] = useState<{ missing: boolean; message: string } | null>(null);
  // A research is about this video only while it works on it.
  const about = jobs.filter((j) => j.reference?.id === id && (j.kind !== "research" || j.status === "running"));
  const stamp = about.map((j) => `${j.id}${j.status}${j.stage}${j.resultId}${j.progress?.done}`).join();
  // Answers can arrive out of order; only the newest question's is shown.
  const asked = useRef(0);
  const reload = useCallback((): Promise<void> => {
    const turn = ++asked.current;
    return api.reference(id).then(
      (r) => {
        if (turn !== asked.current) return;
        setReference(r);
        setError(null);
      },
      (e) => {
        if (turn === asked.current) setError({ missing: e instanceof StudioApiError && e.status === 404, message: problemOf(e) });
      }
    );
  }, [api, id]);
  useEffect(() => {
    void reload();
  }, [reload, stamp]);
  /** Shows the video as the person's correction left it, and reads again: an answer from before it is not shown. */
  const corrected = (now: ReferenceView) => {
    setReference(now);
    void reload();
  };
  return { reference, corrected, error, reload, jobs: about };
}
