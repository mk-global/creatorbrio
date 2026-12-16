"use client";

import { APPLIES_ENERGY, ENGINE_LABELS, RATE_RANGE, defaultModelOf, voiceProblems, type VoiceEnergy, type VoiceForm } from "@/lib/brand-voice";
import { NARRATION_ENGINES, type NarrationEngineName } from "@/types/production";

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
export function BrandVoiceFields({ form, onChange, keptPronunciations }: { form: VoiceForm; onChange: (form: VoiceForm) => void; keptPronunciations: number }) {
  const problems = voiceProblems(form);
  const set = (patch: Partial<VoiceForm>) => onChange({ ...form, ...patch });
  const defaultModel = defaultModelOf(form.engine);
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
            onChange={(e) => set({ engine: e.target.value as NarrationEngineName })}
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
            onChange={(e) => set({ voiceId: e.target.value })}
          />
          {hint("voiceId", form.engine === "elevenlabs" ? "The ID ElevenLabs shows for a voice in your voice library. Empty means no narration voice." : "The name your speech server gives a voice, such as af_heart. Empty means no narration voice.")}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="voice-model" className="mb-1.5 block text-[14px] font-semibold">
            Model <span className="font-normal text-graphite">(optional)</span>
          </label>
          <input
            id="voice-model"
            className="field"
            value={form.model}
            maxLength={64}
            spellCheck={false}
            autoComplete="off"
            placeholder={defaultModel}
            aria-invalid={problems.model !== undefined}
            aria-describedby="voice-model-hint"
            onChange={(e) => set({ model: e.target.value })}
          />
          {hint("model", `Empty uses ${defaultModel}.`)}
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
          {hint("rate", `From ${RATE_RANGE.min} to ${RATE_RANGE.max}; 1 is the voice's normal pace.`)}
        </div>
      </div>
      <div className="sm:max-w-[calc(50%-0.5rem)]">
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
      {keptPronunciations > 0 && (
        <p className="text-[13px] text-graphite">
          This voice also has {keptPronunciations} {keptPronunciations === 1 ? "pronunciation" : "pronunciations"}, kept as {keptPronunciations === 1 ? "it is" : "they are"}
          {form.voiceId.trim() === "" ? `; saving without a voice ID removes ${keptPronunciations === 1 ? "it" : "them"} too.` : "."}
        </p>
      )}
    </div>
  );
}
