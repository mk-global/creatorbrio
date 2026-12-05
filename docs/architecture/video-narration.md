# Video narration engines

How CreatorBrio turns a script section into narration (#347, under #274; architecture section 9, FD-P).
The code is `src/lib/video/narration/`.
Where narration is placed on the timeline, metered and checked is #348; the local engine is #349.

## The engine contract

Every engine implements one interface (`NarrationEngine` in `types.ts`):

- `preflight(usage)`: the engine is reachable and its plan allows the production's use.
  `narrate` runs it itself the first time, once per engine and usage intent and remembered, so the plan check and the plan recorded in provenance never depend on the caller.
- `narrate(request)` narrates one section: its text exactly as the script holds it, the voice, the model, the direction (rate, energy, pronunciations and the rest), the production's usage intent and the neighbouring sections' text for continuity.
  It returns 16-bit PCM WAV, one timing per word of the section's text (split on whitespace), and the take's provenance: engine, model, voice, plan, provider request id, characters counted, and any direction the engine could not apply.

Engines run only in the server.
A failure is a `NarrationError` with one of the architecture's classes (section 11) and CreatorBrio's own message, never a provider's text, a key or narration text:

| Class | Meaning | Examples |
|---|---|---|
| `user-correctable` | a person can fix it | no voice chosen, a free plan for a commercial production, out of credits or at the daily limit, unknown voice or model, text too long, too short or empty |
| `transient` | may pass on its own; retried | rate limit, provider unavailable, unreachable, a connection that breaks or stalls while the answer downloads |
| `configuration` | the installation is set up wrongly | no key, a key that cannot be sent in a header, key refused, engine not set up |
| `permanent` | retrying will not help | refused request, audio that is not 16-bit PCM WAV or is cut short, timings that do not match the text or the audio |
| `cancelled` | the narration was stopped | never retried, never reported as a failure |

## Pronunciations and word timings

Pronunciations are applied as respellings in the text an engine is sent (`words.ts`), so they work with every engine and model and leave nothing stored at the provider.
A word matches a pronunciation by its letters without the punctuation around it, and without a trailing possessive (`'s` or `’s`, as in Lovell's), which is kept after the respelling.
It matches exactly or ignoring case, except that a key written entirely in capitals is an acronym and matches only as written, so `US` never respells "us".
The punctuation is kept around the respelling.
A key holding whitespace could never match a word, so a brand's narration default and a production's directions refuse one where they take it in.
The neighbouring text sent for continuity gets the same respellings, and at most 1,000 characters of it: the end of the section before and the start of the section after, each cut at a word boundary.

Timings are always reported for the script's own words, never for a respelling: each word keeps the span its spoken form occupies in the text sent, and its timing runs from the earliest start to the latest end of the characters in that span.
Positions count code points, as providers count characters, so emoji and joiners never shift a word.
The engine's character timings must cover exactly the text sent, or the take is refused, and the provider's own timings are never repaired into others.
A take is refused as `alignment_invalid` (permanent) when a word starts before the one before it, when a word ends before it starts, or when the last word ends after the audio does, the last two by more than a tolerance of 50 ms.
Within 50 ms a difference is rounding noise: the word is clamped to end no earlier than it starts and no later than the audio ends.
A WAV whose declared data length runs past the end of the audio is refused as `audio_truncated`; only the streaming sentinels (0 and 0xFFFFFFFF) mean the data runs to the end.

## Configuration

Narration is configured at three levels, and resolved in this order (`config.ts`):

1. **The production's voice**, a snapshot of its brand's default taken when automatic production creates it, then fixed, so narrating it again is reproducible and changing the brand never changes an existing video.
2. **The brand's narration default** (`narration` on the brand: engine, voice, model, pronunciations and a default delivery of rate, energy and pitch shift; `/api/brands`), for a production with no voice of its own.
   The delivery is held to the production's own direction rule, so a brand default always becomes a valid voice; pauses and emphasis name words of one line, so a brand never sets them.
3. **The installation**, which says which engines are set up: ElevenLabs when its key is set, the local engine when its loopback address is.
   A voice set before narration existed names no engine, and gets the installation's: ElevenLabs first, then the local engine.

A production with no voice and a brand with no default is refused as user-correctable, naming the brand's narration settings (the brands API; the Brands screen has no narration control yet) and the production's own voice as the places to set one.
A voice that names an engine the installation has not set up is a configuration failure, never a switch to another engine.
`GET /api/status` reports `narration.engines`, whether each engine is set up, and never the key, the address or anything derived from them.

| Setting (`.env.local`) | Meaning |
|---|---|
| `ELEVENLABS_API_KEY` | Your ElevenLabs API key. Read only by the server, held in a private field of the engine, sent only in the `xi-api-key` header to `api.elevenlabs.io`, never logged, stored or returned by a route, and never in any model's environment (see below for what that does not cover). A key with characters that cannot be sent in a header is refused as `key_invalid`. A key with its own credit quota is recommended as a second spending limit. |
| `CREATORBRIO_LOCAL_NARRATION_URL` | Reserved for the local engine (#349), which arrives in a later change: an `http` URL on this computer (`127.0.0.1`, `localhost` or `[::1]`), without credentials; any other address leaves the engine not set up. Setting it does nothing yet: a voice that names the local engine is refused as `engine_unavailable`. |

### No provider key is in any model's environment

Every Claude CLI the server starts gets an environment without the provider keys (`PROVIDER_SECRET_ENV` in `src/lib/provider-secrets.ts`: `BRAVE_SEARCH_API_KEY` and `ELEVENLABS_API_KEY`).
That covers every structured call (research, verification, the script, editorial review, the Visual Director), whatever environment its caller passes, and the legacy Design Agent, which has a shell tool and otherwise inherits the server's whole environment.
The contained Design Agent's environment is an allow-list that never held them.
A new provider's key is added to that one list.

This is an environment boundary, not a file boundary.
The default legacy Design Agent runs under local trust, with unrestricted `Bash` and `Read` in the checkout ([design-agent.md](design-agent.md#legacy)), so an agent steered by a page or reference it reads can still read local files, including `.env.local`, where the keys live.
Use the contained profile when provider keys are set.
CreatorBrio does not change the legacy profile's behaviour.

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
  ElevenLabs documents a speed of 0.7 to 1.2, narrower than a direction's rate (0.8 to 1.25), so a rate above 1.2 is sent as 1.2 and one below 0.7 as 0.7, and the take's provenance names the change.
  Pitch shift, pauses and emphasis have no equivalent, and are named in the take's provenance as not applied.
- **Plan.** `GET /v1/user/subscription` is read by the engine itself before it first narrates, and the plan is recorded in each take's provenance.
  The tier must be one CreatorBrio recognises (free, starter, creator, pro, scale, business, enterprise) and the status one of the documented statuses (`trialing`, `active`, `incomplete`, `past_due`, `free`, `free_disabled`); an unrecognised tier or status, or an answer that cannot be read, is `subscription_unreadable` and nothing is synthesised.
  For a production marked commercial or client, a free plan (tier `free`, or status `free` or `free_disabled`) is refused as `free_plan`, naming the plan and advising an upgrade or the local engine once it exists, and a paid plan is allowed only while its status is `active` or `trialing`: `past_due` and `incomplete` are refused as `subscription_not_active`, naming the status, because ElevenLabs may suspend them.
  Every production's usage intent is commercial today and no route changes it, so in practice a free plan cannot narrate a production; a personal production would be the only use a free plan allows.
- **Failures.** Classified from the documented error types, the error's code first except for a refused key and server errors: `text_too_long`, `text_too_short`, `empty_text`, `invalid_voice_id`, `voice_access_denied`, `model_access_denied`, `subscription_required` and `daily_generation_limit_reached` are user-correctable, each with its own message naming what to change (the daily limit is never retried within the run); otherwise 401 is configuration (key refused), 402 user-correctable (credits), 403 configuration, 404 user-correctable (voice), 429 and 5xx transient, `unsupported_model` and `invalid_voice_settings` user-correctable, other 400s permanent.
  Transient failures and network errors are tried at most three times in all, with a wait of one second and then two between the attempts; nothing else is retried.
  The answer's body is read inside the same guard as the request, so a connection that breaks or stalls while it downloads is transient too and a stop during the download is a stop.
  A stop, whether before a request, during one or during a backoff wait, ends the narration at once as `cancelled`, never as a transient failure.
  Only the error's `code`, when it is a plain identifier, is ever kept; its message is not.

### What is sent to ElevenLabs

For each section: its text with respellings applied, the neighbouring sections' text, the voice id, the model, the speed, stability and seed.
Nothing else from the production, the brand or the research is sent.

### Terms, as validated on 2026-12-04

Read from ElevenLabs' Terms of Service (last updated 9 October 2026), its privacy policy (updated 4 December 2026), its pricing page and its help centre:

- **Commercial use needs a paid plan.**
  Terms section 1(c): if you use the services free of charge "you may only use the Services for non-commercial purposes".
  The help centre: "All paid plans include a commercial license, provided you're not using Beta Services."
  A free plan's output must be attributed to ElevenLabs ("elevenlabs.io" or "11.ai" in the title).
- **Ownership.** Terms section 4(c): "you retain all rights in and to your Output."
- **ElevenLabs uses your content.** Terms section 4(d) grants ElevenLabs a perpetual and irrevocable licence to your content "to improve the Services, and to develop new services and products"; section 4(i) lets you opt out of its use for training in your account's "Data use" settings, on any plan.
- **Retention.** Zero retention is available to select enterprise customers only, so narration text is kept by ElevenLabs under its policy.

Check these again before relying on them: they are ElevenLabs' to change.

Sources: [text to speech with timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps), [user subscription](https://elevenlabs.io/docs/api-reference/user/subscription/get), [errors](https://elevenlabs.io/docs/eleven-api/resources/errors.md), [models](https://elevenlabs.io/docs/models), [request stitching](https://elevenlabs.io/docs/eleven-api/guides/how-to/text-to-speech/request-stitching), [terms](https://elevenlabs.io/terms-of-use), [privacy policy](https://elevenlabs.io/privacy-policy), [pricing](https://elevenlabs.io/pricing), [publishing generated content](https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform), [zero retention](https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode).

## The stand-in engine

`StandInNarrationEngine` (`stand-in.ts`) gives the same quiet tone and the same timings for the same request, each word as long as its letters at the direction's rate, with no network and no cost.
Tests use it; it is never offered to a person as a voice.

## Verification

`tests/narration-engine.test.ts` covers respelling and timing (acronyms, possessives, bounded continuity, refused timings), WAV, the ElevenLabs adapter against a stubbed `fetch` and a local HTTP server (its exact request, the plan rules, every failure class, retries and stalls while the body downloads, stops, and errors without the provider's text or the key), configuration, and a stand-in CLI that confirms neither provider key reaches a structured call.
`tests/chat-route-stream.test.ts` confirms neither key reaches a legacy Design Agent run.
A real ElevenLabs narration needs the person's key, voice and narration budget, and is recorded on #274.
