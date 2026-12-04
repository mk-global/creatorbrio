# CreatorBrio

Named Framewoven until #29; the repository was renamed from `mk-global/framewoven` to `mk-global/creatorbrio` on 2026-10-31 (see `docs/MAINTAINING.md`).

AI-powered creative studio for branded social content: design Instagram carousels by chatting with Claude. Next.js 16 + React 19 + TypeScript + Tailwind v4.

Derived from the MIT-licensed Open Carrusel project and now independently maintained. `LICENSE` and its copyright notice must stay unchanged; see `docs/PROVENANCE.md` for origin and attribution and `docs/MAINTAINING.md` for process.

## Architecture

- **Frontend**: React app (localhost:3000 by default; `/start [port]` and `PORT` override it) in the Design C shell (`docs/design/design-c.md`): a sidebar (Home, Projects, Templates, Brands, Video Studio, Settings) around every screen, all under the `src/app/(app)/` route group. The editor at `/carousel/[id]` has the chat panel (left), preview (center) and slide filmstrip (bottom); a project's research screen is `/carousel/[id]/research` (`docs/architecture/research.md`); the Video Studio editor is at `/studio`. See `docs/architecture/app-shell.md`
- **Network**: `npm run dev` and `npm start` listen on 127.0.0.1 only. `src/proxy.ts` refuses `/api/*` requests whose `Host` is not loopback, and state-changing requests carrying another site's `Origin`; requests without `Origin` (the agent's curl) are allowed
- **AI Agent**: Claude CLI spawned as subprocess via `/api/chat`, communicates through SSE streaming
- **Storage**: JSON files in `/data/` with async-mutex locking and atomic writes
- **Project formats**: `src/lib/formats.ts` owns them. Instagram carousel, LinkedIn document and Reel cover are all carousels in one engine; the format is an optional stored field (absent means Instagram carousel) that sets allowed sizes, the slide limit (a Reel cover has exactly one) and the main export. It reaches the design agent only as visible words in the person's first message; the frozen prompt is unchanged
- **Brands**: `src/lib/brand.ts` owns `data/brands.json`, created once from the original `brand.json`, which the app never writes again (setup only seeds it when missing). The migrated default brand's id is the fixed `"default"`. A carousel's `brandId` is set at creation and never changes; carousels and templates without one belong to the default brand. `/api/chat` passes the carousel's brand to `buildSystemPrompt` unchanged
- **Export**: Puppeteer screenshots HTML slides to PNG at exact Instagram dimensions and prints them natively to a text-searchable LinkedIn PDF (`docs/architecture/carousel-export.md`)
- **Slides**: Full HTML documents rendered in sandboxed iframes. `wrapSlideHtml()` in `src/lib/slide-html.ts` is the shared rendering contract between preview and export. A preview document loads only from CreatorBrio itself, named by the origin its caller passes from `window.location.origin` once mounted (never `'self'`), and inline `data:`, with the slide's frames, embedded objects, image candidate lists and links made inert when it is shown (#249; `docs/architecture/carousel-export.md#the-preview-loads-only-from-creatorbrio`)

## Key Files

