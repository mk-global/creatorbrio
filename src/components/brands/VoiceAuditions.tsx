"use client";

/**
 * Compare voices (#512): up to five voices say the same short sample, each
 * with its cost beside the button that prepares it. Opening this, typing,
 * playing and choosing never ask a provider for speech; a prepared sample is
 * kept and played again for nothing. Choosing a voice fills in the form above,
 * and the brand's own Save keeps it.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { Check, Loader2, Pause, Play, X } from "lucide-react";

import { useAppStatus } from "@/components/app/useAppStatus";
import { ENGINE_LABELS, type VoiceForm } from "@/lib/brand-voice";
import { ELEVENLABS_MODELS } from "@/lib/video/narration/models";
import { auditionAudioUrl } from "@/lib/video/studio/api";
import { candidateKey, candidateOf, chooseCandidate, DEFAULT_SAMPLE, deliveryOf, isChosen, MAX_CANDIDATES, readComparison, withCandidate, writeComparison, type Candidate } from "@/lib/voice-auditions";
import { AddVoice } from "./AddVoice";
import { useAuditions } from "./useAuditions";

const modelName = (c: Candidate) => (c.engine === "local" ? ENGINE_LABELS.local : (ELEVENLABS_MODELS.find((m) => m.id === c.model)?.label ?? c.model));

const never = () => () => undefined;

/** The comparison is this browser's, which the server cannot know, so it is drawn once the page is in the browser (#515). */
export function VoiceAuditions(props: ComponentProps<typeof Comparison>) {
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  return inBrowser ? <Comparison {...props} /> : null;
}

