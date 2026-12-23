"use client";

import { APPLIES_ENERGY, ENGINE_LABELS, RATE_RANGE, TONE_LABELS, defaultModelOf, isV4, modelChoice, voiceProblems, withEngine, type VoiceEnergy, type VoiceForm } from "@/lib/brand-voice";
import { ELEVENLABS_MODELS } from "@/lib/video/narration/models";
import type { BrandNarration } from "@/types/brand";
import { NARRATION_ENGINES, NARRATION_TONES, type NarrationEngineName, type NarrationTone } from "@/types/production";

const ENERGIES: ReadonlyArray<{ value: VoiceEnergy | ""; label: string }> = [
  { value: "", label: "The voice's normal delivery" },
  { value: "calm", label: "Calm" },
  { value: "neutral", label: "Neutral" },
  { value: "energetic", label: "Energetic" },
];

/**
 * The brand's narration voice (#366): the voice automatic production narrates
 * the brand's videos with, through ElevenLabs or the local engine (#349). The
 * voice ID is typed as the provider shows it; nothing here calls the provider
 * or the local speech server, so no key reaches the browser. A video
 * takes the voice when it is made, or when it is first narrated if it had
 * none, and keeps it. Pronunciations and a pitch shift the brand already
 * stores are kept as they are.
 */
