"use client";

/**
 * Creative direction (#498): the kind of video, a working title, the creative
 * direction in the creator's own words (up to 10,000 characters with the
 * preset's, line breaks kept) and any further instructions, beside the
 * production panel. Make this video gives it to Claude (#622) with exactly
 * what `buildStartRequest` builds and the rules for this video, and opens it.
 */
import { useEffect, useId, useMemo, useState } from "react";

import { useApp } from "@/components/app/AppContext";
import { useAppStatus } from "@/components/app/useAppStatus";
import { useLearned } from "@/components/brands/useLearned";
import { StudioApiError } from "@/lib/video/studio/api";
import { balanceFor, presetsFor, remainingCharacters } from "@/lib/video/studio/creative-presets";
import { readPrefs, rememberedBrand, startingChoices, writePrefs, type CreationDraft } from "@/lib/video/studio/creation-prefs";
import { defaultVideoBrand, voiceFor } from "@/lib/video/studio/narration-choice";
import { startErrorMessage } from "@/lib/video/studio/studio-messages";
import { startDirected } from "@/lib/video/studio/director";
import { rulesFromForm, type RuleForm } from "@/lib/rules-form";
import { buildStartRequest } from "@/lib/video/studio/video-start";
import { cn } from "@/lib/utils";
import { CreateHeader } from "./CreateHeader";
import { DirectionSummary, type Footage, type SummaryValues } from "./DirectionSummary";
import { RulesFields } from "./RulesFields";
import { SOURCE_STEPS } from "./LibraryScreen";
import { PresetGrid } from "./PresetGrid";
import { useLibrary } from "./useLibrary";
import { useStudioApi } from "../workspace";

const TOPIC_STEPS = ["Story", "Generate"] as const;

const DIRECTION_HINT = {
  source:
    "The story you want to tell and the opening hook. Who it is for and the tone. The moments and lines to use, and what to avoid. How the narration and the original dialogue should work together.",
  topic: "What the video is about and the question it answers. The opening hook, who it is for and the tone. Points to cover, sources to use, and anything to avoid.",
};

const textArea = "w-full rounded-[10px] bg-sheet px-4 py-3 text-[15px] leading-relaxed text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] placeholder:text-placeholder focus-visible:outline-2 focus-visible:outline-offset-1";

