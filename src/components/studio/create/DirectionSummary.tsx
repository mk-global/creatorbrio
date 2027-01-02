"use client";

/**
 * The creative direction screen's production panel (#498): what the video is
 * made from, and only the settings that change it: platform, length, brand,
 * narration with the voice it would use, the balance of a video from footage,
 * and how captions are made. Technical caps are under Advanced settings. Make
 * this video is the screen's one create action.
 */
import { ChevronDown, Film, Globe, Loader2, Sparkles } from "lucide-react";

import type { LearnedRead } from "@/components/brands/useLearned";
import { brandDisplayName } from "@/lib/brand-display";
import { defaultNarrationCharacters, MAX_BUDGET_USD, narrationEstimate } from "@/lib/video/autopilot/budget-limits";
import type { MixForm } from "@/lib/playbook-form";
import type { DialoguePreference } from "@/lib/video/studio/creative-presets";
import type { VideoFormat } from "@/lib/video/studio/creation-prefs";
import type { VoiceChoice } from "@/lib/video/studio/narration-choice";
import { chosenLength, type LengthChoice } from "@/lib/video/studio/video-length";
import { lengthToAllow, PLATFORMS, studioBudgetUsd } from "@/lib/video/studio/video-start";
import type { Brand } from "@/types/brand";
import { cn } from "@/lib/utils";
import { BalanceRow } from "./BalanceRow";
import { LengthRow } from "./LengthRow";
import { PlaybookRow } from "./PlaybookRow";
import { controlClass, Row, Segmented, Switch } from "./SummaryParts";

/** What the panel holds; how long the video is (#558) is `LengthChoice`. */
export interface SummaryValues extends LengthChoice {
  format: VideoFormat;
  brandId: string | null;
  narration: boolean;
  /** How a video from footage divides its time (#514), and the numbers typed for this video when that is `custom`. */
  dialogue: DialoguePreference;
  mix?: MixForm | null;
  /** The local voice chosen for a video whose brand voice cannot narrate here (#502). */
  localVoice: string | null;
  budgetUsd: string;
  narrationCharacters: string;
  /** Whether the video starts from the brand's Video Playbook (#512) and what its videos taught (#531). */
  playbook?: boolean;
}

/** What a video from footage is made from: read, still being read, or not found (`null` for a video from a topic). */
export type Footage = { status: "ready"; title: string; films: number; minutes: number | null } | { status: "loading" } | { status: "missing" } | null;

/** The model spending limit the video starts with: the one typed under Advanced settings when it is a valid amount, else the Studio's for its length. */
function spendingLimit(typed: string, usual: number): string {
  const n = Number(typed.trim());
  return `$${(typed.trim() !== "" && Number.isFinite(n) && n > 0 && n <= MAX_BUDGET_USD ? n : usual).toFixed(2)}`;
}

