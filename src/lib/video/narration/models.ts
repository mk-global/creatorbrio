/**
 * The narration engines' default models and the ElevenLabs models a person is
 * offered, in a module with no server imports so the Brands screen can name
 * them (#366, #349, #510). `config.ts` resolves a voice with no model to the
 * defaults.
 */

/** The ElevenLabs model a voice that names none has always used; it never changes, so a voice stored without a model stays the voice it was. */
export const ELEVENLABS_DEFAULT_MODEL = "eleven_multilingual_v2";

/** Eleven v4 (#510): expressive delivery, narrated through ElevenLabs' Text to Dialogue endpoint. Recommended for a new commentary voice. */
export const ELEVENLABS_V4_MODEL = "eleven_v4";

/** The local engine's (#349): Kokoro-FastAPI's own name for its model. */
export const LOCAL_DEFAULT_MODEL = "kokoro";

/** The ElevenLabs models the Brands screen offers by name; any other model is still typed and kept. */
export const ELEVENLABS_MODELS = [
  { id: ELEVENLABS_V4_MODEL, label: "Eleven v4 (recommended)", note: "The most expressive. It follows the script's tone, and has no speaking rate of its own." },
  { id: ELEVENLABS_DEFAULT_MODEL, label: "Multilingual v2", note: "Steady and even. It applies a speaking rate, and no tone." },
] as const;

/** Whether an ElevenLabs model is narrated through Text to Dialogue, with its own settings and limits, instead of text to speech. */
export const usesDialogue = (model: string | null | undefined): boolean => model === ELEVENLABS_V4_MODEL;
