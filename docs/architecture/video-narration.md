# Video narration engines

How CreatorBrio turns a script section into narration (#347, under #274; architecture section 9, FD-P).
The code is `src/lib/video/narration/`.
Where narration is placed on the timeline, metered and checked is #348; the local engine is #349.

## The engine contract

Every engine implements one interface (`NarrationEngine` in `types.ts`):

- `preflight(usage)` runs once before a run narrates: the engine is reachable and its plan allows the production's use.
- `narrate(request)` narrates one section: its text exactly as the script holds it, the voice, the model, the direction (rate, energy, pronunciations and the rest) and the neighbouring sections' text for continuity.
  It returns 16-bit PCM WAV, one timing per word of the section's text (split on whitespace), and the take's provenance: engine, model, voice, plan, provider request id, characters counted, and any direction the engine could not apply.

Engines run only in the server.
A failure is a `NarrationError` with one of the architecture's classes (section 11) and CreatorBrio's own message, never a provider's text, a key or narration text:

| Class | Meaning | Examples |
|---|---|---|
| `user-correctable` | a person can fix it | no voice chosen, a free plan for a commercial production, out of credits, unknown voice or model |
| `transient` | may pass on its own; retried | rate limit, provider unavailable, unreachable |
| `configuration` | the installation is set up wrongly | no key, key refused, engine not set up |
| `permanent` | retrying will not help | refused request, audio that is not 16-bit PCM WAV, timings that do not match the text |

## Pronunciations and word timings

Pronunciations are applied as respellings in the text an engine is sent (`words.ts`), so they work with every engine and model and leave nothing stored at the provider.
A word matches a pronunciation by its letters without the punctuation around it, exactly or ignoring case; the punctuation is kept around the respelling.
The neighbouring text sent for continuity gets the same respellings.

Timings are always reported for the script's own words, never for a respelling: each word keeps the span its spoken form occupies in the text sent, and its timing runs from the earliest start to the latest end of the characters in that span.
Positions count code points, as providers count characters, so emoji and joiners never shift a word.
The engine's character timings must cover exactly the text sent, or the take is refused; a word never starts before the one before it.

## Configuration

Narration is configured at three levels, and resolved in this order (`config.ts`):

1. **The production's voice**, a snapshot of its brand's default taken when automatic production creates it, then fixed, so narrating it again is reproducible and changing the brand never changes an existing video.
2. **The brand's narration default** (`narration` on the brand: engine, voice, model, pronunciations and a default delivery of rate, energy and pitch shift; `/api/brands`), for a production with no voice of its own.
   The delivery is held to the production's own direction rule, so a brand default always becomes a valid voice; pauses and emphasis name words of one line, so a brand never sets them.
3. **The installation**, which says which engines are set up: ElevenLabs when its key is set, the local engine when its loopback address is.
   A voice set before narration existed names no engine, and gets the installation's: ElevenLabs first, then the local engine.

A production with no voice and a brand with no default is refused as user-correctable, naming Brands as the place to choose one.
`GET /api/status` reports `narration.engines`, whether each engine is set up, and never the key, the address or anything derived from them.

| Setting (`.env.local`) | Meaning |
|---|---|
| `ELEVENLABS_API_KEY` | Your ElevenLabs API key. Read only by the server, sent only in the `xi-api-key` header to `api.elevenlabs.io`, never logged, stored, returned by a route or given to a model. A key with its own credit quota is recommended as a second spending limit. |
| `CREATORBRIO_LOCAL_NARRATION_URL` | The local engine's address (#349): an `http` URL on this computer (`127.0.0.1`, `localhost` or `[::1]`), without credentials; any other address leaves the engine not set up. |

### No provider key reaches a model

Every Claude CLI the server starts gets an environment without the provider keys (`PROVIDER_SECRET_ENV` in `src/lib/provider-secrets.ts`: `BRAVE_SEARCH_API_KEY` and `ELEVENLABS_API_KEY`).
That covers every structured call (research, verification, the script, editorial review, the Visual Director), whatever environment its caller passes, and the legacy Design Agent, which has a shell tool and otherwise inherits the server's whole environment.
The contained Design Agent's environment is an allow-list that never held them.
A new provider's key is added to that one list.

## ElevenLabs

The adapter (`elevenlabs.ts`) follows the API as documented on 2026-12-04:

- **Narration.** One request per section to `POST /v1/text-to-speech/{voice_id}/with-timestamps?output_format=wav_24000`, which returns base64 audio and a timing per character of the text sent.
  24 kHz WAV is used because every paid plan may request it; 44.1 kHz PCM and WAV need the Pro plan.
  The answer must be 16-bit PCM WAV; anything else is refused rather than guessed at, since the documentation does not state the framing.
- **Continuity.** The neighbouring sections' text is sent as `previous_text` and `next_text`.
  Request ids are never chained (`previous_request_ids`), so a change to one section never makes its neighbours' takes stale, and stitching's two-hour limit on request ids never matters.
- **Reproducibility.** Each request carries a `seed` derived from the text sent, the voice and the model.
- **Model.** `eleven_multilingual_v2` unless the voice names another; ElevenLabs documents it as the most stable on long-form generation, and `eleven_v4` for long-form narration with complex emotional delivery.
  `eleven_v3` does not support request stitching, which CreatorBrio does not use.
- **Direction.** Rate is sent as `speed`; energy as `stability` (calm 0.7, neutral 0.5, energetic 0.3; ElevenLabs' default is 0.5).
  Pitch shift, pauses and emphasis have no equivalent, and are named in the take's provenance as not applied.
- **Plan.** `GET /v1/user/subscription` is read before a run narrates.
  A free plan (tier `free`, or status `free` or `free_disabled`) is refused for a production marked commercial or client, with what to do; a personal production may use it.
  The plan is recorded in each take's provenance.
- **Failures.** Classified from the documented error types: 401 is configuration (key refused), 402 user-correctable (credits), 403 configuration, 404 user-correctable (voice), 429 and 5xx transient, `unsupported_model` and `invalid_voice_settings` user-correctable, other 400s permanent.
  Transient failures and network errors are retried at most three times, after one and two seconds; nothing else is retried.
  Only the error's `code`, when it is a plain identifier, is ever kept; its message is not.

### What is sent to ElevenLabs

For each section: its text with respellings applied, the neighbouring sections' text, the voice id, the model, the speed, stability and seed.
Nothing else from the production, the brand or the research is sent.

### Terms, as validated on 2026-12-04

Read from ElevenLabs' Terms of Service (last updated 9 October 2026), its privacy policy (updated 24 November 2026), its pricing page and its help centre:

- **Commercial use needs a paid plan.** Terms section 1(c): if you use the services free of charge "you may only use the Services for non-commercial purposes"; the help centre: "All paid plans include a commercial license, provided you're not using Beta Services." A free plan's output must be attributed to ElevenLabs ("elevenlabs.io" or "11.ai" in the title).
- **Ownership.** Terms section 4(c): "you retain all rights in and to your Output."
- **ElevenLabs uses your content.** Terms section 4(d) grants ElevenLabs a perpetual and irrevocable licence to your content "to improve the Services, and to develop new services and products"; section 4(i) lets you opt out of its use for training in your account's "Data use" settings, on any plan.
- **Retention.** Zero retention is available to select enterprise customers only, so narration text is kept by ElevenLabs under its policy.

Check these again before relying on them: they are ElevenLabs' to change.

Sources: [text to speech with timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps), [user subscription](https://elevenlabs.io/docs/api-reference/user/subscription/get), [errors](https://elevenlabs.io/docs/eleven-api/resources/errors.md), [models](https://elevenlabs.io/docs/models), [request stitching](https://elevenlabs.io/docs/eleven-api/guides/how-to/text-to-speech/request-stitching), [terms](https://elevenlabs.io/terms-of-use), [privacy policy](https://elevenlabs.io/privacy-policy), [pricing](https://elevenlabs.io/pricing), [publishing generated content](https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform), [zero retention](https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode).

## The stand-in engine

`StandInNarrationEngine` (`stand-in.ts`) gives the same quiet tone and the same timings for the same request, each word as long as its letters at the direction's rate, with no network and no cost.
Tests use it; it is never offered to a person as a voice.

## Verification

`tests/narration-engine.test.ts` covers respelling and timing, WAV, the ElevenLabs adapter against a stubbed `fetch` (its exact request, the free-plan rule, every failure class, retries, and errors without the provider's text or the key), configuration, and a stand-in CLI that confirms neither provider key reaches a structured call.
A real ElevenLabs narration needs the person's key, voice and narration budget, and is recorded on #274.
