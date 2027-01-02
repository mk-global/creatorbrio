# Video Studio Production API

[← Architecture](README.md) · Store: [video-production-store.md](video-production-store.md) · Media: [video-media-registry.md](video-media-registry.md)

The local HTTP API over the [production store](video-production-store.md) (WS1 #120) and the [media registry](video-media-registry.md) (#140).
It lives in `src/lib/video/production/api/`, with thin route files under `src/app/api/video/productions/` and `src/app/api/video/media/`.
The [Studio page](video-studio-page.md) at `/studio` is its user interface.
The routes of a video Claude makes are in [video-director.md](video-director.md#api).

## One mutation path

Every handler makes exactly one `ProductionStore` call.
The store decides each change through the change-set engine (#115), which admits every new document with `admitProduction()` (#113), and commits it with its cross-process compare-and-swap (#119).
Handlers parse, authorise and map results; they never edit a production.

The store admits every new or restored state against the media registry, its asset ledger: a production may reference only registered media, with the kind each role needs, and every source range must end within its media's duration.
That covers create, change sets, undo, redo, label restores and run decisions.
Stored states are read without the ledger, so a production stays readable even if its media is missing, but it cannot change until the media is registered again.

## Who is calling

The server decides the caller's authority from a credential. It never takes it from the body.

| Authority | Credential | How it is obtained |
|---|---|---|
| Human (API client) | Header `X-CreatorBrio-Human-Key: <key>` | The key is 32 random bytes in `data/video-studio.key`, created with owner-only permissions (0600) on first use. It is for scripts and developer tools on this computer, is never served over HTTP and is never given to a browser. |
| Human (the Studio page) | No credential: header `X-CreatorBrio-Request: studio` and the browser's `Sec-Fetch-Site: same-origin`, with this app's `Origin` on writes | Nothing to obtain: a browser on this computer opens the Studio and is the person ([Studio page requests](#studio-page-requests), #493). No pairing, key, cookie or expiry. |
| Agent | Header `Authorization: Bearer cbrun_…` | Returned once when a person begins an agent run. It is bound to that production and run, and kept only as a SHA-256 hash in the server's memory. It ends when the run ends, is replaced on resume, and does not survive a server restart. |
| None | — | Every endpoint answers 401 `authority_required`. |

A request with both the human key and an `Authorization` header is refused (`ambiguous_credential`).
A request carrying either is decided by that credential alone and never as a Studio page request, so a run token never becomes the person.
The Studio page and the human key have the same authority: both are a person.
The fields `by`, `actor`, `role`, `userId`, `user`, `runId`, `agentRunId`, `id`, `at`, `approved`, `approval`, `approvals`, `human`, `isHuman`, `authority`, `override`, `force`, `revision` and `generation` are refused by name with `server_owned_field`.
A forged actor therefore fails loudly instead of being ignored.
The server sets the change set's id, time, actor and run itself.
Agents also cannot approve: the engine refuses person-only statuses and operations for any change set made with an agent token.

### What only a person may do

Claude changes a video as the engine's `agent` actor, in runs of its own ([video-director.md](video-director.md)), and is held to what any agent is:

- its change set belongs to its open run;
- it may not move the production's stage, remove media, approve the script, set a person-only scene status or mark a claim as the person's own assertion;
- it changes a scene that is approved, producing, realized or final only when its scope names that scene, and a locked scene never;
- the same holds for the transitions and effects on a scene, at either of its cuts (#626): a change set with a `setPictureEdits` is compared by what lies on each scene before and after the whole of it, so edits that stay as they were are no change ([who may change what](video-creative-direction.md#using-it-from-anywhere)).

### Narration pronunciations

A narration direction's `pronunciations` map a word to how it is said.
They sit on a voice's `defaultDirection`, a script line's `delivery` and a scene's `audio.voiceDirection`; a brand's `narration.pronunciations` are copied into the voice of a production made for that brand (#347, [video-narration.md](video-narration.md#configuration)).
Two rules apply, and they differ on purpose (#342):

- **Admission** holds a word and its respelling to bounded text only: non-empty, within the limit, and without an ASCII control character other than tab and newline (C1 controls such as U+0085 are admitted).
  Every read of a stored document passes through admission, so a document stored before the entry rule existed always loads, and an edit that leaves its pronunciations alone, such as a rename, still goes through.
- **Entry** holds them to more.
  A word or respelling that enters may hold none of:
  - any control character: U+0000 to U+001F (tab and newline included), U+007F and U+0080 to U+009F (NEL included);
  - U+061C, U+180E, U+200B, U+200E, U+200F, U+202A to U+202E, U+2060 to U+2064, U+2066 to U+206F, U+FEFF and U+FFF9 to U+FFFB, which are invisible or change the direction text is shown in;
  - U+2028 and U+2029, the line and paragraph separators.

  A word, the key, may hold no whitespace at all and no punctuation at either end (#347): narration matches a script's words split on whitespace, with the punctuation around each set aside, so a key with a space in it, or one such as `Dr.` or `U.S.`, could never match (write `Dr` and `U.S`).
  A respelling may hold spaces.

  Zero-width non-joiner and joiner (U+200C, U+200D) and the soft hyphen (U+00AD) are allowed, because Persian, the Indic scripts and emoji sequences are spelled with them.

Entry means three things.
A change-set operation that sets a direction (`setVoice`, `addScriptSection`, `insertScriptLine`, `editScriptLine` with a `delivery`, `addScene`, and `editScene` with an `audio.voiceDirection`) is refused with 422 `rejected`, stage `change_set`, and an `invalid_op` issue with the operation's index and the path of the `pronunciations`.
A whole document created through `POST /api/video/productions` is refused with 422 `rejected`, stage `admission`, and an `invalid_value` issue with that path.
A brand's narration default is refused with 400 (`PUT /api/brands/[id]`, `PUT /api/brand`, `POST /api/brands`), naming the word.
A brand update that carries the narration the brand already stores, unchanged, is not an entry of it and is not checked again, so the Brands screen, which posts the whole brand back, can still save a brand that stored a word a stricter rule has since refused.
Undo, redo and restoring a version put back what was stored, so they are not entries.

### What this does and does not protect against

- **Protected:**
  - web pages and other sites, including pages on another port of this computer, by the loopback Host and Origin checks, the Studio header they cannot send without a preflight, and the `same-origin` fetch metadata the browser sets and they cannot change (see [Studio page requests](#studio-page-requests));
  - another site framing the Studio and borrowing its same-origin requests, because every page sends `frame-ancestors 'self'` (#493; the Studio's requests are the person's, so a frame of it on another site would act as the person);
  - agents, which the specification limits to MCP tools with no shell and no access to `data/` (spec 06 §9), and whose run tokens are decided as agents whatever else a request carries;
  - the contained carousel Design Agent, which its sandbox's network allowlist keeps off this port: the allowlist names only the agent-only listener's port (`containedSettings` in `src/lib/design-agent-profile.ts`), and the listener itself additionally refuses any request with fetch metadata or an `Origin` and serves no Video Studio route ([design-agent.md](design-agent.md#contained));
  - an agent changing a request field to act as a person.
- **Not protected:** any process on this computer that can reach the loopback port can send the same headers a Studio page sends and act as the person (#493).
  Before #493 such a process needed to read the owner-only key file or a paired browser's session; the founder accepted this for the private, single-user local installation, in place of mandatory browser pairing (WS1 #122).
  That includes the carousel Design Agent's legacy profile, which has Bash without a sandbox.
  Separating such a process from the person needs operating-system account separation, which is outside this local, single-user design, and nothing here claims to be a browser or operating-system sandbox.

## Studio page requests

The Video Studio needs no pairing, key or sign-in on this computer (#493, replacing WS1 #122's browser pairing for the private local installation).
A request with no credential is the person when the browser marks it as coming from this app's own page:

- it carries `X-CreatorBrio-Request: studio`. A cross-origin page cannot send a custom header without a CORS preflight, which this server never approves;
- the browser marks it `Sec-Fetch-Site: same-origin`, which is required, not merely "not foreign": a page on another port of the same host is same-site, and only `same-origin` tells the two apart;
- when it changes state, it carries this app's exact `Origin`;
- `src/proxy.ts` has already refused a non-loopback `Host` and another site's `Origin`.

Every page, the Studio's included, sends `frame-ancestors 'self'` in its `Content-Security-Policy` (`contentSecurityPolicy()` in `next.config.ts`), so another site cannot frame the Studio and borrow its same-origin requests (#493).
The app frames none of its own pages: its iframes are `srcdoc` previews.

A request with the Studio header that fails one of these is refused with 403 `browser_request_refused`; one without the header (outside the media-element exception below) has no authority and is refused with 401 `authority_required`.
No cookie is read, so a session cookie a browser kept from pairing is ignored, never refused.
Stored session and pairing files under `data/video-auth/` from before #493 are no longer used, and can be deleted.

**Media elements.** `<video>`, `<audio>` and `<img>` cannot add a header, so the [derived-file route](#media) makes one narrow exception.
A `GET` or `HEAD` there may omit `X-CreatorBrio-Request` when the browser itself sends both `Sec-Fetch-Site: same-origin` and `Sec-Fetch-Dest` of `video`, `audio` or `image`.
A navigation (`document`), a script read (`empty`, which must send the header as usual), a missing header and every other route keep the normal rules.
Such a request can only read preview bytes; originals are never served.

DNS rebinding is stopped by the loopback Host check.

### Limits

- **Fetch metadata is the boundary.** A browser sets `Sec-Fetch-Site` and a web page cannot change it, but a local process can send any header, as described under [What this does and does not protect against](#what-this-does-and-does-not-protect-against).
- **A browser without fetch metadata cannot use the Studio.** Every current browser sends it; one that does not is refused rather than trusted.

## Endpoints

All bodies are JSON (`Content-Type: application/json`), at most 2 MiB, and a JSON object.
Each body may carry only the fields listed for its endpoint.

| Method and path | Who | Body | Success |
|---|---|---|---|
| `GET /api/video/productions` | human | — | 200 `{ productions }`: summaries; damaged productions are listed with their status |
| `POST /api/video/productions` | human | `{ production }`: a whole document, admitted, and without a line's authorship stamp, which only the engine writes | 201 `{ productionId, revision, generation }` |
| `GET /api/video/productions/:id` | human, or the agent of this production's run | none | 200: the document, the history as revisions, labels, the run and `recoveryRequired` |
| `POST /api/video/productions/:id/changes` | human, agent | `{ baseRevision, summary, ops, scope? }` | 200 `{ changeSetId, fromRevision, revision, generation }` |
| `POST /api/video/productions/:id/undo`, `…/redo` | human | `{ expectedGeneration }` | 200 |
| `POST /api/video/productions/:id/labels` | human | `{ name, expectedGeneration? }` | 200; names starting with `auto-` are kept for the versions Claude makes and refused with `reserved_label` |
| `POST /api/video/productions/:id/labels/:name/restore` | human | `{ expectedGeneration }` | 200 |
| `POST /api/video/productions/:id/runs` | human | `{ scope? }`: scene ids, or typed targets (see below) | 201 `{ runId, token, generation }`; the run id is issued by the server |
| `POST /api/video/productions/:id/runs/:runId/decision` | human | `{ decision: "keep" \| "discard" \| "resume", expectedGeneration }` | 200; `resume` (interrupted runs only) returns a new `token` |
| `POST /api/video/productions/:id/recover` | human | `{ fromGeneration, expectedGeneration }` | 200 |
| `GET /api/video/productions/:id/preview` | human | none | 200 `{ productionId, revision, generation, preview }`: `preview` is `{ ok: true, plan, overlay: { html, activeRanges }, notices? }` (`notices`: what the plan leaves out without refusing the export, such as a narration take not heard, #348, or a planned graphic not shown, #531), or `{ ok: false, issues }` when the revision cannot be exported |
| `GET /api/video/productions/:id/usage` | human | none | 200 `{ productionId, revision, generation, usage }`: `usage` is `{ ok: true, report, rights }`, what the revision is made of and, apart from the numbers, the rights its collections record ([video-usage-report.md](video-usage-report.md), #514), or `{ ok: false, issues }` when the revision cannot be exported |

Each route exports only the methods listed, so Next.js answers any other method with 405.

A change set's `scope` is `{ sceneIds?, targets? }` with at least one entry, and a run's `scope` is a list of scene ids or targets (#280).
A target is one of `{ kind: "scene", sceneId }`, `{ kind: "claim", claimId }`, `{ kind: "script-section", sectionId }`, `{ kind: "script-line", lineId }`, `{ kind: "asset-slot", sceneId, slotId }`, `{ kind: "music-cue", sceneId }` or `{ kind: "package-field", deliverableId, field: "label" }`.
Nothing outside the targets' footprint may change, apart from one uniform ripple of later clips; a change may narrow its run's scope but never widen it.
Reading a production returns an open run's `scope` as typed targets, scene ids included as scene targets.
A slot or music-cue target also lets its scene return to `proposed`, which editing a scene's plan always does.

The preview is compiled by the same compiler and overlay builder the export uses, for the stored revision, so the Studio draws what the export would draw ([video-studio-page.md](video-studio-page.md#preview)).
A revision that cannot be exported is still a 200, with the compiler's issues; an overlay that cannot be built answers 503 when it is a configuration problem (such as a missing font) and 500 otherwise, with the renderer's code.

The motion graphics library has routes of its own, for a person only ([video-motion-graphics.md](video-motion-graphics.md#api)); a graphic reaches a production as an ordinary change set.

### Media

| Method and path | Who | Body | Success |
|---|---|---|---|
| `GET /api/video/media` | human | none | 200 `{ media }`: every record with its facts, provenance (`origin` and `rights`, see [provenance](video-media-registry.md#provenance-origin-and-rights)), `derived` state and `inPlace`: whether its original is [read where it is](video-media-registry.md#referencing-a-video-in-place) rather than copied, never its path |
| `POST /api/video/media` | human | `{ path }`: the absolute path of a local file | 201 `{ status: "created", media }`, or 200 `{ status: "existing", media }` for bytes already registered |
| `GET /api/video/media/:mediaId` | human | none | 200: the record and its `derived` state (`queued`, `running`, `succeeded`, `failed` with `failure`) |
| `POST /api/video/media/:mediaId/proxy` | human | none | 202: a failed derived-files job is queued again |
| `GET`, `HEAD /api/video/media/:mediaId/files/:name` | human, also a media element on the Studio page (see [Studio page requests](#studio-page-requests)) | none | 200 or 206: `proxy.mp4`, `proxy.m4a`, `proxy.png`, `poster.jpg` or `peaks.json`, once the job succeeded |

Imports read a file on this computer, so they are a person's action only; agents get 403 on every media route.
The submitted path is never logged, stored or returned; the record keeps only the file's name.
A folder indexed in place is the exception: its videos' paths are stored, and [its own routes](video-source-library.md#indexing-a-folder-in-place) return the folder's (#505).
An import runs within the request: it probes the file, clones or copies it and hashes the copy, so a very large file on a filesystem without copy-on-write holds the request for as long as the copy takes.
Moving it into a job is [#141](https://github.com/mk-global/creatorbrio/issues/141).

Derived files support a single `Range: bytes=` range (206 with `Content-Range`), answer 416 with `Content-Range: bytes */size` past the end, and are served whole for anything else.
They are sent with `Accept-Ranges: bytes`, `X-Content-Type-Options: nosniff`, a sandboxing `Content-Security-Policy` and `Cache-Control: no-store`.
They are never cached: a browser's HTTP cache is shared by every port of the same host, so a cached copy would let a page on another port, or a plain navigation, read the bytes without passing these checks.
A real browser showed exactly that before this was changed.

### Renders

| Method and path | Who | Body | Success |
|---|---|---|---|
| `GET /api/video/productions/:id/renders` | human | none | 200 `{ renders }`: every render of the production, newest first; an unknown production has none |
| `POST /api/video/productions/:id/renders` | human | `{ profile? }`: `instagram` or `youtube`; by default the profile the production's canvas takes ([profiles](video-rendering.md#export-profiles)) | 202 `{ status: "queued", render }`, or 200 `{ status: "existing", render }` while a render of this exact document and profile is queued or running |
| `GET /api/video/productions/:id/renders/:renderId` | human | none | 200: the render's state, attempts, progress, `failure`, `verification` and, once it succeeded, its `files` |
| `POST /api/video/productions/:id/renders/:renderId/cancel` | human | none | 202 `{ status: "cancelled" \| "cancelling", render }`; while cancelling, the render carries `cancelRequested: true` |
| `POST /api/video/productions/:id/renders/:renderId/retry` | human | none | 202 `{ status: "queued", render }`: a failed or cancelled render is queued again from its snapshot |
| `GET`, `HEAD /api/video/productions/:id/renders/:renderId/files/:name` | human; for `video.mp4` also a media element on the Studio page | none | 200 or 206: `video.mp4`, `captions.srt`, `captions.vtt`, `manifest.json` or, for a render that credits a source library collection, `credits.txt`, once the render succeeded |

A request compiles the production's current revision first.
If it cannot be exported, it is refused with 422 `render_refused`, the `revision` and the compiler's `issues`, and nothing is queued; the codes are in [video-rendering.md](video-rendering.md#the-render-plan).
Otherwise the document that compiled is snapshotted, so later edits never change that render.
Rendering reads originals and runs browsers and FFmpeg on this computer, so it is a person's action only; agents get 403 on every render route.
Render files are sent as downloads (`Content-Disposition: attachment; filename="<productionId>-<renderId>-<name>"`) with the same headers and caching rules as derived files; only `video.mp4` supports Range requests.
A download link cannot send the Studio header, so the Studio page reads a render file with the header and saves it from memory; a navigation without the header has no authority and is refused.
A render's lifecycle, failure codes and recovery are in [video-rendering.md](video-rendering.md#render-jobs).

### Voices and samples

| Method and path | Who | Body | Success |
|---|---|---|---|
| `GET /api/video/narration/voices` | human | none | 200 `{ local, elevenlabs, elevenlabsProblem }`: the voices to choose from, null for an engine that is not set up (#512) |
| `GET /api/video/narration/auditions` | human | none | 200 `{ auditions }`: the prepared samples, newest first (#512) |
| `POST /api/video/narration/auditions` | human | `{ engine, voiceId, text, model?, direction?, agreedCharacters?, again? }`: without `agreedCharacters`, only what the sample would cost; with it, the sample is prepared, which ElevenLabs bills ([Comparing voices](video-narration.md#comparing-voices), #512) | 200 `{ plan: { id, characters, prepared, unsettled } }` or 201 `{ audition }`; 409 `estimate_changed` with `characters` when the cost is not the one agreed, or `audition_unsettled` when an earlier request for the sample may have been charged and `again` is not true, nothing sent; 422 or 502 with the engine's code, `charactersCharged` and `possiblyCharged` |
| `GET /api/video/narration/auditions/:id/audio` | human, or a media element of the page | none | The sample as WAV, with Range support; 404 `audition_not_found` |

### Claude

What a person asks of Claude for a video, and how its work stands, is under `/api/video/director` and `/api/video/productions/:id/director` ([video-director.md](video-director.md#api)).

### Confirmation

Commands that replace content or end a run need `expectedGeneration`: the `generation` from the caller's latest read, or from the `production_corrupt` error for recovery.
These are undo, redo, restore, every run decision and recovery.
The store checks it inside its commit loop, against the state the command would be committed on top of.
If anything was committed in between, including by another process, the command is refused with `generation_mismatch` and nothing changes.
A change set's `baseRevision` is checked the same way by the engine at commit.

## Script chapters, claims and voices

What a script, its claims and its voices hold (#342), and the rules a change set meets.

**Chapters.**
`setScriptChapters` replaces the script's chapters; an empty list removes them.
A chapter is `{ id, title, sectionIds }`, and its id shares the document's id space.
Every section a chapter names must exist (`dangling_reference`), belongs to at most one chapter (`duplicate_id`), and chapters follow the script's section order (`inconsistent`).
A section no chapter names is allowed, but a chapter that names no section is refused (`invalid_value`, "a chapter needs at least one section").
Chapters are script-wide: no scope target's footprint holds them, so a change set with a scope, such as one naming a script section or line, never changes them, and only a change set without a scope can.

**Claim evidence.**
A claim holds at most 3 pieces of evidence, each `{ sourceId, quote }`: a quote of at most 300 characters from one of the claim's own sources (`dangling_reference` otherwise).
Every quote must be at least 20 characters, whoever writes it (`out_of_range`).
Only a person can mark a claim as their own assertion (`status: "user-asserted"`, narrated as theirs): an `upsertClaim` that carries that status from an agent is refused (`forbidden`, at `claim.status`).

**Voices.**
A voice may name its `engine` (`elevenlabs` or `local`) and a `model` (letters, digits, `.`, `-` and `_`, at most 64 characters).
Both are absent on a voice set before narration existed, which the installation's narration engine then speaks (#347).

## Narration tone

A narration direction (a line's `delivery`, a scene's `voiceDirection` or the voice's `defaultDirection`) may carry `tone` (#510), one of `curious`, `warm`, `amused`, `dry`, `reflective`, `serious` and `tense`.
Only Eleven v4 applies it ([Eleven v4](video-narration.md#eleven-v4)), and it is never part of the spoken words or the captions.

## The brief's playbook

The brief may carry `playbook` (#512), the copy of the brand's [Video Playbook](video-playbook.md) taken when the video was made.
`updateBrief` cannot change it.
The playbook's `mix` may carry `pictures` (#514), `{ dialogue, moving, stills, graphics, other }`, whole percents from 0 to 100 that add up to 100.
The playbook may carry `graphics` (#531), `{ energy?, pace?, size?, kinds? }` with at least one of them, how its motion graphics are ([What it holds](video-playbook.md#what-it-holds)).

## Held frames

A still clip may carry `frameUs` (#513), a whole number of source microseconds.
With it, `mediaId` names a video of the production and the clip holds that video's frame at that moment, without sound; without it, `mediaId` names an image, as before.
A `frameUs` on media that is not a video, or on a video at or after its end, is refused (`inconsistent`, `out_of_range`).

`trimClip` stretches a still's `framing` over its new length, so a push still ends on the last frame, and leaves `frameUs` alone; `splitClip` gives both halves the same `frameUs` and the crop shown at the cut.
A moving clip's `framing` keeps the keyframes inside the trim, as before.
How it is drawn is in [Held frames and still motion](video-rendering.md#held-frames-and-still-motion).

## Script line authorship

Each script line may carry `author` (#380), `{ by, changeSetId }`, naming who last decided its words or claims and in which change set.
The engine sets it, never an operation.
- An `insertScriptLine` or `addScriptSection` whose line carries `author` is refused (`invalid_op`).
- A document created with `POST /api/video/productions` may carry no stamp (`forbidden`): a stamp names the change set that decided the line, and a created document has none.

Once every operation of a change set has applied, each line is compared with the line of the same id before it:
- A line that is new, or whose text or claims differ, is stamped with the change set's actor and id.
- Every other line keeps the stamp it had.
- So a change of a line's delivery or planned length never changes who decided it.
- An edit that sends the words and claims the line already has changes nothing either.
- A line taken out and put back unchanged keeps its stamp.

Undo, redo, a label restore and a discarded run bring back whole documents, so they bring back the stamps those documents had, however far back the journal has been pruned.
A line in a document created through that route has no stamp until a change set gives it other words or claims.

## Errors

Every error is `{ "error": { "code", "message", …details } }`, sent with `Cache-Control: no-store`.

| Status | Code | When |
|---|---|---|
| 400 | `invalid_json`, `invalid_body`, `invalid_id`, `invalid_field`, `missing_field`, `unknown_field`, `server_owned_field`, `invalid_request`, `reserved_label`, `invalid_budget`, `source_too_large` | The request is malformed, or names a field the server owns |
| 401 | `authority_required`, `invalid_credential`, `ambiguous_credential` | No valid credential |
| 403 | `request_refused` | Non-loopback Host, or a cross-site Origin on a write |
| 403 | `browser_request_refused` | A request with the Studio header and no credential whose `Sec-Fetch-Site` is missing or not `same-origin`, or a write without this app's exact Origin ([Studio page requests](#studio-page-requests)) |
| 403 | `forbidden` | The authority may not do this, or the token is for another production |
| 400 | `invalid_path`, `not_a_file`, `inside_data_directory` | An import path that is not absolute, names a folder, link or device, or lies inside CreatorBrio's data folder |
| 404 | `not_found`, `run_not_found`, `media_not_found`, `render_not_found`, `file_not_found` | No such production, open run, media, render, file to import, or derived or render file name |
| 409 | `job_not_failed`, `not_ready` (with `derived` or `render`), `not_cancellable`, `not_retryable` (with `render`) | Only a failed job can be retried; a derived or render file is not available yet; only a queued or running render can be cancelled, and one that another running server is working on only from that server; only a failed or cancelled render can be retried |
| 413 | `too_large` | The file to import is over the import limit (32 GiB) |
| 415 | `unsupported_media` | The file to import is not video, audio or a still image that ffprobe can read |
| 503 | `tool_missing` | ffprobe is not installed |
| 409 | `stale_revision` (with `expectedRevision`, `actualRevision`), `run_in_progress`, `no_open_run`, `already_exists`, `generation_mismatch` (with both generations), `run_not_interrupted`, `directed_run` (a change of Claude's own, which a person keeps or discards and no agent takes over), `unsupported_version` | Conflicts with the current state |
| 413 | `body_too_large` | The body exceeds 2 MiB |
| 415 | `unsupported_media_type` | The body is not JSON |
| 422 | `rejected` (with `stage` and `issues`) | The engine refused the change, or a created document was inadmissible or carried a line's authorship stamp; nothing was written |
| 422 | `render_refused` (with `revision` and `issues`) | The current revision cannot be exported; nothing was queued |
| 423 | `recovery_required` (with `runId`, `ownerAlive`) | An agent run is open and is not this server's; a person must decide |
| 428 | `confirmation_required` | A destructive command lacks `expectedGeneration` |
| 500 | `production_corrupt` (with `generation`), `storage_error`, `internal_error` | Damaged data or a storage failure; no paths or file contents are returned |
| 503 | `contended` (with `Retry-After`) | Other writers kept committing first |

## Not built yet

- **Stage-exit approvals** when edits are applied.
- **Browser upload** of media: Next.js keeps only the first 10 MB of a request body that passes `src/proxy.ts`, so uploads need their own route design ([#141](https://github.com/mk-global/creatorbrio/issues/141)).
  Import is by path.
- **Bundle export and import.**
