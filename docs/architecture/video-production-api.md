# Video Studio Production API

[← Architecture](README.md) · Store: [video-production-store.md](video-production-store.md) · Media: [video-media-registry.md](video-media-registry.md)

The local HTTP API over the [production store](video-production-store.md) (WS1 #120) and the [media registry](video-media-registry.md) (#140).
It lives in `src/lib/video/production/api/`, with thin route files under `src/app/api/video/productions/` and `src/app/api/video/media/`.
The [Studio page](video-studio-page.md) at `/studio` is its user interface.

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
| Human (paired browser) | Cookie `cb_studio_session`, plus header `X-CreatorBrio-Request: studio` | Set by [pairing](#pairing-a-browser): `HttpOnly`, `SameSite=Strict`, `Path=/api/video`, valid for 12 hours, revocable. Page JavaScript cannot read it. |
| Agent | Header `Authorization: Bearer cbrun_…` | Returned once when a person begins an agent run. It is bound to that production and run, and kept only as a SHA-256 hash in the server's memory. It ends when the run ends, is replaced on resume, and does not survive a server restart. |
| None | — | Every endpoint answers 401 `authority_required`. |

A request with more than one credential is refused (`ambiguous_credential`).
A paired browser and the human key have the same authority: both are a person.
The fields `by`, `actor`, `role`, `userId`, `user`, `runId`, `agentRunId`, `id`, `at`, `approved`, `approval`, `approvals`, `human`, `isHuman`, `authority`, `override`, `force`, `revision` and `generation` are refused by name with `server_owned_field`.
A forged actor therefore fails loudly instead of being ignored.
The server sets the change set's id, time, actor and run itself.
Agents also cannot approve: the engine refuses person-only statuses and operations for any change set made with an agent token.

### Automatic production

Automatic production (#278) acts as the engine's `system` actor, which no HTTP credential can obtain: production-service is an in-process object, and the server sets `user` or `agent` on every change set it receives.
Since #281 the engine holds `system` to less than a person and as much as an agent:

- it must belong to its open run, and changes a scene that is approved, producing, realized or final only when its scope names that scene;
- it may use only the operations in `SYSTEM_OPS` (`src/lib/video/production/changes/engine.ts`). It may never rename a production, remove media, comment, place or remove markers, approve the script or set a person-only scene status;
- it alone records **automatic advances**. A `setStage` or `setSceneStatus` from `system` must carry `advance: { policy, evidence }`, and the engine stores it with the run and time, on the scene as `advance` or on the production as `stageAdvance`. An advance is never an approval, and a person's own status, stage or plan change removes it. A person's or agent's operation that carries `advance` is refused;
- its scene transitions are `proposed` to `producing`, `producing` to `realized` or `blocked`, `blocked` to `producing`, and `realized` to `producing`; a scene is **held** while the person marked it with a person-only status, edited its realized clips by hand (they no longer digest to the realization's fingerprint), or put clips in it before anything realized it. `system` never records, replaces or clears a held scene's realization, never changes its status, and never edits, removes or replaces the scene or changes its clips; after every `system` change set the engine compares each held scene and its scene-relative clips with what they were, so only moving the whole scene unchanged in time, as a ripple does, passes; such a move leaves the `provenance.by` of a clip a person or an agent made or changed as it is, and refreshes only the stamp of a clip `system` already made, because a captions clip stamped `system` is the one the compiler treats as automatic; the engine also gives a captions clip stamped `system` before a change set its stamp back when that change set only moved, trimmed, split or re-timed it, which writes no words, and refuses a change set that moves such a clip out of its scene (to no scene or to another, a half of a split counting as the clip it came from) while its words are still the script's: the refusal is `rejected` at stage `operations` with code `forbidden` and path `timeline.clips.<clipId>.sceneId`, found once every operation has applied and before the protected-scene and scope checks and admission, and it does not apply to `system`; a clip removed and inserted again under the same id is a new clip and is not refused (#345, [video-rendering.md](video-rendering.md)). Clips count as the person's when no realization covers them, so automatic production fills and realizes a scene in one change set, and a service edit to realized clips without re-realizing makes the scene held too, which fails closed. The engine decides this from content (`heldBy` in `changes/engine.ts`), never from the stored `diverged` flag, so a hand edit or a person's decision is never regenerated over;
- it moves the production's stage only forward, and never to `delivered` or `archived`, which stay the person's;
- a change set that records a realization or an advance may carry only clip, track and media operations besides them, never plan content, and a stage advance travels alone.

A claim's `verification` (#342) is the verifier's assessment of that claim's cited passages, and belongs to automatic production and the engine:

- only `system` records a verdict, or clears one on purpose, with `setClaimVerification`; a person's or agent's attempt is refused, and no `upsertClaim` may carry one.
  It never travels with plan content (brief, research, script or storyboard edits) or with a stage advance, and may share a change set only with other service-only operations and clip, track and media operations;
- the verdict names its `basis`, the SHA-256 of the claim's text, sources, evidence and the text hashes of those sources (`claimBasis` in `src/lib/video/production/claims.ts`), and the engine refuses one whose basis is not the claim's as it is at that moment;
- the engine also clears a verdict whenever the claim's text, sources or evidence change, so any `upsertClaim` that changes them clears it, whoever sends it (the one thing a person or an agent does to a verdict, and only as a side effect); one that changes none of them keeps it;
- a whole document made through `POST /api/video/productions` may not carry a verdict, a production's `stageAdvance` or a scene's `advance`, because a whole document has no actor and these are recorded only by automatic production.
  It is refused with 422 `rejected`, stage `admission`, and one issue with code `forbidden` and the path of each such record, and nothing is written.
  Automatic production creates its productions in process through the store, never through that route, so it is not affected;
- whether a verdict is current is decided from content alone (`currentVerification`): one whose `basis` is not the claim's content as it is now never counts.
  The basis is a plain content hash, so it shows what a verdict was about and not who recorded it; who may record one is held by the engine and the create route above.

A verdict is model-assessed evidence, never proof: CreatorBrio calls a claim "supported by its cited sources (assessed)", never "verified".

A realization's `fingerprint`, `materializedAtRevision` and `diverged` belong to the engine: `setSceneRealization` states only `clipIds`.
The fingerprint is the digest of the scene's clips taken relative to the scene's earliest clip and without provenance, so moving a whole scene changes nothing.
A captions clip whose words are a person's or an agent's (not stamped `system`) is marked as theirs in it, so a scene whose caption a person made their own, even with the words realization made, is held as edited by hand and automatic production never realizes it over their caption (#357); a person's own `setSceneRealization` can still record the scene as realized again, with that caption in it.
Automatic production realizes only clips stamped `system`, so the fingerprints it records are unchanged by this.
`diverged` is recomputed from content at every commit, and is true while the scene's clips differ from what was realized.

### Narration pronunciations

A narration direction's `pronunciations` map a word to how it is said.
They sit on a voice's `defaultDirection`, a script line's `delivery` and a scene's `audio.voiceDirection`; a brand's `narration.pronunciations` are copied into the voice of a production automatic production creates for that brand (#347, [video-narration.md](video-narration.md#configuration)).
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
  - web pages and other sites, by the loopback Host and Origin checks, because they cannot read the key, and because they cannot use a paired browser's session (see [cookie requests](#cookie-requests));
  - agents, which the specification limits to MCP tools with no shell and no access to `data/` (spec 06 §9);
  - any process that can reach the port but cannot read the user's files;
  - an agent changing a request field to act as a person.
- **Not protected:** a process running with arbitrary execution as the same operating-system user can read every local secret: the key file, the session and pairing records' directory, and the browser's cookie store. It can also run `npm run studio:pair` itself, or edit `data/` directly. That includes the carousel Design Agent's legacy profile, which has Bash without a sandbox; its contained profile cannot read these files, because its shell's sandbox denies the home folder, the repository and the data folder ([design-agent.md](design-agent.md#contained)). Separating such a process from the person needs operating-system account separation, which is outside this local, single-user design. Pairing does not change this, and nothing here claims to be a browser or operating-system sandbox.

## Pairing a browser

Pairing gives a browser a session without the human key ever reaching it.

1. **The operator runs `npm run studio:pair` in a terminal**, as the account that owns the checkout.
   - It prints a 20-character code (100 bits, Crockford base32, shown as four groups of five). The code works once, for five minutes.
   - The code appears only in that terminal. The script refuses to print it when its output is not a terminal, so a tool whose output is captured or logged does not record it by accident. That is a guard against mistakes, not a boundary.
   - Only the code's SHA-256 hash is stored, in `data/video-auth/pairing/` (directory 0700, file 0600). No HTTP endpoint, page or agent tool issues or reveals codes.
2. **The person enters the code in the Studio page.** The page sends `POST /api/video/session` with `{ "code" }`.
   - The request must have a loopback Host and this app's exact `Origin` (present, not merely "not foreign"), carry `X-CreatorBrio-Request: studio`, and must not be marked by the browser as anything other than `Sec-Fetch-Site: same-origin`.
   - Before it creates a session, the server claims the code in three steps, each of which alone refuses a second redeemer:
     1. It renames the code's record out of `pairing/` into `data/video-auth/claimed/` under a name unique to that attempt. Only one rename of a file succeeds, and the code then no longer exists where redemption looks for it.
     2. It creates the marker `claimed/<hash>.won` exclusively, which only one caller can do.
     3. It reads the moved record and checks it has not expired.
   - So a code cannot be replayed, and simultaneous redeemers cannot both win, in any number of processes or across a restart. Deleting the record is not used as the claim: on macOS 27.2 (APFS), concurrent deletes of one file were seen to report success to several callers.
   - A crash at any step leaves the code used and creates no session. Files in `claimed/` are removed once they are ten minutes old. Cleanup runs only after a successful pairing, and inspects at most 128 files and removes at most 32 each time. Removing them cannot make a code redeemable again.
   - On success it answers 201 `{ status: "paired", expiresAt }` and sets the cookie. The body never contains the token.
3. **The session** is 32 random bytes. The server stores only its SHA-256 hash, in `data/video-auth/sessions/` (0600), and checks that record on every request, so revocation takes effect at once in every process.
   - A session lasts 12 hours. It survives a server restart, and pairing again replaces the browser's previous session.
   - At most 16 sessions are kept; the oldest are dropped.

| Request | Purpose |
|---|---|
| `POST /api/video/session` `{ code }` | Pair: 201 and the cookie. 401 `invalid_pairing_code` for a wrong, expired or used code. 429 `rate_limited` (with `Retry-After`) after 5 failures in a minute. |
| `GET /api/video/session` | 200 `{ authenticated, expiresAt }`, or 401 `not_paired` |
| `GET /api/video/session?status=1` | 200 `{ paired: true, expiresAt }` or 200 `{ paired: false }`: whether this browser is paired, for pages outside the Studio, so an unpaired visit logs no error. The same browser checks apply, and it grants nothing |
| `DELETE /api/video/session` | Sign out: the session record is deleted and the cookie cleared, so a copied cookie stops working too |
| `npm run studio:pair -- --revoke-all` | Sign out every paired browser and cancel unused codes |

**Guessing.** After 10 failed attempts, every pending code is cancelled, so guessing gains nothing even if a restart resets the per-minute limit.

### Cookie requests

A cookie is sent automatically, so a request that relies on the session cookie must also:

- carry `X-CreatorBrio-Request: studio`. A cross-origin page cannot send a custom header without a CORS preflight, which this server never approves;
- not be marked by the browser as `Sec-Fetch-Site` other than `same-origin`. Pages on another port of the same host are same-site but not same-origin, so `SameSite=Strict` alone would not stop them;
- when it changes state, carry this app's exact `Origin`.

Otherwise it is refused with 403, before the session is even looked up.

**Media elements.** `<video>`, `<audio>` and `<img>` cannot add a header, so the [derived-file route](#media) makes one narrow exception.
A `GET` or `HEAD` there may omit `X-CreatorBrio-Request` when the browser itself sends both `Sec-Fetch-Site: same-origin` and `Sec-Fetch-Dest` of `video`, `audio` or `image`.
Here the fetch metadata is required, not merely "not foreign": a page on another localhost port is same-site, so its `SameSite=Strict` cookie would be sent, and only `same-origin` tells the two apart.
A navigation (`document`), a script read (`empty`, which must send the header as usual), a missing header and every other route keep the normal rules.
Such a request can only read preview bytes; originals are never served.

DNS rebinding is stopped by the loopback Host check. In addition, a rebound domain's requests never carry this host's cookie.

### Limits

- **A stolen cookie works until it expires or is revoked.** The cookie value is a bearer token: a non-browser client that copies it can send the Studio header itself. Signing out or `--revoke-all` ends it at once.
- **Cookies are not isolated by port.** Another web server on this computer at the same host name receives the cookie if the browser sends a request to it under `/api/video`.
- **The cookie is not `Secure` over plain HTTP** on `localhost` or `127.0.0.1`. It is when the app is served over HTTPS.
- **Single use relies on the local filesystem's `rename` and exclusive create.** Both were tested to give exactly one winner under contention on macOS 27.2 (APFS) and on Linux, the platforms the app runs on. A `data/` folder on a network share or a synced folder is not covered by that evidence.

## Endpoints

All bodies are JSON (`Content-Type: application/json`), at most 2 MiB, and a JSON object.
Each body may carry only the fields listed for its endpoint.

| Method and path | Who | Body | Success |
|---|---|---|---|
| `GET /api/video/productions` | human | — | 200 `{ productions }`: summaries; damaged productions are listed with their status |
| `POST /api/video/productions` | human | `{ production }`: a whole document, admitted, and without any record only automatic production writes (a claim's verdict, an automatic advance) | 201 `{ productionId, revision, generation }` |
| `GET /api/video/productions/:id` | human, or the agent of this production's run | none | 200: the document, the history as revisions, labels, the run, `recoveryRequired`, `heldLineIds`, the script lines the document holds from narration now by the compiler's rule (#356), `heldLines`, the same lines each with the claims that hold it and why (`heldLines` in `src/lib/video/production/claims.ts`, #357; see [Held lines](#held-lines-and-caption-words)), and `captionAuthors`, who wrote the stored words of each automatic caption whose script no longer says them, from the journal (#372) |
| `POST /api/video/productions/:id/changes` | human, agent | `{ baseRevision, summary, ops, scope? }` | 200 `{ changeSetId, fromRevision, revision, generation }` |
| `POST /api/video/productions/:id/undo`, `…/redo` | human | `{ expectedGeneration }` | 200 |
| `POST /api/video/productions/:id/labels` | human | `{ name, expectedGeneration? }` | 200; names starting with `auto-` are kept for automatic production and refused with `reserved_label` |
| `POST /api/video/productions/:id/labels/:name/restore` | human | `{ expectedGeneration }` | 200 |
| `POST /api/video/productions/:id/runs` | human | `{ scope? }`: scene ids, or typed targets (see below) | 201 `{ runId, token, generation }`; the run id is issued by the server |
| `POST /api/video/productions/:id/runs/:runId/decision` | human | `{ decision: "keep" \| "discard" \| "resume", expectedGeneration }` | 200; `resume` (interrupted runs only) returns a new `token`; automatic production's own runs (`svc-…`) are kept or discarded but never resumed as an agent run (409 `service_run`) |
| `POST /api/video/productions/:id/recover` | human | `{ fromGeneration, expectedGeneration }` | 200 |
| `GET /api/video/productions/:id/preview` | human | none | 200 `{ productionId, revision, generation, preview }`: `preview` is `{ ok: true, plan, overlay: { html, activeRanges }, notices? }` (`notices`: what the plan leaves out without refusing the export, such as a narration take not heard, #348), or `{ ok: false, issues }` when the revision cannot be exported |

Each route exports only the methods listed, so Next.js answers any other method with 405.

A change set's `scope` is `{ sceneIds?, targets? }` with at least one entry, and a run's `scope` is a list of scene ids or targets (#280).
A target is one of `{ kind: "scene", sceneId }`, `{ kind: "claim", claimId }`, `{ kind: "script-section", sectionId }`, `{ kind: "script-line", lineId }`, `{ kind: "asset-slot", sceneId, slotId }`, `{ kind: "music-cue", sceneId }` or `{ kind: "package-field", deliverableId, field: "label" }`.
Nothing outside the targets' footprint may change, apart from one uniform ripple of later clips; a change may narrow its run's scope but never widen it.
Reading a production returns an open run's `scope` as typed targets, scene ids included as scene targets.
A slot or music-cue target also lets its scene return to `proposed`, which editing a scene's plan always does.

The preview is compiled by the same compiler and overlay builder the export uses, for the stored revision, so the Studio draws what the export would draw ([video-studio-page.md](video-studio-page.md#preview)).
A revision that cannot be exported is still a 200, with the compiler's issues; an overlay that cannot be built answers 503 when it is a configuration problem (such as a missing font) and 500 otherwise, with the renderer's code.

### Media

| Method and path | Who | Body | Success |
|---|---|---|---|
| `GET /api/video/media` | human | none | 200 `{ media }`: every record with its facts, provenance (`origin` and `rights`, see [provenance](video-media-registry.md#provenance-origin-and-rights)) and `derived` state |
| `POST /api/video/media` | human | `{ path }`: the absolute path of a local file | 201 `{ status: "created", media }`, or 200 `{ status: "existing", media }` for bytes already registered |
| `GET /api/video/media/:mediaId` | human | none | 200: the record and its `derived` state (`queued`, `running`, `succeeded`, `failed` with `failure`) |
| `POST /api/video/media/:mediaId/proxy` | human | none | 202: a failed derived-files job is queued again |
| `GET`, `HEAD /api/video/media/:mediaId/files/:name` | human, also a paired browser's media element (see [cookie requests](#cookie-requests)) | none | 200 or 206: `proxy.mp4`, `proxy.m4a`, `proxy.png`, `poster.jpg` or `peaks.json`, once the job succeeded |

Imports read a file on this computer, so they are a person's action only; agents get 403 on every media route.
The submitted path is never logged, stored or returned; the record keeps only the file's name.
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
| `GET`, `HEAD /api/video/productions/:id/renders/:renderId/files/:name` | human; for `video.mp4` also a paired browser's media element | none | 200 or 206: `video.mp4`, `captions.srt`, `captions.vtt`, `manifest.json` or, for a render that credits a source library collection, `credits.txt`, once the render succeeded |

A request compiles the production's current revision first.
If it cannot be exported, it is refused with 422 `render_refused`, the `revision` and the compiler's `issues`, and nothing is queued; the codes are in [video-rendering.md](video-rendering.md#the-render-plan).
Otherwise the document that compiled is snapshotted, so later edits never change that render.
Rendering reads originals and runs browsers and FFmpeg on this computer, so it is a person's action only; agents get 403 on every render route.
Render files are sent as downloads (`Content-Disposition: attachment; filename="<productionId>-<renderId>-<name>"`) with the same headers and caching rules as derived files; only `video.mp4` supports Range requests.
A download link cannot send the Studio header, so the Studio page reads a render file with the header and saves it from memory; a navigation without the header is refused like any other cookie request.
A render's lifecycle, failure codes and recovery are in [video-rendering.md](video-rendering.md#render-jobs).

### Automatic production runs

| Method and path | Who | Body | Success |
|---|---|---|---|
| `POST /api/video/autopilot` | human | `{ instruction, format, brandId?, budgetUsd?, durationSeconds?, narrationCharacters?, collectionId? }`: the instruction (line breaks and runs of spaces become single spaces; 1 to 300 characters), `youtube` or `instagram-reel`, one of the person's brands (the default brand when absent), the cap on estimated model spend (more than 0, at most 50; 8 when absent), the intended length in whole seconds inside the format's range (15 to 90 for a Reel, 30 to 600 for YouTube), which sets the brief's target to that length give or take 15%, kept inside the format's range (a 90 second Reel targets 77 to 90 seconds), and the narration cap in characters (a whole number from 1 to 200,000; absent, nothing is narrated and the video is silent, #348); the run is narrated (#345). With `collectionId` the run is made from that source collection (#471): it must name an existing collection with at least one transcribed media, the production is a `hybrid` production, and research reads the collection instead of the web | 201 `{ status: "started", productionId, run }`; 400 `invalid_field` for a `collectionId` that names no collection or one with no transcribed media, before anything is created |
| `GET /api/video/productions/:id/autopilot` | human | none | 200 `{ run }`: state, reason, passes, whether a pass is running, the budget with `estimate: true` (with the narration characters charged, `narrationCharacters`, those possibly charged by takes whose outcome is unknown, `narrationUncertainCharacters` (#366), and the narration cap, `narrationCapCharacters`, null when none is set), and the latest report's steps and findings; `{ run: null }` for a production made by hand, which has none; 404 `not_found` for a production that does not exist |
| `POST /api/video/productions/:id/autopilot/stop` | human | `{}` | 200 `{ run }`; the pass in flight, its model call and its render are stopped; 404 `no_run` for a production without a run, or one that does not exist |
| `POST /api/video/productions/:id/autopilot/resume` | human | `{}` | 200 `{ run }`: starts a pass from the production as it is now, from any state: it resumes a stopped, failed, interrupted or budget-stopped run, continues one paused after an undo, redo or restored version, and runs a pass on an idle or waiting run; 404 `no_run` as for stop |
| `POST /api/video/productions/:id/autopilot/retry-narration` | human | `{ sceneId }` | 200 `{ run }`: "Try once more" (#366) for the scene's latest take, which the narration engine charged for and did not deliver: the press is kept beside any other scene's and the run resumes as for resume, so the next pass that narrates sends that exact request once more, charged again, within the narration budget, and may narrate other scenes waiting; a request is sent once more at most once, whatever comes of it, and a press is cleared once a pass that narrates reaches its scene and sends that request or passes it over, but stands while a pass stops before that scene, at the narration cap or otherwise; 409 `nothing_to_retry` when the scene's latest take did not fail that way or was already tried once more, including while it is being sent; 400 `invalid_field` for a `sceneId` that is not an id; 404 `no_run` as for stop |
| `PUT /api/video/productions/:id/autopilot/budget` | human | `{ capUsd?, narrationCharacters? }`, at least one: the cap on estimated model spend, and the narration cap in characters (#348), each checked before either is changed; a narration cap set on an idle or waiting run narrates at once | 200 `{ run }`; 400 `missing_field` with neither, `invalid_budget` for a `capUsd` outside more than 0 to 50 or a `narrationCharacters` that is not a whole number from 1 to 200,000; 404 `no_run` as for stop |

Starting a run spends the person's model budget through their Claude CLI, so these routes are a person's only; agents get 403 on every one.
The production is created as the person: the instruction is the brief's objective, and brand and format are fixed for its life like any production's.
After a change set through `changes`, an undo, redo, label restore or recovery, or a run's keep, discard or resume is applied, the route notifies the production's automatic run, if it has one: a forward edit lets it reconcile, and a history command lets it see that command at once and pause on it until the person edits forward or presses Continue.
A notification runs after the change is applied and outside the answer: it never changes the route's answer, and one that fails is logged with the production id and cause only.
A run view carries no paths, owners, model output or provider messages.
How a run decides what to do is in [video-autopilot.md](video-autopilot.md).

### Confirmation

Commands that replace content or end a run need `expectedGeneration`: the `generation` from the caller's latest read, or from the `production_corrupt` error for recovery.
These are undo, redo, restore, every run decision and recovery.
The store checks it inside its commit loop, against the state the command would be committed on top of.
If anything was committed in between, including by another process, the command is refused with `generation_mismatch` and nothing changes.
A change set's `baseRevision` is checked the same way by the engine at commit.

## Script chapters, claims and voices

What schema 4 (#342) adds to the document, and the rules a change set meets.

**Chapters.**
`setScriptChapters` replaces the script's chapters; an empty list removes them.
A chapter is `{ id, title, sectionIds }`, and its id shares the document's id space.
Every section a chapter names must exist (`dangling_reference`), belongs to at most one chapter (`duplicate_id`), and chapters follow the script's section order (`inconsistent`).
A section no chapter names is allowed, but a chapter that names no section is refused (`invalid_value`, "a chapter needs at least one section").
Chapters are script-wide: no scope target's footprint holds them, so a change set with a scope, such as one naming a script section or line, never changes them, and only a change set without a scope can.

**Claim evidence.**
A claim holds at most 3 pieces of evidence, each `{ sourceId, quote }`: a quote of at most 300 characters from one of the claim's own sources (`dangling_reference` otherwise).
Every quote must be at least 20 characters, whoever writes it (`out_of_range`), and automatic research keeps only quotes it finds in the text it read from that source.
Only a person can mark a claim as their own assertion (`status: "user-asserted"`, narrated as theirs and never verified): an `upsertClaim` that carries that status from an agent, or from automatic production, is refused (`forbidden`, at `claim.status`), so neither can turn a claim of its own into one.
The verdict on a claim is described under [Automatic production](#automatic-production).

**Voices.**
A voice may name its `engine` (`elevenlabs` or `local`) and a `model` (letters, digits, `.`, `-` and `_`, at most 64 characters).
Both are absent on a voice set before narration existed, which the installation's narration engine then speaks (#347).

## Script line authorship

What schema 5 (#380) adds: each script line may carry `author`, `{ by, changeSetId }`, naming who last decided its words or claims and in which change set.
The engine sets it, never an operation.
- An `insertScriptLine` or `addScriptSection` whose line carries `author` is refused (`invalid_op`).
- A document created with `POST /api/video/productions` may carry no stamp (`forbidden`, as for automatic production's other records): a stamp names the change set that decided the line, and a created document has none. Its lines are the person's, as a line without a stamp that automatic production has no record of writing always is.

Once every operation of a change set has applied, each line is compared with the line of the same id before it:
- A line that is new, or whose text or claims differ, is stamped with the change set's actor and id.
- Every other line keeps the stamp it had.
- So a change of a line's delivery or planned length never changes who decided it.
- An edit that sends the words and claims the line already has changes nothing either.
- A line taken out and put back unchanged, as an editorial repair moves one, keeps its stamp.
- "Make this line mine" keeps the words and drops the claims, so it stamps the line as the person's.

Undo, redo, a label restore and a discarded run bring back whole documents, so they bring back the stamps those documents had, however far back the journal has been pruned.
A line from before schema 5, or one in a document created through that route, has no stamp until a change set gives it other words or claims; automatic production then reads who wrote it from its own records ([line memory](video-autopilot.md#script)).

## Held lines and caption words

**Held lines (#357).**
A script line is held from narration while it cites a claim that may not be narrated now, and the compiler leaves it out of every caption, preview, render and export ([video-autopilot.md](video-autopilot.md#script)).
`heldLines` in the production view lists each held line in script order as `{ lineId, claims: [{ claimId, reason }] }`, naming only the claims it cites that hold it, in the order it cites them.
`reason` is `not_assessed` when no verdict describes the claim as it is now (none was recorded, or the one recorded is about other content), and `not_supported` when the current verdict is `partial`, `unsupported` or `contradicted`.
Only automatic production records verdicts, so in a production made by hand, or built through this API, nothing assesses a claim, and a held line is released in one of two ways:

- an `editScriptLine` whose `claimIds` leaves the holding claims out, which is what the Studio's Outline sends (`claimIds: []`) when the person rewrites the line, so the line is their own words;
- the person marking each holding claim their own assertion with `upsertClaim` (`status: "user-asserted"` and no evidence), which only a person may do.

In a production with an automatic run, the run also assesses a `not_assessed` claim (a claim corrected with `upsertClaim` is assessed again) and revises a held line it wrote itself ([video-autopilot.md](video-autopilot.md#script)).

**Caption words (#357).**
`keepCaptionWords` (`{ op, clipId }`) makes a captions clip the sender's with the words it holds, and changes nothing else.
It is a person's statement about words they typed, so only a person may send it: from an agent it is refused (`forbidden`), and automatic production may not send it either.
A clip that is not a captions clip, one whose parameters hold no cues of text, is refused (`invalid_op`).
It is for a caption a person typed before automatic production stopped taking clips over (#345) and that an earlier pass's move stamped `system`, whose words the compiler would otherwise replace with the script's ([video-autopilot.md](video-autopilot.md#script)); the Studio offers it as **Use these words**.
A clip it names, and a half split from that clip in the same change set, is the sender's: the engine gives it no `system` stamp back, and it may leave its scene in the same change set.
Whose words a caption holds decides what it shows, so the guards count it as the clip's content: in a locked scene it is refused (`forbidden`), and a change set with a scope keeps only captions inside it (`out_of_scope`).
A caption with no scene shows its own words whoever's they are, so outside a scope only a change to what it shows counts: a move of it to where it is, or its parameters sent as they are, is applied whatever stamp it gets (#372).

**Who wrote a caption's words (#372).**
`captionAuthors` in the production view names, for each automatic caption whose stored words its scene's script does not say (outside a locked scene, and in a scene not still as its realization made it), who wrote those words: `{ clipId, writtenBy }`, with `writtenBy` one of `user`, `agent`, `system` or `unknown`.
The server reads it from the production's journal (`captionWordsAuthor` in `src/lib/video/production/authorship.ts`, [video-autopilot.md](video-autopilot.md#script)), read-only and within the bound in [video-production-store.md](video-production-store.md#reading-the-journal).
When the records kept do not reach the change that wrote the words, or one cannot be read, it is `system` for words automatic production kept as realized for that clip, and otherwise `unknown`; the production is still served.
A production with no such caption names none, and its journal is not read.
The Studio offers **Use these words** for `user` and `agent`, never for `system`, and with a hedge for `unknown`.

## Errors

Every error is `{ "error": { "code", "message", …details } }`, sent with `Cache-Control: no-store`.

| Status | Code | When |
|---|---|---|
| 400 | `invalid_json`, `invalid_body`, `invalid_id`, `invalid_field`, `missing_field`, `unknown_field`, `server_owned_field`, `invalid_request`, `reserved_label`, `invalid_budget` | The request is malformed, or names a field the server owns |
| 401 | `authority_required`, `invalid_credential`, `ambiguous_credential`, `invalid_pairing_code`, `not_paired` | No valid credential |
| 403 | `request_refused` | Non-loopback Host, or a cross-site Origin on a write; for pairing, any check in [Pairing a browser](#pairing-a-browser) |
| 403 | `session_request_refused` | A session cookie on a request without the Studio header (outside the media-element exception), with cross-site fetch metadata, or without this app's Origin on a write |
| 403 | `forbidden` | The authority may not do this, or the token is for another production |
| 400 | `invalid_path`, `not_a_file`, `inside_data_directory` | An import path that is not absolute, names a folder, link or device, or lies inside CreatorBrio's data folder |
| 404 | `not_found`, `run_not_found`, `no_run`, `media_not_found`, `render_not_found`, `file_not_found` | No such production, open run, automatic run, media, render, file to import, or derived or render file name |
| 409 | `job_not_failed`, `not_ready` (with `derived` or `render`), `not_cancellable`, `not_retryable` (with `render`) | Only a failed job can be retried; a derived or render file is not available yet; only a queued or running render can be cancelled, and one that another running server is working on only from that server; only a failed or cancelled render can be retried |
| 413 | `too_large` | The file to import is over the import limit (32 GiB) |
| 415 | `unsupported_media` | The file to import is not video, audio or a still image that ffprobe can read |
| 503 | `tool_missing` | ffprobe is not installed |
| 409 | `stale_revision` (with `expectedRevision`, `actualRevision`), `run_in_progress`, `no_open_run`, `already_exists`, `generation_mismatch` (with both generations), `run_not_interrupted`, `service_run`, `unsupported_version` | Conflicts with the current state |
| 413 | `body_too_large` | The body exceeds 2 MiB |
| 415 | `unsupported_media_type` | The body is not JSON |
| 422 | `rejected` (with `stage` and `issues`) | The engine refused the change, or a created document was inadmissible or carried automatic production's records; nothing was written |
| 422 | `render_refused` (with `revision` and `issues`) | The current revision cannot be exported; nothing was queued |
| 423 | `recovery_required` (with `runId`, `ownerAlive`) | An agent run is open and is not this server's; a person must decide |
| 428 | `confirmation_required` | A destructive command lacks `expectedGeneration` |
| 429 | `rate_limited` (with `Retry-After`) | Too many failed pairing attempts |
| 500 | `production_corrupt` (with `generation`), `storage_error`, `internal_error` | Damaged data or a storage failure; no paths or file contents are returned |
| 503 | `contended` (with `Retry-After`) | Other writers kept committing first |

## Not built yet

- **Stage-exit approvals** when edits are applied.
- **Browser upload** of media: Next.js keeps only the first 10 MB of a request body that passes `src/proxy.ts`, so uploads need their own route design ([#141](https://github.com/mk-global/creatorbrio/issues/141)).
  Import is by path.
- **Bundle export and import.**
