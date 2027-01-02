# CreatorBrio architecture

CreatorBrio is a local, single-user studio for branded social content: you describe a carousel or a reel cover in a chat, and AI agents plan and design it as HTML slides you can preview and export.
Its early Video Studio edits Instagram Reels by hand through a typed production model and API, which the components table below covers alongside the carousel system.
This page is the entry point for contributors who want to understand or extend how it works.
It describes only what is merged; anything not shipped is labelled.

## Goals

- **Effective content, not decoration.** Every request starts by deciding what the content is for and who it is for, and only then how it should look.
- **The user stays in charge.** Explicit instructions win over inferences, nothing is silently substituted, and every difference between the plan and the result is shown.
- **Local first.** Everything runs on the user's machine, stores data in plain files, and needs no account; its outside services are the Claude CLI for the agents and Google Fonts for typefaces.
- **Recoverable.** A crash, restart or cancellation never leaves half-attached images or claims unfinished slides are finished.

## Components

```mermaid
flowchart LR
    U[Browser: chat, preview, filmstrip] -->|POST /api/chat, SSE| R[Chat route]
    R --> CR[Creative run]
    CR --> SR[Source retrieval]
    CR --> VD[Visual Director: Claude CLI, Read only]
    CR --> IS[Image client]
    IS -.->|optional, loopback| SVC[(Local image service, separate)]
    CR --> AS[Asset module]
    R --> DA[Design Agent: Claude CLI session]
    DA -->|curl| API[App API routes]
    API --> ST[(JSON files and uploads)]
    AS --> ST
    U -->|export| EX[Export: Puppeteer to PNG, ZIP or PDF]
    EX --> ST
```

