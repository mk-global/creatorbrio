"use client";

import { useEffect, useEffectEvent, useState } from "react";

const EVERY_MS = 10_000;

/** Does something when the page is looked at again and, unless `every` is null, now and then while it is: Claude can save from a conversation in another window or from outside the app. */
export function useWhenLookedAt(work: () => void, every: number | null = null): void {
  const look = useEffectEvent(() => {
    if (document.visibilityState === "visible") work();
  });
  useEffect(() => {
    const onLook = () => look();
    const timer = every === null ? undefined : setInterval(onLook, every);
    window.addEventListener("focus", onLook);
    document.addEventListener("visibilitychange", onLook);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onLook);
      document.removeEventListener("visibilitychange", onLook);
    };
  }, [every]);
}

/** A number that goes up each time something should be read again. */
export function useFresh(every: number | null = EVERY_MS): number {
  const [turn, setTurn] = useState(0);
  useWhenLookedAt(() => setTurn((t) => t + 1), every);
  return turn;
}
