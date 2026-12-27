"use client";

import { useState } from "react";

import { useApp } from "@/components/app/AppContext";
import { brandDisplayName } from "@/lib/brand-display";
import { PLAYBOOK_LIMITS } from "@/lib/video-playbook";
import { StudioApiError } from "@/lib/video/studio/api";
import { useWorkspace } from "../workspace";

/**
 * Something the creator said that may hold beyond this video (#556): offered
 * in words they can change, and kept for the brand's next videos only when
 * they say so (#512). What they said is kept with the turn, so it is asked once.
 */
export function LessonOffer({ lesson, answered, brandId, onAnswer }: { lesson: string; answered: "kept" | "left" | null; brandId: string; onAnswer(said: "kept" | "left"): void }) {
  const { api } = useWorkspace();
  const { brands, reload } = useApp();
  const [text, setText] = useState(lesson.slice(0, PLAYBOOK_LIMITS.lesson));
  const [state, setState] = useState<"offered" | "saving" | "kept" | "left">(answered ?? "offered");
  const [error, setError] = useState<string | null>(null);
  const brand = brands.find((b) => b.id === brandId);
  if (!brand || state === "left") return null;
  const name = brandDisplayName(brand);
  if (state === "kept" || brand.playbook?.lessons?.some((l) => l.text === lesson)) return <p className="mt-2 text-xs text-muted-foreground">Kept for {name}&apos;s next videos.</p>;
  const keep = async () => {
    setState("saving");
    setError(null);
    try {
      await api.keepLesson(brand.id, { text: text.trim() });
      setState("kept");
      onAnswer("kept");
      await reload();
    } catch (e) {
      setError(e instanceof StudioApiError ? e.message : "The lesson could not be kept.");
      setState("offered");
    }
  };
  return (
    <div className="mt-2 rounded-md border border-border p-2.5">
      <label className="block text-[13px]">
        <span className="mb-1 block font-medium">Do this in every {name} video from now on?</span>
        <textarea className="field resize-y text-[13px]" rows={2} maxLength={PLAYBOOK_LIMITS.lesson} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
      <div className="mt-2 flex gap-2">
        <button type="button" className="btn btn-quiet btn-sm" disabled={text.trim() === "" || state === "saving"} onClick={() => void keep()}>
          {state === "saving" ? "Keeping…" : "Keep for next videos"}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
            setState("left");
            onAnswer("left");
          }}>
          Only this video
        </button>
      </div>
    </div>
  );
}