- `src/lib/chat-system-prompt.ts` — Dynamic system prompt (injects brand config + carousel context)
- `src/lib/slide-html.ts` — `wrapSlideHtml()` wraps slide body HTML into full documents
- `docs/brand/CREATORBRIO-BRAND-GUIDELINES.md`: CreatorBrio Brand Identity v1.0 (#189), the source of truth for the product's palette, type roles, logo and action hierarchy; `docs/brand/specimen.html` shows it. The palette is declared once as `--brand-*` in `src/app/globals.css`; components use tokens and roles (`.btn-create`, `.type-title`, `.meta`), never hex. It is the product's identity only: it never reaches user brands, slides, exports or the Design Agent (`tests/brand-identity.test.ts`)
- `src/app/(app)/`, `src/components/app/`, `src/components/{home,library,create,brands,editor,research}/`: the Design C shell and screens (#175). `AppProvider` loads brands once; the brand for new work is a browser preference that never changes a project. `tests/app-design-c.test.ts` and `tests/app-research.test.ts` drive them in Chromium against the production build, and CI builds the app and runs both (`tests/global-setup.ts`)
- `src/lib/data.ts` — JSON storage with proper async-mutex and atomic writes
- `src/lib/carousels.ts` — Carousel and slide CRUD with version history
- `src/lib/research/`, `src/types/research.ts`: topic research (#252, #256): web search (Claude's own by default, Brave Search with an optional key, chosen in `providers.ts`), synthesis with the server's quote check, the run's lifecycle on the carousel, and the confirmed research handed to the Director and the Design Agent; `src/lib/structured-claude.ts` is the structured Claude launch it shares with the Visual Director. See `docs/architecture/research.md`
- `src/lib/claude-path.ts` — Portable Claude CLI discovery
- `src/types/production.ts`, `src/lib/video/production/` — Video Studio Production v2 document types and `admitProduction()`, the pure validator every production document must pass (WS1)
- `src/lib/video/production/changes/` — the pure change-set engine for productions: strict typed operations, `applyChangeSet()` (revision check, atomic apply, admission, scope guards for agents and automatic production) and in-memory history with undo/redo, labels and agent runs kept or discarded as one unit (WS1 #114). The `system` actor is automatic production, held to its run and the `SYSTEM_OPS` allow-list, the only actor that records automatic advances (never approvals); realization fingerprints and `diverged` are engine-owned (#281)
- `src/lib/video/production/store/` — the durable production store (WS1 #118): immutable journal records and content-addressed documents under `data/video/<productionId>/`, committed by an atomic hard-link compare-and-swap that holds across processes; typed failures, explicit recovery and interrupted-run decisions. See `docs/architecture/video-production-store.md`
- `src/lib/video/production/api/` — the Production API handlers (WS1 #120): credential-based human and agent authority, bounded strict request parsing, stable typed errors; `sessions.ts` and `scripts/studio-pair.mjs` are browser pairing and sessions (WS1 #122)
- `src/app/(app)/studio/`, `src/components/studio/`, `src/lib/video/studio/`: the Video Studio page (#150), a client of the Production API only. `ProductionSession` is its one view of a production and commits one change set per edit, re-reading the store after every outcome; `Playhead` is the preview's one clock, and media elements follow it with a dead band and hysteresis because every rate change stalls them. See `docs/architecture/video-studio-page.md`
- `src/lib/video/autopilot/`: automatic production (#283, under #278): one instruction, brand and format become a verified video. The controller schedules reconcile passes that run only the steps whose fingerprinted inputs changed, commit through the narrow in-process production-service as the engine's `system` actor, record every model attempt against a per-production budget, and never resume after a restart without the person. See `docs/architecture/video-autopilot.md`
- `src/lib/video/media/`: the media registry (#140): content-addressed read-only originals under `data/video-media/`, provenance as separate origin and rights (generated origin never implies usable rights; `registerGenerated` only from `generated/` for declared generators, #282), strict ffprobe facts, derived preview files built by durable one-at-a-time jobs, and the asset ledger the production store admits against. See `docs/architecture/video-media-registry.md`
- `src/lib/video/render/`, `src/lib/video/capabilities/`: rendering and export (#144): `compile()` turns an admitted revision into the render plan; captions, lower thirds and title cards are first-party capabilities that emit one script-free overlay document, captured by sandboxed Chromium with page JavaScript off and every request but the bundled fonts refused; FFmpeg cuts and mixes the originals; every MP4 is verified against its export profile (Instagram, or YouTube for a 1920x1080 canvas, chosen by `profileFor()`) before durable render jobs under `data/video-renders/` publish it. See `docs/architecture/video-rendering.md`

## API Routes

Served by the running app, on whichever port it was started with. The origin the
design agent is told to call is derived per request by `resolveAppOrigin()` in
`src/lib/request-origin.ts`; never hardcode a port in the system prompt.

- `POST /api/chat`: Claude CLI subprocess streaming typed SSE events (`token`, `result`, `error` with a stable `code` and a user-facing `message`, `done` with the `sessionId` to resume). Body `{ message, carouselId, sessionId? }`; `message` is at most 32,000 characters (`MAX_CHAT_MESSAGE_LENGTH` in `src/lib/chat-stream.ts`, derived from the Design Agent's single-argument limit), and an empty or longer one is refused with 400 and an `error` stating why, never truncated; `sessionId` must be a Claude session UUID and resumes that carousel's conversation, anything else is refused with 400. Answers 409 while the carousel already has an active run. `continueRunId` (the generation status's `continuation.runId`) continues an unfinished design from its stored plan without planning again. While `server.restartRequired` is true, every design, new or continued, is refused with `restart_required` before anything is planned, and a Continue offer is kept (`src/lib/server-runtime.ts`, #309). The Design Agent has no spending cap unless `DESIGN_AGENT_MAX_BUDGET_USD` sets one, an absolute deadline of `DESIGN_AGENT_TIMEOUT_SECONDS` (default 1800) that output never extends, and is stopped as `stalled` after `DESIGN_AGENT_INACTIVITY_SECONDS` (default 300) without output on its standard output; all are separate from the Visual Director's and live in `src/lib/design-agent.ts`. The contract lives in `src/lib/chat-stream.ts`
- `GET/POST /api/carousels`: list and create carousels. `?view=summary` lists only what the library shows (`src/lib/project-summary.ts`); `POST` takes an optional `format` and refuses a size that format does not allow
- `GET/PUT/DELETE /api/carousels/[id]` — Single carousel
- `POST /api/carousels/[id]/slides` — Add slide
- `PUT/DELETE /api/carousels/[id]/slides/[slideId]` — Update/delete slide
- `PUT /api/carousels/[id]/slides` — Reorder slides (body: { slideIds: [...] })
- `POST /api/carousels/[id]/slides/[slideId]/undo` — Undo slide change
- `GET/POST/DELETE /api/carousels/[id]/references`: reference images. `POST` takes `{ url, name }`, where `url` must be an image upload's `/uploads/<uuid>.png` path naming an existing PNG file; anything else is refused with 400. The server derives the file's path itself, and only references that still pass this check are listed in the agent's prompt. A reference is stored and returned as `{ id, url, name, addedAt }` only: no route sends a server file path, and `carouselResponse()` in `src/lib/carousels.ts` strips the `absPath` older records still hold (#62)
- `POST /api/carousels/[id]/export` — Export all slides to PNG ZIP (default, or `?format=png`) or to one LinkedIn PDF (`?format=pdf`); a one-slide carousel also as that single PNG (`?format=single-png`). Answers 409 while a chat run is still generating the carousel, or after one was stopped, failed or timed out having changed slides
- `GET/DELETE /api/carousels/[id]/generation` — `{ generating, interrupted, continuation }`: whether a chat run is still writing this carousel's slides, whether the last one ended without finishing after changing the slides' content or order (kept in `data/generation-runs.json`), and whether its unfinished design can be continued (`{ runId, saved, expected }`). `DELETE` is the user accepting an interrupted carousel's slides as they are, which also withdraws the Continue
- `GET/PUT /api/brand`: the default brand's configuration (kept for compatibility)
- `GET/POST /api/brands`: list brands with `defaultBrandId`, or create a brand, which may carry the same optional narration default (#342)
- `GET/PUT /api/brands/[id]`: one brand's configuration, including an optional narration default (`narration: { engine, voiceId, model?, pronunciations? }`, #342); a malformed one is refused with 400, and `null` removes it
- `GET /api/carousels?brandId=` and `GET /api/templates?brandId=` filter by brand; `POST /api/carousels` takes an optional `brandId`, fixed for the carousel's life
- `GET/POST /api/templates`: templates; `POST /api/templates/[id]/use` takes an optional `{ name }` and keeps the template's brand and format
- `GET /api/status`: whether the development server must be restarted because the Node.js binary it runs from was removed (`server.restartRequired`, #309; a boolean only, always false for a production server), whether Claude Code is found, image generation is set up, which Design Agent profile runs (for `contained`, whether it can run here, its CLI version and any version warning), whether a Brave Search key is set (`research.search.configured`) and which web search research tries first (`research.search.provider`: `brave` or `claude`, null when Claude Code is not found because research cannot run without it), for Home and Settings; no paths, URLs or secrets
- `GET/POST /api/carousels/[id]/research`, `POST .../research/cancel` and `POST .../research/confirm`: topic research (#252). `POST` takes `{ topic, links? }` and answers 202 with the running record (409 while one runs); `GET` returns `{ research }`, reporting a run a stopped server left behind as interrupted; `confirm` takes `{ revision, direction }` for the latest ready revision. Search uses Claude's web search through the person's Claude sign-in, or Brave Search first when `BRAVE_SEARCH_API_KEY` is set, falling back to Claude's when Brave fails (#256); synthesis uses the person's Claude sign-in. See `docs/architecture/research.md`
- `POST /api/upload` — Upload (images PNG/JPG/WebP, fonts WOFF2/TTF; max 10MB, type checked by magic bytes)
- `GET /api/fonts` — Google Fonts list
- `GET /api/fonts/css?family=<name>[&italic=1]`: one family's `@font-face` CSS for a slide preview, the export's inlined CSS from `getInlinedFontCSS()` (#249); a name other than letters and digits in single-spaced words is refused with 400
- `POST/GET/DELETE /api/video/session`: pair a browser with a one-time code from `npm run studio:pair` (printed only in the operator's terminal), check its session, sign out. The session is an HttpOnly, SameSite=Strict cookie scoped to `/api/video`; cookie requests also need `X-CreatorBrio-Request: studio`, same-origin fetch metadata and, on writes, the app's exact Origin. `GET /api/video/session?status=1` answers `{ paired }` with a 200, so pages outside the Studio never log a 401. `npm run studio:pair -- --revoke-all` signs out every browser
- `/api/video/productions`, `/api/video/productions/[id]` and its `changes`, `undo`, `redo`, `labels`, `labels/[name]/restore`, `runs`, `runs/[runId]/decision`, `recover` and `preview` routes: the Video Studio Production API (WS1 #120). `preview` returns the compiled render plan and overlay document the Studio page draws. Every write goes through `ProductionStore`. Authority comes from a credential, never the body: the local human key (`X-CreatorBrio-Human-Key`, from `data/video-studio.key`, for API clients), a paired browser's HttpOnly session cookie (WS1 #122), or a per-run agent token. A document created with `POST /api/video/productions` may not carry what only automatic production records (a claim's verdict, an automatic advance) and is refused as `rejected` (#342). Destructive commands need `expectedGeneration`. Codes and limits are in `docs/architecture/video-production-api.md`
- `/api/video/media`, `/api/video/media/[id]`, its `proxy` (retry a failed job) and `files/[name]` routes: the media registry (#140). People import local files by absolute path; agents are refused. Derived files support Range, and a paired browser's `<video>`, `<audio>` or `<img>` may read them without the Studio header only with `Sec-Fetch-Site: same-origin` and a media `Sec-Fetch-Dest`
- `POST /api/video/autopilot` and `/api/video/productions/[id]/autopilot` with its `stop`, `resume` and `budget` routes: automatic production (#284). A person starts a run from `{ instruction, format, brandId?, budgetUsd? }`, which creates the production with the instruction as its brief objective, then reads, stops, resumes (or continues after a history command) and re-budgets it; agents are refused. Change sets, history commands and run decisions notify the run. See `docs/architecture/video-autopilot.md`
- `/api/video/productions/[id]/renders`, `renders/[renderId]` and its `cancel`, `retry` and `files/[name]` routes: render jobs (#144). A person requests a render of the current revision (refused with 422 `render_refused` and the compiler's issues when it cannot be exported), follows, cancels or retries it, and downloads `video.mp4`, `captions.srt`, `captions.vtt` and `manifest.json` once it succeeded and passed verification; agents are refused

## Conventions

- Components max ~300 lines per file
- Use `cn()` from `src/lib/utils.ts` for class merging
- Types in `src/types/`, libs in `src/lib/`, components in `src/components/`
- All data mutations go through `src/lib/data.ts` (never direct fs writes for JSON), except Video Studio productions, which go through the production store and its cross-process commit protocol
- Update routes never pass a parsed request body straight to a mutator. They select the fields the endpoint defines as mutable via `src/lib/api-input.ts`; everything else is server-owned
- iframe slides always use `sandbox=""` attribute (no JavaScript execution)
- The Design Agent has two profiles, chosen by `CREATORBRIO_DESIGN_AGENT_PROFILE` (`docs/architecture/design-agent.md#profiles`). `legacy` (the default; it runs under local trust, see the same section) gets `--allowedTools Bash WebFetch Read`: `Bash` to curl the local API routes, `WebFetch` to research while designing, `Read` to view reference images. `contained` (`src/lib/design-agent-profile.ts`) gets only `Bash` and `Read` inside Claude Code's sandbox, no personal configuration, linked pages as server-read text, and reaches only the run-scoped agent-only listener (`src/lib/agent-listener.ts`) for its own carousel; its Design Agent signs in only with its own token file (`src/lib/agent-sign-in.ts`), a separate token made from the person's Claude account that counts against its usage, while planning (the Visual Director) still uses the person's own Claude Code sign-in, and it takes a model API address only from `CREATORBRIO_DESIGN_AGENT_API_BASE_URL`, never the server's `ANTHROPIC_BASE_URL`, and one contained server at a time owns the data and agent folders (`src/lib/contained-server.ts`)

## Instagram Dimensions

- 1:1 = 1080x1080 (square)
- 4:5 = 1080x1350 (portrait, recommended)
- 9:16 = 1080x1920 (story)
- Max 20 slides per carousel (`MAX_SLIDES` in `src/types/carousel.ts`)

## Slide HTML Rules

Slides store body-level HTML only (no `<html>`, `<head>`, `<!DOCTYPE>`). The `wrapSlideHtml()` function adds the full document structure, font loading, and dimension constraints. Slides should:

- Use inline styles or `<style>` tags
- Reference images as `/uploads/{filename}` paths
- Use Google Font family names in font-family declarations
- NOT contain `<script>` tags (enforced by iframe sandbox)
- Target the carousel's aspect ratio dimensions

## GitHub governance and ticket validation

- Canonical repository: `mk-global/creatorbrio`. Public-repository exception: do not add EngineeringToolsMK's private-runner workflows or invoke normal repository onboarding here.
- Every material change starts with an OPEN GitHub issue **before implementation**, validated using EngineeringToolsMK `tools/github-policy/validate.py ticket`. Before creating a PR validate each linked issue with `linked-ticket`, and validate the PR body with `pr`. Do not copy or reimplement the validator.
- Required ticket headings: Problem; Desired Outcome; Scope; Out of Scope; Acceptance Criteria; Verification; Dependencies / Blockers; Risks / Constraints. Acceptance Criteria requires a list item. Replace template comments with real text.
- Required PR headings: GitHub Issue (with `Closes #N`); Objective; Scope; Acceptance Criteria; Verification Evidence; Risk Assessment; Rollback; Decisions / Deviations. Acceptance Criteria requires a list item.
- GitHub issue and PR templates guide web contributors but are **advisory**, and cloud/API creation bypasses them. Validate drafted bodies before publishing.
- Hard merge gate is the local reviewer (App 4577329, `local-ai/pr-review/main`, `scope: required`) plus GitHub-hosted CI. An invalid linked ticket silently prevents reviewer admission; if a PR has no reviewer check, validate its linked ticket bodies first.
- Read `docs/MAINTAINING.md` for concrete commands, workflow boundaries and the limitations tracked under issue #24.