| Component | Responsibility | Where |
|---|---|---|
| Chat route | Owns each carousel's single active run and the event stream; runs the creative run, then the Design Agent; ends the run exactly once | `src/app/api/chat/route.ts` |
| Creative run | Sequences linked pages, planning, images and the handoff; decides when a run is blocked | `src/lib/creative-run.ts` |
| Source retrieval | Reads up to three public pages linked in a message, and the pages topic research reads, behind a network boundary | `src/lib/source-retrieval.ts` |
| Visual Director | Decides the visual strategy and returns a validated plan; never designs slides | `src/lib/visual-director.ts`, `src/lib/director-plan.ts` |
| Creative Brief | What a carousel is for, kept across revisions | `src/lib/creative-brief.ts` |
| Topic research | Researches a topic on the server (Claude's web search by default, Brave Search with the person's optional key, and their links), checks every quoted finding against the page text it read, and hands the direction the person confirmed to the Director and the Design Agent ([research.md](research.md)) | `src/lib/research/`, `src/types/research.ts` |
| Image client | Requests and validates one image from the optional local image service | `src/lib/image-service.ts` |
| Asset module | Stages, attaches, recovers and expires generated images | `src/lib/assets.ts` |
| Handoff and conformance | The Design Agent's visual plan section, and the check after design | `src/lib/creative-handoff.ts` |
| Design Agent | Writes the copy and builds every slide in HTML and CSS through the app's API | `src/lib/chat-system-prompt.ts` |
| Storage | JSON files with a per-file lock and atomic writes, plus uploaded files | `src/lib/data.ts`, `data/`, `public/uploads/` |
| Rendering and export | One shared slide document for preview and export, rendered in one headless browser per server process: screenshots for PNG, native Chromium printing for the LinkedIn PDF, merged page by page without re-rendering | `src/lib/slide-html.ts`, `src/lib/export-slides.ts`, `src/lib/print-check.ts`, `src/lib/export-pdf.ts`, `src/lib/pdf-shadows.ts`, `src/lib/pdf-content.ts`, `src/lib/fonts.ts` |
| Production store | Durable Video Studio productions: an append-only journal with content-addressed documents, committed by a compare-and-swap that holds across processes, with recovery | `src/lib/video/production/store/` |
| Production API | The Video Studio's only write path: authority for a person (the local human key for API clients, or with no credential a request from the app's own page, #493) and for agent runs (a per-run token), strict request parsing, typed errors | `src/lib/video/production/api/`, `src/app/api/video/` |
| Media library | Imports media by path into read-only content-addressed copies and prepares preview files as durable jobs | `src/lib/video/media/` |
| Conversations | A lasting conversation with Claude in the app, its folder and confined shell, and the engine that runs it (#634) | `src/lib/claude-session/`, `src/lib/workspace/projects/`, `src/components/claude/` |
| Workspace | Everything the app keeps, as Claude finds, opens, looks at and saves it, with versions; served as tools with a key to the person's own Claude (#630) | `src/lib/workspace/`, `src/lib/claude-session/` |
| App shell and screens | The persistent sidebar and the Home, Projects, Templates, Brands, Settings and New project screens; project formats over one carousel engine; brands loaded once for every screen | `src/app/(app)/`, `src/components/app/`, `src/lib/formats.ts` |
| Video Studio page | The `/studio` editor: opens without pairing or a key on this computer (#493), imports media by path, previews a production against one clock, edits it one change set at a time with undo and redo, and exports a verified Reel; it owns no state and calls only the Production API | `src/app/(app)/studio/`, `src/components/studio/`, `src/lib/video/studio/` |
| Claude makes the video | One Claude session owns a video started in the Studio from the brief to the finished edit, with the studio as its tools, and goes on with it in conversation (#622, [video-director.md](video-director.md)) | `src/lib/video/director/` |
| Automatic production | Videos made before #622: turns one instruction, brand and format into a verified video; reconciles incrementally so only work whose inputs changed runs, within a per-production model budget (#283) | `src/lib/video/autopilot/` |
| Video rendering | Compiles an admitted production revision into a render plan, captures its script-free caption and graphics overlay in hardened Chromium, cuts and mixes the originals in FFmpeg, and verifies the Instagram MP4 before publishing it, as durable render jobs | `src/lib/video/render/`, `src/lib/video/capabilities/` |

## How a request flows

1. The chat route begins the carousel's run; a second message for the same carousel is refused while it is active.
2. The creative run reads any linked pages, asks the Visual Director for a plan, generates and attaches the plan's images, and then saves the plan's Creative Brief update.
3. The Design Agent receives the user's message followed by the visual plan, resumes the carousel's conversation, and builds the slides.
4. The server checks the slides against the plan and shows any differences.
5. The user previews and exports; export waits until the run has finished.

Any stage before design can stop the run as blocked, with a reason and, when it makes sense, a Retry button.
The details are in [creative-workflow.md](creative-workflow.md).

## Local-first principles

- The app listens on `127.0.0.1` only, and its API refuses requests from other hosts and cross-site origins.
- Data is plain JSON in `data/` and files in `public/uploads/`; backing up means copying those folders.
- There is no database, external queue, vector store or agent framework. Carousel work runs inside the request that asked for it, within fixed limits; Video Studio media preparation and rendering run as durable jobs in the app's own process, recorded as files under `data/` ([video-media-registry.md](video-media-registry.md), [video-rendering.md](video-rendering.md#render-jobs)).
- Both agents are Claude CLI processes on the user's own Claude account.
- Image generation is optional and separate: a local service with a small public contract (a loopback `POST /generate` with a prompt and aspect ratio, returning a PNG, and `POST /edit` for background replacement from service version 1.1.0). It is not part of this repository, and without it every other feature works.

## Boundaries

- The Design Agent's system prompt is frozen and pinned by a test; plans reach it only in the task message.
- The Visual Director can read only copies of the carousel's own images in a temporary folder, has no shell or network tools, and returns data the server validates before acting on it.
- No model-provided path, URL, command or ID is acted on without being checked against what the server knows.
- Both agents run as the same operating-system account as the app; their tool restrictions are policy enforced by the Claude CLI, not operating-system isolation.

## Further reading

- [visual-director.md](visual-director.md): how the Director reasons, the Creative Brief, capabilities, the plan and its evaluation.
- [creative-workflow.md](creative-workflow.md): stages, outcomes, retry, cancellation, limits and the generated-image lifecycle.
- [design-decisions.md](design-decisions.md): why the system is shaped this way, and the trade-offs.
- [design-agent.md](design-agent.md): how the chat route runs the Design Agent, how it reaches the app, and the configuration it inherits.
- [carousel-export.md](carousel-export.md): carousel export formats and availability, how slides become PNGs and a native PDF, and the native PDF's limits.
- [workspace.md](workspace.md): the workspace: how Claude finds, opens, looks at and saves everything CreatorBrio keeps, versions, and connecting your own Claude.
- [conversations.md](conversations.md): conversations with Claude in the app: who decides what, how one survives restarts and lost sessions, the folder and the confined shell, what bounds it, the screen and its routes.
- [app-shell.md](app-shell.md): the app shell and its screens, project formats, the path from an idea to the editor, and their browser test; the visual language is [../design/design-c.md](../design/design-c.md).
- [video-production-store.md](video-production-store.md): the Video Studio production store: layout, commit protocol, concurrency and crash guarantees, recovery.
- [video-media-registry.md](video-media-registry.md): the Video Studio media registry and asset ledger: import by path, derived preview files and their jobs, HDR proxies.
- [A creative workspace around Claude](../research/product/claude-workspace.md): a review of the whole product, the decision for a simpler one around one Claude conversation, and what is left to move and to remove (#629).
- [video-source-library.md](video-source-library.md): the source library for source-driven video: collections and their rights basis, transcripts, shots and scene summaries, search, quote resolution, research documents and dialogue read in its context (#403).
- [video-narration.md](video-narration.md): video narration engines: the engine contract, pronunciations and word timings, configuration from installation to brand to production, the ElevenLabs adapter and its validated terms, and the rule that keeps provider keys out of every model's environment.
- [video-rendering.md](video-rendering.md): Video Studio rendering and export: the render plan, caption and graphics capabilities, the overlay document and its security boundary, the executor, verification, the manifest and render jobs.
- [video-usage-report.md](video-usage-report.md): what a video is made of: how its sound and picture are measured, what counts as film, passages, suggestions and worked examples.
- [video-motion-graphics.md](video-motion-graphics.md): the Creative Library: motion graphics as checked designs, how a whole reference video is understood once, and the techniques learned from it.
- [video-creative-direction.md](video-creative-direction.md): transitions, effects and the direction of a cut: what a look is, how anything that decides about a video reads and applies them ([using it from anywhere](video-creative-direction.md#using-it-from-anywhere)), who may change what, and the limits.
- [video-thumbnail-library.md](video-thumbnail-library.md): the Thumbnail Library: how thumbnails are studied together and become patterns, what is kept and what never is, what YouTube allows, brands and measurements.
- [video-thumbnail-making.md](video-thumbnail-making.md): making thumbnails and titles for a video: the editable design, one way to draw it for the page and the download, how concepts are made and changed in words, real people, finished videos and brands.
- [video-production-api.md](video-production-api.md): the Video Studio Production API: endpoints, human and agent authority, confirmation, error codes.
- [video-autopilot.md](video-autopilot.md): automatic production: the run controller, step ledger, fingerprints, budget and recovery.
- [video-studio-page.md](video-studio-page.md): the Video Studio page: the production session, the preview clock and its sync, the timeline, Inspector and export, and what was measured.
- [../PROVENANCE.md](../PROVENANCE.md) and [../MAINTAINING.md](../MAINTAINING.md): origin, licence and maintenance.
