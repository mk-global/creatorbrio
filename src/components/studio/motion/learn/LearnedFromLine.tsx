"use client";

import type { LearnedFrom } from "@/lib/video/motion/reference-types";
import { addressOf } from "@/lib/video/motion/youtube-address";
import { clock } from "@/lib/video/studio/motion-library";
import type { OnLearn } from "../useMotion";

/** Says which video a graphic's technique was learned from (#529), and leads back to it; a video on the web with its address (#530). */
export function LearnedFromLine({ from, onLearn }: { from: LearnedFrom; onLearn: OnLearn }) {
  return (
    <p className="mt-1 text-[13px] break-words text-graphite">
      Learned from{" "}
      <button type="button" className="font-medium text-ink underline underline-offset-4" onClick={() => onLearn(from.referenceId, { animationId: from.animationId })}>
        {from.name}
      </button>
      {from.web?.channel && ` by ${from.web.channel}`}, {clock(from.startUs)} to {clock(from.endUs)}
      {from.web && (
        <>
          {" · "}
          <a href={addressOf(from.web.videoId, from.startUs)} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline underline-offset-4">
            {addressOf(from.web.videoId).replace("https://www.", "")}
          </a>
        </>
      )}
    </p>
  );
}
