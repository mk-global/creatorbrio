"use client";

/**
 * Whether a scrolling box holds more than it shows below (#335). macOS hides
 * scroll bars until the person scrolls, so a box that cuts its content off
 * draws its own cue from this. Measured when the box is attached, on every
 * scroll, and whenever the box or its one content child changes size (a new
 * report, a longer Outline, a resized window). Scroll-driven CSS would need no
 * script, but older Safari versions do not support it.
 */
import { useCallback, useState, type UIEvent } from "react";

/** A pixel of slack, since scroll positions are fractional on scaled displays. */
const moreBelow = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight > 1;

export function useMoreBelow(): { attach: (el: HTMLElement | null) => (() => void) | undefined; onScroll: (e: UIEvent<HTMLElement>) => void; more: boolean } {
  const [more, setMore] = useState(false);
  // A ref callback: React calls the cleanup it returns when the box goes.
  const attach = useCallback((el: HTMLElement | null) => {
    if (!el) return undefined;
    const observer = new ResizeObserver(() => setMore(moreBelow(el)));
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);
  const onScroll = useCallback((e: UIEvent<HTMLElement>) => setMore(moreBelow(e.currentTarget)), []);
  return { attach, onScroll, more };
}
