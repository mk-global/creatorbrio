"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { StudioApi, StudioApiError } from "@/lib/video/studio/api";
import type { AuditionPlanView, AuditionView } from "@/lib/video/studio/types";
import { auditionBody, candidateKey, type Candidate, type SampleDelivery } from "@/lib/voice-auditions";

export interface SampleState {
  /** What this exact sample costs, and the sample when it was prepared before; null while it is worked out. */
  plan: AuditionPlanView | null;
  preparing: boolean;
  error: string | null;
}

const NONE: SampleState = { plan: null, preparing: false, error: null };
const words = (error: unknown) => (error instanceof StudioApiError ? error.message : "Something went wrong in the page.");

/**
 * Each compared voice's sample: what it would cost, whether it is prepared,
 * and preparing it. Working out a cost asks CreatorBrio only, never a
 * provider; `prepare` is the one call that may be charged, and it sends the
 * characters the person was shown.
 */
export function useAuditions(candidates: readonly Candidate[], delivery: SampleDelivery, text: string) {
  const api = useMemo(() => new StudioApi(), []);
  const [samples, setSamples] = useState<Record<string, SampleState>>({});
  // Every request as sent, so an answer for a sample that has since changed is not shown as this one's.
  const wanted = JSON.stringify(candidates.map((c) => auditionBody(c, delivery, text)));
  const latest = useRef(wanted);

  useEffect(() => {
    latest.current = wanted;
    const bodies = JSON.parse(wanted) as ReturnType<typeof auditionBody>[];
    const timer = setTimeout(() => {
      for (const body of bodies) {
        const key = candidateKey(body);
        const show = (next: Partial<SampleState>) => latest.current === wanted && setSamples((s) => ({ ...s, [key]: { ...NONE, preparing: s[key]?.preparing ?? false, ...next } }));
        if (body.text.trim() === "") {
          show({ error: "Write a sample to compare the voices." });
          continue;
        }
        api.auditionPlan(body).then(
          (plan) => show({ plan }),
          (error: unknown) => show({ error: words(error) }),
        );
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [api, wanted]);

  const prepare = useCallback(
    async (candidate: Candidate): Promise<AuditionView | null> => {
      const key = candidateKey(candidate);
      const plan = samples[key]?.plan;
      if (!plan || samples[key]?.preparing) return null;
      const asked = wanted;
      setSamples((s) => ({ ...s, [key]: { plan, preparing: true, error: null } }));
      try {
        const prepared = await api.prepareAudition(auditionBody(candidate, delivery, text), plan.characters, plan.unsettled !== null);
        setSamples((s) => ({ ...s, [key]: { plan: latest.current === asked ? { ...plan, prepared, unsettled: null } : (s[key]?.plan ?? null), preparing: false, error: null } }));
        return prepared;
      } catch (error) {
        // Asked again, since whether it may have been charged is the server's to say, whatever answer did or did not arrive (#515).
        const now = await api.auditionPlan(auditionBody(candidate, delivery, text)).catch(() => null);
        setSamples((s) => ({ ...s, [key]: { plan: latest.current === asked ? (now ?? plan) : (s[key]?.plan ?? null), preparing: false, error: words(error) } }));
        return null;
      }
    },
    [api, delivery, samples, text, wanted],
  );

  return { sample: (c: Candidate): SampleState => samples[candidateKey(c)] ?? NONE, prepare, api };
}
