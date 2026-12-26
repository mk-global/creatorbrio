"use client";

import Link from "next/link";

/** Said where a video on the web would be named, while nothing here can watch one (#530). */
export function NeedsGemini() {
  return (
    <p className="mt-4 rounded-[10px] bg-early-bg px-4 py-3 text-[14px] text-ink">
      Videos on YouTube are watched by Google&rsquo;s Gemini, which needs a free key of your own.{" "}
      <Link href="/settings#gemini" className="font-semibold underline underline-offset-4">
        See how to add it
      </Link>
      .
    </p>
  );
}
