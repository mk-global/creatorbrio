/**
 * Provider secrets CreatorBrio's server holds and no model's environment may
 * carry (#347): the Brave Search key (#252) and the ElevenLabs key. Every
 * Claude CLI the server starts, the Design Agent and every structured call,
 * gets an environment without them, so neither a tool a model can run nor the
 * CLI process itself carries a provider key in its environment. This is not
 * a file boundary: the legacy Design Agent runs under local trust and can
 * still read `.env.local` (docs/architecture/design-agent.md, Profiles), so
 * use the contained profile when provider keys are set. Add a new provider's
 * variable here: this is a deny-list, so a name left off it reaches every
 * model, and tests/narration-engine.test.ts fails when any source file reads or
 * declares a setting named like a secret that is neither listed here nor
 * explained there as not being a provider's.
 */
export const PROVIDER_SECRET_ENV = ["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY"] as const;

/** A copy of `env` without any provider secret. */
export function withoutProviderSecrets<T extends Record<string, string | undefined>>(env: T): T {
  const out = { ...env };
  for (const name of PROVIDER_SECRET_ENV) delete out[name];
  return out;
}
