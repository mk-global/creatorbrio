"use client";

/**
 * Blank timeline (#498): a platform and a name, then an empty production made
 * by `newEditProduction()` for that platform, created through the API and
 * opened in the editor. The store's admission is the judge; the page checks
 * the name only so the person hears about a mistake before sending.
 */
import { useState, type FormEvent } from "react";
import { Loader2, Scissors } from "lucide-react";

import { newEditProduction } from "@/lib/video/production/new-production";
import { StudioApiError } from "@/lib/video/studio/api";
import { checkProductionName, cryptoRandom, newProductionId, PRODUCTION_NAME_MAX } from "@/lib/video/studio/production-ids";
import { readPrefs, type VideoFormat } from "@/lib/video/studio/creation-prefs";
import { createErrorMessage } from "@/lib/video/studio/studio-messages";
import { PLATFORMS } from "@/lib/video/studio/video-start";
import { cn } from "@/lib/utils";
import { CreateHeader } from "./CreateHeader";
import { useStudioApi } from "../workspace";

export function BlankScreen({ onBack, onCreated }: { onBack: () => void; onCreated: (productionId: string) => void }) {
  const api = useStudioApi();
  const [format, setFormat] = useState<VideoFormat>(() => (typeof window === "undefined" ? "youtube" : readPrefs().format));
  const [name, setName] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const checked = checkProductionName(name);
    if (!checked.ok) return setError(checked.message);
    setSending(true);
    setError(null);
    const productionId = newProductionId(Date.now(), cryptoRandom);
    try {
      await api.createProduction(newEditProduction({ id: productionId, name: checked.name, at: new Date().toISOString(), format }));
      onCreated(productionId);
    } catch (e) {
      setError(createErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page")));
      setSending(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CreateHeader steps={["Set up", "Edit"]} current={0} onBack={onBack} backLabel="Video Studio" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <form onSubmit={(e) => void submit(e)} noValidate className="mx-auto w-full max-w-[1100px] px-4 py-10 sm:px-8">
          <h1 className="type-title">Blank timeline</h1>
          <p className="mt-2 text-[16px] text-graphite">Choose the shape of the video and name it. You add footage, music, titles and captions in the editor.</p>

          <fieldset className="mt-10">
            <legend className="type-section">Platform</legend>
            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              {PLATFORMS.map((p) => {
                const selected = p.id === format;
                return (
                  <label key={p.id} className="group cursor-pointer">
                    <input type="radio" name="blank-format" value={p.id} checked={selected} onChange={() => setFormat(p.id)} aria-label={p.label} className="sr-only" />
                    <span
                      className={cn("crop flex h-[220px] items-center gap-6 rounded-[14px] bg-sheet p-6 group-has-[:focus-visible]:outline-2 group-has-[:focus-visible]:outline-offset-2", selected ? "shadow-[inset_0_0_0_2px_var(--color-ink)]" : "shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)]")}
                      data-selected={selected}
                    >
                      <span className="flex h-full w-[150px] shrink-0 items-center justify-center">
                        <span className={cn("paper block bg-ink", p.id === "youtube" ? "aspect-video w-[150px]" : "aspect-[9/16] h-[150px]")} aria-hidden />
                      </span>
                      <span>
                        <span className="block text-[20px] font-semibold text-ink">{p.label}</span>
                        <span className="meta mt-1 block text-graphite">{p.detail}</span>
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="mt-10">
            <label htmlFor="blank-name" className="type-section block">
              Name
            </label>
            <div className="mt-4 flex flex-wrap gap-3">
              <input
                id="blank-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError(null);
                }}
                maxLength={PRODUCTION_NAME_MAX + 20}
                placeholder="e.g. Spring launch teaser"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "blank-error" : undefined}
                className="h-12 min-w-[280px] flex-1 rounded-[10px] bg-sheet px-4 text-[16px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-offset-1"
              />
              <button type="submit" className="btn btn-create h-12 px-6" disabled={sending}>
                {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Scissors className="size-4" aria-hidden />}
                Create and open editor
              </button>
            </div>
            {error && (
              <p id="blank-error" role="alert" className="mt-3 text-[14px] text-alert">
                {error}
              </p>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
