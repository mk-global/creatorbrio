# Video narration engines

How CreatorBrio turns a script section into narration (#347, under #274; architecture section 9, FD-P).
The code is `src/lib/video/narration/`.
Automatic production narrates each scene, places, captions, meters and checks the takes (#348, [video-autopilot.md](video-autopilot.md#narration)); the local engine is #349.

## The engine contract

Every engine implements one interface (`NarrationEngine` in `types.ts`):

- `preflight(usage)`: the engine is reachable and its plan allows the production's use.
  `narrate` runs it itself the first time, once per engine and usage intent and remembered, so the plan check and the plan recorded in provenance never depend on the caller.
- `narrate(request)` narrates one section: its text exactly as the script holds it, the voice, the model, the direction (rate, energy, pronunciations and the rest), the production's usage intent and the neighbouring sections' text for continuity.
  It returns 16-bit PCM WAV, one timing per word of the section's text (split on whitespace), and the take's provenance: engine, model, voice, plan, provider request id, characters charged, and any direction the engine could not apply.
  Every engine sends the text, the pronunciations and the neighbouring text in Unicode NFC (`normalizedText`), and its timings name the words of the text in that form, so a provider that normalizes what it is given still returns timings for exactly what was sent (#348).
- Each engine has an adapter version (`ELEVENLABS_ADAPTER_VERSION`, collected in `NARRATION_ENGINE_VERSIONS`), raised whenever the same request would be sent or read differently; automatic production names it in every take's fingerprint, so takes an earlier adapter made are narrated again.
- `deliverySent(engine, direction)` in `config.ts` is what an engine is sent of a direction (#348): for ElevenLabs the `speed` and `stability` its adapter makes (`elevenLabsDelivery`) and the pronunciations, and for any other engine the whole direction.
  Automatic production names a take by it, so direction an engine is never sent buys no new take.

Engines run only in the server.
A failure is a `NarrationError` with one of the architecture's classes (section 11) and CreatorBrio's own message, never a provider's text, a key or narration text:

| Class | Meaning | Examples |
|---|---|---|
| `user-correctable` | a person can fix it | no voice chosen, a free plan for a commercial production, out of credits or at the daily limit, unknown voice or model, text too long, too short or empty |
| `transient` | may pass on its own; the engine retries a narration only when it never reached the provider (see [ElevenLabs](#elevenlabs)) | rate limit, provider unavailable, unreachable, no answer in time, a connection that breaks or stalls while an answer downloads |
| `configuration` | the installation is set up wrongly | no key, a key that cannot be sent in a header, key refused, engine not set up |
| `permanent` | retrying will not help | refused request, audio that is not 16-bit PCM WAV or is cut short, timings that do not match the text or the audio |
| `cancelled` | the narration was stopped | never retried, never reported as a failure |

Two more facts travel with a failure (#348).
`possiblyCharged` is true when a narration may have reached the provider and has no answer, so whether it was made and charged is unknown: the engine never sends it again, and the caller counts it as charged.
`requestId` is the provider's id of the request that failed, when its answer named one, for diagnosis only.

## Pronunciations and word timings

Pronunciations are applied as respellings in the text an engine is sent (`words.ts`), so they work with every engine and model and leave nothing stored at the provider.
A word matches a pronunciation by its letters without the punctuation around it, and without a trailing possessive (`'s` or `’s`, as in Lovell's), which is kept after the respelling.
It matches exactly or ignoring case, except that a key written entirely in capitals is an acronym and matches only as written, so `US` never respells "us".
The punctuation is kept around the respelling.
A key holding whitespace, or punctuation at either end (`Dr.`, `U.S.`, `&`), could never match a word: a script's word is matched without the punctuation around it, so the keys are `Dr` and `U.S`.
A brand's narration default and a production's directions refuse such a key where they take it in, naming the word.
A brand update that sends back the narration the brand already stores, unchanged, is not checked again: the Brands screen posts the whole brand on every edit, so a brand that stored a key a stricter rule now refuses stays editable.
A brand update that changes its narration at all holds the whole narration to the rule.
The neighbouring text sent for continuity gets the same respellings, and at most 1,000 characters of it: the end of the section before and the start of the section after, each cut at a word boundary.
`pronunciationsUsed(text, pronunciations)` gives the entries this rule applies to at least one word of a text, in their given order, so respelling the text with only those sends the same text; automatic production fingerprints a take with only those (#348).

Timings are always reported for the script's own words, never for a respelling: each word keeps the span its spoken form occupies in the text sent, and its timing runs from the earliest start to the latest end of the characters in that span.
Positions count code points, as providers count characters, so emoji and joiners never shift a word.
The engine's character timings must cover exactly the text sent, or the take is refused, and the provider's own timings are never repaired into others.
A take is refused as `alignment_invalid` (permanent) when a word starts before the one before it, when a word ends before it starts, or when the last word ends after the audio does, the last two by more than a tolerance of 50 ms.
Within 50 ms a difference is rounding noise: the word is clamped to end no earlier than it starts and no later than the audio ends.
A take whose timings carry no time is refused the same way, as `alignment_invalid`: when the words together span no time (an all-zero alignment), or when more than half of the spoken words have no duration.
A spoken word is one holding a letter or a digit, so zero-length punctuation between words is allowed, and a section with no letter or digit in it is not checked.
A genuine take, in which every word takes some time, is never refused by this.
A WAV whose declared data length runs past the end of the audio is refused as `audio_truncated`; only the streaming sentinels (0 and 0xFFFFFFFF) mean the data runs to the end.

## Configuration

Narration is configured at three levels, and resolved in this order (`config.ts`):

1. **The production's voice**, a snapshot of its brand's default that automatic production takes when it creates the production (`startAutopilot`), after which changing the brand never changes that production's voice.
   The snapshot names the brand's engine, voice, pronunciations and delivery, and its model only when the brand names one.
   A production with no voice, such as one made when its brand had no narration default, or one created with `POST /api/video/productions` without a voice, resolves its brand's default until it is first narrated.
   Before a production's first take, automatic production fixes its voice into it with `setVoice` (#348): its own voice or its brand's default, with the engine named (the installation's when the voice names none) and the model named (`DEFAULT_NARRATION_MODELS`, the engine's default, when it names none).
   From then on neither a change to the brand nor a release that changes an engine's default model changes the voice or the model of that production's takes.
   A pronunciation entry the entry rule refuses (one stored before the rule existed) is dropped from the fixed voice, with an information finding, because the engine could never apply it.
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
whisper.cpp, FFmpeg and ffprobe run with the server's environment less the same keys (`runTool` in `src/lib/video/media/tools.ts`, #348), since no tool needs one.
A new provider's key is added to that one list.

Removing a key from an environment is not enough on its own, because the default legacy Design Agent runs under local trust, with unrestricted `Bash` and `Read` in the checkout ([design-agent.md](design-agent.md#legacy)), so an agent steered by a page or reference it reads could read local files, including `.env.local`, where the keys live.
So the rule is enforced rather than advised (founder's decision of 2026-12-06): while any provider key is configured, in the server's environment or in any environment file in the app folder (`.env`, `.env.local` and the `.env.<mode>` and `.env.<mode>.local` files, whatever mode the server runs in), the legacy profile is refused with `legacy_with_provider_credentials` before anything is planned, and the Design Agent CLI of a legacy run already going is sent the stop when a key appears: SIGTERM, then SIGKILL after the grace period.
The CLI ends the tool processes it runs when it exits on SIGTERM, but a process the agent detaches or starts in a new session, or any child left when SIGKILL is needed, can outlive the stop, so the contained profile is the isolation boundary and making it the default is evaluated in #364 ([design-agent.md](design-agent.md#provider-keys-and-the-legacy-profile)).
To keep a key, use the contained profile, whose sandbox denies reading those files; otherwise remove the key.
The refusal names the settings that are set, never a value, and a person with no provider key sees no change ([design-agent.md](design-agent.md#provider-keys-and-the-legacy-profile)).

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
  `elevenLabsDelivery` makes both settings, and `deliverySent` names a take by them, so a rate past the clamp, an energy of neutral or none, and a pitch shift, pause or emphasis are the same take.
- **Plan.** `GET /v1/user/subscription` is read by the engine itself before it first narrates, and the plan is recorded in each take's provenance.
  One read per usage intent is shared by every caller waiting for it and runs under none of their signals, bounded by the request timeout and the attempts, so one caller's stop ends only that caller's wait and never the read another caller waits for; a failed read is forgotten, so the next call reads again.
  The tier must be one CreatorBrio recognises (free, starter, creator, pro, scale, business, enterprise) and the status one of the documented statuses (`trialing`, `active`, `incomplete`, `past_due`, `free`, `free_disabled`); an unrecognised tier or status, or an answer that cannot be read, is `subscription_unreadable` and nothing is synthesised.
  For a production marked commercial or client, a free plan (tier `free`, or status `free` or `free_disabled`) is refused as `free_plan`, naming the plan and advising an upgrade or the local engine once it exists, and a paid plan is allowed only while its status is `active` or `trialing`: `past_due` and `incomplete` are refused as `subscription_not_active`, naming the status, because ElevenLabs may suspend them.
  A production the Studio or automatic production creates is marked commercial, and one created with `POST /api/video/productions` carries the `usageIntent` its document names (`personal`, `commercial` or `client`); no operation changes it afterwards.
  So a free plan can narrate only a production created that way as personal.
- **Failures.** Classified from the documented error types, the error's code first except for a refused key and server errors: `text_too_long`, `text_too_short`, `empty_text`, `invalid_voice_id`, `voice_access_denied`, `model_access_denied`, `subscription_required` and `daily_generation_limit_reached` are user-correctable, each with its own message naming what to change (the daily limit is never retried within the run); otherwise 401 is configuration (key refused), 402 user-correctable (credits), 403 configuration, 404 user-correctable (voice), 429 and 5xx transient, `unsupported_model` and `invalid_voice_settings` user-correctable, other 400s permanent.
  A narration is tried again only when it is proven never to have reached ElevenLabs, at most three times in all, with a wait of one second and then two between the attempts: a connection that was never made (refused, no such host, an unreachable network or a connect timeout), or an error answer from ElevenLabs itself (a 4xx, or a 5xx whose body is its `{"detail": {...}}` error), which produced and charged nothing.
  That ElevenLabs' own 429 and 5xx answers charge nothing is an assumption, not a documented fact; #274's real run is to confirm it.
  A narration that may have reached ElevenLabs and has no answer of its own is never sent again, since a second request may be charged a second time (#348): a timeout while it is out, a connection lost after it may have been sent, a gateway's 502 or 504 whatever becomes of its body, and any other 5xx without ElevenLabs' error body (an edge's page, or a body that cannot be read) fail at once as `no_answer` (transient) with `possiblyCharged`, and the message says it may have been charged; so does a stop while such an answer's body is read.
  Nothing else is retried.
  An error answer has the shape `{"detail": {"type", "code", "message", "status", "request_id", "param"}}`: `detail.code` is the machine-readable code, and `detail.status` is a legacy field that is not read.
  Only the error's `code`, when it is a plain identifier, is ever kept; its message is not.
  Where a refusal names the code, it is quoted and labelled as ElevenLabs' code (`ElevenLabs error code "..."`), as data and never as CreatorBrio's own words, in the error, the run's reason and any finding or model input that carries it.
  Once a 200 has arrived, its body is read to the end under the request timeout alone: a stop then waits for it, so a take paid for is returned to be kept rather than lost, and a connection that breaks or stalls while it downloads is transient (`interrupted`).
  A stop before a request or during a backoff wait ends the narration at once as `cancelled`; a stop while a request is out, before its answer, ends it as `cancelled` with `possiblyCharged`.
  A stop is never reported as a transient failure.
- **A narration that has a success answer is never asked for again.**
  A 200 means the audio was produced and charged, so a body that then breaks or stalls, is too large, or is refused (`unexpected_answer`, `no_timings`, `unexpected_audio`, `audio_truncated`, `alignment_mismatch`, `alignment_invalid`) ends the narration at once.
  The failure keeps its class (a broken or stalled body is still `transient`, `interrupted`), and the caller decides whether to ask again, knowing that a second take is charged again.
  Only a failure proven never to have reached ElevenLabs is retried (above).
  The plan read, which is not charged, is retried whenever it fails transiently, including a body that breaks.
- **Characters charged.**
  Every request in a `narrate` call that reached a success answer is counted: from its `character-cost` header when that is a whole number, otherwise from the text sent.
  The count is the take's `provenance.characters`, and `NarrationError.charactersCharged` on every failure after a success answer; a failure before any answer reports 0, and one with `possiblyCharged` reports 0 too, since what it cost is unknown.
  The take's provenance names the success answer's `request-id`, and every failure the request id its answer named, in that header or else in its error body's `detail.request_id`, only when it is a plain id.
  Automatic production meters it against the production's narration cap (#348): what is charged, on success or failure, and all it reserved for a take that may have been charged; it never buys again a take the engine charged for and could not deliver until what the take depends on changes ([video-autopilot.md](video-autopilot.md#narration)).
- **Byte limits.**
  Every provider body is read as it arrives and counted in bytes after any decompression, and its stream is cancelled the moment the limit is passed, whatever length the answer declares or whether it declares none: a narration answer at most 128 MiB (twice the 64 MiB of audio the engine accepts, for the base64 and the timings), a plan answer at most 1 MiB, and an error answer at most 16 KiB (`ELEVENLABS_LIMITS`).
  A success answer over its limit is `answer_too_large` (permanent) and is not asked for again.
  An error answer over its limit is classified by its status alone, as if it had no code, and is never read further, on any attempt.
  Audio that decodes to more than 64 MiB is `unexpected_answer`.

### What is sent to ElevenLabs

For each section: its text with respellings applied, the neighbouring sections' text, the voice id (in the path), the model (`model_id`), the output format (`wav_24000`), the seed, and the voice settings `speed` and `stability`.
Four settings are fixed and never come from a production or a brand: `similarity_boost` 0.75, `style` 0, `use_speaker_boost` true, and, outside the voice settings, `apply_text_normalization` `"auto"`.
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

`tests/narration-engine.test.ts` covers respelling and timing (acronyms, possessives, bounded continuity, refused timings, including timings that carry no time), WAV, the ElevenLabs adapter against a stubbed `fetch` and a local HTTP server (its exact request, the plan rules, every failure class, retries only of what never reached ElevenLabs, no request sent again once it may have reached it, a take kept when a stop comes during its download, no retry after a 200 and the characters charged, request ids on failures, the byte limits against chunked, compressed and oversized error bodies, stops, and errors without the provider's text or the key), configuration, and stand-ins that confirm neither provider key reaches a structured call or a tool.
It also scans `src/` for settings named like a secret and fails when one is neither on the provider secret list nor explained as not being a provider's key.
`tests/legacy-provider-credentials.test.ts` confirms, through the real chat route, that a legacy run is refused while either key is configured and that its CLI is sent the stop when one appears (a stand-in CLI that ends on SIGTERM, and one that ignores it and is ended by the kill after the grace period), and `tests/chat-route-stream.test.ts` that no legacy Design Agent starts with either key.
`tests/real-claude-credential-files.test.ts` runs the real Claude Code with a stand-in model to show that the contained Design Agent's shell and the structured calls' `Read` tool are refused a synthetic environment file.
A real ElevenLabs narration needs the person's key, voice and narration budget, and is recorded on #274.
