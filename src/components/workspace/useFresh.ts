"use client";

import { useEffect, useState } from "react";

const EVERY_MS = 10_000;

/** A number that goes up when the page is looked at again, and now and then while it is: Claude can save from outside the page. */
export function useFresh(): number {
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") setTurn((t) => t + 1);
    };
    const timer = setInterval(look, EVERY_MS);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return turn;
}