export function DirectionScreen({ draft, onChange, onBack, onStarted }: { draft: CreationDraft; onChange: (next: CreationDraft) => void; onBack: () => void; onStarted: (productionId: string) => void }) {
  const { brands, selectedBrandId, error: brandsError, reload: reloadBrands } = useApp();
  const status = useAppStatus();
  const engines = status?.narration?.engines ?? null;
  const api = useStudioApi();
  const library = useLibrary(draft.kind === "source" ? draft.collectionId : null);
  // The status may never answer; after a short wait the panel opens without it, and the voice says it is still being checked.
  // The wait outlasts the status's two-second bound on reading the local voices (#502), so a slow speech server does not
  // open the panel on one brand and switch it to another when the status arrives.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), 3000);
    return () => clearTimeout(timer);
  }, []);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState<RuleForm[]>([]);
  const id = useId();

  // The remembered preferences, once the brands and the voices on this computer are known; then what the person changes.
  const [edits, setEdits] = useState<Partial<SummaryValues>>({});
  const ready = brands.length > 0 && (status !== null || waited);
  const remembered = useMemo(() => {
    if (!ready) return null;
    const prefs = readPrefs();
    const brandId = edits.brandId ?? defaultVideoBrand(brands, rememberedBrand(prefs, selectedBrandId), selectedBrandId, engines);
    const brand = brands.find((b) => b.id === brandId) ?? null;
    // Also for a brand without one: its videos may have taught it something, which the switch leaves out too (#531).
    const playbook = edits.playbook !== false;
    return { format: prefs.format, seconds: prefs.seconds, brandId, ...startingChoices(prefs, brand, playbook), localVoice: prefs.localVoice, playbook, budgetUsd: "", narrationCharacters: "" } satisfies SummaryValues;
  }, [ready, brands, selectedBrandId, engines, edits.brandId, edits.playbook]);
  // A brand's own balance, chosen for one brand, is not a choice for a brand that says nothing of it.
  const chosen = remembered && edits.dialogue === "brand" && remembered.dialogue !== "brand" ? { ...edits, dialogue: remembered.dialogue } : edits;
  const values: SummaryValues | null = remembered && { ...remembered, ...chosen, playbook: remembered.playbook };

  const brand = brands.find((b) => b.id === values?.brandId) ?? null;
  const learned = useLearned(brand?.id ?? null);
  const voice = voiceFor(brand, engines, values?.localVoice ?? null);
  const collection = library.collections.status === "ready" ? (library.collections.value.find((c) => c.id === draft.collectionId) ?? null) : null;
  const source = useMemo(() => {
    if (draft.kind !== "source" || !collection) return null;
    const chosen = draft.mediaIds.filter((m) => collection.mediaIds.includes(m));
    const known = library.media.status === "ready" ? library.media.value : null;
    const us = chosen.reduce((sum, m) => {
      const f = known?.get(m)?.facts;
      return sum + (f && "durationUs" in f && typeof f.durationUs === "number" ? f.durationUs : 0);
    }, 0);
    return { collectionId: collection.id, title: collection.title, mediaIds: collection.mediaIds, chosen, minutes: us > 0 ? Math.round(us / 60_000_000) : null };
  }, [draft, collection, library.media]);

  // A video from footage waits for its footage: while it is read, and when it cannot be found, nothing is sent (#498).
  const footage: Footage = draft.kind !== "source" ? null : source ? { status: "ready", title: source.title, films: source.chosen.length, minutes: source.minutes } : draft.collectionId === null || library.collections.status !== "loading" ? { status: "missing" } : { status: "loading" };

  /** A setting the person changed; what the last Generate was refused for may be what they just put right. */
  function change(next: Partial<SummaryValues>) {
    setEdits((now) => ({ ...now, ...next }));
    setError(null);
  }

  const direction = { kind: draft.kind, presetId: draft.presetId, direction: draft.direction, additional: draft.additional };
  const remaining = remainingCharacters(direction);

  async function generate() {
    if (!values || sending) return;
    const built = buildStartRequest({ direction, title: draft.title, format: values.format, open: values.open, seconds: values.seconds, typedLength: values.typedLength, typedRange: values.typedRange, brandId: values.brandId, narration: values.narration, voiceAvailable: voice.available, localVoice: voice.localVoice, budgetUsd: values.budgetUsd, narrationCharacters: values.narrationCharacters, playbook: values.playbook, balance: balanceFor(values.dialogue, (values.playbook && brand?.playbook) || null, values.mix ?? null), source: source && { collectionId: source.collectionId, mediaIds: source.mediaIds, chosen: source.chosen } });
    if (!built.ok) return setError(built.message);
    const own = rulesFromForm(rules);
    if (!own.ok) return setError(`The rules for this video: ${own.error}.`);
    setSending(true);
    setError(null);
    try {
      const started = await startDirected(api, { ...built.request, ...(own.rules.length > 0 ? { rules: own.rules } : {}) });
      writePrefs({ format: values.format, seconds: built.request.durationSeconds ?? values.seconds, brandId: values.brandId, narration: values.narration, dialogue: values.dialogue === "custom" ? readPrefs().dialogue : values.dialogue, localVoice: voice.localVoice ?? values.localVoice, chosenBrandId: selectedBrandId, savedAt: new Date().toISOString() });
      onStarted(started.productionId);
    } catch (e) {
      setError(startErrorMessage(e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page"), source?.chosen.length ?? 0));
      setSending(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CreateHeader steps={draft.kind === "source" ? SOURCE_STEPS : TOPIC_STEPS} current={draft.kind === "source" ? 1 : 0} onBack={onBack} backLabel={draft.kind === "source" ? "Footage" : "Video Studio"} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-[1480px] gap-8 px-4 py-8 sm:px-8 lg:grid-cols-[minmax(0,1fr)_380px] xl:gap-12 xl:px-12">
          <div className="min-w-0 space-y-10">
            <div>
              <h1 className="type-title">Creative direction</h1>
              <p className="mt-2 text-[16px] text-graphite">{draft.kind === "source" ? "Tell Claude what the video should be. As much or as little as you like: what you leave open, Claude decides." : "Tell Claude what the video should explain. What you leave open, Claude decides."}</p>
            </div>
            <PresetGrid presets={presetsFor(draft.kind)} value={draft.presetId} onChange={(presetId) => onChange({ ...draft, presetId })} />
            <div>
              <label htmlFor={`${id}-title`} className="type-section block">
                Working title
              </label>
              <input id={`${id}-title`} value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} maxLength={140} placeholder="Optional: named from your direction if left empty" className={cn(textArea, "mt-4 h-12 py-0 text-[16px]")} />
            </div>
            <div>
              <label htmlFor={`${id}-direction`} className="type-section block">
                Creative direction
              </label>
              <textarea id={`${id}-direction`} value={draft.direction} onChange={(e) => onChange({ ...draft, direction: e.target.value })} rows={11} placeholder={DIRECTION_HINT[draft.kind]} aria-describedby={`${id}-count`} className={cn(textArea, "mt-4 min-h-[260px] resize-y")} />
              <p id={`${id}-count`} className={cn("mt-1.5 text-right text-[12.5px] tabular-nums", remaining < 0 ? "text-alert" : "text-graphite")}>
                {remaining < 0 ? `${(-remaining).toLocaleString("en-US")} characters over the limit` : `${remaining.toLocaleString("en-US")} characters left`}
              </p>
            </div>
            <div>
              <label htmlFor={`${id}-additional`} className="type-section block">
                Additional instructions <span className="text-[15px] font-normal text-graphite">(optional)</span>
              </label>
              <textarea id={`${id}-additional`} value={draft.additional} onChange={(e) => onChange({ ...draft, additional: e.target.value })} rows={4} placeholder="Anything else: words to pronounce, a call to action, a line to end on." className={cn(textArea, "mt-4 resize-y")} />
            </div>
            <div>
              <h2 className="type-section">
                Rules for this video <span className="text-[15px] font-normal text-graphite">(optional)</span>
              </h2>
              <div className="mt-3">
                <RulesFields id={id} rules={rules} onChange={setRules} hint="Beside your brand's own, for this video only. Claude settles each Must before it finishes, or tells you why it could not." />
              </div>
            </div>
          </div>
          <div className="lg:sticky lg:top-8 lg:self-start">
            {values ? (
              <DirectionSummary footage={footage} onChooseFootage={onBack} values={values} onChange={change} brands={brands} learned={learned} voice={voice} sending={sending} error={error} onGenerate={() => void generate()} />
            ) : brands.length === 0 && brandsError ? (
              <div className="panel p-6" role="alert">
                <p className="text-[15px] font-semibold text-ink">Your brands could not be read.</p>
                <p className="mt-1.5 text-[14px] text-graphite">A video is made with one of your brands, so nothing can be generated until they load.</p>
                <button type="button" className="btn btn-quiet btn-sm mt-4" onClick={() => void reloadBrands()}>
                  Try again
                </button>
              </div>
            ) : (
              <div className="panel h-[520px] animate-pulse" aria-label="Reading your settings" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
