"use client";

/**
 * The creative direction screen's production panel (#498): what the video is
 * made from, and only the settings that change it: platform, length, brand,
 * narration with the voice it would use, how much original dialogue, and how
 * captions are made. Technical caps are under Advanced settings. Generate
 * draft is the screen's one create action.
 */
import { ChevronDown, Film, Globe, Loader2, Sparkles } from "lucide-react";

import { brandDisplayName } from "@/lib/brand-display";
import { defaultNarrationCharacters, MAX_BUDGET_USD, narrationEstimate } from "@/lib/video/autopilot/budget-limits";
import { DIALOGUE_PREFERENCES, type DialoguePreference } from "@/lib/video/studio/creative-presets";
import type { VideoFormat } from "@/lib/video/studio/creation-prefs";
import type { VoiceChoice } from "@/lib/video/studio/narration-choice";
import { LENGTHS, PLATFORMS, STUDIO_BUDGET_USD, lengthFor } from "@/lib/video/studio/video-start";
import type { Brand } from "@/types/brand";
import { mixFor } from "@/lib/video-playbook";
import { cn } from "@/lib/utils";
import { PlaybookRow } from "./PlaybookRow";
import { Row, Switch } from "./SummaryParts";

export interface SummaryValues {
  format: VideoFormat;
  seconds: number | null;
  brandId: string | null;
  narration: boolean;
  dialogue: DialoguePreference;
  /** The local voice chosen for a video whose brand voice cannot narrate here (#502). */
  localVoice: string | null;
  budgetUsd: string;
  narrationCharacters: string;
  /** Whether the video starts from the brand's Video Playbook (#512). */
  playbook?: boolean;
}

/** What a video from footage is made from: read, still being read, or not found (`null` for a video from a topic). */
export type Footage = { status: "ready"; title: string; films: number; minutes: number | null } | { status: "loading" } | { status: "missing" } | null;

const field = "h-10 w-full rounded-[8px] bg-sheet px-3 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-60";

function Segmented<T extends string>({ name, options, value, onChange }: { name: string; options: ReadonlyArray<{ id: T; label: string; detail?: string }>; value: T; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={name} className="grid auto-cols-fr grid-flow-col gap-1 rounded-[10px] bg-ground p-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          aria-label={o.label}
          onClick={() => onChange(o.id)}
          className={cn("rounded-[8px] px-2 py-1.5 text-center text-[13.5px] leading-tight", o.id === value ? "bg-sheet font-semibold text-ink shadow-[0_1px_2px_color-mix(in_srgb,var(--color-ink)_18%,transparent)]" : "text-graphite hover:text-ink")}
        >
          {o.label}
          {o.detail && <span className="meta mt-0.5 block text-[11px] text-graphite">{o.detail}</span>}
        </button>
      ))}
    </div>
  );
}

/** The model spending limit the video starts with: the one typed under Advanced settings when it is a valid amount, else the Studio's. */
function spendingLimit(typed: string): string {
  const n = Number(typed.trim());
  return `$${(typed.trim() !== "" && Number.isFinite(n) && n > 0 && n <= MAX_BUDGET_USD ? n : STUDIO_BUDGET_USD).toFixed(2)}`;
}