export function BrandVoiceFields({ form, onChange, stored, keptPronunciations }: { form: VoiceForm; onChange: (form: VoiceForm) => void; stored?: BrandNarration; keptPronunciations: number }) {
  const problems = voiceProblems(form);
  const set = (patch: Partial<VoiceForm>) => onChange({ ...form, ...patch });
  const defaultModel = defaultModelOf(form.engine);
  const v4 = isV4(form);
  const chosen = modelChoice(form);
  const named = ELEVENLABS_MODELS.find((m) => m.id === chosen);
  const hint = (field: keyof typeof problems, text: string) => (
    <p id={`voice-${field}-hint`} className={`mt-1.5 text-[13px] ${problems[field] ? "text-alert" : "text-graphite"}`}>
      {problems[field] ?? text}
    </p>
  );
  return (
    <div className="mt-4 grid max-w-[560px] gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="voice-engine" className="mb-1.5 block text-[14px] font-semibold">
            Engine
          </label>
          <select
            id="voice-engine"
            className="field"
            value={form.engine}
            aria-describedby={form.engine === "local" ? "voice-engine-hint" : undefined}
            onChange={(e) => onChange(withEngine(form, e.target.value as NarrationEngineName, stored))}
          >
            {NARRATION_ENGINES.map((engine) => (
              <option key={engine} value={engine}>
                {ENGINE_LABELS[engine]}
              </option>
            ))}
          </select>
          {/* Whether it is set up is the installation's question (#349): a video with this voice says what is missing. */}
          {form.engine === "local" && (
            <p id="voice-engine-hint" className="mt-1.5 text-[13px] text-graphite">
              Needs a speech server and whisper.cpp set up on this computer; until they are, this brand&apos;s videos are made without narration and say what is missing.
            </p>
          )}
        </div>
        <div>
          <label htmlFor="voice-voiceId" className="mb-1.5 block text-[14px] font-semibold">
            Voice ID
          </label>
          <input
            id="voice-voiceId"
            className="field"
            value={form.voiceId}
            maxLength={64}
            spellCheck={false}
            autoComplete="off"
            placeholder="Paste a voice ID"
            aria-invalid={problems.voiceId !== undefined}
            aria-describedby="voice-voiceId-hint"
            // A name belongs to the voice it was given to.
            onChange={(e) => set({ voiceId: e.target.value, voiceName: "" })}
          />
          {hint("voiceId", form.engine === "elevenlabs" ? "The ID ElevenLabs shows for a voice in your voice library. Empty means no narration voice." : "The name your speech server gives a voice, such as af_heart. Empty means no narration voice.")}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="voice-model" className="mb-1.5 block text-[14px] font-semibold">
            Model
          </label>
          {form.engine === "elevenlabs" && (
            <select
              id="voice-model"
              className="field"
              value={chosen}
              aria-invalid={chosen !== "other" && problems.model !== undefined}
              aria-describedby="voice-model-hint"
              onChange={(e) => set(e.target.value === "other" ? { model: "", otherModel: true } : { model: e.target.value, otherModel: false })}
            >
              {/* A voice saved without a model keeps the one it has always used, and says so. */}
              {chosen === "" && <option value="">Multilingual v2 (as saved)</option>}
              {ELEVENLABS_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
              <option value="other">Another model…</option>
            </select>
          )}
          {(form.engine !== "elevenlabs" || chosen === "other") && (
            <input
              id={form.engine === "elevenlabs" ? "voice-model-name" : "voice-model"}
              className={form.engine === "elevenlabs" ? "field mt-2" : "field"}
              value={form.model}
              maxLength={64}
              spellCheck={false}
              autoComplete="off"
              aria-label={form.engine === "elevenlabs" ? "Model name" : undefined}
              placeholder={defaultModel}
              aria-invalid={problems.model !== undefined}
              aria-describedby="voice-model-hint"
              onChange={(e) => set({ model: e.target.value })}
            />
          )}
          {hint("model", named ? named.note : chosen === "" && form.engine === "elevenlabs" ? "This voice was saved without a model, which uses Multilingual v2. Choose Eleven v4 for expressive commentary." : `Empty uses ${defaultModel}.`)}
        </div>
        <div>
          <label htmlFor="voice-rate" className="mb-1.5 block text-[14px] font-semibold">
            Speaking rate <span className="font-normal text-graphite">(optional)</span>
          </label>
          <input
            id="voice-rate"
            className="field num"
            value={form.rate}
            inputMode="decimal"
            maxLength={6}
            placeholder="1"
            aria-invalid={problems.rate !== undefined}
            aria-describedby="voice-rate-hint"
            onChange={(e) => set({ rate: e.target.value })}
          />
          {hint("rate", v4 ? "Eleven v4 has no speaking rate: it keeps the voice's own pace." : `From ${RATE_RANGE.min} to ${RATE_RANGE.max}; 1 is the voice's normal pace.`)}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
        <label htmlFor="voice-energy" className="mb-1.5 block text-[14px] font-semibold">
          Energy
        </label>
        <select
          id="voice-energy"
          className="field"
          value={form.energy}
          aria-describedby={APPLIES_ENERGY[form.engine] ? undefined : "voice-energy-hint"}
          onChange={(e) => set({ energy: e.target.value as VoiceEnergy | "" })}
        >
          {ENERGIES.map((e) => (
            <option key={e.value} value={e.value}>
              {e.label}
            </option>
          ))}
        </select>
        {/* Kept, not cleared: it applies again if the brand moves to an engine that has it. */}
        {!APPLIES_ENERGY[form.engine] && (
          <p id="voice-energy-hint" className="mt-1.5 text-[13px] text-graphite">
            The local engine does not apply energy; its voice keeps its normal delivery.
          </p>
        )}
        </div>
        {(v4 || form.tone !== "") && (
          <div>
            <label htmlFor="voice-tone" className="mb-1.5 block text-[14px] font-semibold">
              Usual tone
            </label>
            <select id="voice-tone" className="field" value={form.tone} aria-describedby="voice-tone-hint" onChange={(e) => set({ tone: e.target.value as NarrationTone | "" })}>
              <option value="">The voice&apos;s own</option>
              {NARRATION_TONES.map((tone) => (
                <option key={tone} value={tone}>
                  {TONE_LABELS[tone]}
                </option>
              ))}
            </select>
            <p id="voice-tone-hint" className="mt-1.5 text-[13px] text-graphite">
              {v4 ? "How a passage starts when its script gives no tone. It is never spoken or captioned." : "Only Eleven v4 applies a tone; it is kept for then."}
            </p>
          </div>
        )}
      </div>
      {form.voiceId.trim() !== "" && (
        <div className="sm:max-w-[272px]">
          <label htmlFor="voice-name" className="mb-1.5 block text-[14px] font-semibold">
            Name <span className="font-normal text-graphite">(optional)</span>
          </label>
          <input id="voice-name" className="field" value={form.voiceName ?? ""} maxLength={80} autoComplete="off" aria-describedby="voice-name-hint" onChange={(e) => set({ voiceName: e.target.value })} />
          <p id="voice-name-hint" className="mt-1.5 text-[13px] text-graphite">
            What you call this voice. Video Studio shows it with the voice ID and the model.
          </p>
        </div>
      )}
      {keptPronunciations > 0 && (
        <p className="text-[13px] text-graphite">
          This voice also has {keptPronunciations} {keptPronunciations === 1 ? "pronunciation" : "pronunciations"}, kept as {keptPronunciations === 1 ? "it is" : "they are"}
          {form.voiceId.trim() === "" ? `; saving without a voice ID removes ${keptPronunciations === 1 ? "it" : "them"} too.` : "."}
        </p>
      )}
    </div>
  );
}