function Comparison({ brandId, form, pronunciations, onChoose }: { brandId: string; form: VoiceForm; pronunciations: Record<string, string> | undefined; onChoose: (form: VoiceForm) => void }) {
  const engines = useAppStatus()?.narration?.engines ?? null;
  const [comparison, setComparison] = useState(() => {
    const kept = readComparison(brandId);
    const own = candidateOf(form);
    // The brand's own voice is the first to compare with, until the person makes their own list.
    return kept.candidates.length > 0 || !own ? kept : { ...kept, candidates: [own] };
  });
  const { sample, candidates } = comparison;
  useEffect(() => writeComparison(brandId, comparison), [brandId, comparison]);
  const delivery = useMemo(() => deliveryOf(form, pronunciations), [form, pronunciations]);
  const auditions = useAuditions(candidates, delivery, sample);

  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const toggle = (id: string) => {
    const audio = player.current;
    if (!audio) return;
    if (playing === id) return audio.pause();
    setFailed(null);
    // From the start every time, so two voices are always compared on the same words.
    audio.src = auditionAudioUrl(id);
    setPlaying(id);
    void audio.play().catch(() => {
      setPlaying((p) => (p === id ? null : p));
      setFailed(id);
    });
  };
  const setCandidates = (next: Candidate[]) => setComparison((c) => ({ ...c, candidates: next }));

  return (
    <div className="mt-6 max-w-[720px] rounded-[12px] border border-rule p-5">
      <h3 className="text-[15px] font-semibold">Compare voices</h3>
      <p className="mt-1 text-[13.5px] text-graphite">
        Up to {MAX_CANDIDATES} voices say the same sample, with the energy and tone chosen above. Preparing an ElevenLabs sample is billed once; playing it again is free.
      </p>
      <label htmlFor="audition-sample" className="mt-4 mb-1.5 block text-[14px] font-semibold">
        Sample
      </label>
      <textarea id="audition-sample" className="field min-h-[190px] resize-y" rows={8} maxLength={700} value={sample} aria-describedby="audition-sample-hint" onChange={(e) => setComparison((c) => ({ ...c, sample: e.target.value }))} />
      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-4 text-[13px] text-graphite">
        <p id="audition-sample-hint">A tone in brackets, such as [dry], changes the delivery on Eleven v4. It is never spoken.</p>
        {sample !== DEFAULT_SAMPLE && (
          <button type="button" className="font-medium underline underline-offset-2 hover:text-ink" onClick={() => setComparison((c) => ({ ...c, sample: DEFAULT_SAMPLE }))}>
            Use the original sample
          </button>
        )}
      </div>

      {candidates.length > 0 && (
        <ul className="mt-4 divide-y divide-rule border-y border-rule" aria-label="Voices to compare">
          {candidates.map((c) => {
            const key = candidateKey(c);
            const { plan, preparing, error } = auditions.sample(c);
            const ready = plan?.prepared ?? null;
            const chosen = isChosen(form, c);
            const off = engines !== null && !engines[c.engine].configured;
            const paid = c.engine === "elevenlabs";
            return (
              <li key={key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3" data-voice={c.voiceId}>
                <div className="min-w-0 flex-1 basis-[200px]">
                  <p className="truncate text-[15px] font-semibold">{c.name}</p>
                  <p className="truncate text-[13px] text-graphite">
                    {modelName(c)}
                    {c.name !== c.voiceId && <span className="meta"> · {c.voiceId}</span>}
                  </p>
                  {error ? (
                    <p role="alert" className="mt-1 text-[13px] text-alert">{error}</p>
                  ) : ready ? (
                    <p className="mt-1 text-[13px] text-graphite">
                      Ready, {Math.round(ready.durationMs / 1000)} s{paid ? `, billed ${ready.characters.toLocaleString("en-US")} characters` : ""}.{!ready.timed && " Its words could not be timed, so a video may not be able to use this voice."}
                    </p>
                  ) : off ? (
                    <p className="mt-1 text-[13px] text-graphite">{paid ? "Needs an ElevenLabs key in CreatorBrio's settings file." : "Needs the local speech server."}</p>
                  ) : null}
                  {!ready && !preparing && plan?.unsettled && (
                    <p className="mt-1 text-[13px]">
                      {plan.unsettled.charged !== null ? `ElevenLabs charged ${plan.unsettled.charged.toLocaleString("en-US")} characters for this sample, but it was not kept.` : "An earlier request for this sample may have been charged; your ElevenLabs usage page shows whether it was."} Preparing it again is billed again.
                    </p>
                  )}
                  {failed !== null && failed === ready?.id && <p role="alert" className="mt-1 text-[13px] text-alert">This sample could not be played.</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {ready ? (
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => toggle(ready.id)} aria-label={`${playing === ready.id ? "Stop" : "Play"} ${c.name}`}>
                      {playing === ready.id ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                      {playing === ready.id ? "Stop" : "Play"}
                    </button>
                  ) : (
                    <button type="button" className="btn btn-quiet btn-sm" disabled={!plan || preparing || off} onClick={() => void auditions.prepare(c).then((a) => a && toggle(a.id))}>
                      {preparing && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
                      {preparing ? "Preparing…" : !plan ? "Prepare sample" : paid ? `${plan.unsettled ? "Prepare again" : "Prepare"}: about ${plan.characters.toLocaleString("en-US")} paid characters` : "Prepare: free"}
                    </button>
                  )}
                  <button type="button" className="btn btn-quiet btn-sm" disabled={chosen} onClick={() => onChoose(chooseCandidate(form, c))}>
                    {chosen && <Check className="size-3.5" aria-hidden />}
                    {chosen ? "Chosen" : "Use this voice"}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove ${c.name} from the comparison`} disabled={preparing} onClick={() => setCandidates(candidates.filter((x) => candidateKey(x) !== key))}>
                    <X className="size-3.5" aria-hidden />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <AddVoice api={auditions.api} full={candidates.length >= MAX_CANDIDATES} onAdd={(c) => setCandidates(withCandidate(candidates, c))} />
      <p className="mt-4 text-[13px] text-graphite">Choosing a voice fills in the settings above. It is kept when you save the brand.</p>
      <audio ref={player} preload="none" onEnded={() => setPlaying(null)} onPause={() => setPlaying(null)} />
    </div>
  );
}
