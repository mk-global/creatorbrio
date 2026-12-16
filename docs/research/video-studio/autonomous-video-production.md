# Autonomous video production in CreatorBrio

**Date:** 2026-11-30
**Issue:** [#272](https://github.com/mk-global/creatorbrio/issues/272), Step 1 of the autonomous video slice under Create Studio [#265](https://github.com/mk-global/creatorbrio/issues/265) and the product program [#258](https://github.com/mk-global/creatorbrio/issues/258).
**Source:** the founder's research draft in [PR #273](https://github.com/mk-global/creatorbrio/pull/273), revised here against the code on `main`, the approved [Video Studio specification](spec/README.md) and the research refresh in [evidence E9](evidence/e9-autonomous-production-research.md).
**Status:** the implementation architecture for the slice.
**Amended:** 2026-12-14 by founder decisions FD-S to FD-X ([#398](https://github.com/mk-global/creatorbrio/issues/398)): the source-driven slice is delivered next, and footage editing and source footage are in scope for it (sections [2](#2-how-to-read-this-document), [4](#4-decisions), [10](#10-sourcing-and-rights), [12](#12-delivery) and [15](#15-exclusions)).
Nothing described here is implemented yet; the [current-state section](#3-what-exists-today) says what is.
Note of 2026-12-14: #278 and #274 have since shipped; the current state is in the architecture documents, starting with [automatic video production](../../architecture/video-autopilot.md).

## 1. Outcome

A person selects a brand and gives one instruction, for example "Create a 12-15 minute cinematic documentary about Apollo 13".
CreatorBrio then researches, verifies, writes, narrates, storyboards, produces, edits, mixes, renders, reviews and packages the video on its own.
The person does not manage agents or answer routine questions.
The result is an editable CreatorBrio production plus an MP4, captions, thumbnail candidates, title, description, chapters, credits, a source and rights record, a quality report and a cost report.
Publishing stays out of scope.

The person can then review the finished video and ask for specific corrections, or edit it by hand.
CreatorBrio works out what each change actually affects and repeats only that work: regeneration where an artifact's inputs changed, and verification where an artifact a review relied on changed.
Initial production and every later revision run through the same controller, model, store, media registry, renderer and authority boundaries.

The measure of success is an excellent, complete, editable video from one instruction, with minimal intervention and predictable economics, and a revision cycle that is measurably cheaper than starting again.

## 2. How to read this document

| Label | Meaning |
|---|---|
| **ACCEPTED** | A founder decision, recorded in the [decision register](../../roadmap/content-platform/DECISION-REGISTER.md) |
| **ENGINEERING DECISION** | Decided under #272 on the evidence cited, within accepted constraints; changes need new evidence and a recorded reason |
| **SPEC AMENDMENT** | Changes the approved Video Studio specification; [section 13](#13-deviations-from-the-approved-specification) lists each one and whether the founder accepted it with the #272 plan or it is an engineering decision under #272 |
| **ASSUMPTION** | Unproven; each has a named test and the prompt that runs it ([E9 section 9](evidence/e9-autonomous-production-research.md#9-unknowns-and-testable-assumptions)) |

The approved specification remains the product contract except where section 13 names a deviation.
Founder decisions FD-N to FD-R govern this slice:

- **FD-N:** sequencing.
- **FD-O:** local runtime in phase one.
- **FD-P:** pluggable narration.
- **FD-Q:** six prompts.
- **FD-R:** autonomy, quality and targeted revision requirements.

Amended 2026-12-14 ([#398](https://github.com/mk-global/creatorbrio/issues/398)): founder decisions FD-S to FD-X also govern this slice, and deliver the source-driven slice before the representative prototype gate and the Apollo 13 dogfood.
For the source-driven slice, FD-X replaces FD-Q's prompt budget.

## 3. What exists today

Verified against the code on `main` (`c4c48f2`) on 2026-11-30.

| Capability | State | Evidence |
|---|---|---|
| Production document | **Rich schema** | `src/types/production.ts` models brief, research dossier and claims, script lines with claim links and delivery, storyboard scenes (visual plans with Ken Burns and scene-spec layers, slots, audio plans, realization fingerprints), timeline, voice and deliverables; 1920x1080 is an admitted canvas; durations up to 4 hours (`src/lib/video/production/time.ts`) |
| Change sets and history | **Works** | 42 typed operations, revision checks, undo and redo, agent runs kept or discarded as one unit, scope guards (`src/lib/video/production/changes/`); an open run accepts only its own change sets (`run_in_progress`); scope names scenes only (`scope.sceneIds`), so claims, script lines, asset slots, music cues and package fields cannot be guarded yet (#278) |
| Durable store | **Works** | Immutable journal, content-addressed documents, cross-process compare-and-swap, recovery (`src/lib/video/production/store/`) |
| Agent authority | **Works, unused** | Agents may read their production and post change sets inside a run; `setStage`, `removeMedia`, `setSceneRealization` and person-only scene statuses are refused (`changes/engine.ts`); preview, media and render routes are person-only (`api/*-handlers.ts`); nothing starts an agent run today; the engine also defines a third actor, `system` (`changes/types.ts`), that the API never assigns. Before #281 only `agent` was barred from `setStage`, `removeMedia` and `setSceneRealization`; since #281 `system` is held to the matrix in [section 6](#6-authority) (`SYSTEM_OPS`, an open run, the protected-scene guard, forward-only stages short of delivery, and no change to a held scene: one the person marked, edited by hand or filled themselves) |
| Media registry | **Person import only** | Import by absolute path; files inside CreatorBrio's own data folder are refused (`media/registry.ts`, `inside_data_directory`), so generated media cannot be registered; provenance is the single value `user-supplied` |
| Rendering | **Reel only** | `compile()` ignores the storyboard and refuses transitions, camera framing, speed, effects and audio processing (`render/compile.ts`); three capabilities (timed captions, lower third, title card); the only export profile lists 1080x1920, 1080x1350 and 1080x1080, so 1920x1080 is refused (`render/profile.ts`); no range render or render reuse |
| Render performance | **60 s measured** | 57.7 s and 60.3 s for a 60 s reel at 4 overlay workers on an M5 Max ([G1 record](../../roadmap/video-studio/gates/g1-renderer.md)); nothing longer measured |
| Audio | **Mix only** | Multiple tracks with roles, ducking, two-pass loudness to a target; no narration, alignment, music or sound sourcing anywhere in the repository |
| AI runtime | **Claude CLI only** | `src/lib/structured-claude.ts`: one isolated, schema-bound, budgeted, stateless call; its Read tool is path-scoped and can view images; cost read back per call |
| Staged server run | **Works for carousels** | Research run (#252-#256): durable record, revisions, cancel, interrupted detection, deterministic quote check, cost capture ([research](../../architecture/research.md)); not connected to the production dossier |
| Jobs | **Bespoke, durable** | Media and render jobs with locks, attempts, cancel and retry; no production-level orchestration |
| Brands | **Visual identity** | Name, colours, fonts, logo and keywords (`src/types/brand.ts`); no voice; video ignores brands today |
| Installed tooling | Claude CLI 2.1.332, FFmpeg 9.1, whisper.cpp | No narration engine installed |

Every Video Studio workstream (WS0-WS19) and gate except G0 is still open.

The conclusion drives everything below.
The document can already describe a narrated documentary.
Nothing yet produces, voices, animates, sources, renders at 16:9 or orchestrates one.

## 4. Decisions

| # | Decision | Status | Main alternative rejected | Evidence |
|---|---|---|---|---|
| D1 | A deterministic `ProductionRun` controller owns stages, dependencies, budgets, concurrency, checkpoints, cancel, resume and invalidation | ENGINEERING DECISION, approved with the plan (FD-R) | An Executive Producer model orchestrating other agents: non-deterministic, about 15 times the tokens, state lost with the conversation | E9 1.1; AD-09; the shipped research run |
| D2 | Claude Code workflows, subagents and skills are development tools, not product runtime | ENGINEERING DECISION | Workflows as the run engine: run state lives in a CLI session folder, does not continue after exit, takes no mid-run input; CreatorBrio's isolation disables skill and subagent discovery | E9 1.2 |
| D3 | Five model roles from spec 07: story director, researcher, scene author, visual critic, edit agent; every task is a bounded, stateless, schema-bound call | ENGINEERING DECISION, approved with the plan (FD-R) | Ten persistent roles from the draft; long tool-using agent sessions | Spec 07 §7; E9 1.1 |
| D4 | Models propose, the server disposes: role output is a JSON proposal that the server validates and commits as change sets | ENGINEERING DECISION, approved with the plan (FD-R) | Agents holding tokens, shells or direct API access | Spec 07 §6; FD-H |
| D5 | A narrow `production-service` actor: the engine's existing, unused `system` actor narrowed to a fixed matrix, used in process by the controller | SPEC AMENDMENT, approved with the plan (FD-R) | Reusing the person's authority, widening agent tokens, or a fourth actor | Section 6 |
| D6 | Role-level model routing through the `ModelRuntime` seam; the person's own Claude CLI only in this slice | ACCEPTED (FD-O) | Agent SDK (API-key products, "All rights reserved"); API runtime now | E9 1.3 |
| D7 | Pluggable narration: ElevenLabs and a local engine behind one interface, with an installation, brand and production hierarchy | ACCEPTED (FD-P); hierarchy ENGINEERING DECISION | ElevenLabs only; local only | E9 5 |
| D8 | Reuse and invalidation by a fingerprinted step ledger keyed on content, never on who made a change; selective regeneration and selective verification are separate | ENGINEERING DECISION under FD-R | An explicit hand-maintained dependency graph; a separate revision system | Section 7 |
| D9 | Hard gates are deterministic checks on the real rendered file; model findings are structured, and the controller enforces the readiness policy on them | ENGINEERING DECISION under FD-R | Trusting a model's overall verdict; technical checks alone | E9 2 |
| D10 | Factual verification runs in a fresh context that sees only the claim and its cited passages, and judges support, not just presence | ACCEPTED (FD-R) | Quote matching alone | E9 4 (no public pipeline grounds claims) |
| D11 | A representative prototype gates long-form spend, against a measurable visual quality bar | ACCEPTED (FD-R); amended 2026-12-14 by FD-S: the source-driven slice is delivered before this gate | Producing every chapter, then reviewing | Section 8.3 |
| D12 | Keep the existing script-free overlay renderer and FFmpeg; extend capabilities | ENGINEERING DECISION | Remotion (company licence for automated pipelines); HyperFrames (GSAP terms) | E9 3; G1 |
| D13 | Archival media from NASA and Wikimedia Commons with typed provenance, the licence and rights policy of spec 07 §4.2, review flags and blocks | ENGINEERING DECISION | Generated imagery for historical events | E9 6 |
| D14 | No characters, choreography, image-to-video, footage editing, auto-publish or hosted runtime in this slice | ENGINEERING DECISION; amended 2026-12-14 by FD-S: footage editing and source footage, with the people who appear in it, are in scope for the source-driven slice (#398), and the rest stands | | Section 12 |

## 5. Architecture

### 5.1 Shape

```mermaid
flowchart TD
    I[One instruction, brand, format] --> C[ProductionRun controller]
    C <--> L[(Step ledger: fingerprints, outputs, findings, cost)]
    C -->|bounded schema-bound calls| R[Model roles: story director, researcher, scene author, visual critic, edit agent]
    R -->|JSON proposals| V[Server validation]
    V -->|change sets as production-service or agent run| S[(Production store: one canonical document)]
    P[Person: Studio edits, corrections, acceptance] -->|change sets| S
    C --> N[Narration engines: ElevenLabs, local]
    C --> K[Connectors: NASA, Commons]
    C --> X[Renderer: compile, overlays, FFmpeg]
    N & K & X --> M[(Media registry: typed provenance)]
    S -->|new revision| C
    X --> Q[Deterministic QA on the MP4]
    Q --> C
```

The controller is the only orchestrator.
It never holds editorial state of its own: the canonical production document holds the brief, dossier, script, storyboard, timeline, voice and the person's review state (comments and approvals), and the media registry holds every asset.
Model findings are not in the document: they live in the step ledger, bound to the fingerprints of what was reviewed ([section 5.6](#56-canonical-homes-and-schema-additions)).
The step ledger is a cache and audit record that tells the controller what is already done and still valid.

### 5.2 The ProductionRun controller

- It is modelled on the shipped research run: a server-owned record moving through named stages, written atomically, with cancel and interrupted-run detection.
- Its records sit beside the production's store directory, outside the journal, written with the store's atomic-write discipline.
- Compute that is slow or failure-prone runs as durable jobs in the existing pattern: one lane each for narration, connectors and rendering, with locks, attempts and recovery, never inside a request (AD-09).
- One algorithm serves both run modes, **reconcile**: compute the fingerprint of every step for the current document revision, reuse each step whose fingerprint matches a succeeded record with verified outputs, and run the rest in dependency order.
  - A regeneration step runs only when its output is absent, or when its own record shows the output was derived from inputs that have since changed.
  - Content present in the document with no matching record, because a person wrote it or the ledger was lost, is treated as input: it is verified, never regenerated.
  - A full production is a reconcile of a document that does not yet hold the outputs.
  - A revision is a reconcile after new change sets.
- **Concurrency:** at most two model calls at once by default (configurable from one to three), one render at a time (the existing render lane), and narration requests sequential within a chapter so request stitching holds.
- **Checkpoints:** every completed step is a checkpoint.
  - The controller opens one short agent run per step commit, not one per stage, and keeps it as soon as the commit lands (ENGINEERING DECISION).
  - While a run is open the engine accepts only that run's change sets, so a person's edit that arrives while a step's commit is open is refused with `run_in_progress` and must be retried a moment later, or the person stops the run.
  - A person's edit between steps is accepted and simply triggers a reconcile.
  - A step whose commit is refused as stale is re-evaluated by the next reconcile against the new revision.
  - Every stage boundary adds an automatic label named `auto-<stage>-<n>`, numbered because a revision can pass through a stage again and labelling an existing name replaces it.
  - Label names allow only letters, digits, `-` and `_` (at most 64 characters), so the prefix uses a hyphen.
  - A person can restore any stage whose label is kept by restoring it (amended by #278).
    production-service prunes only `auto-` labels its own run record shows it created, keeping the newest ten; a person's labels, `auto-` labels a person made, and any `auto-before-<n>` label of an undoable correction (#276) are never pruned ([autopilot document](../../architecture/video-autopilot.md)).
  - "Discard a stage" therefore means restoring that label, which only a person can do.
- **Undo and redo (requirements; mechanism is an ASSUMPTION owned by #278):** each step commit is its own kept run, so the store's step-by-step undo alone would remove only the latest automated step, and the next reconcile could put it back.
  - PRD-03 and AT-X2 stay binding: a person can undo, redo and restore revisions, and undo and redo across mixed operations restore identical documents.
  - A person's undo is never reversed by reconcile: an undone edit, whether a hand edit or a correction, is never re-applied by it, and a person can redo it (amended by #278).
  - A correction undone by restoring its `auto-before-<n>` label is re-applied by undoing that restore, since a label restore clears the redo stack.
  - Mechanism (#278): after a person's undo, redo, label restore or recovery, production-service commits nothing until the person edits forward or presses Continue, and it checks this at every reload of a pass ([autopilot document](../../architecture/video-autopilot.md)).
  - Automatic labels stay bounded well below the store's label limit, are pruned only by the controller, and person labels are never pruned or replaced.
  - #278 designs the mechanism and proves it with a test: a hand edit, its reconcile, two undos and one redo, each step returning the expected document and staying there through a further reconcile.
- **Cancel:** stops new steps, lets a running model call end at its own time limit, cancels jobs, and leaves the ledger consistent.
- **Resume:** after a restart, steps recorded as running are re-evaluated; their outputs are reused only when present and digest-verified.
  - Today the store refuses every change with `recovery_required` until a person calls `resolveInterruptedRun` with `keep`, `discard` or `resume` ([store document](../../architecture/video-production-store.md#agent-runs-across-a-restart)).
  - production-service may resolve an interrupted run that it started with `resume`, and with `keep` when the run's change sets already form a complete step; for both, only when the store reports the owning process is no longer alive, and when that is unknown, the person decides (ENGINEERING DECISION, liveness condition amended by #278).
    As shipped, it uses only `keep`, because each of its change sets is a complete step ([store document](../../architecture/video-production-store.md#agent-runs-across-a-restart)).
  - `discard` stays person-only, and so does any run that production-service did not start.
  - #278 amends the store document in the same change.

### 5.3 Roles, tasks and model routing

Each role has CreatorBrio-owned, versioned instructions and JSON output schemas, identical across runtimes.
A task is one call of one role with a declared input slice, a schema, a time limit and a spending cap.

| Role | Tasks in this slice | Fresh context | Replaces draft roles |
|---|---|---|---|
| Story director | brief, angle and audience; chaptered script; style bible; revision planner; packaging copy | Per task | Executive Producer, Audience Strategist, Scriptwriter, Packaging Specialist |
| Researcher | gather sources and claims (through the server research run); **verify** a claim against its cited passages | Verification always runs in a fresh context that never sees the script author's reasoning | Researcher, Fact-checker |
| Scene author | storyboard and scene plans per chapter; scoped scene corrections | Per chapter, in parallel | Creative Director, Chapter Producer |
| Visual critic | editorial rubric on the script; creative rubric on frames, contact sheets and audio metrics; boundary and whole-film structure review; packaging review | Always fresh; never reviews its own proposal | Editorial Reviewer, Creative Reviewer |
| Edit agent | in this slice, scoped edit proposals produced from the revision planner's typed targets; no tool loop | Per target | |

- A tool-using, multi-turn edit agent over an MCP surface stays future work.
- Every edit in this slice can be expressed as a schema-bound proposal over a declared slice of the document, which is simpler to validate and to scope.
- **Model routing:** an installation-level configuration maps each role and task (for example "researcher.verify", "critic.creative") to a runtime, model, effort and per-call cap.
  - Shipped defaults put capable models on writing, verification and critique and a faster model on classification.
  - The configured value is validated at startup.
  - The controller passes it explicitly (`--model`, `--effort`) and clears the environment overrides `ANTHROPIC_MODEL` and `CLAUDE_CODE_EFFORT_LEVEL` in the child.
  - Clearing both keeps the child's configuration explicit.
  - `CLAUDE_CODE_EFFORT_LEVEL` in particular outranks `--effort`; `--model` outranks `ANTHROPIC_MODEL`.
  - The actual model and cost are recorded on every step.
  - Changing a role's model applies to steps that run afterwards; it does not by itself invalidate completed work ([section 7.2](#72-fingerprints)).
- **Runtime:** only `claude-code-cli` ships in this slice, as the person's own signed-in, unmodified CLI started by the person's own action (FD-O, which refines AD-13 for this slice, and [spec 08 §4](spec/08-licensing-and-commercial.md#4-ai-providers-and-terms); [section 13](#13-deviations-from-the-approved-specification) lists the deviation).
  - A production run the person starts from their own local CreatorBrio counts as a person-started local step, even though its steps then run without supervision.
  - Scheduled, background-triggered and hosted runs still require API keys (phase two, #85 and #104).
  - "Local" describes the model runtime, which is the person's own CLI.
  - Hosted narration (ElevenLabs) and archival connectors are separate server-side services (FD-P), not model runtimes, so they do not contradict it.
  - The interface keeps the spec's `ModelRuntime` shape, so the API-key runtime (phase two, #85 and #104) and an OpenAI-compatible runtime add adapters without changing workflow code.
  - Every isolation flag stays explicit, because the CLI's `-p` defaults are changing (E9 1.2).

### 5.4 Proposals and change sets

- A role never writes; it returns a proposal in its schema.
- The server validates it (schema, referenced IDs exist, scope, invariants, rights policy), translates it into typed operations, and commits it as a change set inside the step's short agent run, attributed to the role and the run.
- Admission in the change-set engine applies unchanged.
- Scope does not: the engine's run and change-set scope names scenes only (`scope.sceneIds`), and its guard compares scene footprints.
- #278 extends scope to typed targets (claim, script section or line, asset slot, music cue, package field), with tests.
- Until then a non-scene target cannot be guarded, so targeted revision does not claim to guard one.
- A proposal the server refuses is a step failure with a reason, retried at most twice with the refusal fed back, then reported.

### 5.5 Production flow and handoffs

| # | Stage | Inputs | Output (canonical place) | Work | Gate |
|---|---|---|---|---|---|
| 1 | Brief | Instruction, brand, format, budget | `brief`, locked format, voice snapshot, usage intent | Story director; deterministic locks; narration tier check | Brief schema valid |
| 2 | Research | Brief | `research.sources`, `research.claims` | Server research run at production scale (search, server-side page reading, quote check) | Enough supported material for the target duration |
| 3 | Verification | Each claim with its cited passages | Claim status with verdict and reason | Researcher in a fresh context | Material claims supported or excluded |
| 4 | Script | Brief, supported claims | `script` with chapters, hooks, duration estimates, claim links | Story director | Every factual line cites a supported claim; duration within target at the narration rate |
| 5 | Editorial review | Script, claims | Findings bound to the script's fingerprint | Visual critic, editorial rubric | No unresolved material finding (at most two repair rounds) |
| 6 | Style bible | Brand, brief | Style profile for the production | Story director; deterministic token validation | Uses brand type and colour only |
| 7 | Narration | Script sections, voice | Narration takes, word-timed spine, captions | Narration engine; re-transcription check | Words match the script; timings complete |
| 8 | Storyboard | Script, timings, style, claims | `storyboard` scenes per chapter | Scene author per chapter, in parallel | Every line covered; quality-bar plan checks pass |
| 9 | Sourcing | Scene slots | Selected assets with typed provenance | Connectors, optional image service; claim-aware selection with abstention | Rights policy ([spec 07 §4.2](spec/07-data-models-and-interfaces.md#42-rights-policy)) evaluated: no blocked asset, review flags recorded |
| 10 | Materialization | Scenes, assets | Owned timeline clips, realization fingerprints | Deterministic materializer | Compiler admits the plan |
| 11 | Prototype (first run) | Hook and one chapter | Preview render, findings | Renderer, QA, visual critic | Readiness policy on the prototype |
| 12 | Chapter production | Remaining chapters | Clips, chapter previews, findings | Stages 8-10 per chapter, two or three in parallel | Readiness policy per chapter and boundary |
| 13 | Assembly and mix | Timeline, music cues | Final mix and render | Music and sound selection, ducking, loudness, render | Render verifier |
| 14 | Final validation | Final MP4, script, claims, rights | QA report, findings | Deterministic QA battery; structure and boundary review | Readiness policy |
| 15 | Packaging | Final film, brief, brand | Thumbnails, title, description, chapters, credits, sources, rights, usage and cost | Story director, renderer, visual critic | Packaging findings resolved; flags recorded |
| 16 | Delivery | Package | Production stage `delivered` after the person accepts | Person playback | The only human approval |

The short-form instruction runs the same stages with the 9:16 profile and a short structure (one arc, early hook, mobile safe zones).

### 5.6 Canonical homes and schema additions

The architecture relies on the following additions.
Each owning ticket carries its own schema change, validation and tests.

| Addition | Today | Owning ticket |
|---|---|---|
| Claim verification verdict (supported, partial, unsupported, contradicted) plus a reason | Specified in #342 and shipped in schema 4 under #350: `Claim.verification` with its reason, quote check and content basis, and `Claim.evidence`, the quoted passages verification reads (`src/types/research.ts`) | #274 |
| Narration engine and voice fields on `VoiceSettings`, and a brand narration voice | Specified in #342 and shipped in schema 4 under #350: `VoiceSettings.engine` and `model`, and `BrandConfig.narration` | #274 |
| Script chapters | Specified in #342 and shipped in schema 4 under #350: `Script.chapters` | #274 |
| Storyboard chapter grouping | A storyboard has scenes only | #275 |
| Typed asset provenance | The media registry records the single value `user-supplied` | #278 |
| The automatic-advance record | None | #278 |
| Package copy (title, description, chapters, credits) on deliverables | A `Deliverable` holds an id, a label and a format | #276 |
| Step ledger records, findings and explanation reports | None | #278 |

- The step ledger, its findings and its reports live beside the store, not in the production document.
- The document holds the content and the person's review state (comments and approvals); model findings and reports are not document fields.
- Ledger records are kept per fingerprint, so an undo or a label restore finds the earlier evidence again ([section 7.2](#72-fingerprints)).

## 6. Authority

Autonomy needs actions that today only a person may take.
Giving the controller the person's authority would let any defect act as the person, which FD-H and the draft both forbid.
Instead, a narrow `production-service` actor is added (SPEC AMENDMENT).
It is used only in process by the controller, has no HTTP credential, and can do exactly what this table grants.

It is enforced at two layers, and #278 tests both.

- **Change sets:** the change-set engine's existing, unused `system` actor is narrowed to exactly this matrix, not joined by a fourth actor.
  Before #281 `system` was broader than the matrix: it could remove media, set the stage and record scene realization ([section 3](#3-what-exists-today)), and it skipped two guards that bind agents, the run requirement and the protected-scene guard. #281 narrowed it as follows.
  Narrowed, it is refused `removeMedia`, every person-only scene status and script approval, and every other operation the matrix does not grant (including comments, markers and their resolution, which the engine would otherwise attribute to the person); it must name its open run and is subject to the protected-scene guard exactly like an agent.
  Model proposals are never translated into the service-only operations (stage, realization, autopilot scene transition), so a model proposal committed by the service is never less constrained than the same proposal sent by an agent.
- **Store calls:** undo, redo, label restore, recovery and discard are store and history functions that take no actor, so the engine cannot refuse them.
  production-service is therefore an in-process object that exposes only the calls the matrix grants: begin and keep its own runs, add `auto-` labels, apply change sets as `system` within its run, and resolve its own interrupted runs as above.
  Undo, redo, label restore, recovery and discard are not reachable through it.

| Action | Today | In an autonomous run |
|---|---|---|
| Create a production | Person | Person: the instruction is the person's request |
| Begin, keep and label its own runs | Person | production-service, for runs it started: one short run per step commit, kept as soon as the commit lands, so a person's edits between steps are accepted ([section 5.2](#52-the-productionrun-controller)); automatic labels prefixed `auto-` at stage boundaries and before a correction, bounded as in section 5.2 (ENGINEERING DECISION) |
| Resolve an interrupted run | Person only: the store refuses changes with `recovery_required` until a person chooses `keep`, `discard` or `resume` | production-service may resolve a run it started with `resume`, and with `keep` when the run's change sets already form a complete step, only when the store reports the owning process is no longer alive; `discard` stays person-only, and a run it did not start is the person's to resolve (ENGINEERING DECISION) |
| Commit validated role proposals | Agent run token | production-service; `Provenance` carries only the actor, the change set id and a reason, so the run is recorded in the agent-run record and the role and task in the step ledger |
| `setStage` | Person only | production-service, only when the stage's exit policy passes, recorded as an **automatic advance**; only forward, and never to `delivered` or `archived`, which stay the person's (#281) |
| Advance scenes through production states | Person for `approved`, `final`, `locked`, `rejected` and `changes_requested` (`changes/engine.ts`) | production-service moves scenes from `proposed` to `producing`, and on to `realized` or `blocked`, from `blocked` back to `producing`, and from `realized` to `producing` to re-realize a scene whose inputs changed, under the autopilot policy with an automatic-advance record (ENGINEERING DECISION); a held scene (marked by the person with a person-only status, edited by hand after realization, or filled with the person's own clips) is never moved to another status, realized, edited, replaced or changed by the service, apart from moving whole in time as a ripple does, and after a person's plan edit returns a scene to `proposed` the service re-realizes it only if it is not held; today's lifecycle reaches `producing` only through the person-only `approved` status, and editing a scene returns it to `proposed`, so #278 adds this autopilot transition, available only to production-service; `approved`, `final`, `rejected`, `locked` and `changes_requested` stay person-only |
| Approve the script | Person only | Person only; under autopilot the script advances by an automatic advance and keeps its `draft` status |
| `setSceneRealization` | Person only | production-service, after deterministic materialization; never for a held scene: one the person marked, edited by hand or filled themselves (#281) |
| `setClaimVerification` | None before #342: a claim holds a status and no verdict | production-service only, as `system`, to record or clear the verifier's assessment of one claim; the verdict's `basis` must be the claim's content at that moment, the engine refuses it from a person or an agent and never lets it travel with plan content, and a whole document a person creates may not carry one. Any change to the claim's text, sources or evidence, by anyone, clears the verdict (#342) |
| Register generated or sourced media | Not possible for CreatorBrio-produced files (a person can import a file from outside the data folder) | production-service, into a managed area of the data folder separate from person imports, with typed provenance |
| Request preview and render | Person | production-service, for its runs; downloads stay person-only |
| Undo, redo, restore, recover, discard a run, discard a stage (restore its label) | Person | Person only |
| Remove media or change originals | Person | Person only; originals stay immutable |
| Decide a rights review flag | Person | Person only |
| Accept delivery, publish | Person | Person only; publishing is out of scope |

- An **automatic advance** records:
  - the policy that allowed it;
  - the run;
  - the fingerprints of the evidence it relied on: findings, QA reports, rights state.
- It is never an `Approval`, and no screen presents it as one.
- A scene a person has authored, commented on or edited by hand is never advanced or regenerated without that person's explicit request.
- Model calls hold no token, no shell and no network.
  The one exception is the researcher's existing web search.
  Connector and narration requests are made by server code with keys from the server environment, never by a model.

## 7. Incremental production and targeted revision

### 7.1 One mechanism for everything

- Every unit of work is a **step**: a step kind applied to a unit, for example:
  - claim verification for claim C12;
  - narration of section S4;
  - realization of scene 31;
  - creative review of chapter 3;
  - the boundary review between chapters 3 and 4;
  - the final render;
  - the thumbnail.
- Each step kind declares, as a pure function, exactly which slices of the canonical document and which upstream step outputs it reads.
- That declaration is the whole dependency model.
- There is no separately maintained graph that could drift from the code.

### 7.2 Fingerprints

- A step's **input fingerprint** is a SHA-256 over:
  - its kind and unit;
  - the canonical JSON of the document slices it reads;
  - the output digests of the upstream steps it consumes;
  - the output-affecting parameters: format profile, style bible, voice and engine for narration, capability versions for renders, rubric and validator versions for reviews.
- Every server-stamped field is excluded from the canonical slices, not only what the change-set engine's scope footprint drops, so a label restore or a timing ripple does not by itself change a fingerprint (amended by #278): `revision`, `createdAt`, `updatedAt`, `brief.updatedAt`, clip `provenance`, `scene.provenance`, approval `at` and `revision`, `realization.materializedAtRevision` and `diverged`, and the automatic-advance records.
  Stamps are removed by path, never by key name, and substantive content, rights, usage intent and claims always stay in (`src/lib/video/autopilot/fingerprint.ts`).
- Prompt and model versions are recorded on every step but are not part of the fingerprint (ENGINEERING DECISION).
  Otherwise any instruction tweak or model change would discard all completed work.
  A person can force a stage to re-run when they want new model output.
- **Rubric versions are part of every review fingerprint**, so changing the acceptance criteria re-verifies.
- A step is reused only when a succeeded record has the same fingerprint and every output it names still exists with the recorded digest.
- Downstream invalidation follows automatically, because a regenerated upstream output has a new digest, which changes every consumer's fingerprint.
- Records are kept per fingerprint, not only the latest, so after an undo or an `auto-` label restore the earlier artifacts and review evidence match again instead of being redone.
- The ledger is never authoritative for editorial state: if it is lost, existing content is re-verified rather than regenerated (section 5.2), and nothing wrong can be produced.

### 7.3 Selective regeneration and selective verification

| | Selective regeneration | Selective verification |
|---|---|---|
| Question | Which system-produced artifacts have changed inputs and must be rebuilt | Which reviewed artifacts have changed content and must be reviewed again |
| Step kinds | Narration, storyboard proposals, sourcing, materialization, renders, thumbnails, package copy | Claim verification, editorial review, scene and chapter creative review, boundary and structure review, deterministic QA, rights and claims gates |
| Output | Media and change sets | Findings and reports bound to the fingerprint of what was reviewed |
| Triggered by | A change to an input the artifact was derived from | A change to the reviewed artifact or to the rubric |
| Never | Overwrites person-authored content | Reuses a finding whose fingerprint no longer matches |

- A finding is valid only while its fingerprint equals the current fingerprint of its review step.
- Readiness is computed from current fingerprints alone, so a stale approval or review result cannot be counted by accident.

### 7.4 Manual edits and AI corrections are the same event

- A person's edit in the Studio and an AI-requested correction both arrive as change sets that produce a new revision.
- Reconcile looks only at content, so both produce the same invalidation.
- Content a person authored, and scene realizations a person edited by hand (`diverged`), are treated as inputs, never as outputs to rebuild.
  - Their change triggers verification of what they touched and regeneration of what is derived from them.
  - Example: a hand-edited script line regenerates that line's narration.
  - They are never regenerated themselves unless the person explicitly asks.
- A hand-edited (`diverged`) or person-authored scene is never re-realized automatically.
  - If an upstream change makes one inconsistent, for example a timing ripple that moves its narration, the controller raises a material finding that names the scene.
  - The finding blocks readiness and asks the person to re-realize or adjust the scene.
- Because the controller opens its agent runs per step commit, a person's edit between steps is accepted and triggers a reconcile ([section 5.2](#52-the-productionrun-controller)).
- Realization fingerprints and the `diverged` flag are **scene-relative** (ENGINEERING DECISION): they cover a scene's own clips relative to the scene's start, not its absolute timeline position.
  A timing ripple from an earlier change therefore moves later scenes without marking them hand-edited or invalidating their review evidence; since #281 the engine computes both from content at every commit (`changes/realization.ts`), and refuses a `system` change that would realize over a hand edit by comparing the scene's clips with its fingerprint, not by trusting the stored flag.

### 7.5 Turning a correction into targets

1. The person writes corrections, optionally anchored to a time in the video, a scene or a package field.
2. The story director's revision-planner task returns typed targets: claim, script line or section, scene, asset slot, music cue or package field, each with an instruction.
3. The server checks every target exists and shows the declared targets before anything changes (AT-X1).
4. Before the first target edit is committed, the server labels the current revision (`auto-before-<n>`).
5. The right role proposes the edit for each target; the server commits it in a run scoped to that target, and the extended scope guards (#278, [section 5.4](#54-proposals-and-change-sets)) refuse anything outside the targets.
6. Reconcile runs.
7. The person can undo the whole correction as one unit by restoring the `auto-before-<n>` label; this also reverts any person edits made since, and the Studio says so before it acts.

### 7.6 Impact by artifact type

| Change | Regenerated | Re-verified | Reused |
|---|---|---|---|
| Thumbnail or title | That packaging artifact | Packaging review | Film, renders, every other review |
| One scene's visuals or animation | That scene's realization and preview; final assembly and render | That scene's creative review, its two boundary reviews, whole-film structure review, final deterministic QA | Research, script, narration, other scenes and their reviews |
| One narration line | That section's narration; timing ripple in its chapter; affected scene realizations; package chapter timestamps; final render | Narration check for the section, affected scene reviews and boundaries, final QA | Other chapters' narration and reviews |
| One historical statement | The claim's verification; citing lines; their narration; dependent scenes; package chapter timestamps; final render | That claim, editorial review of the touched sections, affected scene reviews, final QA and claims gate | Unrelated claims and chapters |
| Background music | That cue and the film mix; final render | Mix and loudness checks, final QA | All picture work and its reviews |
| Narration voice or engine | All narration and timing (a stage-level change); all realizations whose timing moved; package chapter timestamps; final render | Every timing-dependent review | Research, script, verification, style bible |
| Rewrite, reorder or remove a chapter | That chapter's narration, storyboard, realizations and previews; later chapters' timestamps in the package chapters list; final render | Editorial review of the chapter and its neighbours, its scene reviews, both boundary reviews, whole-film structure review, final QA | Other chapters' narration, scenes and their reviews (their positions move; scene-relative fingerprints keep them valid) |

- Integration boundaries are never skipped: whenever a scene changes, the reviews of its boundaries and the mandatory final validation run again.
- A hand-edited or person-authored scene is never regenerated by any row above.
  - If a change in the table makes one inconsistent, for example a timing ripple that moves its narration, the controller raises a material finding naming the scene ([section 7.4](#74-manual-edits-and-ai-corrections-are-the-same-event)).
  - The finding blocks readiness and asks the person to re-realize or adjust the scene.

### 7.7 What rendering can reuse

- Today the renderer has no range renders and no render reuse.
- Loudness normalization is film-wide, so the audio mix is redone for any audible change.
- Until prompt 5 measures it:
  - a targeted revision re-assembles and re-encodes the final master;
  - chapter preview renders are reused for review evidence only.
- Segment reuse is adopted only if segments encoded with identical parameters on keyframe-aligned boundaries prove frame-identical to a full render, and faster.
- No revision speed claim is made without that measurement.

### 7.8 Explaining a reconcile

- Every reconcile writes an explanation report from the ledger.
  For each step it records whether the step was reused or ran, and if it ran, which input changed (by name).
- The report also lists:
  - which roles, models and validators were invoked;
  - elapsed time;
  - estimated model cost;
  - narration characters;
  - other paid usage.
- The person sees it in the run view.
- Prompt 6 publishes it for the original production and each revision.

## 8. Quality and acceptance policy

### 8.1 Factual verification

- The deterministic quote check proves only that words appear in a page the server read.
- The verification task sees the claim and its cited passages, in a fresh context without the script, and judges whether they support it: supported, partial, unsupported or contradicted, with a reason.
- A material claim reaches narration only when both checks pass.
- The product says "supported by its cited sources (assessed)", never "verified", because a model verdict is evidence, not proof.
- Unsupported or contradicted material claims block readiness until removed or corrected.
- Sensitive claims (health, finance, legal) keep the specification's rule (PLN-04): an unsupported one blocks until the person confirms or removes it.

### 8.2 Technical validation (deterministic, on the actual files)

- Profile conformance, frame count and duration (existing verifier).
- Black, freeze and flash detection across the whole film; silence and clipping; EBU R128 loudness and true peak; audio and video stream durations.
- Re-transcription of the rendered narration with the installed whisper.cpp, diffed against the script to catch skipped, repeated or mangled words.
- Caption checks: words match the narration, reading speed, size and contrast, safe zones.
- Rights gate: no blocked asset, credits complete, review flags decided by a person or the asset removed.
  - [Spec 07 §4.2](spec/07-data-models-and-interfaces.md#42-rights-policy) applies unchanged.
    Amended 2026-12-14 by FD-T ([#398](https://github.com/mk-global/creatorbrio/issues/398)): that section now includes the per-collection copyright-exception basis.
  - In a commercial or client production, an asset showing a real, identifiable person without a recorded rights or consent decision is blocked.
  - In a personal production, the same asset needs review.

### 8.3 Creative and editorial evaluation

- Claude cannot watch video, so the visual critic reviews evidence the controller extracts deterministically:
  - contact sheets per scene;
  - frames sampled at scene starts, motion peaks and transitions;
  - the transcript with timings;
  - audio metrics.
- It never claims to have watched the film; every report states its coverage.
- Findings are structured: target, time range, rubric item, severity (material or minor), evidence, suggested fix.

**Visual quality bar.**
The prototype and every chapter must meet it, and it is what makes the result more than a narrated slideshow:

- motion in every shot: camera movement or layered parallax over archival stills, reveals, or a cut, with no static hold longer than a configured limit (default six seconds);
- explanatory motion graphics where the narration carries a spatial, temporal or technical idea: trajectory and orbital diagrams, spacecraft system diagrams, maps, timelines, kinetic typography;
- visual variety: no more than three consecutive scenes of one visual mode, and at least four modes per chapter;
- cinematic composition and consistent direction: the style bible's type, palette, grade, lower-third and caption treatment everywhere;
- archival integration with the right material for the claim, judged against catalogue metadata, abstaining rather than misplacing.

The measurable parts are plan checks the controller runs on the compiled plan.
The judged parts are the critic's rubric and, for the prototype, the founder's judgment against agreed references (#275).

### 8.4 Readiness policy

- The controller declares a production ready only when:
  - every deterministic check passes;
  - every current finding of material severity (factual, editorial or creative) is resolved.
- Models supply findings; they do not decide readiness.
- Each material finding gets at most two repair rounds.
- If it is still open, the run stops at its checkpoint and reports a blocked production, with every finding, the partial work and what a person could do.
- The rubric is never lowered to pass.

## 9. Narration

- **Interface:** one `NarrationEngine` interface returns audio and word timings for a script section (FD-P).
- **Configuration hierarchy (ENGINEERING DECISION):**
  - **Installation:** which engines are available and their secrets.
    The ElevenLabs key lives only in the server environment, like the Brave key: never logged, stored or given to a model.
    A local engine runs as a separate, user-installed process reached over loopback, which keeps GPL-licensed components such as espeak-ng out of CreatorBrio's process.
  - **Brand:** the default narration voice (engine, voice, direction defaults, pronunciation lexicon), new fields on the brand type.
  - **Production:** a snapshot of the brand's voice taken at creation, optionally overridden, then fixed so re-runs are reproducible.
  - Resolution order: production, then brand, then the installation default chosen automatically by what is configured (the FD-M pattern).
- **ElevenLabs** ([E9 5.1](evidence/e9-autonomous-production-research.md#51-hosted-elevenlabs-verified-2026-11-30)):
  - The with-timestamps endpoint returns character alignment, which the server groups into word timings.
  - Sections are sent with request stitching for continuity across a long narration.
  - The subscription tier is read before a run: a free plan cannot be used for a commercial production.
  - The plan, model and voice are recorded in each take's provenance.
  - ElevenLabs licenses itself inputs and outputs to improve its services, and zero retention is enterprise-only; the setup documentation says so.
- **Local engine:**
  - The adapter targets the common OpenAI-compatible speech endpoint, which local servers for engines such as Kokoro (Apache-2.0) expose.
  - Timings come from whisper.cpp aligning the known script text, the spec's "engine timings where provided, otherwise forced alignment" rule.
  - Its publishing-quality qualification stays with G4 [#100](https://github.com/mk-global/creatorbrio/issues/100), off the documentary's critical path.
- **Real voices (ENGINEERING DECISION for this slice):** CreatorBrio synthesizes and clones no real person's voice in this slice, and never imitates historical figures such as the Apollo 13 crew.
  - Consented voice cloning under the approved specification (VOC-06 in [spec 01](spec/01-product-requirements.md#voc-06), with its consent record) is unchanged and outside this slice.
  - Historical mission audio stays a separate public-domain archival asset with publicity flags.

## 10. Sourcing and rights

- Every asset gets typed provenance:
  - source;
  - source ID and URL;
  - licence;
  - creator and attribution text;
  - retrieval time;
  - raw rights metadata;
  - for generated media, the generator, model, plan and input hash.
- The licence policy is spec 07 section 4.2, unchanged, by usage intent: in a commercial production public domain, CC0 and CC BY are allowed, CC BY-SA needs review and non-commercial is blocked; no-derivatives is blocked in every production once the asset is cropped or composited, which camera motion does; a personal production allows non-commercial with a label and CC BY-SA with its share-alike notice.
- Note of 2026-12-14 (FD-T, [#398](https://github.com/mk-global/creatorbrio/issues/398)): the per-collection copyright-exception basis amends [spec 07 §4.2](spec/07-data-models-and-interfaces.md#42-rights-policy).
  Under it, actors appearing in their roles in source footage are allowed, and thumbnails may be made from its frames.
  Under it the no-derivatives block above does not apply, so source footage may be cut, cropped, recoloured and composited.
- **NASA:** imagery is public domain in the United States, but insignia, implied endorsement and identifiable people carry limits, and its API has no rights field.
  - Candidates showing insignia, or crediting a third party, get review flags.
  - Candidates showing a real, identifiable person follow [spec 07 §4.2](spec/07-data-models-and-interfaces.md#42-rights-policy) unchanged.
  - In a commercial or client production, such an asset without a recorded rights or consent decision is blocked.
  - In a personal production, it needs review.
  - The Apollo 13 dogfood runs under personal usage intent unless the founder records a rights decision for the crew imagery.
  - Whether public-domain archival imagery of public figures in their public role should be review rather than blocked for commercial use is an open founder question, tracked on #275, and is not decided here.
  - Thumbnails never use identifiable-person imagery without a recorded decision.
  - Generated imagery never appears with NASA insignia.
- **Wikimedia Commons:** per-file licences, rate limits that are new in 2026, and a User-Agent whose contact information the person running CreatorBrio configures (never hard-coded).
- Selection is claim-aware: a scene's claims and catalogue metadata (mission, date, caption) rank candidates, and below a threshold the step abstains instead of placing a wrong image.

## 11. Cost, recovery and security

- **Budget:** each production has a budget with three meters:
  - estimated model spend, read from the CLI's reported cost;
  - narration characters;
  - other paid media.
- Before each step the controller checks the remaining budget against the step's cap.
  - A call's own cap is the smaller of the two, remembering the CLI's warning that spend can pass a cap.
  - At the limit the run stops at a checkpoint and can resume when the person raises it.
  - Cost figures are labelled estimates, not billing.
  - An ElevenLabs key scoped with its own credit quota is recommended as a second limit.
- **Failure classes:** each step failure is classified as user-correctable (missing key, free plan, rights decision), transient (rate limit, timeout; bounded retries with backoff), configuration (engine unreachable, model unavailable) or permanent (schema refusal after retries).
  - The run view shows the class and what to do.
- **Recovery:** covered by resume (section 5.2) and the ledger's digest checks.
  A person can also restore any `auto-` stage label through the existing history.
- **Security:**
  - Model calls keep the existing isolation: no setting sources, strict empty MCP configuration, no memory, no session persistence, path-scoped Read in a per-call folder, input on standard input, and untrusted page and catalogue text inside untrusted-content blocks.
  - Separate model context is not operating-system isolation; the authority matrix, not the model, protects the production.
  - Logs and telemetry carry identifiers, step kinds, classifications and counts, never keys, signed URLs, page text or narration text.

## 12. Delivery

### 12.1 Six prompts

Six founder prompts deliver the usable slice (FD-Q).
The estimate rests on delivery history: one founder prompt has reliably shipped three to five substantial reviewed pull requests.
Examples are Campaign A's media registry, renderer and Studio page in about a day; the WS1 core in five pull requests over about a day and a half; and the research batch in three pull requests in about ten hours.
The slice needs roughly twenty-five such pieces.
Prompt 1 is this architecture and prompt 6 is the dogfood and stabilization, so about 25 pieces fall on the four implementation prompts (2 to 5).
That is roughly six per prompt, above the three-to-five calibration, so overrun is the main delivery risk.

All five outcome tickets are admitted under FD-N, validated with the canonical ticket policy, and not started; Prompt 2 starts only on the founder's instruction.
Note of 2026-12-14: #278 and #274 have since shipped; the current state is in the architecture documents, starting with [automatic video production](../../architecture/video-autopilot.md).

| Prompt | Outcome ticket | Outcome | Reuses (partial delivery; these stay open for remaining scope) | Founder-side prerequisites |
|---|---|---|---|---|
| 1 | [#272](https://github.com/mk-global/creatorbrio/issues/272) | This architecture, decisions and tracked scope | #258, #264, #265 | |
| 2 | [#278](https://github.com/mk-global/creatorbrio/issues/278) | Run foundation: controller, fingerprinted step ledger with regeneration and verification steps, reconcile for person and AI edits alike, role-level model routing on the person's CLI, production-service authority, generated-media registration, budget ledger, 16:9 profile, walking skeleton | #78, #79, #80, #82, #85, #94 | |
| 3 | [#274](https://github.com/mk-global/creatorbrio/issues/274) | Grounded research into the dossier, independent verification, chaptered script, editorial review, pluggable narration (ElevenLabs and local), word-timed spine, captions; claim, line and section-level reuse | #86, #84, #105 | ElevenLabs paid key, narration budget, brand voice |
| 4 | [#275](https://github.com/mk-global/creatorbrio/issues/275) | Style bible, storyboard, materialization, camera motion, transitions, diagram, map, timeline and typography capabilities, NASA and Commons connectors with rights, representative prototype gate against the quality bar; scene-level reuse | #87, #81, #89, #107, #88, #80, #95, #93, #105 | Prototype budget; prototype judgment |
| 5 | [#276](https://github.com/mk-global/creatorbrio/issues/276) | Chapter-parallel long form, short form, music and sound, mix, full-film QA, readiness policy, packaging, targeted revision intake and explanation report, measured render reuse; render time target: under twice real time for the 15-minute 1080p master | #90, #81, #93, #94, #96 | Budget |
| 6 | [#277](https://github.com/mk-global/creatorbrio/issues/277) | Apollo 13 documentary and a short from one instruction each; three to four founder corrections across artifact types, one by hand; recovery; measured time, usage and reuse; stabilization | #96, #265 | Playback acceptance, dogfood budget |

A seventh prompt is allowed only for these technical contingencies, each with evidence:

- a 15-minute 1080p render exceeding the measured bound (target: under twice real time on the founder's Mac);
- ElevenLabs long-form continuity failing the listening check with no per-chapter workaround;
- archival retrieval precision for mission-specific scenes too low without a curated-library fallback.

A scope overrun is not a seventh-prompt trigger.
The ordered cut list is:

1. The local narration adapter moves to prompt 5 (moved, never dropped).
2. The short form moves to prompt 6.
3. Measured render reuse stays measurement only.

Anything beyond that is a founder decision.

**Amendment of 2026-12-14 (FD-S, FD-X).**
The source-driven slice ([#398](https://github.com/mk-global/creatorbrio/issues/398)) is delivered next, by two parallel implementation sessions rather than founder prompts.
The former Prompt 4 scope of #275 (archival and generated visuals), #276 and #277 follow it.

### 12.2 Reconciliation with existing work

| Existing item | Relationship to this slice |
|---|---|
| #258 program | Sequencing changed by FD-N: this slice runs next; #260-#264 stay planned and unchanged |
| #265 Create Studio, #137 Campaign C, #75 | This slice is a subset; characters, illustration consistency and the remaining workflow B tests stay with them, so no Create Studio release is claimed |
| #264 Edit Studio, #135, #136, #72, #83 | Not part of this slice; they reuse the run controller, ledger and authority later |
| #78 WS1 | Gains the production-service actor (the engine's `system` actor, narrowed), automatic advances and chapter grouping |
| #79 WS2, #80 WS3 | Gain generated-media registration and typed provenance |
| #81 WS4 | Gains storyboard materialization, camera motion, transitions and measured long renders |
| #82 WS5 | The controller reuses the durable job pattern; no generic job platform |
| #84 WS7 | Narration engine interface, ElevenLabs and local adapters |
| #85 WS8, #104 G8 | CLI runtime and role routing now; API-key and OpenAI-compatible runtimes in phase two (FD-O) |
| #86 WS9, #87 WS10 | Research bridge, script, storyboard |
| #88 WS11 | NASA and Commons connectors only |
| #89 WS12, #107 | Diagrams, maps, timelines, typography; characters (#108, G6 #102) excluded |
| #90 WS13 | Music, sound and mix |
| #93 WS16 | Deterministic QA battery, verification, critic, readiness policy |
| #94 WS17 | 16:9 and short profiles, package |
| #95 WS18, #109 | Style bible from the brand |
| #96 WS19 | Dogfood evidence for this slice only |
| #100 G4 | Off the critical path (FD-P); local quality qualification stays open |
| #105 G9 | ElevenLabs, local engine, NASA, Commons and image-service terms for what ships |
| #106 | Used only where the image service's licence is verified |
| #271 | Development agents for this repository; native subagents and skills belong there, not in the product |

## 13. Deviations from the approved specification

| Specification | Deviation | Status | Reason |
|---|---|---|---|
| Autopilot still asks a person to approve at storyboard, picture lock and delivery (07 §8, 04 §3) | Stages and scene production advance by recorded automatic advances under policy; delivery acceptance is the only human approval | Accepted with the plan (FD-R) | FD-R: no routine intermediate input; FD-H: an automatic advance is never an approval |
| Actors are person and agent (07 §6, Production API) | At the API the actors stay person and agent; the engine's unused `system` actor is narrowed to an in-process `production-service` | Accepted with the approved plan (FD-R); its run handling, resume and scene states are engineering decisions | Section 6 |
| Storyboard has no chapters (04 §2) | Additive chapter grouping of scenes and script sections | Engineering decision within the approved plan | Long-form structure, parallel chapter work, chapter-level invalidation |
| Narration is local (AT-B3; 08) | Pluggable: ElevenLabs or a local engine; AT-B3 stays satisfiable through the local adapter | ACCEPTED (FD-P) | FD-P |
| Provider-agnostic agents across runtimes (AT-X4) | CLI runtime only in this slice; others in phase two | ACCEPTED (FD-O) | FD-O |
| AD-13 and the content platform RFC ("unattended and hosted steps use API keys"); spec 08 §4 requires runs to be user-initiated | Person-started local production runs use the person's own CLI even though their steps run unsupervised; scheduled, background-triggered and hosted runs still need API keys | ACCEPTED (FD-O) | Founder decision 2026-11-30 |
| Edit agent over MCP tools (07 §7) | Schema-bound scoped proposals; no MCP surface in this slice | Engineering decision (the plan had a tool-using edit agent) | Simpler to validate and scope; the tool loop stays future work |
| Create Studio gates G4 and G6 precede the workflow | Neither is on this slice's critical path; this slice claims no Create Studio release | Engineering decision within the approved plan | A documentary needs no characters; narration is pluggable |

## 14. Product acceptance contract

The slice is accepted when prompt 6 records all of the following on the founder's Mac with real material.

| Criterion | Measure |
|---|---|
| One instruction, no routine input | Documentary and short each produced from one instruction; interventions counted, and only genuine blockers allowed; rights decisions the usage intent requires (for example crew imagery under personal intent) are asked once, batched before the final render, and counted |
| Duration | 12-15 minutes for the documentary; within the short profile's limit for the short |
| Factual grounding | Every factual narration line cites at least one claim assessed as supported; no unresolved material factual finding |
| Technical correctness | Deterministic QA passes: no unintended black or frozen segments, loudness and true peak at the profile's targets, A/V offset within one frame, captions matching narration, re-transcription matching the script |
| Creative quality | Quality-bar plan checks pass; no unresolved material creative finding; founder playback acceptance recorded |
| Rights | Every asset has typed provenance; no blocked asset, which includes any asset showing a real, identifiable person without a recorded rights or consent decision in a commercial or client production (spec 07 §4.2); credits complete; review flags decided, including those the same assets raise under personal usage intent |
| Editability | The production opens in the Studio; a hand edit and undo work; originals unchanged |
| Targeted revision | Three to four corrections across artifact types, one by hand; the explanation report shows unaffected work and valid review evidence reused, only dependent work regenerated and re-verified; the corrected video passes final validation |
| Recovery | A run interrupted mid-production resumes without repeating completed steps |
| Economics | Elapsed time, estimated model spend, narration characters and paid usage recorded for the original and each revision; no savings claimed without the measurement |

## 15. Exclusions

The slice excludes:

- characters and choreography;
- image-to-video models;
- footage editing;
- publishing and scheduling;
- hosted runtimes;
- API-key and OpenAI-compatible model runtimes (phase two);
- an MCP edit surface;
- new databases, queues, workflow engines or dashboards;
- renderer replacement;
- self-modifying instructions or rubrics.

Amended 2026-12-14 (FD-S): footage editing and source footage, including the people who appear in it, are in scope for the source-driven slice (#398).
Generated characters, choreography, image-to-video and every other exclusion above stand.

Feedback from corrections is recorded per run; improving instructions or rubrics from it is a reviewed engineering change, never automatic.