export function DirectionSummary({
  footage,
  onChooseFootage,
  values,
  onChange,
  brands,
  voice,
  sending,
  error,
  onGenerate,
}: {
  footage: Footage;
  onChooseFootage: () => void;
  values: SummaryValues;
  onChange: (next: Partial<SummaryValues>) => void;
  brands: readonly Brand[];
  voice: VoiceChoice;
  sending: boolean;
  error: string | null;
  onGenerate: () => void;
}) {
  const seconds = lengthFor(values.format, values.seconds);
  const narrated = values.narration && voice.available;
  const brand = brands.find((b) => b.id === values.brandId) ?? null;
  const mix = values.playbook && brand?.playbook?.mix ? mixFor(brand.playbook.mix, seconds) : null;
  // The most narration may bill: the allowance typed under Advanced settings, else the one derived from the length.
  const typed = Number(values.narrationCharacters.replace(/[,\s]/g, ""));
  const ceiling = values.narrationCharacters.trim() !== "" && Number.isSafeInteger(typed) && typed > 0 ? typed : defaultNarrationCharacters(seconds);
  return (
    <aside aria-label="Production settings" className="panel flex flex-col overflow-hidden">
      <Row label="Made from">
        {footage && footage.status !== "ready" ? (
          <div className="flex items-start gap-2.5 text-[15px] text-ink">
            {footage.status === "loading" ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-graphite" aria-hidden /> : <Film className="mt-0.5 size-4 shrink-0 text-alert" aria-hidden />}
            <span className="min-w-0">
              <span className="block font-semibold">{footage.status === "loading" ? "Reading your footage…" : "No footage chosen"}</span>
              {footage.status === "missing" && (
                <>
                  <span className="block text-[13px] text-graphite">The footage this video is made from could not be found.</span>
                  <button type="button" className="btn btn-quiet btn-sm mt-2" onClick={onChooseFootage}>
                    Choose footage
                  </button>
                </>
              )}
            </span>
          </div>
        ) : (
          <p className="flex items-start gap-2.5 text-[15px] text-ink">
            {footage ? <Film className="mt-0.5 size-4 shrink-0 text-graphite" aria-hidden /> : <Globe className="mt-0.5 size-4 shrink-0 text-graphite" aria-hidden />}
            <span className="min-w-0">
              <span className="block font-semibold">{footage ? footage.title : "Research on the web"}</span>
              <span className="block text-[13px] text-graphite">
                {footage ? `${footage.films === 1 ? "1 video" : `${footage.films} videos`}${footage.minutes ? ` · ${footage.minutes} min of footage` : ""}` : "Sources are found and every fact is checked"}
              </span>
            </span>
          </p>
        )}
      </Row>
      <Row label="Platform">
        <Segmented name="Platform" options={PLATFORMS} value={values.format} onChange={(format) => onChange({ format })} />
      </Row>
      <Row label="Length">
        <label htmlFor="video-length" className="sr-only">
          Length
        </label>
        <select id="video-length" value={seconds} onChange={(e) => onChange({ seconds: Number(e.target.value) })} className={field}>
          {LENGTHS[values.format].map((l) => (
            <option key={l.seconds} value={l.seconds}>
              {l.label}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Brand">
        <label htmlFor="video-brand" className="sr-only">
          Brand
        </label>
        <select id="video-brand" value={values.brandId ?? ""} onChange={(e) => onChange({ brandId: e.target.value })} disabled={brands.length === 0} className={field}>
          {brands.length === 0 && <option value="">Default brand</option>}
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {brandDisplayName(b)}
            </option>
          ))}
        </select>
      </Row>
      <PlaybookRow brand={brand} on={values.playbook === true} onChange={(playbook) => onChange({ playbook })} />
      <Row label="Narration">
        <label className="flex cursor-pointer items-center justify-between gap-3">
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold text-ink">{narrated ? "Narrated" : "No narration"}</span>
            <span className="block break-words text-[13px] text-graphite">{voice.label}</span>
          </span>
          <Switch checked={narrated} disabled={!voice.available} onChange={(narration) => onChange({ narration })} />
        </label>
        {voice.reason && <p className="mt-2 text-[13px] text-alert">{voice.reason}</p>}
        {voice.localVoice !== null && (
          <div className="mt-3">
            <label htmlFor="video-voice" className="text-[12.5px] font-semibold text-graphite">
              Voice
            </label>
            <select id="video-voice" value={voice.localVoice} onChange={(e) => onChange({ localVoice: e.target.value })} disabled={!narrated} className={cn(field, "mt-1.5")}>
              {voice.localVoices.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            {voice.note && <p className="mt-1.5 text-[12.5px] text-graphite">{voice.note}</p>}
          </div>
        )}
        {narrated && voice.paid && (
          <p className="mt-2 text-[13px] text-graphite">
            ElevenLabs bills about {narrationEstimate(seconds).toLocaleString("en-US")} characters for one narration of this length, and at most {ceiling.toLocaleString("en-US")} for this video, revisions included. Change the allowance under Advanced settings.
          </p>
        )}
      </Row>
      {footage && (
        <Row label="Original dialogue">
          <Segmented<DialoguePreference> name="Original dialogue" options={mix ? [{ id: "brand", label: "Playbook" }, ...DIALOGUE_PREFERENCES] : DIALOGUE_PREFERENCES} value={values.dialogue} onChange={(dialogue) => onChange({ dialogue })} />
          {mix && values.dialogue === "brand" && (
            <p className="mt-2 text-[13px] text-graphite">
              About {mix.dialogue} s of dialogue, {mix.breathing} s of breathing room and {mix.narration} s of narration, as this brand prefers.
            </p>
          )}
        </Row>
      )}
      <Row label="Captions">
        <p className="text-[14px] text-ink">Added automatically, timed to {narrated ? "the narration" : "the script"}.</p>
      </Row>
      <details className="group border-t border-rule">
        <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-3.5 text-[13.5px] font-semibold text-graphite hover:text-ink [&::-webkit-details-marker]:hidden">
          Advanced settings
          <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="space-y-4 px-5 pb-5">
          <div>
            <label htmlFor="video-budget" className="block text-[13px] font-semibold text-ink">
              Model spending limit (USD)
            </label>
            <input id="video-budget" inputMode="decimal" value={values.budgetUsd} onChange={(e) => onChange({ budgetUsd: e.target.value })} placeholder={STUDIO_BUDGET_USD.toFixed(2)} className={cn(field, "mt-1.5 tabular-nums")} />
            <p className="mt-1 text-[12.5px] text-graphite">A ceiling, not a charge: the run stops before passing it, and most videos use far less.</p>
          </div>
          <div>
            <label htmlFor="video-allowance" className="block text-[13px] font-semibold text-ink">
              Narration allowance (characters)
            </label>
            <input id="video-allowance" inputMode="numeric" value={values.narrationCharacters} onChange={(e) => onChange({ narrationCharacters: e.target.value })} placeholder={defaultNarrationCharacters(seconds).toLocaleString("en-US")} disabled={!narrated} className={cn(field, "mt-1.5 tabular-nums")} />
            <p className="mt-1 text-[12.5px] text-graphite">{voice.paid ? "The most ElevenLabs may bill for this video, revisions included." : "The local voice costs nothing; this only bounds how much is narrated."}</p>
          </div>
        </div>
      </details>
      <div className="mt-auto border-t border-rule bg-ground/60 px-5 py-4">
        <button type="button" onClick={onGenerate} disabled={sending || (footage !== null && footage.status !== "ready")} className="btn btn-create h-12 w-full text-[15px]">
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
          Generate draft
        </button>
        {error && (
          <p role="alert" className="mt-3 text-[13.5px] text-alert">
            {error}
          </p>
        )}
        <p className="mt-3 text-center text-[12.5px] text-graphite">Uses your Claude Code, up to {spendingLimit(values.budgetUsd)} of model spending. You can edit everything after.</p>
      </div>
    </aside>
  );
}
