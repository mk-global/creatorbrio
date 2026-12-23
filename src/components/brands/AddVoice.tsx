"use client";

import { useState } from "react";

import { defaultModelOf, ENGINE_LABELS } from "@/lib/brand-voice";
import { ELEVENLABS_MODELS, ELEVENLABS_V4_MODEL } from "@/lib/video/narration/models";
import { StudioApiError, type StudioApi } from "@/lib/video/studio/api";
import type { NarrationVoicesView } from "@/lib/video/studio/types";
import type { Candidate } from "@/lib/voice-auditions";
import { NARRATION_ENGINES, type NarrationEngineName } from "@/types/production";

const VOICE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * Adds a voice to compare: one of the person's own, listed only when they ask
 * (listing is free), or any voice by its id. The same voice can be added on
 * two models, to compare those.
 */
export function AddVoice({ api, full, onAdd }: { api: StudioApi; full: boolean; onAdd: (candidate: Candidate) => void }) {
  const [engine, setEngine] = useState<NarrationEngineName>("elevenlabs");
  const [model, setModel] = useState(ELEVENLABS_V4_MODEL);
  const [voiceId, setVoiceId] = useState("");
  const [listed, setListed] = useState<{ status: "idle" | "loading" } | { status: "ready"; voices: NarrationVoicesView } | { status: "error"; message: string }>({ status: "idle" });
  const voices = listed.status === "ready" ? (engine === "local" ? listed.voices.local?.map((id) => ({ id, name: id, about: "" })) : listed.voices.elevenlabs) ?? null : null;
  const problem = listed.status === "error" ? listed.message : listed.status === "ready" && engine === "elevenlabs" ? (listed.voices.elevenlabsProblem ?? (listed.voices.elevenlabs === null ? "ElevenLabs is not set up here yet, so its voices cannot be listed. You can still paste a voice ID." : null)) : null;
  const id = voiceId.trim();
  const valid = VOICE_ID.test(id);
  const add = () => {
    if (!valid || full) return;
    onAdd({ engine, voiceId: id, name: voices?.find((v) => v.id === id)?.name ?? id, model: engine === "elevenlabs" ? model : defaultModelOf("local") });
    setVoiceId("");
  };
  const list = async () => {
    setListed({ status: "loading" });
    try {
      setListed({ status: "ready", voices: await api.narrationVoices() });
    } catch (error) {
      setListed({ status: "error", message: error instanceof StudioApiError ? error.message : "The voices could not be listed." });
    }
  };
  if (full) return <p className="mt-4 text-[13px] text-graphite">Remove a voice to add another.</p>;
  return (
    <div className="mt-4">
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_1.45fr_1.3fr_auto]">
        <div>
          <label htmlFor="audition-engine" className="mb-1.5 block text-[13px] font-semibold">Engine</label>
          <select id="audition-engine" className="field" value={engine} onChange={(e) => { setEngine(e.target.value as NarrationEngineName); setVoiceId(""); }}>
            {NARRATION_ENGINES.map((e) => (
              <option key={e} value={e}>{ENGINE_LABELS[e]}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="audition-model" className="mb-1.5 block text-[13px] font-semibold">Model</label>
          <select id="audition-model" className="field" value={engine === "local" ? "" : model} disabled={engine === "local"} onChange={(e) => setModel(e.target.value)}>
            {engine === "local" ? <option value="">Its own</option> : ELEVENLABS_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="audition-voice" className="mb-1.5 block text-[13px] font-semibold">Voice</label>
          {voices && voices.length > 0 ? (
            <select id="audition-voice" className="field" value={voiceId} onChange={(e) => setVoiceId(e.target.value)}>
              <option value="">Choose a voice</option>
              {voices.map((v) => (
                <option key={v.id} value={v.id}>{v.about ? `${v.name} (${v.about})` : v.name}</option>
              ))}
            </select>
          ) : (
            <input id="audition-voice" className="field" value={voiceId} maxLength={64} spellCheck={false} autoComplete="off" placeholder="Paste a voice ID" onChange={(e) => setVoiceId(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
          )}
        </div>
        <button type="button" className="btn btn-quiet" disabled={!valid} onClick={add}>Add voice</button>
      </div>
      <div className="mt-2 text-[13px] text-graphite">
        {listed.status === "ready" && voices && voices.length > 0 ? (
          <button type="button" className="font-medium underline underline-offset-2 hover:text-ink" onClick={() => { setListed({ status: "idle" }); setVoiceId(""); }}>Paste a voice ID instead</button>
        ) : (
          <button type="button" className="font-medium underline underline-offset-2 hover:text-ink" disabled={listed.status === "loading"} onClick={() => void list()}>
            {listed.status === "loading" ? "Reading your voices…" : "Choose from my voices"}
          </button>
        )}
        {problem && <p role="status" className="mt-1">{problem}</p>}
      </div>
    </div>
  );
}
