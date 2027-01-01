"use client";

/** The projects and templates there are (#614), and what this computer can do for new ones. */
import { useCallback, useEffect, useMemo, useState } from "react";

import { makingCalls, type MakingCalls, type MakingList } from "@/lib/video/studio/making";
import { useStudioApi } from "../../workspace";

export function useMaking(): { calls: MakingCalls; list: MakingList | null; reload: () => Promise<void> } {
  const api = useStudioApi();
  const calls = useMemo(() => makingCalls(api), [api]);
  const [list, setList] = useState<MakingList | null>(null);
  // A list that cannot be read keeps the one there is; what the person does next says why.
  const reload = useCallback(() => calls.list().then(setList, () => undefined), [calls]);
  useEffect(() => {
    // Nothing is set before the answer.
     
    void reload();
  }, [reload]);
  return { calls, list, reload };
}
