"use client";

/**
 * One project on the page (#614). What the person changes by hand is shown at
 * once and saved as one version for each gesture, one save after the other;
 * what is made in the background is read until it is done.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useApp } from "@/components/app/AppContext";
import { makingCalls, type ConceptAction, type MakingCalls } from "@/lib/video/studio/making";
import { StudioApiError } from "@/lib/video/studio/api";
import { currentOf, type Concept, type Project } from "@/lib/video/thumbnails/make/project";
import type { Design } from "@/lib/video/thumbnails/make/design";
import { problemOf } from "../../motion/useMotion";
import { useStudioApi } from "../../workspace";

const POLL_MS = 1_200;
const SETTLE_MS = 500;

export interface ProjectDesk {
  project: Project | null;
  error: string | null;
  calls: MakingCalls;
  /** The design as it is on the page, with what is not saved yet. */
  designOf(concept: Concept): Design | null;
  /** Changes the design as it is now, which may no longer be the one that was there when the change was begun. */
  edit(conceptId: string, change: (now: Design) => Design, said: string): void;
  change(conceptId: string, action: ConceptAction): Promise<boolean>;
  /** Saves what was changed by hand; false when that failed, and what is stored is not what the page shows. */
  saved(): Promise<boolean>;
  /** Does something that answers the project, after what was changed by hand is saved. */
  act(work: (calls: MakingCalls) => Promise<Project | { project: Project }>, done?: string): Promise<boolean>;
  saving: "saved" | "saving" | "failed";
  busy: boolean;
}

export const working = (p: Project | null): boolean => p?.work?.state === "running" || (p?.talk.some((t) => t.state === "working") ?? false);

export function useProject(id: string): ProjectDesk {
  const api = useStudioApi();
  const { toast } = useApp();
  const calls = useMemo(() => makingCalls(api), [api]);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<ReadonlyMap<string, Design>>(new Map());
  const [saving, setSaving] = useState<ProjectDesk["saving"]>("saved");
  const [doing, setDoing] = useState(0);
  const latest = useRef<Project | null>(null);
  const waiting = useRef(new Map<string, { design: Design; said: string }>());
  /** Each design shown that is not the stored one, with the version it was made from: that is what a save says it changes. */
  const mine = useRef(new Map<string, { design: Design; from: string }>());
  const last = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = useCallback((next: Project) => {
    // An answer that was on its way while the project was changed says less than the one that came with the change.
    if (latest.current && next.updatedAt < latest.current.updatedAt) return;
    latest.current = next;
    setProject(next);
    setError(null);
  }, []);
  const reload = useCallback(() => calls.read(id).then(show, (e: unknown) => setError(problemOf(e))), [calls, id, show]);
  useEffect(() => {
    // Nothing is set before the answer.
     
    void reload();
  }, [reload]);

  const forget = useCallback((conceptId: string) => {
    mine.current.delete(conceptId);
    setLocal((m) => new Map([...m].filter(([k]) => k !== conceptId)));
  }, []);

  /** Saves what waits, after what is being saved; false when something could not be. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    last.current = last.current.then(async () => {
      for (const conceptId of [...waiting.current.keys()]) {
        // As it is by now: it may have been changed again while another was being saved.
        const next = waiting.current.get(conceptId);
        const from = mine.current.get(conceptId)?.from;
        waiting.current.delete(conceptId);
        if (!next || !from) continue;
        const { design, said } = next;
        try {
          const stored = await calls.save(id, conceptId, design, from, said);
          show(stored);
          const its = mine.current.get(conceptId);
          if (its?.design === design) forget(conceptId);
          // What was changed while this was being saved was made on top of it.
          else if (its) its.from = stored.concepts.find((c) => c.id === conceptId)?.current ?? its.from;
          setSaving(waiting.current.size > 0 ? "saving" : "saved");
        } catch (e) {
          if (e instanceof StudioApiError && e.code === "changed_meanwhile") {
            waiting.current.delete(conceptId);
            forget(conceptId);
            await reload();
            setSaving("saved");
          } else {
            if (!waiting.current.has(conceptId)) waiting.current.set(conceptId, { design, said });
            setSaving("failed");
          }
          toast(problemOf(e));
          return false;
        }
      }
      return true;
    });
    return last.current;
  }, [calls, forget, id, reload, show, toast]);

  const edit = useCallback(
    (conceptId: string, change: (now: Design) => Design, said: string) => {
      const concept = latest.current?.concepts.find((c) => c.id === conceptId);
      const stored = concept && currentOf(concept);
      // What the page shows, or else what is stored, and the version that is: a save says what it really changes.
      const now = mine.current.get(conceptId) ?? (stored && { design: stored.design, from: stored.id });
      if (!now) return;
      const design = change(now.design);
      if (design === now.design) return;
      mine.current.set(conceptId, { design, from: now.from });
      setLocal((m) => new Map(m).set(conceptId, design));
      waiting.current.set(conceptId, { design, said });
      setSaving("saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), SETTLE_MS);
    },
    [flush]
  );
  useEffect(() => () => void flush(), [flush]);

  /** Saves until nothing waits, also what was changed while saving: true only when what the page shows is what is stored. */
  const saved = useCallback(async () => {
    do if (!(await flush())) return false;
    while (waiting.current.size > 0);
    return true;
  }, [flush]);

  const act = useCallback<ProjectDesk["act"]>(
    async (work, done) => {
      setDoing((n) => n + 1);
      try {
        await flush();
        const answer = await work(calls);
        show("project" in answer ? answer.project : answer);
        if (done) toast(done);
        return true;
      } catch (e) {
        toast(problemOf(e));
        return false;
      } finally {
        setDoing((n) => n - 1);
      }
    },
    [calls, flush, show, toast]
  );
  const change = useCallback((conceptId: string, action: ConceptAction) => act((c) => c.change(id, conceptId, action)), [act, id]);

  const running = working(project);
  useEffect(() => {
    if (!running) return;
    let current = true;
    let next: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const read = await calls.read(id).catch(() => null);
      if (!current) return;
      if (read) show(read);
      next = setTimeout(() => void ask(), POLL_MS);
    };
    next = setTimeout(() => void ask(), POLL_MS);
    return () => {
      current = false;
      clearTimeout(next);
    };
  }, [running, calls, id, show]);

  const designOf = useCallback((concept: Concept) => local.get(concept.id) ?? currentOf(concept)?.design ?? null, [local]);
  return { project, error, calls, designOf, edit, change, act, saved, saving, busy: doing > 0 };
}
