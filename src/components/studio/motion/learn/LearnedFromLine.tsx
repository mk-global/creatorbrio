"use client";

import type { LearnedFrom } from "@/lib/video/motion/reference-types";
import { clock } from "@/lib/video/studio/motion-library";

/** Says which video a graphic's technique was learned from (#529), and leads back to it. */
export function LearnedFromLine({ from, onLearn }: { from: LearnedFrom; onLearn: (referenceId: string) => void }) {
  return (
    <p className="mt-1 text-[13px] break-words text-graphite">
      Learned from{" "}
      <button type="button" className="font-medium text-ink underline underline-offset-4" onClick={() => onLearn(from.referenceId)}>
        {from.name}
      </button>
      , {clock(from.startUs)} to {clock(from.endUs)}
    </p>
  );
}
