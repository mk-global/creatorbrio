/**
 * Provider secrets CreatorBrio's server holds and no model's environment may
 * carry (#347): the Brave Search key (#252), the ElevenLabs key, the Gemini
 * key (#530) and the YouTube key (#609). Every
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
export const PROVIDER_SECRET_ENV = ["BRAVE_SEARCH_API_KEY", "ELEVENLABS_API_KEY", "GEMINI_API_KEY", "YOUTUBE_API_KEY"] as const;

/**
 * Every environment file Next.js can load from the application's root: the
 * shared ones and one pair for each mode (`next dev`, `next start` and the
 * test runner). The check for a configured provider key reads all of them
 * whatever mode the server runs in, because the legacy agent's shell can open
 * every one of them (`providerCredentialsConfigured`), and the advice to
 * remove a key names all of them. The one list, so neither can drift.
 */
export const ENVIRONMENT_FILE_NAMES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
  ".env.test",
  ".env.test.local",
] as const;

/** The environment files as a sentence part, for what a person is told to clean: `.env, .env.local, ... and .env.test.local`. */
export const ENVIRONMENT_FILE_LIST = `${ENVIRONMENT_FILE_NAMES.slice(0, -1).join(", ")} and ${ENVIRONMENT_FILE_NAMES.at(-1)}`;

/** A copy of `env` without any provider secret. */
export function withoutProviderSecrets<T extends Record<string, string | undefined>>(env: T): T {
  const out = { ...env };
  for (const name of PROVIDER_SECRET_ENV) delete out[name];
  return out;
}
