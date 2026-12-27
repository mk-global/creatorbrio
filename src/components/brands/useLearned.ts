import { useEffect, useState } from "react";

import { StudioApi } from "@/lib/video/studio/api";
import type { LearnedPreference } from "@/types/playbook";

/** What a brand's videos teach about its motion graphics (#531): null until it is read, and "unread" when it could not be. */
export type LearnedRead = LearnedPreference[] | "unread" | null;

/** Reads it once for each brand; a brand that is not there yet has no videos. */
export function useLearned(brandId: string | null): LearnedRead {
  const [read, setRead] = useState<{ brandId: string; learned: LearnedRead } | null>(null);
  useEffect(() => {
    if (brandId === null) return;
    let current = true;
    new StudioApi().learnedGraphics(brandId).then(
      (learned) => current && setRead({ brandId, learned }),
      () => current && setRead({ brandId, learned: "unread" })
    );
    return () => {
      current = false;
    };
  }, [brandId]);
  if (brandId === null) return [];
  return read?.brandId === brandId ? read.learned : null;
}
