# Video narration engines

How CreatorBrio turns a script section into narration (#347, under #274; architecture section 9, FD-P).
The code is `src/lib/video/narration/`.
Automatic production narrates each scene, places, captions, meters and checks the takes (#348, [video-autopilot.md](video-autopilot.md#narration)); the [local engine](#the-local-engine) is #349.

## The engine contract

Every engine implements one interface (`NarrationEngine` in `types.ts`):

- `preflight(usage)`: the engine is reachable and its plan allows the production's use.
  `narrate` runs it itself the first time, once per engine and usage intent and remembered, so the plan check and the plan recorded in provenance never depend on the caller.
- `narrate(request)` narrates one section: its text exactly as the script holds it, the voice, the model, the direction (rate, energy, pronunciations and the rest), the production's usage intent and the neighbouring sections' text for continuity.
  It returns 16-bit PCM WAV, one timing per word of the section's text (split on whitespace), and the take's provenance: engine, model, voice, plan, provider request id, characters charged, and any direction the engine could not apply.
  Every engine sends the text, the pronunciations and the neighbouring text in Unicode NFC (`normalizedText`), and its timings name the words of the text in that form, so a provider that normalizes what it is given still returns timings for exactly what was sent (#348).
- Each engine has an adapter version (`ELEVENLABS_ADAPTER_VERSION` and `LOCAL_ADAPTER_VERSION`, collected in `NARRATION_ENGINE_VERSIONS`; Eleven v4 has its own, `ELEVENLABS_DIALOGUE_VERSION`, chosen by `narrationAdapterVersion(engine, model)`, #510), raised whenever the same request would be sent or read differently; automatic production names it in every take's fingerprint, so takes an earlier adapter made are narrated again.
- Each engine declares its `capabilities` (#349; `NarrationCapabilities` in `types.ts`, collected by engine name in `NARRATION_CAPABILITIES`, so they are known before an engine is built): the speeds it accepts, whether it applies a direction's energy, tone, pitch shift, pauses and emphasis, where its word timings come from (`engine`, `alignment` or a stand-in's `synthetic`), and whether CreatorBrio can list its voices (the local engine's, when its speech server offers a list, #502; an ElevenLabs voice is named by its id).
  A take's `notApplied` names exactly the direction its engine's capabilities leave out.

  | Engine | Speed | Energy | Tone | Pitch shift, pauses, emphasis | Word timings |
  |---|---|---|---|---|---|
  | ElevenLabs | 0.7 to 1.2 | applied, as stability | not applied | not applied | ElevenLabs' own |
  | ElevenLabs, `eleven_v4` | not applied | applied, as stability | applied, as audio tags | not applied | ElevenLabs' own, without the tags |
  | Local | 0.25 to 4 | not applied | not applied | not applied | whisper.cpp aligned to the text |
  | Stand-in (tests) | 0.1 to 10 | not applied | not applied | not applied | made up |

- `deliverySent(engine, direction, model)` in `config.ts` is what an engine is sent of a direction (#348): for ElevenLabs the `speed` and `stability` its adapter makes (`elevenLabsDelivery`) and the pronunciations, and for any other engine what its capabilities say it applies (`deliveryApplied`), which for the local engine is the rate within its speeds and the pronunciations (#349).
  Automatic production names a take by it, so direction an engine is never sent buys no new take.

Engines run only in the server.
A failure is a `NarrationError` with one of the architecture's classes (section 11) and CreatorBrio's own message, never a provider's text, a key or narration text:

| Class | Meaning | Examples |
|---|---|---|
| `user-correctable` | a person can fix it | no voice chosen, a free plan for a commercial production, out of credits or at the daily limit, unknown voice or model, text too long, too short or empty, a local server refusing the voice or model |
| `transient` | may pass on its own; the engine retries a narration only when it never reached the provider (see [ElevenLabs](#elevenlabs)); the local engine never retries | rate limit, provider unavailable, unreachable, no answer in time, a connection that breaks or stalls while an answer downloads, a local server that is not running or fails |
| `configuration` | the installation is set up wrongly | no key, a key that cannot be sent in a header, key refused, engine not set up, a local address that is not loopback or answers with a redirect, whisper.cpp, its model or FFmpeg missing for the local engine |
| `permanent` | retrying will not help | refused request, audio that is not 16-bit PCM WAV or is cut short, timings that do not match the text or the audio, a local take whisper.cpp heard too little of to time |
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
A take is refused as `alignment_invalid` (permanent) when a word starts before the one before it, when a word ends before it starts, or when speech ends after the audio does, the last two by more than a tolerance of 50 ms.
Speech ends with the last character that makes a sound: closing punctuation is left out, because `eleven_v4` can time a full stop in the 80 ms after the audio has ended (measured on two of the three takes read back from ElevenLabs for #274, #389), while marks read aloud, such as the percent sign, count.
The refusal names the audio's length and how far speech runs past it.
Within 50 ms a difference is rounding noise: the word is clamped to end no earlier than it starts and no later than the audio ends.
A take whose timings carry no time is refused the same way, as `alignment_invalid`: when the words together span no time (an all-zero alignment), or when more than half of the spoken words have no duration.
A spoken word is one holding a letter or a digit, so zero-length punctuation between words is allowed, and a section with no letter or digit in it is not checked.
A genuine take, in which every word takes some time, is never refused by this.
A WAV whose declared data length runs past the end of the audio is refused as `audio_truncated`; only the streaming sentinels (0 and 0xFFFFFFFF) mean the data runs to the end.

## Configuration

Narration is configured at three levels, and resolved in this order (`config.ts`):

1. **The production's voice**, a snapshot of its brand's default that automatic production takes when it creates the production (`startAutopilot`), after which changing the brand never changes that production's voice.
   The snapshot names the brand's engine, voice, pronunciations and delivery, and its model only when the brand names one.
   A start that names a local voice (`voice`, #502) snapshots that voice with the local engine instead, keeping only the brand's pronunciations: the delivery is the default and the brand's model is not named.
   A production with no voice, such as one made when its brand had no narration default, or one created with `POST /api/video/productions` without a voice, resolves its brand's default until it is first narrated.
   Before a production's first take, automatic production fixes its voice into it with the engine and the model named (`DEFAULT_NARRATION_MODELS` when it names none), so no later change to the brand or to an engine's default model changes its takes (#348).
2. **The brand's narration default** (`narration` on the brand: engine, voice, a display name for it, model, pronunciations and a default delivery of rate, energy, tone and pitch shift; `/api/brands`), for a production with no voice of its own.
   The delivery is held to the production's own direction rule, so a brand default always becomes a valid voice; pauses and emphasis name words of one line, so a brand never sets them.
   The Brands screen sets it (#366): **Narration voice** in the brand editor takes the engine, the voice ID as the provider shows it, the creator's name for it (shown in Video Studio, never sent), the model (a list for ElevenLabs, with Eleven v4 recommended), the speaking rate, the energy and, on Eleven v4, the usual tone (`src/components/brands/BrandVoiceFields.tsx`, with its rules in `src/lib/brand-voice.ts`, the same as the route's).
   The local engine can be chosen there too (#349), as "Local engine (on this computer)", with a note that it needs a speech server and whisper.cpp set up on this computer ([Setting up a local engine](#setting-up-a-local-engine)) and, under the energy, that it does not apply one (the energy chosen is kept).
   Choosing it never checks the installation: until the engine is set up, a video with that voice is made silent and its `narration_engine_not_set_up` finding says what is missing.
   The fields themselves call no provider; [comparing voices](#comparing-voices) does, through the server, only when asked. No key reaches the browser; the pronunciations and pitch shift a brand stores are kept as they are, and a cleared voice ID removes the default.
3. **The installation**, which says which engines are set up: ElevenLabs when its key is set, the local engine when its loopback address is valid and whisper.cpp, its model and FFmpeg are here to time its words (#349).
   A voice set before narration existed names no engine, and gets the installation's: ElevenLabs first, then the local engine.
   `narrationInstallation`, which `GET /api/status` reports and the default engine is chosen from, and `engineFor`, which builds an engine, ask the same question, so they always agree: the local engine is built exactly when it is reported as set up.

A production with no voice and a brand with no default is refused as user-correctable, naming the Brands screen's **Narration voice** and the production's own voice as the places to set one; automatic production's `narration_no_voice` finding names the screen too, and the Studio links it to the brand editor's **Narration voice** section (`#voice`).
A voice that names an engine the installation has not set up is a configuration failure, never a switch to another engine.
`GET /api/status` reports `narration.engines`, whether each engine is set up, and never the key, the address or anything derived from them.
When the local engine is not set up, `narration.engines.local.reason` says what is missing in CreatorBrio's words (the address not set or not loopback, whisper.cpp, its model or FFmpeg), naming settings and tools, never the address or a path.
When it is set up, `narration.engines.local.voices` lists the voices its speech server offers, or is null when it offers none (#502).
The list is read by `listLocalVoices` in `local.ts` with `GET <address>/v1/audio/voices` (Kokoro-FastAPI's route, which other OpenAI-compatible servers may not offer), over the same path as narration: the loopback address checked now, its own HTTP agent so no proxy is used, no redirect followed, an answer of at most 64 KiB read as data, and only names the production's voice identifier rule admits, at most 200.
It waits at most two seconds, is kept for a minute (ten seconds when the server gave none) by `localVoiceList` in `config.ts`, and any failure is simply no list, so the status waits at most two seconds for a slow speech server and never fails for one.
The Studio offers these voices for a video whose brand voice cannot narrate here, and the start sends the one chosen as the production's own voice; a brand's stored voice is never changed by it.

| Setting (`.env.local`) | Meaning |
|---|---|
| `ELEVENLABS_API_KEY` | Your ElevenLabs API key. Read only by the server, held in a private field of the engine, sent only in the `xi-api-key` header to `api.elevenlabs.io`, never logged, stored or returned by a route, and never in any model's environment (see below for what that does not cover). A key with characters that cannot be sent in a header is refused as `key_invalid`. A key with its own credit quota is recommended as a second spending limit. |
| `CREATORBRIO_LOCAL_NARRATION_URL` | The address of the [local engine](#the-local-engine)'s speech server (#349): an `http` URL on this computer (a `127.0.0.0/8` address, `[::1]` or `localhost`, and its port), without a user name, password, query or fragment, such as `http://127.0.0.1:8880` or `http://localhost:8880/v1`. Any other address leaves the engine not set up, with the reason in the status. |
| `CREATORBRIO_WHISPER_MODEL` | The absolute path of a whisper.cpp ggml model file. The local engine needs it to time its words, and automatic production's narration check uses it for every engine ([video-autopilot.md](video-autopilot.md#narration)). `whisper-cli` is found as FFmpeg is, or at `CREATORBRIO_WHISPER_CLI`. |

### No provider key is in any model's environment

Every Claude CLI the server starts gets an environment without the provider keys (`PROVIDER_SECRET_ENV` in `src/lib/provider-secrets.ts`: `BRAVE_SEARCH_API_KEY`, `ELEVENLABS_API_KEY`, `GEMINI_API_KEY` and `YOUTUBE_API_KEY`).
That covers every structured call (research, verification, the script, editorial review, the Visual Director), whatever environment its caller passes, and the legacy Design Agent, which has a shell tool and otherwise inherits the server's whole environment.
The contained Design Agent's environment is an allow-list that never held them.
whisper.cpp, FFmpeg and ffprobe run with the server's environment less the same keys (`runTool` in `src/lib/video/media/tools.ts`, #348), since no tool needs one.
The local engine is sent no key of any kind (#349).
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
  The Brands screen recommends `eleven_v4` for a new voice (#510) and saves it by name; a voice saved without a model stays on `eleven_multilingual_v2`.
  Everything in this list is for the models narrated through text to speech; [Eleven v4](#eleven-v4) is asked differently.
- **Direction.** Rate is sent as `speed`; energy as `stability` (calm 0.7, neutral 0.5, energetic 0.3; ElevenLabs' default is 0.5).
  ElevenLabs documents a speed of 0.7 to 1.2, narrower than a direction's rate (0.8 to 1.25), so a rate above 1.2 is sent as 1.2 and one below 0.7 as 0.7, and the take's provenance names the change.
  Pitch shift, pauses and emphasis have no equivalent, and are named in the take's provenance as not applied.
  `elevenLabsDelivery` makes both settings, and `deliverySent` names a take by them, so a rate past the clamp, an energy of neutral or none, and a pitch shift, pause or emphasis are the same take.
- **Plan.** `GET /v1/user/subscription` is read by the engine itself before it first narrates, and the plan is recorded in each take's provenance.
  One read per usage intent is shared by its callers under none of their signals, so one caller's stop ends only its own wait; a failed read is forgotten.
  The tier must be one CreatorBrio recognises (free, starter, creator, pro, scale, business, enterprise) and the status one of the documented statuses (`trialing`, `active`, `incomplete`, `past_due`, `free`, `free_disabled`); an unrecognised tier or status, or an answer that cannot be read, is `subscription_unreadable` and nothing is synthesised.
  For a production marked commercial or client, a free plan (tier `free`, or status `free` or `free_disabled`) is refused as `free_plan`, naming the plan and advising an upgrade or the local engine with a speech server set up on this computer, and a paid plan is allowed only while its status is `active` or `trialing`: `past_due` and `incomplete` are refused as `subscription_not_active`, naming the status, because ElevenLabs may suspend them.
  A production the Studio or automatic production creates is marked commercial, and one created with `POST /api/video/productions` carries the `usageIntent` its document names (`personal`, `commercial` or `client`); no operation changes it afterwards.
  So a free plan can narrate only a production created that way as personal.
- **Failures.** Classified from the documented error types, the error's code first except for a refused key and server errors: `text_too_long`, `text_too_short`, `empty_text`, `invalid_voice_id`, `voice_access_denied`, `model_access_denied`, `subscription_required` and `daily_generation_limit_reached` are user-correctable, each with its own message naming what to change (the daily limit is never retried within the run); otherwise 401 is configuration (key refused), 402 user-correctable (credits), 403 configuration, 404 user-correctable (the model for `model_not_found`, else the voice), 429 and 5xx transient, `unsupported_model` and `invalid_voice_settings` user-correctable, other 400s permanent.
  A narration is tried again, at most three times in all with waits of one and then two seconds, only when it never reached ElevenLabs (a connection never made) or ElevenLabs itself answered with an error (a 4xx, or a 5xx whose body is its `{"detail": {...}}` error), which charged nothing.
  That ElevenLabs' own 429 and 5xx answers charge nothing is an assumption, not a documented fact; #274's real run is to confirm it.
  Any other narration may have been made and charged, so it is never sent again (#348): a timeout, a lost connection, a gateway's 502 or 504 whatever becomes of its body, and any other 5xx without ElevenLabs' error body fail as `no_answer` (transient) with `possiblyCharged`, saying it may have been charged; a stop while such an answer is read ends it as `cancelled` with `possiblyCharged`.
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
  The take's provenance names the success answer's `request-id`, and every failure the request id its answer named, in that header or else in its error body's `detail.request_id`, only when it is a plain id; a header that names no plain id counts as none, so the body's is read then too (#366).
  Automatic production meters it against the production's narration cap (#348, [video-autopilot.md](video-autopilot.md#narration)).
- **Byte limits.**
  Every provider body is read as it arrives and counted in bytes after any decompression, and its stream is cancelled the moment the limit is passed, whatever length the answer declares or whether it declares none: a narration answer at most 128 MiB (twice the 64 MiB of audio the engine accepts, for the base64 and the timings), a plan answer at most 1 MiB, and an error answer at most 16 KiB (`ELEVENLABS_LIMITS`).
  A success answer over its limit is `answer_too_large` (permanent) and is not asked for again.
  An error answer over its limit is classified by its status alone, as if it had no code, and is never read further, on any attempt.
  Audio that decodes to more than 64 MiB is `unexpected_answer`.

### Eleven v4

A voice whose model is `eleven_v4` is narrated through Text to Dialogue (#510), as documented on 2026-12-23, with one speaker.
`dialogue.ts` holds its pure rules and `elevenlabs.ts` the request.

- **Request.** `POST /v1/text-to-dialogue/with-timestamps?output_format=wav_24000`, with the section as one entry of `inputs`, `model_id`, `settings` (`stability` from the energy as above, and `similarity` 0.75, ElevenLabs' default), the seed and `apply_text_normalization` `"auto"`.
  ElevenLabs documents no speed for v4, so a rate other than 1 is named in the take's provenance as not applied, and changing it buys no new take.
- **Length.** ElevenLabs advises at most 2,000 characters of input in one request for reliable speech, so a longer section, its cues included, is refused as `text_too_long` before anything is sent.
- **Tone.** A script line's delivery, a scene's voice direction or the voice's default may hold one of seven tones (`NARRATION_TONES`): curious, warm, amused, dry, reflective, serious, tense.
  Each is sent as one audio tag before the first word it applies to and holds until the next one; a tone that repeats the one before it is not sent again.
  A tag is a short description of the voice with its pace, such as `[dry, deadpan, unhurried]` (#601), because v4 has no speed to set and reads directions in plain language.
  The version of those words (`TONE_CUES_VERSION`) is part of what names a take directed by one, and a take bought under the words before is still its scene's take, so a video already narrated is narrated again only where a scene's words, voice or tones change.
  Tags are never part of the script's words, the captions, the take's word timings or what the transcription check expects to hear.
  A square bracket in the script's own words would be read as a tag, so it is sent as a round one.
- **Timings.** Whether v4's `alignment` includes the tags is not documented, so an answer with them and one without them are both read, ignoring spaces; any other text is `alignment_mismatch`.
  Every stored v4 take was read this way.
- **Continuity.** The neighbouring sections' text is sent as `previous_text` and `future_text`, at most 100 characters each, the documented limit.
  ElevenLabs says not every model supports them and does not say so of v4, but v4 accepts them: all 39 v4 takes stored by 2026-12-29 were made with them and name nothing as not applied.
  Should that change, when a request that carried them is refused without charge as one ElevenLabs does not accept or as an unsupported model, the same request is sent once more without them, and the take's provenance says the text before and after was not applied.
  Nothing else about a request is ever changed: a model or voice the account may not use is an error the person reads, never another model, voice or engine.
- **Characters.** The tags count towards the characters a take is expected to cost and reserves, because whether they are billed is not documented; the take is settled at the `character-cost` header when there is one.
- **Takes made before #510.** `eleven_v4` was first narrated through text to speech.
  A take recorded that way for the same voice, words and direction, with no tone, is still the scene's take (`earlierNarrateInputs`), so nothing already paid for is bought again.

Not established: whether v4 bills the tags, and how much the pace in a tag changes what is heard, which only a person listening to one passage in both can say.

Sources: ElevenLabs' [model guide](https://elevenlabs.io/docs/eleven-api/choosing-the-right-model), [Eleven v4](https://elevenlabs.io/docs/overview/capabilities/text-to-speech/eleven-v4) and [Text to Dialogue with timestamps](https://elevenlabs.io/docs/api-reference/text-to-dialogue/convert-with-timestamps).

### What is sent to ElevenLabs

For Eleven v4, what [its section](#eleven-v4) lists.
For any other model, for each section: its text with respellings applied (the narrator's lines only; a quoted line is never sent, #474), the neighbouring sections' text, the voice id (in the path), the model (`model_id`), the output format (`wav_24000`), the seed, and the voice settings `speed` and `stability`.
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

## Comparing voices

The Brands screen's **Compare voices** (#512) lets a creator choose a narrator by listening: up to five voices say one editable sample of at most 700 characters (`AUDITION_TEXT_MAX`, `src/lib/video/narration/auditions.ts`), with the energy and usual tone chosen in the form.
The original sample is the [audition passage](../research/video-studio/storytelling-guide.md#an-audition-passage); a tone in square brackets, such as `[dry]`, sets where a tone starts and is never spoken.
A voice can be compared on Eleven v4 and Multilingual v2 at the same time.

- **What costs.** Only **Prepare**, whose button states the characters ElevenLabs is expected to bill, cues included.
  The request carries that number (`agreedCharacters`), and when it is no longer what the sample would cost it is refused (409 `estimate_changed`) and nothing is sent.
- **What never costs.** Opening the page, pricing, typing, playing, choosing and saving ask no provider for speech.
  **Choose from my voices** reads the account's first 100 voices by name (`GET /v2/voices`), which ElevenLabs does not bill, and only when pressed.
- **A sample is prepared once.**
  It is named by what the engine is sent (voice, model, delivery, words, cues and adapter version) and kept in `data/narration-auditions/`, listed in `data/narration-auditions.json`; a second press while one is being prepared waits for it.
  Only the pronunciations its words use are part of it.
  A failure is never tried again by itself.
- **A charge is never lost from sight** (#515).
  A paid request is written to the list before it is sent, and struck out only when its sample is kept or the refusal is known to have charged nothing.
  So a server that stopped, a sample that could not be saved or an answer that never came is said beside the voice, after a reload too, with what was charged when that is known.
  Preparing that sample again is a press on **Prepare again**, which sends `again`; without it the server refuses (409 `audition_unsettled`) and sends nothing.
- **A sample without word timings is kept**, because it was paid for and can be heard; the screen says that a video may not be able to use the voice.
  A video's narration still refuses such a take.
- **Choosing is not saving.** **Use this voice** fills in the form; the brand's own **Save** keeps it.

Only a person may ask (`/api/video/narration/voices` and `/api/video/narration/auditions`, [video-production-api.md](video-production-api.md)); an agent is refused.
An audition is not a production's narration: it is outside every production's narration cap, and its limit is the characters agreed to for each sample.

To audition ElevenLabs voices:

1. Put `ELEVENLABS_API_KEY=<key>` in `.env.local` and restart CreatorBrio.
   The key needs access to text to speech, voices and the account's subscription.
   While it is set, carousel design needs the `contained` Design Agent ([design-agent.md](design-agent.md#provider-keys-and-the-legacy-profile)).
2. Open **Brands**, edit the brand, and under **Compare voices** add voices by **Choose from my voices** or by voice ID.
3. Press **Prepare** for one voice first, and listen.
   This is also the first live check of Eleven v4's timings ([Eleven v4](#eleven-v4)).
4. Prepare the others, play them against each other, press **Use this voice**, name it, and save the brand.

## The local engine

The local engine (`local.ts`, #349) narrates with a speech server the person installs and runs on this computer as a separate process.
CreatorBrio bundles no engine, model or voice, and never starts one.

- **Contract.** The OpenAI-compatible speech route, as Kokoro-FastAPI and similar servers offer it: one `POST <address>/v1/audio/speech` per section (`<address>/audio/speech` when the address already ends in `/v1`), with exactly `{"model", "input", "voice", "response_format": "wav", "speed"}`, answered with the audio.
  `input` is the section's text with respellings applied, in NFC; `speed` is the direction's rate within 0.25 to 4; `model` is the voice's, else `kokoro` (`LOCAL_DEFAULT_MODEL`, which automatic production fixes into the voice); `voice` is the voice id, such as Kokoro's `af_heart`.
  The contract carries no neighbouring text, energy, pitch shift, pauses or emphasis, so none is sent, and the take's provenance names any the direction asked for.
  The take's `notApplied` is the only place this is reported, deliberately: no finding warns before the take, since a local take charges nothing.
- **Only loopback.** The address must be `http` to a `127.0.0.0/8` address, `[::1]` or `localhost`, with its port written out, without credentials, query or fragment; `0.0.0.0`, `[::]`, an IPv4-mapped address (`[::ffff:127.0.0.1]`), every other host and an address without a port are refused.
  It is checked when the installation is read and again before every request, where `localhost` must resolve only to loopback addresses, and the request is sent to the address just checked, never to a name resolved again; an address that refuses the connection is passed over for the next one `localhost` resolves to.
  A redirect is refused as `redirect_refused` (configuration), never followed, wherever it points.
  The request is sent with `node:http` on a connection of its own (an `Agent` of its own), never with `fetch` or Node's global agent, which since Node 24 send through `HTTP_PROXY` when `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` is set and would take the section's text to the proxy; `NO_PROXY` could not prevent that, since the request names the checked address, not `localhost`.
  So no proxy setting in the environment applies to it (`tests/narration-local.test.ts` runs the engine in a Node process with the environment proxy on), and the server is told the address's own host and port in `Host`.
  TLS adds nothing to traffic that never leaves the computer, so `https` is refused rather than tied to a local certificate.
- **Bounds.** A section of more than 4,096 characters sent (`LOCAL_MAX_INPUT_CHARS`, the OpenAI contract's input limit) is refused as `text_too_long` (user-correctable) before anything is sent.
  The answer is asked for uncompressed (`accept-encoding: identity`), and a compressed one is refused as `unexpected_audio` (permanent), never inflated.
  It is read as it arrives, at most 64 MiB (`LOCAL_LIMITS`), or it is `answer_too_large` (permanent); a refusal's body is never read, and the refusal is classified by its status alone: 400 and 422 user-correctable (the voice or model), 413 user-correctable (text too long), 401 and 403 configuration (CreatorBrio sends no key), 404 and 405 configuration (no speech route at the address), 429 and 503 transient (busy), other 5xx transient, anything else permanent.
  A request has five minutes, looking up `localhost` included, then fails as `timed_out` (transient); a stop ends it at once as `cancelled`.
- **No retries.** A local engine charges nothing (`provenance.characters` is 0, and automatic production neither reserves any of its narration cap for a local take nor stops one at the cap, `NARRATION_ENGINE_CHARGES`), so it never retries by itself: one request per narration, and a transient failure is tried again when the person presses Resume.
  For the same reason none of its takes is ever counted as possibly charged, even when the server stopped during one, and none is offered "Try once more" (#366), which is only for a take an engine charged for and did not deliver.
- **Audio.** The answer must be 16-bit PCM WAV (`readWav`); anything else is refused as `unexpected_audio`.
  It is kept as plain WAV (`canonicalWav`): a streamed answer's unknown lengths, and any metadata chunk the server adds, are written out of it, so the same audio is always the same take.
- **Word timings by alignment.** The server returns none, so the engine runs whisper.cpp on the take word by word (`whisper-cli -ml 1 -sow`, after FFmpeg resamples it to 16 kHz mono, through the narration check's runner in `whisper.ts`) and aligns what it heard to the text sent (`alignment.ts`).
  The alignment is a minimum-cost edit alignment over words compared by their letters and digits (case, punctuation and apostrophes ignored, a script word by its written and its respelled form, the closer counting).
  A script word may pair with up to three heard words and up to three script words with one heard word, only when their letters all but match (a compound or respelling heard in parts, words run together); a numeral pairs with the number words it is heard as, and number words with a numeral.
  The pairs keep to a band around the diagonal as wide as several sentences, widened by as many words as one side has more than the other, so a long section of which whisper missed, or added, a quarter at one end is still timed word by word.
  A script word whisper did not hear is timed in the gap before the next word heard, by its length and at the pace of what was heard, sharing its neighbours' time only when there is no gap; so is a word it heard with no duration (it sometimes gives a run of words one moment), unless no word it heard has one.
  A heard word the script does not have, and an annotation such as `[BLANK_AUDIO]`, is passed over.
  whisper.cpp's times are held to the take: in order, never overlapping and never past its end.
  The result names exactly the words of the section's text, in order, and is then held to the same timing rules as an engine's own timings ([above](#pronunciations-and-word-timings)).
  A take of which fewer than half of the spoken words pair closely is refused as `alignment_unreliable` (permanent): the server may not have said the text, and timings are never guessed for it.
  whisper.cpp's output is bounded (2 MiB, 20,000 words, 64 characters a word) and read as data.
  Words are compared by at most their first 64 letters and digits after NFKC, which can make one character eighteen, and an alignment that would compare more than 50 million letters (`MAX_ALIGNMENT_WORK`: an ordinary 4,096-character section needs about 3 to 30 million, and only a section of words near 64 letters, all respelled and with many extra words heard, comes close to it) is refused as `alignment_unreliable` before any is compared: whisper.cpp heard far more than the section has, and the alignment never holds the server for long.
- **Limits of the alignment.** whisper.cpp's word times are approximate, typically to a tenth or two of a second, so captions can lead or lag a word slightly; a word it missed is placed by length, not by sound; numerals are paired by position, not by value; a long section can drift, which is why sections are narrated one at a time.
  Text written without spaces between words (Japanese, Chinese) is one word for each run between spaces, which whisper.cpp hears as many, so all but a very short section of it is refused as `alignment_unreliable`.
  An English-only whisper.cpp model (a `.en` model, such as `ggml-base.en.bin` in the setup below) hears every voice as English, so a voice in another language needs a multilingual model (such as `ggml-base.bin`), or its takes are refused as unreliable.
  The narration check still transcribes every placed take again and reports a take whose words differ from its scene's ([video-autopilot.md](video-autopilot.md#narration)).
- **Not available.** Without whisper.cpp, its model or FFmpeg the local engine is not set up, and the status, a voice that names it and the engine itself say which is missing (`alignment_unavailable`, configuration); nothing is sent to the server for a take that could not be timed.

### Setting up a local engine

An example with Kokoro-FastAPI (Kokoro-82M), installed and run by you:

1. Run the server on this computer only, for example with Docker: `docker run -p 127.0.0.1:8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu:<release tag>` (or `kokoro-fastapi-gpu` with `--gpus all`); pin a release tag rather than `latest`.
   Publishing the port on `127.0.0.1` keeps it off your network.
2. Install whisper.cpp (`brew install whisper-cpp` on macOS) and download a ggml model, such as `ggml-base.en.bin`.
3. In `.env.local`: `CREATORBRIO_LOCAL_NARRATION_URL=http://127.0.0.1:8880`, `CREATORBRIO_WHISPER_MODEL=/absolute/path/to/ggml-base.en.bin`, and FFmpeg on the path (or `CREATORBRIO_FFMPEG`); then restart CreatorBrio.
4. Give the brand a narration voice on the local engine and one of the server's voices, such as `af_heart` (`GET http://127.0.0.1:8880/v1/audio/voices` lists them): on the Brands screen (Edit brand, then Narration voice), or with `"engine": "local"` through the brands API; a model only when the server needs another name than `kokoro`.

`GET /api/status` then reports `narration.engines.local.configured` true, or what is still missing.

**Licences.** Nothing below is bundled with CreatorBrio, and each runs as its own program:

- Kokoro-FastAPI's code is Apache 2.0, and the Kokoro-82M weights are Apache 2.0; another server or model has its own terms, which you accept when you install it.
- espeak-ng, which Kokoro-FastAPI can use for words its own phonemizer does not know, is GPL-3.0-or-later; it runs inside your speech server's process, a separate program that CreatorBrio only sends HTTP requests to, and CreatorBrio neither includes nor links it.
- whisper.cpp is MIT, and OpenAI's Whisper weights that its ggml models are converted from are MIT.

Publishing-quality qualification of local voices is G4 (#100), and is not claimed here.

## The stand-in engine

`StandInNarrationEngine` (`stand-in.ts`) gives the same quiet tone and the same timings for the same request, each word as long as its letters at the direction's rate, with no network and no cost.
Tests use it; it is never offered to a person as a voice.
It applies a rate to its timings and nothing else of a direction, and names the rest as not applied.

## Verification

`tests/narration-engine.test.ts` covers respelling and timing (acronyms, possessives, bounded continuity, refused timings, including timings that carry no time), WAV, the ElevenLabs adapter against a stubbed `fetch` and a local HTTP server (its exact request, the plan rules, every failure class, retries only of what charged nothing, a take kept when a stop comes during its download, no retry after a 200 and the characters charged, request ids on failures, the byte limits against chunked, compressed and oversized error bodies, stops, and errors without the provider's text or the key), configuration, and stand-ins that confirm neither provider key reaches a structured call or a tool.
It also scans `src/` for settings named like a secret and fails when one is neither on the provider secret list nor explained as not being a provider's key.
`tests/legacy-provider-credentials.test.ts` confirms, through the real chat route, that a legacy run is refused while either key is configured and that its CLI is sent the stop when one appears (a stand-in CLI that ends on SIGTERM, and one that ignores it and is ended by the kill after the grace period), and `tests/chat-route-stream.test.ts` that no legacy Design Agent starts with either key.
`tests/real-claude-credential-files.test.ts` runs the real Claude Code with a stand-in model to show that the contained Design Agent's shell and the structured calls' `Read` tool are refused a synthetic environment file.
`tests/narration-dialogue.test.ts` covers Eleven v4 (#510) against stubbed answers shaped as its API reference documents: the exact request, timings with and without the tags, respellings and brackets, the length limit, the one request without neighbouring text, refusals that never become another model, and which changes name a new take.
Those answers are written from the documentation, not recorded from ElevenLabs.
`tests/narration-local.test.ts` covers the local engine (#349) against a stand-in speech server on `127.0.0.1` and stand-in transcribers: the exact request, words that equal the section's text through realistic recognition errors (a missed word, words run together, other casing and punctuation, numerals heard as words), the alignment on its own (a long section heard a quarter short or 80 words long at one end, words heard with no duration, and whisper.cpp output made to be slow to compare), refused addresses (public, private, unspecified and IPv6 addresses, credentials, no port, `localhost` resolving elsewhere, redirects), a Node process with the environment proxy on, a compressed answer, bounds on size and time (a slow lookup of `localhost` included), no retries, stops, missing whisper.cpp, model or FFmpeg, the whisper.cpp runner's arguments and environment through stand-in tools, the agreement of the status, the default engine and `engineFor`, the engines' capabilities, and ElevenLabs fingerprints computed before #349 that must not change.
`tests/autopilot-narration.test.ts` narrates a production with the local engine through the real pass and shows a second pass reuses every take without recording any again.
A real ElevenLabs narration needs the person's key, voice and narration budget, and is recorded on #274, which it must be before #274 closes.
The local engine is implemented and tested against stand-ins only, and is not qualified with a real speech server or a real whisper.cpp model.
That real local narration of a multi-chapter script, which also checks whisper.cpp's real word timings and a real server's streamed WAV, was moved to Prompt 5 (#276) by the founder's decision recorded on #349, and is not done.
