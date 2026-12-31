"use client";

/** Words measured where they are drawn, once they are on the page in their new form (#614). */
import { useCallback, useEffect, useState, type RefObject } from "react";

import type { Design, Layer } from "@/lib/video/thumbnails/make/design";
import { sizeWords } from "@/lib/video/thumbnails/make/measure";
import { useFaces } from "./DesignView";
import { setLayer } from "./edit";

const NONE: Design = { ground: "#000000", layers: [] };

/** Answers how to ask: `fill` makes words as large as their place takes, else they are only made smaller when they no longer fit. */
export function useWordsFit(root: RefObject<ShadowRoot | null>, conceptId: string | undefined, design: Design | null, save: (change: (now: Design) => Design, said: string) => void): (id: string, fill: boolean) => void {
  const [fit, setFit] = useState<{ of: string; id: string; fill: boolean } | null>(null);
  // A font chosen a moment ago is not there yet, and would be measured as another.
  const faces = useFaces(design ?? NONE);
  useEffect(() => {
    if (!fit || !design || !faces || !root.current) return;
    const layer = fit.of === conceptId ? design.layers.find((l) => l.id === fit.id) : undefined;
    const words = layer?.kind === "text" && !layer.hidden && layer.text.trim() ? layer : null;
    let current = true;
    const measure = () => {
      if (!current) return;
      if (words) {
        const [sized] = sizeWords(root.current, [{ id: words.id, size: words.size, broken: words.text.trim().includes("\n"), may: true }], fit.fill);
        if (sized && sized.size !== words.size)
          save(
            (now) => setLayer(now, words.id, (l) => ({ ...l, size: sized.size }) as Layer),
            fit.fill ? `Made "${words.name}" fill its space` : `Changed "${words.name}"`
          );
      }
      setFit(null);
    };
    // The weight asked for may be a file of its own.
    void (words ? document.fonts.load(`${words.italic ? "italic " : ""}${words.weight} 40px "${words.font}"`) : Promise.resolve()).then(measure, measure);
    return () => void (current = false);
  }, [fit, design, conceptId, faces, root, save]);
  return useCallback((id: string, fill: boolean) => void (conceptId && setFit({ of: conceptId, id, fill })), [conceptId]);
}
