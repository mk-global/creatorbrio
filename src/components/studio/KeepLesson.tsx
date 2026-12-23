"use client";

import { useState } from "react";

import { useApp } from "@/components/app/AppContext";
import { brandDisplayName } from "@/lib/brand-display";
import { StudioApiError } from "@/lib/video/studio/api";
import { PLAYBOOK_LIMITS } from "@/lib/video-playbook";
import { useWorkspace } from "./workspace";

/**
 * Keeps something learned from this video for the brand's next ones (#512).
 * Edits to a video stay in the video; only what the creator writes here
 * reaches the brand, and only videos made afterwards read it.
 */
export function KeepLesson() {
  const { state, api } = useWorkspace();
  const { brands, reload, toast } = useApp();
  const [text, setText] = useState("");
  const [example, setExample] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const brand = brands.find((b) => b.id === state.view.production.brandId);
  if (!brand) return null;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (text.trim() === "" || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.keepLesson(brand.id, { text: text.trim(), ...(example.trim() ? { example: example.trim() } : {}) });
      setText("");
      setExample("");
      toast(`Kept for ${brandDisplayName(brand)}'s next videos.`);
      await reload();
    } catch (err) {
      setError(err instanceof StudioApiError ? err.message : "The lesson could not be kept.");
    }
    setSaving(false);
  };
  return (
    <details className="mt-4 border-t border-rule pt-3 text-[13px]">
      <summary className="cursor-pointer font-semibold">Keep a lesson for {brandDisplayName(brand)}</summary>
      <form className="mt-2 space-y-2" onSubmit={(e) => void save(e)}>
        <p className="text-graphite">The brand&apos;s next videos will follow it. This video does not change.</p>
        <label className="block">
          <span className="mb-1 block font-semibold">What to do next time</span>
          <textarea className="field resize-y" rows={3} maxLength={PLAYBOOK_LIMITS.lesson} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block font-semibold">
            A line that got it right <span className="font-normal text-graphite">(optional)</span>
          </span>
          <textarea className="field resize-y" rows={2} maxLength={PLAYBOOK_LIMITS.example} value={example} onChange={(e) => setExample(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-alert">{error}</p>}
        <button type="submit" className="btn btn-quiet btn-sm" disabled={text.trim() === "" || saving}>
          {saving ? "Keeping…" : "Keep lesson"}
        </button>
      </form>
    </details>
  );
}
