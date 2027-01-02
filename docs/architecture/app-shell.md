# The app shell and its screens

CreatorBrio's interface is one Next.js app with a persistent shell around every screen (#175).
This page describes how the screens are organised, which module owns each piece of state, and the contracts the screens rely on.
The visual language they follow is in [../design/design-c.md](../design/design-c.md).

## Screens

| Path | Screen | Owns |
|---|---|---|
| `/` | Home: the brand for new work, a box to tell Claude what to make, the last conversations, the four formats and an idea field to make one piece yourself, recent projects, templates, the brand panel and recent Video Studio productions | Nothing; reads the library |
| `/claude` | Begin a conversation with Claude, also about something that is open elsewhere (`?item=`), and every conversation ([conversations.md](conversations.md)) | The draft of the message, in this browser |
| `/claude/[id]` | One conversation, with the work beside it | What is shown; the conversation lives on the server |
| `/create` | New project: format, brand, size, a description, research or a template, and an optional name | The choices until **Create and open editor** or **Create and research** |
| `/projects` | Every project, with search, this brand or all brands, a format filter, sorting, and sheet or list view | Its filters and view |
| `/projects/documents` | Documents and pictures, searched by name and content, and with `?item=` one of them, to read, write in, go back and delete ([workspace.md](workspace.md#where-a-person-finds-it)) | Words not saved yet, for the tab |
| `/templates` | Every template, with **Use template** and delete | Nothing |
| `/brands`, `/brands/new`, `/brands/[id]` | Brand cards, and the brand editor, with the brand's narration voice (#366), voice comparison and [Video Playbook](video-playbook.md) (#512) | The draft being edited |
| `/settings` | Whether Claude Code, image generation and web search for research are set up, whether the Video Studio answers, where your data is and what leaves this computer | The key your own Claude connects with ([workspace.md](workspace.md#the-persons-own-claude)) |
| `/carousel/[id]` | The editor | The editor's view state; the project lives on the server |
| `/carousel/[id]/research` | A project's research ([research.md](research.md#the-research-screen)) | The direction being edited; the research lives on the server |
| `/studio` | The Video Studio ([video-studio-page.md](video-studio-page.md)) | Unchanged by the shell |

All of these live under the route group `src/app/(app)/`, whose layout wraps them in `AppProvider` and `Shell`; the group changes no URL.

## The shell

`src/components/app/Shell.tsx` has two modes.
Pages scroll as a document inside a padded `main`.
The editor, a conversation and the Studio are workspaces: the shell is a full-height column and the screen manages its own scrolling.

Navigation is the same seven destinations at every width, each shown once: Home, Claude, Projects, Templates, Brands, Video Studio (labelled Early) and, at the bottom, Settings.
At 768 px and wider it is a sidebar, 248 px wide or a 76 px rail; the rail is the default below 1280 px and in the editor, and the person's choice is kept per context in this browser.
On phones it is a header with the brand and Settings plus a six-tab bar; the editor gives the phone's whole screen to the work and has a back link instead.
A skip link moves focus to `main`, which takes focus without becoming a tab stop.
The Next.js development indicator is off (`devIndicators: false` in `next.config.ts`, #177), because people run the app with `npm run dev` and no corner of the shell is free at every width.
Next.js still shows compile and runtime errors without it.

## State and its owners

- **Brands** come from `/api/brands` once, through `AppProvider` (`src/components/app/AppContext.tsx`), which every screen reads.
- **The brand for new work** is a preference of this browser (`src/lib/brand-selection.ts`), kept under the same storage key as before #175 so an existing choice survives the upgrade.
  It preselects the brand of a new project and filters "this brand" views; it never changes a project's brand, which is fixed when the project is created.
- **The library** reads `GET /api/carousels?view=summary` (`src/lib/project-summary.ts`): each project's name, brand, format, size, slide count and first slide only, so a library of hundreds of projects stays light.
  Filtering by brand happens in the browser from that one list.
- **Project formats** are owned by `src/lib/formats.ts` and described below.
- **Video Studio status** on Home and Settings lists the productions from the page, as the Studio does; a browser on this computer needs no pairing (#493, [video-production-api.md](video-production-api.md#studio-page-requests)), and a list that fails shows that the Studio did not answer.
- **Computer status** on Home and Settings asks `GET /api/status`: whether Claude Code is found and whether image generation is set up, with no paths, URLs or secrets.
  It also says whether the server must be restarted because the Node.js binary it runs from was removed, for example by a Homebrew upgrade (`server.restartRequired`, #309); Home and Settings then show **Restart CreatorBrio to keep working** (`src/components/app/RestartNotice.tsx`).
  The development server builds each route on first use from that binary, so until the restart, routes it has not built yet never answer; keeping the app working across upgrades is #308.
  A production server builds nothing on demand and kept answering every route with its binary removed, so it always reports `false` (`src/lib/server-runtime.ts`).
  Image generation is read through the capability registry (`src/lib/creative-capabilities.ts`), so no API route reaches the image client.
  It also says, as a boolean only, whether the legacy Design Agent is refused because a provider key is configured (`designAgent.legacyRefusedForProviderCredentials`, #347); Home then says beside **Or make one piece yourself** that **The chat in the carousel editor is paused**, never above the box for Claude, whose conversations do not run on that agent (#640), and Settings explains the two ways out, using the contained profile or removing the key ([design-agent.md](design-agent.md#provider-keys-and-the-legacy-profile)).
  The key is looked for again on every request, in the environment and in the environment files, so adding or removing one changes the answer without a restart of the page.

## Project formats

Every project is a carousel; a format only sets its defaults and limits, so one engine, one editor, one design agent and one exporter serve all three.

| Format | Sizes | Slides | Main export |
|---|---|---|---|
| Instagram carousel | 4:5, 1:1, 9:16 | up to 20 | PNG ZIP |
| LinkedIn document | 4:5, 1:1 | up to 20 | PDF |
| Reel cover | 9:16 | exactly 1 | single PNG |

The format is an optional field on a stored carousel or template.
A project without one is an Instagram carousel, which is what every project made before formats was; no stored record is rewritten, and earlier releases still read the data.
The server enforces the limits: a size the format does not allow is refused when creating or resizing, and a Reel cover refuses a second slide with a reason.
The editor's Export button offers the format's main export first and removes nothing.

The design agent's prompt is frozen, so a format reaches it only as visible words at the start of the person's first message, such as "A one-slide Reel cover.", which they can read and change before sending.

## From an idea to the editor

1. On Home a person types an idea and picks a format, or picks a format directly.
2. `/create` receives the idea through this tab's `sessionStorage` (`src/lib/new-project-handoff.ts`), never through the URL or the server.
3. **Create and open editor** creates the project with `POST /api/carousels` (or `POST /api/templates/[id]/use` with an optional name), then hands the composed first message to the editor the same way.
4. The editor puts it in the message box. Nothing is designed until the person presses Send.

Starting from research (#253) differs in steps 3 and 4.
**Create and research** creates the project and hands the topic and links to the research screen, not a first message to the editor, and the research starts on arrival.
There the person confirms a direction, and the editor, on arrival, sends the one design request that confirmation stands for.
That is the only handoff that sends a message, once ([research.md](research.md#the-research-screen)).

A screen reads a handoff while rendering and clears it once mounted, because React may render twice in development.

## Tests

- `tests/app-design-c.test.ts` runs the production build in Chromium over an empty data folder, seeded through the API.
  It checks Home's formats and navigation, no horizontal overflow on twelve screens at 1440, 1280, 768, 390 and 320 px, keyboard focus order and visible focus, brand switching and persistence, each format's sizes, Reel cover creation with the prefilled message and the refused second slide, the single PNG and PDF exports, starting from a template, the Studio, Home's Video Studio panel and Settings opening with no pairing wording and without a single 401 response (#493), the Studio and every other page sending `frame-ancestors 'self'` (#493), the brand identity as rendered (the brand's icons, Deep Coral creation, the outlined delete, the type roles and Geist Mono metadata, #189), and an empty console.
  The server gets a Claude CLI stub that refuses every call, and the test fails if any request reaches `/api/chat`.
- `tests/app-research.test.ts` runs the same build with no search key and the same refusing Claude stub.
  It checks starting research from New project and the refusal of an unreadable link, a real run started offline from a link that is refused when read (its progress view with Stop, the server's failure and Try again), an interrupted run with its recovery, the Settings link for the failures that need it, a topic over the limit refused before a project is made, the findings, quotes, sources and edited direction of a seeded ready run with nothing called verified, that the design request waits for the Claude check and is sent exactly once after confirming, and that a reload sends none, that Enter in a field never confirms, that a design-start key left for another confirmation or a screen left before its answer sends nothing, and no horizontal overflow on a phone for long project names.
  Claude is only the stub, so no model is ever called; the test records every request to `/api/chat` and asserts exactly which ones each journey makes.
- In CI, `tests/global-setup.ts` builds the app before the suite and the test uses the runner's Chrome; it fails rather than skips when either is missing.
  Locally a missing or stale build skips it with the reason.
- `tests/brand-identity.test.ts` keeps the palette, its documentation, contrast, the action hierarchy and the icons consistent, and checks that CreatorBrio's identity never reaches a person's brand, slides or exports ([../brand/CREATORBRIO-BRAND-GUIDELINES.md](../brand/CREATORBRIO-BRAND-GUIDELINES.md)).
- `tests/project-formats.test.ts` covers the format rules at the API, and `tests/design-c-helpers.test.ts` the pure helpers behind the screens.
