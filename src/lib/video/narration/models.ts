/**
 * The narration engines' default models, in a module with no server imports so
 * the Brands screen can name them (#366, #349). `config.ts` resolves a voice
 * with no model to these.
 */

/** The ElevenLabs API's default, documented as the most stable on long-form generation. */
export const ELEVENLABS_DEFAULT_MODEL = "eleven_multilingual_v2";

/** The local engine's (#349): Kokoro-FastAPI's own name for its model. */
export const LOCAL_DEFAULT_MODEL = "kokoro";