export function DirectionSummary({
  footage,
  onChooseFootage,
  values,
  onChange,
  brands,
  learned,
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
  /** What the chosen brand's videos teach about its motion graphics (#531). */
  learned: LearnedRead;
  voice: VoiceChoice;
  sending: boolean;
  error: string | null;
  onGenerate: () => void;
}) {
  const length = chosenLength(values.format, values);
  const allowed = lengthToAllow(values.format, values);
  const usualBudget = studioBudgetUsd(allowed);
  // The length the script is written to; null while what was typed cannot be used, and then nothing is worked out from it.
  const seconds = values.open ? null : length.aim;
  const narrationSeconds = values.open ? allowed : length.aim;
  const narrated = values.narration && voice.available;
  const brand = brands.find((b) => b.id === values.brandId) ?? null;
  // The most narration may bill: the allowance typed under Advanced settings, else the one derived from the length.
  const typed = Number(values.narrationCharacters.replace(/[,\s]/g, ""));
  const ceiling = values.narrationCharacters.trim() !== "" && Number.isSafeInteger(typed) && typed > 0 ? typed : narrationSeconds === null ? null : defaultNarrationCharacters(narrationSeconds);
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
                {footage ? `${footage.films === 1 ? "1 video" : `${footage.films} videos`}${footage.minutes ? ` · ${footage.minutes} min of footage` : ""}` : "Every fact keeps the source it was read in"}
              </span>
            </span>
          </p>
        )}
      </Row>
      <Row label="Platform">
        <Segmented name="Platform" options={PLATFORMS} value={values.format} onChange={(format) => onChange({ format })} />
      </Row>
      <LengthRow format={values.format} choice={values} chosen={length} onChange={onChange} />
      <Row label="Brand">
        <label htmlFor="video-brand" className="sr-only">
          Brand
        </label>
        <select id="video-brand" value={values.brandId ?? ""} onChange={(e) => onChange({ brandId: e.target.value })} disabled={brands.length === 0} className={controlClass}>
          {brands.length === 0 && <option value="">Default brand</option>}
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {brandDisplayName(b)}
            </option>
          ))}
        </select>
      </Row>
      <PlaybookRow brand={brand} learned={learned} on={values.playbook === true} onChange={(playbook) => onChange({ playbook })} />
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
            <select id="video-voice" value={voice.localVoice} onChange={(e) => onChange({ localVoice: e.target.value })} disabled={!narrated} className={cn(controlClass, "mt-1.5")}>
              {voice.localVoices.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            {voice.note && <p className="mt-1.5 text-[12.5px] text-graphite">{voice.note}</p>}
          </div>
        )}
        {narrated && voice.paid && ceiling !== null && (
          <p className="mt-2 text-[13px] text-graphite">
            {seconds === null ? "ElevenLabs bills what the narrator says once the words stand," : `ElevenLabs bills about ${narrationEstimate(seconds).toLocaleString("en-US")} characters for one narration of this length,`} and at most {ceiling.toLocaleString("en-US")} for this video, revisions included. Change the allowance under Advanced settings.
          </p>
        )}
      </Row>
      {footage && <BalanceRow choice={values.dialogue} own={values.mix ?? null} playbook={(values.playbook && brand?.playbook) || null} seconds={seconds} onChange={onChange} />}
      <Row label="Captions">
        <p className="text-[14px] text-ink">Timed to what is said, unless you ask for none.</p>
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
            <input id="video-budget" inputMode="decimal" value={values.budgetUsd} onChange={(e) => onChange({ budgetUsd: e.target.value })} placeholder={usualBudget.toFixed(2)} className={cn(controlClass, "mt-1.5 tabular-nums")} />
            <p className="mt-1 text-[12.5px] text-graphite">A ceiling, not a charge: Claude runs on your plan, and stops to ask you when this is used.</p>
          </div>
          <div>
            <label htmlFor="video-allowance" className="block text-[13px] font-semibold text-ink">
              Narration allowance (characters)
            </label>
            <input id="video-allowance" inputMode="numeric" value={values.narrationCharacters} onChange={(e) => onChange({ narrationCharacters: e.target.value })} placeholder={narrationSeconds === null ? undefined : defaultNarrationCharacters(narrationSeconds).toLocaleString("en-US")} disabled={!narrated} className={cn(controlClass, "mt-1.5 tabular-nums")} />
            <p className="mt-1 text-[12.5px] text-graphite">{voice.paid ? "The most ElevenLabs may bill for this video, revisions included." : "The local voice costs nothing; this only bounds how much is narrated."}</p>
          </div>
        </div>
      </details>
      <div className="mt-auto border-t border-rule bg-ground/60 px-5 py-4">
        <button type="button" onClick={onGenerate} disabled={sending || (footage !== null && footage.status !== "ready")} className="btn btn-create h-12 w-full text-[15px]">
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
          Make this video
        </button>
        {error && (
          <p role="alert" className="mt-3 text-[13.5px] text-alert">
            {error}
          </p>
        )}
        <p className="mt-3 text-center text-[12.5px] text-graphite">Claude works on your plan, up to {spendingLimit(values.budgetUsd, usualBudget)} counted at API prices. {footage ? "What is said in your footage, notes on it and still pictures of it and of the draft go to Claude; no sound does." : "Still pictures of the draft go to Claude; no sound does."} You can write to it while it works, and edit everything.</p>
      </div>
    </aside>
  );
}
