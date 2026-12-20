"use client";

import { useEffect, useState } from "react";
import { useStudioApi } from "@/components/studio/workspace";
import { sortProductions } from "@/lib/video/studio/production-ids";
import type { ProductionSummary } from "@/lib/video/studio/types";

export type StudioStatus = { state: "checking" } | { state: "ready"; productions: ProductionSummary[] } | { state: "unreachable" };

/**
 * Whether the Video Studio answers and, when it does, its productions (#175).
 * A browser on this computer needs no pairing (#493), so the list itself is the
 * check: it is read with the Studio header from this app's own page.
 */
export function useStudioStatus(): StudioStatus {
  const api = useStudioApi();
  const [status, setStatus] = useState<StudioStatus>({ state: "checking" });
  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const productions = sortProductions(await api.listProductions());
        if (current) setStatus({ state: "ready", productions });
      } catch {
        if (current) setStatus({ state: "unreachable" });
      }
    })();
    return () => {
      current = false;
    };
  }, [api]);
  return status;
}
