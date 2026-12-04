/**
 * Provider secrets CreatorBrio's server holds and no model may see (#347):
 * the Brave Search key (#252) and the ElevenLabs key. Every Claude CLI the
 * server starts, the Design Agent and every structured call, gets an
 * environment without them, so neither a tool a model can run nor the CLI
 * process itself carries a provider key. Add a new provider's variable here.
 */
export const PROVIDER_SECRET_ENV = ["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY"] as const;

/** A copy of `env` without any provider secret. */
export function withoutProviderSecrets<T extends Record<string, string | undefined>>(env: T): T {
  const out = { ...env };
  for (const name of PROVIDER_SECRET_ENV) delete out[name];
  return out;
}
