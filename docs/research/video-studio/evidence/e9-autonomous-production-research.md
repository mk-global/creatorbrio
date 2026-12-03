[← Research index](../README.md) · [Autonomous video production](../autonomous-video-production.md) · Evidence appendix

> **About this appendix.** Research refresh for [#272](https://github.com/mk-global/creatorbrio/issues/272), gathered on 2026-11-30.
> Pages were read on the web, and public repositories were read on GitHub: nothing was installed, cloned and run, or paid for.
> Quotes marked *verbatim* were re-fetched and checked word for word; other quotes came through a fetch model's summary and are near-verbatim.
> *Unverified* marks a claim that could not be checked from a primary source.
> Licences were read from LICENSE files, never from README badges or Hugging Face tags.
> Repository SHAs are the default branch head on the date above.

# E9 · Autonomous production: agents, evaluation, narration, sourcing (2026-11-30)

## 1. Native agent orchestration

### 1.1 Anthropic guidance

- [Building effective agents](https://www.anthropic.com/research/building-effective-agents) (December 2024) separates *workflows*, "systems where LLMs and tools are orchestrated through predefined code paths", from *agents*, where "LLMs dynamically direct their own processes and tool usage".
  It advises "finding the simplest solution possible, and only increasing complexity when needed".
  Prompt chaining fits tasks that "can be easily and cleanly decomposed into fixed subtasks"; the evaluator-optimizer fits "when we have clear evaluation criteria".
- [Multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) (June 2025, Claude 4-era numbers): "multi-agent systems use about 15× more tokens than chats".
  Multi-agent pays off for "heavy parallelization, information that exceeds single context windows, and interfacing with numerous complex tools", and fits poorly where tasks "involve many dependencies between agents".
  A single continuous timeline is that tightly coupled kind of work; parallel archival search and independent critics are the parallel kind.

### 1.2 Claude Code (installed version 2.1.332)

| Capability | What the documentation says | Consequence for CreatorBrio |
|---|---|---|
| [Subagents](https://code.claude.com/docs/en/sub-agents) | Markdown with frontmatter (`tools`, `model`, `effort`, `skills`, `maxTurns`, `isolation`); each "starts with a fresh, isolated context window"; nesting up to three layers by default (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`); 20 concurrent by default | Useful for development. Discovered from settings folders that CreatorBrio's model calls deliberately disable |
| [Skills](https://code.claude.com/docs/en/skills) | `SKILL.md` with progressive disclosure; loaded from user, project and plugin folders; usable in `-p` as `/skill-name`; the Agent SDK has "no programmatic API for registering them" | Same: a filesystem discovery mechanism, off under CreatorBrio's isolation |
| [Dynamic workflows](https://code.claude.com/docs/en/workflows) | *Verbatim:* "available on all paid plans, with Anthropic API access, and on Amazon Bedrock, Google Cloud's Agent Platform, and Microsoft Foundry"; headless in `-p` and the Agent SDK; "If you background your session or exit Claude Code while a workflow run is in progress, the run doesn't continue on its own"; no mid-run user input; resume replays from saved results in the session folder | Not a home for production state: the run belongs to a CLI session, cannot pause for a person, and in `-p` fails at a usage limit instead of pausing |
| [Headless mode](https://code.claude.com/docs/en/headless) and [CLI flags](https://code.claude.com/docs/en/cli-reference) | Flags: `--json-schema` returns `structured_output`; `--max-budget-usd` ("Spend can pass the cap"); `--max-turns`; `--no-session-persistence`; `--setting-sources`; `--strict-mcp-config`. Headless-mode page: from v2.1.302 `-p` starts in Manual mode and denies calls that need approval; `--bare` "will become the default for `-p` in a future release" and "never reads OAuth credentials" | CreatorBrio's launcher already pre-approves its tools and pins isolation; it must keep every flag explicit and be retested when `--bare` becomes the default, because `--bare` drops the person's sign-in |
| [Settings](https://code.claude.com/docs/en/settings) | Without isolation, a spawned `-p` loads hooks, skills, subagents, plugins, MCP servers, memory, CLAUDE.md, model and effort as an interactive session would; environment variables such as `ANTHROPIC_MODEL` and `CLAUDE_CODE_EFFORT_LEVEL` override files | The child environment clears the model and effort overrides to keep its configuration explicit; the effort variable in particular outranks the `--effort` flag |

### 1.3 Claude Agent SDK and terms

- The SDK is "a library that runs the Claude Code binary"; its [LICENSE.md](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md) is, *verbatim*, "© Anthropic PBC. All rights reserved. Use is subject to Anthropic's Commercial Terms of Service."
- [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), *verbatim*: "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication", and the page does not prevent "an end user from signing in to the unmodified Claude Code binary with their own Claude subscription".
- The same page: "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK."
- Reading: CreatorBrio spawning the person's own unmodified `claude` under their own sign-in fits the carve-out (already policy in [spec 08 §4](../spec/08-licensing-and-commercial.md#4-ai-providers-and-terms)); adopting the SDK would put the product in the API-key bucket; long autonomous runs on a subscription are near the "ordinary, individual usage" line, which is why an API-key runtime is a real phase-two requirement.

### 1.4 OpenAI Codex

- [Subagents](https://learn.chatgpt.com/codex/agent-configuration/subagents): "Current Codex releases enable subagent workflows by default"; custom agents are TOML files with their own `model`.
- [Skills](https://learn.chatgpt.com/codex/build-skills): "A skill is a directory with a `SKILL.md` file plus optional scripts and references", the same open format as Claude Code.
- [Non-interactive mode](https://learn.chatgpt.com/codex/non-interactive-mode): `codex exec --output-schema <path>` constrains the final response; "By default, `codex exec` runs in a read-only sandbox".
- Licence: Apache-2.0 ([LICENSE](https://raw.githubusercontent.com/openai/codex/main/LICENSE)).
- [Token sharing for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source): "your open-source app can request permission to use the user's ChatGPT plan for eligible Responses API requests"; paid or hosted apps go through an interest form.
- Consequence: a future OpenAI runtime has a sanctioned path; role contracts written as CreatorBrio-owned JSON schemas port to both CLIs.

## 2. Evaluating real audiovisual output

| Model family | Video input | Limits | Source |
|---|---|---|---|
| Claude | None: content blocks have no video or audio type | 100 images per request on 200k-context models, 600 on others; above 20 images, each at most 3,000 px per side; about ⌈w/28⌉×⌈h/28⌉ tokens per image | [Vision](https://platform.claude.com/docs/en/build-with-claude/vision) |
| Gemini | Native, 1 frame per second by default (custom up to 24); audio included | Up to 1 hour at default resolution, 3 hours at low, on 1M-context models; about 300 tokens per second (100 at low) | [Video understanding](https://ai.google.dev/gemini-api/docs/video-understanding) |
| OpenAI | Not found (images: PNG, JPEG, WEBP, non-animated GIF) | *Unverified* beyond the vision guide | [Images and vision](https://developers.openai.com/api/docs/guides/images-vision) |

Public pipelines that judge with models are candid about the limits: "AI video judges sample about 1 fps and invent details" (salomonMuriel), and several note that the model "cannot hear the take" (Melvynx).
The checks with real code behind them run on the rendered file: decoded-frame black, freeze and flash detection; EBU R128 loudness and true peak; silence and clipping; frame count and duration; A/V offset; and re-transcription of the rendered narration diffed against the intended words (hassancs91, mhnadali, summitsingh).

## 3. Renderer licences

- **Remotion** ([LICENSE.md](https://raw.githubusercontent.com/remotion-dev/remotion/main/LICENSE.md), *verbatim*): free for "an individual", "a for-profit organization with up to 3 employees" and non-profits; otherwise "You are required to obtain a Company License".
  The [FAQ](https://www.remotion.dev/docs/license/faq) names "organizations building video editors, prompt-to-video tools, automated video pipelines" under its Automators plan ("$0.01 per render, $100/mo minimum", [pricing](https://www.remotion.dev/pricing)).
  The skills repository [remotion-dev/skills](https://github.com/remotion-dev/skills) (`a3f4098a`, 2026-11-24) has no LICENSE file.
  Not acceptable as a required dependency of an MIT product used by companies.
- **HyperFrames** ([heygen-com/hyperframes](https://github.com/heygen-com/hyperframes), `8d220e76`, Apache-2.0) still declares `gsap` in `packages/studio`; the [GSAP Standard License](https://gsap.com/standard-license) forbids tools that compete with Webflow's visual animation building and can be changed unilaterally.
  The [G1 decision](../../../roadmap/video-studio/gates/g1-renderer.md) stands.
- The strongest public pipelines converge on what CreatorBrio already has: a seekable HTML page captured by headless Chromium, plus FFmpeg.

## 4. Public video-agent implementations

| Repository | Head SHA | Last commit | LICENSE | What it actually does (read from code, not README) |
|---|---|---|---|---|
| coulditbecoley/claude-video-editing-skills | 23139a23 | 2026-11-12 | MIT | Personal OBS-recording editor: EDL from word timestamps, CapCut or FFmpeg output; real QA (EDL lint, -14 LUFS, flash scans, contact sheets to a second model); "`check` passing doesn't certify editorial quality" |
| Melvynx/video-agent-skills | cb1d8d7c | 2026-11-28 | MIT | Talking-head takes to shorts with a Chrome and FFmpeg engine despite a "Markdown only" label; funnel for a paid kit |
| sunithvs/video-agent-skill | 6ccc8f2f | 2026-10-16 | Apache-2.0 | Footage editors with a Playwright-captured page; best open-media hygiene seen (Wikimedia, NASA, Archive, Openverse search excluding NC and ND); A/V sync by cross-correlation |
| gadirlabs/video-editor | fceb45bf | 2026-09-23 | MIT | Talking-head cut with FFmpeg, Remotion graphics (inherits its licence); re-transcription catches stuttered joins |
| ceykolov/claude-video-editing-skills | b346f97b | 2026-11-02 | MIT | Prose playbook, no code |
| mhnadali/mh-video-editor-skill | 20fe8917 | 2026-10-29 | MIT with scope note | Most engineered: frozen brief and storyboard gate, content-addressed render cache keyed by EDL, QA gate on the rendered file with exit codes, 59 test files |
| harperaa/YouTube-Editor | 7464fc98 | 2026-11-26 | None (all rights reserved) | HyperFrames and GSAP master renders with hard QA; redistributes GSAP plugins; unusable |
| imtamiliniyan/claude-video-skills | 69b8f5f3 | 2026-07-26 | MIT | Router to finishers; verification compares duration and an audio hash only; a 143 KB skill file |
| salomonMuriel/media-production-skills | 6ba42845 | 2026-11-02 | MIT | Short promo director; frame decoding for pops, flashes, freezes; Gemini judge with order swapping; "Generated imagery is never evidence" |
| hassancs91/claude-youtube-editor | d490d718 | 2026-11-05 | MIT | Own talking-head editor; re-transcribes the render and diffs it against intended words |
| sub-level/marketing-videos | 696073f5 | 2026-10-07 | MIT | Marketing-film template; continuity recipe in prose (look bible, reference still); referenced assembly script missing |
| DojoCodingLabs/remotion-superpowers | 970efd2d | 2026-10-29 | MIT | Markdown glue over five cloud MCP servers; advisory cloud video scores |
| ZetaZeroHub/agentic-video-foundry | 10226bd2 | 2026-08-26 | MIT | Good principles ("Do not approve a composition from code inspection alone"); audit only runs ffprobe |
| summitsingh/ai-video-factory | fc4388b9 | 2026-10-19 | MIT | The only one targeting 20-30 minutes: beat budgets, 150 wpm targets, duration within 5 %, NASA module, final QC on black frames, silence, clipping, loudness and A/V skew; "source verification" is an HTTP 200 check |
| OpenMontageInc/OpenMontage | 2e003e65 | 2026-11-16 | AGPL-3.0 | Ideas only: archival corpus ranked by image-text similarity with an abstention threshold, budget and revision caps, provenance on every asset; examples 60-90 s |
| harry0703/MoneyPrinterTurbo | 34919201 | 2026-11-29 | MIT | Mature baseline of the generic slideshow: keyword-matched stock clips, structural QA only |

Cross-cutting lessons:

- The recurring shape is brief, script, beat list, narration first (its measured length drives the timeline), assets, one timeline file, render, mix, review.
- Nobody grounds narrated claims in fetched source passages, and nobody checks that an archival image matches the claim it illustrates; an Apollo 11 launch shot in an Apollo 13 film passes every public pipeline's gates.
- Continuity is prompt prose; nothing measures it.
- Demo-ware signals: one-day repositories, 140 KB skill files, missing scripts, star counts out of line with repository age.

## 5. Narration and alignment

### 5.1 Hosted: ElevenLabs (verified 2026-11-30)

- [Convert with timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps): "precise character-level timing information" in `alignment` and `normalized_alignment` (`characters`, `character_start_times_seconds`, `character_end_times_seconds`); a streaming variant exists.
- [Models](https://elevenlabs.io/docs/overview/models): characters per request vary by model (eleven_v3 5,000; eleven_multilingual_v2 10,000; eleven_flash_v2_5 40,000; eleven_v4 100,000); `previous_text` and `next_text` "can be used to improve the speech's continuity when concatenating together multiple generations"; `previous_request_ids` and `next_request_ids` (up to three each) serve the same stitching purpose and take precedence when both are sent.
  With `enable_logging=false`, request stitching is unavailable, and zero retention "may only be used by enterprise customers".
- [Authentication](https://elevenlabs.io/docs/api-reference/authentication): the `xi-api-key` header; keys can be restricted by endpoint scope, credit quota and IP allowlist.
- [Terms of use](https://elevenlabs.io/terms-of-use) (non-EEA version, updated 2026-10-09): a free user "may only use the Services for non-commercial purposes"; paid subscribers "may use the Services for commercial purposes"; "you retain all rights in and to your Output"; ElevenLabs takes a licence to inputs and outputs to improve and develop services; output is not exclusive.
- [Use policy](https://elevenlabs.io/use-policy): prohibits commercial use on a free plan, cloning a living person without consent, cloning "any deceased individual in a manner that is reasonably likely to cause harm or infringes applicable post-mortem rights", and using "a person's voice or likeness without authorization".
- [Subscription endpoint](https://elevenlabs.io/docs/api-reference/user/get-subscription): `tier`, `character_count`, `character_limit`, `next_character_count_reset_unix`, `status`.
- Music (`/v1/music`, `music_v2`, `music_v2_5`) and sound effects (`/v1/sound-generation`, `eleven_text_to_sound_v3`) are available by API.
  [Music terms](https://elevenlabs.io/music-terms): API access from the Starter plan, no attribution on paid plans, no model resale or music-library creation, no prompts naming real artists or works.
  [Creative terms](https://elevenlabs.io/creative-terms): sound effects only "combined with other material", never sold on a standalone basis.

### 5.2 Local engines and aligners

| Name | Code licence | Weights licence | Commercial | Apple Silicon | Notes |
|---|---|---|---|---|---|
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) | Apache-2.0 | Apache-2.0, *verbatim* "deployed in numerous projects and commercial APIs" | Yes | MLX (mlx-audio), ONNX, PyTorch | Its G2P falls back to espeak-ng (GPL-3.0): run as a separate, user-installed process |
| Piper (OHF-Voice/piper1-gpl) | GPL-3.0 since v1.3.0 | Per voice; the popular `lessac` voice is research-only | Engine yes, many voices no | ONNX on CPU | Do not trust Hugging Face licence tags |
| Chatterbox | MIT | MIT | Yes, watermarked | MPS, MLX | Upstream calls it retired research |
| Kyutai TTS 1.6B | MIT, Apache-2.0 | CC BY 4.0 | Yes, with attribution | Official MLX | |
| F5-TTS | MIT | CC BY-NC 4.0 | No | | |
| XTTS-v2 | MPL-2.0 fork | Coqui Public Model License | No | | |
| whisper.cpp (installed) | MIT | Whisper MIT | Yes | Metal, Core ML | Word timestamps marked experimental |
| stable-ts | MIT | Whisper MIT | Yes | MLX backend | `align()` aligns a known script to audio |
| Montreal Forced Aligner | MIT | English model CC BY 4.0 | Yes, with attribution | conda-forge | |
| aeneas | AGPL-3.0 | | Copyleft | | Stale since 2017-2020 |
| MMS aligners | BSD | CC BY-NC | No | | |

The FSF treats "pipes, sockets and command-line arguments" between separate programs as not combining them ([GPL FAQ](https://www.gnu.org/licenses/gpl-faq.en.html)), and audio a program outputs is not covered by the program's licence.

## 6. Archival and open media

- **NASA** ([images and media](https://www.nasa.gov/nasa-brand-center/images-and-media/), updated 2026-10-27, *verbatim*): content "generally are not subject to copyright in the United States"; "The NASA Insignia, Logotype, identifiers, and imagery are not in the public domain"; commercial use of identifiable persons "may infringe that person's right of privacy or publicity"; use "must not explicitly or implicitly convey NASA's endorsement"; "NASA does not permit our Insignia (i.e., NASA Meatball, Worm logotype, or Seal) to appear with SI generated imagery".
  The [Image and Video Library API](https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf) (`/search`, `/asset`, `/metadata`, `/captions`) carries no rights field, so third-party credits can only be flagged heuristically for review.
- **Wikimedia Commons**: per-file licences; [rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits) "new in 2026": 10 requests per minute by IP alone, 200 with a compliant User-Agent that "includes contact information", "3 or fewer" concurrent requests; licence metadata for multi-licensed files is unreliable.
  A User-Agent's contact information must be configured by the person running CreatorBrio, never hard-coded.
- **Openverse** ([terms](https://docs.openverse.org/terms_of_service.html)): "does not verify its licensing status".
- NARA, the Library of Congress and the Internet Archive all disclaim copyright status per item.

## 7. Music and sound effects

| Source | Licence | Commercial | Notes |
|---|---|---|---|
| ElevenLabs music and SFX | Plan terms (section 5.1) | Paid plans | Per-production generation; no library building |
| Freesound | Per sound: CC0, CC BY 4.0, CC BY-NC 4.0, Sampling+ | CC0 and BY only | API commercial use "negotiated on a case by case basis" |
| Pixabay | Pixabay Content License | Inside a larger work | No audio API; Content ID claims possible |
| Stable Audio Open | Stability AI Community License | Under USD 1M annual revenue, registered | |
| MusicGen | Weights CC BY-NC 4.0 | No | |
| ACE-Step 1.5 | MIT | Yes | Model card asks for AI disclosure |

## 8. Decision matrix

| Question | Options considered | Evidence | Decision |
|---|---|---|---|
| Who orchestrates | Executive Producer LLM; Claude Code workflows; workflow engine; app-owned deterministic controller | 1.1, 1.2, AD-09 | App-owned controller |
| How roles run | Long agent sessions with tools; subagents; bounded schema-bound calls | 1.2, spec 07 §7, the shipped research run | Bounded schema-bound calls; no tool loop and no MCP surface in this slice, edits are schema-bound scoped proposals, and a tool-using edit agent stays future work |
| Where domain knowledge lives | Claude Code skills; Codex skills; CreatorBrio-owned versioned instructions | 1.2, 1.4 | CreatorBrio-owned instructions, portable across runtimes |
| Runtime for this slice | Person's CLI; Agent SDK; API key | 1.3, FD-O | Person's CLI; API key in phase two |
| Video review | Native video model; frames and contact sheets; deterministic only | 2 | Deterministic hard gate plus frame-based critic findings, enforced by the controller |
| Narration | ElevenLabs only; local only; pluggable | 5, FD-P | Pluggable: ElevenLabs first, local adapter for open-source users |
| Renderer | Remotion; HyperFrames; existing overlay renderer and FFmpeg | 3 | Existing renderer, extended |
| Archival | Generated imagery; open archives with typed rights | 6 | NASA and Commons connectors with typed rights, review flags and blocks per spec 07 §4.2 |

## 9. Unknowns and testable assumptions

| Assumption | Test | When |
|---|---|---|
| A 15-minute 1080p render completes in under twice real time on the founder's Mac | Measure with a representative production | Prompt 5 |
| Frame-identical chapter segments can be concatenated without a full re-encode | Encode two segments with identical parameters on keyframe-aligned boundaries and compare frame hashes with a full render | Prompt 5 |
| ElevenLabs stitching keeps a consistent narrator across 12-15 minutes | Listening check of chapter joins | Prompt 3 |
| Archival retrieval finds mission-correct Apollo 13 imagery for most scenes | Precision on a 20-scene sample, with abstention counted separately | Prompt 4 |
| Frame-sampled critique catches real defects at acceptable cost | Preregistered comparison on deliberately broken renders | Prompt 4 |
| A fresh-context verifier separates supported from unsupported claims | Labelled claim set with planted misattributions | Prompt 3 |
| `--bare` becoming the `-p` default does not break the person's sign-in path | Rerun the launch tests with and without `--bare` when the default changes | Ongoing |
| Long autonomous runs on a subscription stay within "ordinary, individual usage" | No documented threshold; record usage per run and revisit at phase two | Ongoing |
| Pausing automatic commits after a person's undo, redo, label restore or recovery, until they edit forward or press Continue, keeps every undo and redo intact without a separate undo model for automated steps | A hand edit, its reconcile, two undos and one redo, each returning the expected document and staying there through a further reconcile (`tests/autopilot.test.ts`) | Prompt 2 (#278) |
