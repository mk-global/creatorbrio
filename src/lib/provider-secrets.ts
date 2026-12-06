/**
 * Provider secrets CreatorBrio's server holds and no model's environment may
 * carry (#347): the Brave Search key (#252) and the ElevenLabs key. Every
 * Claude CLI the server starts, the Design Agent and every structured call,
 * gets an environment without them, so neither a tool a model can run nor the
 * CLI process itself carries a provider key in its environment. That is an
 * environment boundary only: the legacy Design Agent runs an unscoped shell in
 * the checkout and could read `.env.local`, so by the founder's decision of
 * 2026-12-06 `POST /api/chat` refuses the legacy profile while any name below
 * is configured, in the environment or in an environment file
 * (`providerCredentialsConfigured`, src/lib/provider-credentials.ts), and the
 * contained profile's sandbox denies reading those files
 * (docs/architecture/design-agent.md, Profiles). Add a new provider's
 * variable here: this is a deny-list, so a name left off it reaches every
 * model and is not seen by that check, and tests/narration-engine.test.ts
 * fails when any source file reads or declares a setting named like a secret
 * that is neither listed here nor explained there as not being a provider's.
 */
export const PROVIDER_SECRET_ENV = ["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY"] as const;

/** A copy of `env` without any provider secret. */
export function withoutProviderSecrets<T extends Record<string, string | undefined>>(env: T): T {
  const out = { ...env };
  for (const name of PROVIDER_SECRET_ENV) delete out[name];
  return out;
}
