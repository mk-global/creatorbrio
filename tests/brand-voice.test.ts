/**
 * The Brands screen's narration voice (#366): the form's rules, what it saves,
 * and the fields as they render. Rendered without a browser, as in
 * tests/studio-narration.test.ts; the route that stores the voice is covered
 * in tests/brands.test.ts.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BrandVoiceFields } from "@/components/brands/BrandVoiceFields";
import { APPLIES_ENERGY, defaultModelOf, modelChoice, narrationFromForm, voiceFormOf, voiceProblems, withEngine, type VoiceForm } from "@/lib/brand-voice";
import { DEFAULT_NARRATION_MODELS, NARRATION_CAPABILITIES } from "@/lib/video/narration/config";
import { auditionBody, candidateOf, chooseCandidate, DEFAULT_SAMPLE, deliveryOf, isChosen, moveComparison, readComparison, withCandidate, writeComparison } from "@/lib/voice-auditions";
import type { BrandNarration } from "@/types/brand";

const empty: VoiceForm = { engine: "elevenlabs", voiceId: "", model: "", rate: "", energy: "", tone: "" };

function find(node: ReactNode, accept: (props: Record<string, unknown>) => boolean): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, accept);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (accept(node.props)) return node;
  return find(node.props.children as ReactNode, accept);
}

describe("the narration voice form", () => {
  // Changed with #510: a new voice starts on Eleven v4, the recommended model; before, the form named none and meant Multilingual v2.
  it("shows a stored voice, or an empty form on ElevenLabs with the recommended model", () => {
    expect(voiceFormOf(undefined)).toEqual({ ...empty, model: "eleven_v4" });
    // A voice stored without a model keeps none, so it stays the Multilingual v2 voice it was.
    expect(voiceFormOf({ engine: "elevenlabs", voiceId: "voice-abc" })).toEqual({ ...empty, voiceId: "voice-abc" });
    expect(voiceFormOf({ engine: "local", voiceId: "af_heart", model: "kokoro-1", direction: { rate: 1.1, energy: "calm", pitchShift: 3 } })).toEqual({ engine: "local", voiceId: "af_heart", model: "kokoro-1", rate: "1.1", energy: "calm", tone: "" });
  });

  it("says what is wrong with a voice ID, model or rate before anything is sent", () => {
    expect(voiceProblems(empty)).toEqual({});
    expect(voiceProblems({ ...empty, voiceId: "21m00Tcm4TlvDq8ikWAM", model: "eleven_multilingual_v2", rate: "1.25", energy: "energetic" })).toEqual({});
    expect(voiceProblems({ ...empty, voiceId: "a voice" }).voiceId).toMatch(/letters, digits, - or _/);
    expect(voiceProblems({ ...empty, voiceId: "x".repeat(65) }).voiceId).toBeDefined();
    expect(voiceProblems({ ...empty, voiceId: "v", model: "bad model" }).model).toMatch(/model name/);
    for (const rate of ["0.79", "1.26", "fast", "1e9"]) expect(voiceProblems({ ...empty, voiceId: "v", rate }).rate, rate).toMatch(/from 0.8 to 1.25/);
    // Delivery without a voice is not a voice.
    expect(voiceProblems({ ...empty, energy: "calm" }).voiceId).toMatch(/Enter a voice ID/);
    expect(narrationFromForm({ ...empty, voiceId: "a voice" }, undefined)).toEqual({ ok: false });
  });

  it("saves the voice typed, trimmed, with the stored pronunciations and pitch shift it does not show", () => {
    const stored: BrandNarration = { engine: "elevenlabs", voiceId: "voice-abc", pronunciations: { Lovell: "LUV-ul" }, direction: { pitchShift: -2, energy: "neutral" } };
    const saved = narrationFromForm({ ...voiceFormOf(stored), voiceId: " voice-xyz ", model: " eleven_turbo_v2_5 ", rate: "0.9" }, stored);
    expect(saved).toEqual({ ok: true, narration: { engine: "elevenlabs", voiceId: "voice-xyz", model: "eleven_turbo_v2_5", pronunciations: { Lovell: "LUV-ul" }, direction: { rate: 0.9, energy: "neutral", pitchShift: -2 } } });
  });

  it("gives back the stored narration itself when nothing changed, so the save is no change to it", () => {
    const stored: BrandNarration = { engine: "elevenlabs", voiceId: "voice-abc", model: "eleven_multilingual_v2", pronunciations: { "Dr.": "Doctor" }, direction: { rate: 1.1 } };
    const saved = narrationFromForm(voiceFormOf(stored), stored);
    expect(saved.ok && saved.narration).toBe(stored);
  });

  it("removes a stored voice when its ID is cleared, and sends nothing when there was none", () => {
    expect(narrationFromForm(empty, { engine: "elevenlabs", voiceId: "voice-abc" })).toEqual({ ok: true, narration: null });
    expect(narrationFromForm(empty, undefined)).toEqual({ ok: true, narration: undefined });
  });
});

describe("the narration voice fields", () => {
  const changes: VoiceForm[] = [];
  const render = (form: VoiceForm, kept = 0) => BrandVoiceFields({ form, onChange: (f) => void changes.push(f), keptPronunciations: kept }) as ReactNode;

  it("labels every field and names the default model", () => {
    const html = renderToStaticMarkup(render(empty) as ReactElement);
    for (const label of ["Engine", "Voice ID", "Model", "Speaking rate", "Energy"]) expect(html, label).toContain(label);
    // A voice saved without a model says which model that is (#510).
    expect(html).toContain("This voice was saved without a model, which uses Multilingual v2.");
    expect(html).toContain("The ID ElevenLabs shows for a voice in your voice library.");
    // A plain name, true whether or not it is set up here; what it needs is said beside it.
    expect(html).toContain("Local engine (on this computer)");
    expect(html).not.toMatch(/needs setup|not available/);
    expect(html).not.toContain("voice-energy-hint");
    expect(html).not.toContain("elevenlabs.io");
    // What the local engine needs is said only once it is chosen.
    expect(html).not.toContain("voice-engine-hint");
  });

  // Changed with #349: until the local engine shipped, #366 showed it but never let it be chosen; now it exists, so it can be.
  it("lets the local engine be chosen, says what it needs on this computer, and names its default model (#349)", () => {
    const options = (form: VoiceForm) => {
      const select = find(render(form), (p) => p.id === "voice-engine")!;
      return (select.props.children as ReactElement<{ value: string; disabled?: boolean }>[]).map((o) => [o.props.value, !!o.props.disabled]);
    };
    expect(options(empty)).toEqual([["elevenlabs", false], ["local", false]]);
    expect(options({ ...empty, engine: "local" })).toEqual([["elevenlabs", false], ["local", false]]);
    changes.length = 0;
    (find(render(empty), (p) => p.id === "voice-engine")!.props.onChange as (e: unknown) => void)({ target: { value: "local" } });
    expect(changes).toEqual([{ ...empty, engine: "local", otherModel: false }]);

    const local = { ...empty, engine: "local" as const, voiceId: "af_heart" };
    const tree = render(local);
    expect(find(tree, (p) => p.id === "voice-engine")!.props["aria-describedby"]).toBe("voice-engine-hint");
    const html = renderToStaticMarkup(tree as ReactElement);
    expect(html).toContain("Needs a speech server and whisper.cpp set up on this computer; until they are, this brand&#x27;s videos are made without narration and say what is missing.");
    expect(html).toContain("The name your speech server gives a voice, such as af_heart.");
    // The model the form names is the one the server fixes into a voice with none.
    for (const engine of ["elevenlabs", "local"] as const) expect(defaultModelOf(engine), engine).toBe(DEFAULT_NARRATION_MODELS[engine]);
    expect(html).toContain('placeholder="kokoro"');
    expect(html).toContain("Empty uses kokoro.");
    expect(html).not.toContain("ElevenLabs shows");
    // No qualification is claimed for it.
    expect(html).not.toMatch(/qualified|recommended/i);
    expect(narrationFromForm({ ...local, rate: "1.1" }, undefined)).toEqual({ ok: true, narration: { engine: "local", voiceId: "af_heart", direction: { rate: 1.1 } } });
  });

  it("says the local engine does not apply energy, and keeps the energy chosen (#349)", () => {
    // The form says what each engine's declared capabilities say.
    for (const engine of ["elevenlabs", "local"] as const) expect(APPLIES_ENERGY[engine], engine).toBe(NARRATION_CAPABILITIES[engine].energy);
    const local: VoiceForm = { ...empty, engine: "local", voiceId: "af_heart", energy: "calm" };
    const tree = render(local);
    const energy = find(tree, (p) => p.id === "voice-energy")!;
    expect(energy.props.value).toBe("calm");
    expect(energy.props["aria-describedby"]).toBe("voice-energy-hint");
    expect(renderToStaticMarkup(tree as ReactElement)).toContain("The local engine does not apply energy; its voice keeps its normal delivery.");
    expect(narrationFromForm(local, undefined)).toEqual({ ok: true, narration: { engine: "local", voiceId: "af_heart", direction: { energy: "calm" } } });
    const eleven = render({ ...local, engine: "elevenlabs" });
    expect(find(eleven, (p) => p.id === "voice-energy")!.props["aria-describedby"]).toBeUndefined();
    expect(renderToStaticMarkup(eleven as ReactElement)).not.toContain("does not apply energy");
  });

  it("marks a field that cannot be saved and says why in its hint", () => {
    const tree = render({ ...empty, voiceId: "a voice", rate: "3" });
    expect(find(tree, (p) => p.id === "voice-voiceId")!.props["aria-invalid"]).toBe(true);
    expect(find(tree, (p) => p.id === "voice-rate")!.props["aria-invalid"]).toBe(true);
    expect(find(tree, (p) => p.id === "voice-model")!.props["aria-invalid"]).toBe(false);
    const html = renderToStaticMarkup(tree as ReactElement);
    expect(html).toMatch(/id="voice-voiceId-hint" class="[^"]*text-alert[^"]*">Use the voice ID as your provider shows it/);
    expect(html).toMatch(/id="voice-rate-hint" class="[^"]*text-alert/);
  });

  it("changes one field at a time, keeping the others", () => {
    changes.length = 0;
    (find(render({ ...empty, voiceId: "voice-abc" }), (p) => p.id === "voice-model")!.props.onChange as (e: unknown) => void)({ target: { value: "eleven_v3" } });
    (find(render({ ...empty, voiceId: "voice-abc" }), (p) => p.id === "voice-energy")!.props.onChange as (e: unknown) => void)({ target: { value: "energetic" } });
    expect(changes).toEqual([
      { ...empty, voiceId: "voice-abc", model: "eleven_v3", otherModel: false },
      { ...empty, voiceId: "voice-abc", energy: "energetic" },
    ]);
  });

  it("offers Eleven v4 as the recommended model, keeps any other model, and never moves a saved voice by itself (#510)", () => {
    const select = (form: VoiceForm) => find(render(form), (p) => p.id === "voice-model")!;
    const values = (form: VoiceForm) => (select(form).props.children as ReactNode[]).flat().filter(isValidElement<Record<string, unknown>>).map((o) => o.props.value);
    expect(values({ ...empty, model: "eleven_v4" })).toEqual(["eleven_v4", "eleven_multilingual_v2", "other"]);
    expect(values(empty)).toEqual(["", "eleven_v4", "eleven_multilingual_v2", "other"]);
    expect(modelChoice({ ...empty, model: "eleven_flash_v2_5" })).toBe("other");
    expect(find(render({ ...empty, model: "eleven_flash_v2_5" }), (p) => p.id === "voice-model-name")!.props.value).toBe("eleven_flash_v2_5");
    expect(find(render({ ...empty, model: "eleven_v4" }), (p) => p.id === "voice-model-name")).toBeNull();
    // Untouched, the new form saves nothing; with a voice, it saves v4 by name.
    expect(narrationFromForm(voiceFormOf(undefined), undefined)).toEqual({ ok: true, narration: undefined });
    expect(narrationFromForm({ ...voiceFormOf(undefined), voiceId: "voice-abc" }, undefined)).toEqual({ ok: true, narration: { engine: "elevenlabs", voiceId: "voice-abc", model: "eleven_v4" } });
    // A saved voice without a model, opened and saved, or moved to another engine and back, stays without one.
    const saved: BrandNarration = { engine: "elevenlabs", voiceId: "voice-abc" };
    const there = withEngine(voiceFormOf(saved), "local", saved);
    expect(there.model).toBe("");
    const back = narrationFromForm(withEngine(there, "elevenlabs", saved), saved);
    expect(back.ok && back.narration).toBe(saved);
  });

  it("offers a tone with Eleven v4 only, and says it has no speaking rate (#510)", () => {
    const v4 = { ...empty, voiceId: "voice-abc", model: "eleven_v4" };
    expect(find(render(v4), (p) => p.id === "voice-tone")).not.toBeNull();
    expect(find(render({ ...v4, model: "eleven_multilingual_v2" }), (p) => p.id === "voice-tone")).toBeNull();
    expect(renderToStaticMarkup(render(v4) as ReactElement)).toContain("Eleven v4 has no speaking rate");
    expect(narrationFromForm({ ...v4, tone: "dry" }, undefined)).toEqual({ ok: true, narration: { engine: "elevenlabs", voiceId: "voice-abc", model: "eleven_v4", direction: { tone: "dry" } } });
  });

  it("says the stored pronunciations are kept, and that clearing the voice removes them", () => {
    expect(renderToStaticMarkup(render({ ...empty, voiceId: "voice-abc" }, 2) as ReactElement)).toContain("This voice also has 2 pronunciations, kept as they are.");
    expect(renderToStaticMarkup(render(empty, 1) as ReactElement)).toContain("This voice also has 1 pronunciation, kept as it is; saving without a voice ID removes it too.");
    expect(renderToStaticMarkup(render(empty) as ReactElement)).not.toContain("pronunciation");
  });
});

describe("choosing a voice by listening (#512)", () => {
  it("clears a voice by its ID alone, whichever model of the list it was on", () => {
    const stored: BrandNarration = { engine: "elevenlabs", voiceId: "v1", model: "eleven_multilingual_v2" };
    const cleared = { ...voiceFormOf(stored), voiceId: "" };
    expect(voiceProblems(cleared)).toEqual({});
    expect(narrationFromForm(cleared, stored)).toEqual({ ok: true, narration: null });
    expect(voiceProblems({ ...cleared, model: "eleven_custom" }).voiceId).toContain("Enter a voice ID");
  });

  it("compares up to five voices, each once per model, with the form's delivery, and choosing one changes only the voice", () => {
    const form: VoiceForm = { ...empty, voiceId: "v1", voiceName: "June", model: "eleven_v4", energy: "calm", tone: "dry" };
    const own = candidateOf(form)!;
    expect(own).toEqual({ engine: "elevenlabs", voiceId: "v1", name: "June", model: "eleven_v4" });
    const v2 = { ...own, model: "eleven_multilingual_v2" };
    expect(withCandidate([own], own)).toHaveLength(1);
    expect(withCandidate([own], v2)).toHaveLength(2);
    const five = ["a", "b", "c", "d", "e"].map((voiceId) => ({ ...own, voiceId, name: voiceId }));
    expect(withCandidate(five, own)).toEqual(five);
    expect(auditionBody(v2, deliveryOf(form, { Ada: "Ay-da" }), "Hi")).toEqual({ engine: "elevenlabs", voiceId: "v1", model: "eleven_multilingual_v2", direction: { energy: "calm", tone: "dry", pronunciations: { Ada: "Ay-da" } }, text: "Hi" });
    const chosen = chooseCandidate(form, { engine: "elevenlabs", voiceId: "v2", name: "Ansel", model: "eleven_v4" });
    expect(chosen).toMatchObject({ voiceId: "v2", voiceName: "Ansel", energy: "calm", tone: "dry" });
    expect([isChosen(chosen, own), isChosen(form, own)]).toEqual([false, true]);
    expect(candidateOf(empty)).toBeNull();
  });

  it("keeps a comparison for its own brand and drops anything unreadable", () => {
    const data = new Map<string, string>();
    const storage = () => ({ getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) }) as unknown as Storage;
    const one ={ engine: "local" as const, voiceId: "af_heart", name: "af_heart", model: "kokoro" };
    writeComparison("b1", { sample: "Hello.", candidates: [one] }, storage);
    expect(readComparison("b1", storage)).toEqual({ sample: "Hello.", candidates: [one] });
    expect(readComparison("b2", storage)).toEqual({ sample: DEFAULT_SAMPLE, candidates: [] });
    // A new brand's comparison becomes the created brand's, and leaves nothing for the next new one (#515).
    moveComparison("b1", "b3", storage);
    expect(readComparison("b3", storage)).toEqual({ sample: "Hello.", candidates: [one] });
    expect(readComparison("b1", storage)).toEqual({ sample: DEFAULT_SAMPLE, candidates: [] });
    writeComparison("b1", { sample: "", candidates: [{ ...one, voiceId: "../x" }, null as never] }, storage);
    expect(readComparison("b1", storage)).toEqual({ sample: DEFAULT_SAMPLE, candidates: [] });
  });
});
