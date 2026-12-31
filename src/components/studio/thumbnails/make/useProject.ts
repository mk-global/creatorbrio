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
  edit(conceptId: string, design: Design, said: string): void;
  change(conceptId: string, action: ConceptAction): Promise<boolean>;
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
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = useCallback((next: Project) => {
    latest.current = next;
    setProject(next);
    setError(null);
  }, []);
  const reload = useCallback(() => calls.read(id).then(show, (e: unknown) => setError(problemOf(e))), [calls, id, show]);
  useEffect(() => {
    // Nothing is set before the answer.
     
    void reload();
  }, [reload]);

  /** Saves what waits, after what is being saved. */
  const flush = useCallback((): Promise<unknown> => {
    clearTimeout(timer.current);
    last.current = last.current.then(async () => {
      for (const [conceptId, { design, said }] of [...waiting.current]) {
        waiting.current.delete(conceptId);
        const from = latest.current?.concepts.find((c) => c.id === conceptId)?.current;
        if (!from) continue;
        try {
          show(await calls.save(id, conceptId, design, from, said));
          if (!waiting.current.has(conceptId)) setLocal((m) => (m.get(conceptId) === design ? new Map([...m].filter(([k]) => k !== conceptId)) : m));
          setSaving(waiting.current.size > 0 ? "saving" : "saved");
        } catch (e) {
          if (e instanceof StudioApiError && e.code === "changed_meanwhile") {
            setLocal((m) => new Map([...m].filter(([k]) => k !== conceptId)));
            await reload();
            setSaving("saved");
          } else {
            if (!waiting.current.has(conceptId)) waiting.current.set(conceptId, { design, said });
            setSaving("failed");
          }
          toast(problemOf(e));
          return;
        }
      }
    });
    return last.current;
  }, [calls, id, reload, show, toast]);

  const edit = useCallback(
    (conceptId: string, design: Design, said: string) => {
      setLocal((m) => new Map(m).set(conceptId, design));
      // Words being written anew have none for a moment; what comes next is saved.
      if (design.layers.some((l) => l.kind === "text" && !l.text.trim())) return;
      waiting.current.set(conceptId, { design, said });
      setSaving("saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), SETTLE_MS);
    },
    [flush]
  );
  useEffect(() => () => void flush(), [flush]);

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
  return { project, error, calls, designOf, edit, change, act, saving, busy: doing > 0 };
}
