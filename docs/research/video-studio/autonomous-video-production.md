# Autonomous video production in CreatorBrio

**Date:** 2026-11-30
**Issue:** [#272](https://github.com/mk-global/creatorbrio/issues/272), Step 1 of the autonomous video slice under Create Studio [#265](https://github.com/mk-global/creatorbrio/issues/265) and the product program [#258](https://github.com/mk-global/creatorbrio/issues/258).
**Source:** the founder's research draft in [PR #273](https://github.com/mk-global/creatorbrio/pull/273), revised here against the code on `main`, the approved [Video Studio specification](spec/README.md) and the research refresh in [evidence E9](evidence/e9-autonomous-production-research.md).
**Status:** the implementation architecture for the slice.
Nothing described here is implemented yet; the [current-state section](#3-what-exists-today) says what is.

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

## 3. What exists today

Verified against the code on `main` (`c4c48f2`) on 2026-11-30.

| Capability | State | Evidence |
|---|---|---|
| Production document | **Rich schema** | `src/types/production.ts` models brief, research dossier and claims, script lines with claim links and delivery, storyboard scenes (visual plans with Ken Burns and scene-spec layers, slots, audio plans, realization fingerprints), timeline, voice and deliverables; 1920x1080 is an admitted canvas; durations up to 4 hours (`src/lib/video/production/time.ts`) |
| Change sets and history | **Works** | 42 typed operations, revision checks, undo and redo, agent runs kept or discarded as one unit, scope guards (`src/lib/video/production/changes/`) |
| Durable store | **Works** | Immutable journal, content-addressed documents, cross-process compare-and-swap, recovery (`src/lib/video/production/store/`) |
| Agent authority | **Works, unused** | Agents may read their production and post change sets inside a run; `setStage`, `removeMedia`, `setSceneRealization` and person-only scene statuses are refused (`changes/engine.ts`); preview, media and render routes are person-only (`api/*-handlers.ts`); nothing starts an agent run today |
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
| D1 | A deterministic `ProductionRun` controller owns stages, dependencies, budgets, concurrency, checkpoints, cancel, resume and invalidation | ENGINEERING DECISION | An Executive Producer model orchestrating other agents: non-deterministic, about 15 times the tokens, state lost with the conversation | E9 1.1; AD-09; the shipped research run |
| D2 | Claude Code workflows, subagents and skills are development tools, not product runtime | ENGINEERING DECISION | Workflows as the run engine: run state lives in a CLI session folder, does not continue after exit, takes no mid-run input; CreatorBrio's isolation disables skill and subagent discovery | E9 1.2 |
| D3 | Five model roles from spec 07: story director, researcher, scene author, visual critic, edit agent; every task is a bounded, stateless, schema-bound call | ENGINEERING DECISION | Ten persistent roles from the draft; long tool-using agent sessions | Spec 07 §7; E9 1.1 |
| D4 | Models propose, the server disposes: role output is a JSON proposal that the server validates and commits as change sets | ENGINEERING DECISION | Agents holding tokens, shells or direct API access | Spec 07 §6; FD-H |
| D5 | A narrow `production-service` actor, used in process by the controller | SPEC AMENDMENT | Reusing the person's authority, or widening agent tokens | Section 6 |
| D6 | Role-level model routing through the `ModelRuntime` seam; the person's own Claude CLI only in this slice | ACCEPTED (FD-O, FD-R) | Agent SDK (API-key products, "All rights reserved"); API runtime now | E9 1.3 |
| D7 | Pluggable narration: ElevenLabs and a local engine behind one interface, with an installation, brand and production hierarchy | ACCEPTED (FD-P) | ElevenLabs only; local only | E9 5 |
| D8 | Reuse and invalidation by a fingerprinted step ledger keyed on content, never on who made a change; selective regeneration and selective verification are separate | ENGINEERING DECISION under FD-R | An explicit hand-maintained dependency graph; a separate revision system | Section 7 |
| D9 | Hard gates are deterministic checks on the real rendered file; model findings are structured, and the controller enforces the readiness policy on them | ENGINEERING DECISION under FD-R | Trusting a model's overall verdict; technical checks alone | E9 2 |
| D10 | Factual verification runs in a fresh context that sees only the claim and its cited passages, and judges support, not just presence | ACCEPTED (FD-R) | Quote matching alone | E9 4 (no public pipeline grounds claims) |
| D11 | A representative prototype gates long-form spend, against a measurable visual quality bar | ACCEPTED (FD-R) | Producing every chapter, then reviewing | Section 8.3 |
| D12 | Keep the existing script-free overlay renderer and FFmpeg; extend capabilities | ENGINEERING DECISION | Remotion (company licence for automated pipelines); HyperFrames (GSAP terms) | E9 3; G1 |
| D13 | Archival media from NASA and Wikimedia Commons with typed provenance, licence policy and review flags | ENGINEERING DECISION | Generated imagery for historical events | E9 6 |
| D14 | No characters, choreography, image-to-video, footage editing, auto-publish or hosted runtime in this slice | ENGINEERING DECISION | | Section 12 |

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
It never holds editorial state of its own: the canonical production document holds the brief, dossier, script, storyboard, timeline, voice and review state, and the media registry holds every asset.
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
- **Checkpoints:** every completed step is a checkpoint, and every stage boundary closes its agent run and adds an automatic label, so a person can undo or restore any stage.
- **Cancel:** stops new steps, lets a running model call end at its own time limit, cancels jobs, and leaves the ledger consistent.
- **Resume:** after a restart, steps recorded as running are re-evaluated; their outputs are reused only when present and digest-verified.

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
  - The controller passes it explicitly (`--model`, `--effort`) and clears environment overrides such as `ANTHROPIC_MODEL` and `CLAUDE_CODE_EFFORT_LEVEL` in the child, because they override flags.
  - The actual model and cost are recorded on every step.
  - Changing a role's model applies to steps that run afterwards; it does not by itself invalidate completed work ([section 7.2](#72-fingerprints)).
- **Runtime:** only `claude-code-cli` ships in this slice, as the person's own signed-in, unmodified CLI started by the person's own action (FD-O, AD-13, [spec 08 §4](spec/08-licensing-and-commercial.md#4-ai-providers-and-terms)).
  - The interface keeps the spec's `ModelRuntime` shape, so the API-key runtime (phase two, #85 and #104) and an OpenAI-compatible runtime add adapters without changing workflow code.
  - Every isolation flag stays explicit, because the CLI's `-p` defaults are changing (E9 1.2).

### 5.4 Proposals and change sets

- A role never writes; it returns a proposal in its schema.
- The server validates it (schema, referenced IDs exist, scope, invariants, rights policy), translates it into typed operations, and commits it as a change set inside the stage's agent run, attributed to the role and the run.
- Admission and scope guards in the change-set engine apply unchanged.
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
| 9 | Sourcing | Scene slots | Selected assets with typed provenance | Connectors, optional image service; claim-aware selection with abstention | Rights policy passes or review flag recorded |
| 10 | Materialization | Scenes, assets | Owned timeline clips, realization fingerprints | Deterministic materializer | Compiler admits the plan |
| 11 | Prototype (first run) | Hook and one chapter | Preview render, findings | Renderer, QA, visual critic | Readiness policy on the prototype |
| 12 | Chapter production | Remaining chapters | Clips, chapter previews, findings | Stages 8-10 per chapter, two or three in parallel | Readiness policy per chapter and boundary |
| 13 | Assembly and mix | Timeline, music cues | Final mix and render | Music and sound selection, ducking, loudness, render | Render verifier |
| 14 | Final validation | Final MP4, script, claims, rights | QA report, findings | Deterministic QA battery; structure and boundary review | Readiness policy |
| 15 | Packaging | Final film, brief, brand | Thumbnails, title, description, chapters, credits, sources, rights, usage and cost | Story director, renderer, visual critic | Packaging findings resolved; flags recorded |
| 16 | Delivery | Package | Production stage `delivered` after the person accepts | Person playback | The only human approval |

The short-form instruction runs the same stages with the 9:16 profile and a short structure (one arc, early hook, mobile safe zones).

## 6. Authority

Autonomy needs actions that today only a person may take.
Giving the controller the person's authority would let any defect act as the person, which FD-H and the draft both forbid.
Instead, a narrow `production-service` actor is added (SPEC AMENDMENT).
It is used only in process by the controller, has no HTTP credential, and can do exactly what this table grants.

| Action | Today | In an autonomous run |
|---|---|---|
| Create a production | Person | Person: the instruction is the person's request |
| Begin, keep and label its own stage runs | Person | production-service, for runs it started; labels are prefixed `auto:` (ENGINEERING DECISION) |
| Commit validated role proposals | Agent run token | production-service, attributed to the role and run |
| `setStage` | Person only | production-service, only when the stage's exit policy passes, recorded as an **automatic advance** |
| Advance scenes through production states | Person for `approved` and `final` | production-service moves scenes to `producing` and `realized` under the autopilot policy with an automatic-advance record (ENGINEERING DECISION); `approved`, `final`, `rejected` and `locked` stay person-only |
| Approve the script | Person only | Person only; under autopilot the script advances by an automatic advance and keeps its `draft` status |
| `setSceneRealization` | Person only | production-service, after deterministic materialization |
| Register generated or sourced media | Impossible | production-service, into a managed area of the data folder separate from person imports, with typed provenance |
| Request preview and render | Person | production-service, for its runs; downloads stay person-only |
| Undo, redo, restore, recover, discard a run | Person | Person only |
| Remove media or change originals | Person | Person only; originals stay immutable |
| Decide a rights review flag | Person | Person only |
| Accept delivery, publish | Person | Person only; publishing is out of scope |

- An **automatic advance** records:
  - the policy that allowed it;
  - the run;
  - the fingerprints of the evidence it relied on: findings, QA reports, rights state.
- It is never an `Approval`, and no screen presents it as one.
- A scene a person has commented on or edited by hand is never advanced or regenerated without that person's explicit request.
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
- Prompt and model versions are recorded on every step but are not part of the fingerprint (ENGINEERING DECISION).
  Otherwise any instruction tweak or model change would discard all completed work.
  A person can force a stage to re-run when they want new model output.
- **Rubric versions are part of every review fingerprint**, so changing the acceptance criteria re-verifies.
- A step is reused only when a succeeded record has the same fingerprint and every output it names still exists with the recorded digest.
- Downstream invalidation follows automatically, because a regenerated upstream output has a new digest, which changes every consumer's fingerprint.
- Records are kept per fingerprint, not only the latest, so after an undo or an `auto:` label restore the earlier artifacts and review evidence match again instead of being redone.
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
- Realization fingerprints and the `diverged` flag are **scene-relative** (ENGINEERING DECISION): they cover a scene's own clips relative to the scene's start, not its absolute timeline position.
  A timing ripple from an earlier change therefore moves later scenes without marking them hand-edited or invalidating their review evidence; the schema already stores both fields, and nothing computes them yet, so #278 defines and tests this.

### 7.5 Turning a correction into targets

1. The person writes corrections, optionally anchored to a time in the video, a scene or a package field.
2. The story director's revision-planner task returns typed targets: claim, script line or section, scene, asset slot, music cue or package field, each with an instruction.
3. The server checks every target exists and shows the declared targets before anything changes (AT-X1).
4. The right role proposes the edit for each target within a scoped run; the change-set engine's scope guards refuse anything outside the targets.
5. Reconcile runs.
6. The person can discard the revision run as one unit.

### 7.6 Impact by artifact type

| Change | Regenerated | Re-verified | Reused |
|---|---|---|---|
| Thumbnail or title | That packaging artifact | Packaging review | Film, renders, every other review |
| One scene's visuals or animation | That scene's realization and preview; final assembly and render | That scene's creative review, its two boundary reviews, final deterministic QA | Research, script, narration, other scenes and their reviews |
| One narration line | That section's narration; timing ripple in its chapter; affected scene realizations; final render | Narration check for the section, affected scene reviews and boundaries, final QA | Other chapters' narration and reviews |
| One historical statement | The claim's verification; citing lines; their narration; dependent scenes; final render | That claim, editorial review of the touched sections, affected scene reviews, final QA and claims gate | Unrelated claims and chapters |
| Background music | That cue and the film mix; final render | Mix and loudness checks, final QA | All picture work and its reviews |
| Narration voice or engine | All narration and timing (a stage-level change); all realizations whose timing moved; final render | Every timing-dependent review | Research, script, verification, style bible |

- Integration boundaries are never skipped: whenever a scene changes, the reviews of its boundaries and the mandatory final validation run again.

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
- Sensitive or unsupported material claims block readiness until removed or corrected.

### 8.2 Technical validation (deterministic, on the actual files)

- Profile conformance, frame count and duration (existing verifier).
- Black, freeze and flash detection across the whole film; silence and clipping; EBU R128 loudness and true peak; audio and video stream durations.
- Re-transcription of the rendered narration with the installed whisper.cpp, diffed against the script to catch skipped, repeated or mangled words.
- Caption checks: words match the narration, reading speed, size and contrast, safe zones.
- Rights gate: no blocked asset, credits complete, review flags decided by a person or the asset removed.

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
- **Configuration hierarchy:**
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
- **No real voices:** no voice of a real person, living or dead, is ever synthesized or cloned.
  Historical mission audio, which is public domain, is a separate archival asset with publicity flags.

## 10. Sourcing and rights

- Every asset gets typed provenance:
  - source;
  - source ID and URL;
  - licence;
  - creator and attribution text;
  - retrieval time;
  - raw rights metadata;
  - for generated media, the generator, model, plan and input hash.
- The licence policy follows the roadmap's defaults: public domain, CC0 and CC BY allowed; CC BY-SA review only; non-commercial and no-derivatives excluded from commercial productions.
- **NASA:** imagery is public domain in the United States, but insignia, implied endorsement and identifiable people carry limits, and its API has no rights field.
  - Candidates showing insignia or identifiable people, or crediting a third party, get review flags.
  - Thumbnails are held to the strictest reading.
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
  A person can also restore any `auto:` stage label through the existing history.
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

All five outcome tickets are admitted under FD-N, validated with the canonical ticket policy, and not started; Prompt 2 starts only on the founder's instruction.

| Prompt | Outcome ticket | Outcome | Reuses (partial delivery; these stay open for remaining scope) | Founder-side prerequisites |
|---|---|---|---|---|
| 1 | [#272](https://github.com/mk-global/creatorbrio/issues/272) | This architecture, decisions and tracked scope | #258, #264, #265 | |
| 2 | [#278](https://github.com/mk-global/creatorbrio/issues/278) | Run foundation: controller, fingerprinted step ledger with regeneration and verification steps, reconcile for person and AI edits alike, role-level model routing on the person's CLI, production-service authority, generated-media registration, budget ledger, 16:9 profile, walking skeleton | #78, #79, #80, #82, #85, #94 | |
| 3 | [#274](https://github.com/mk-global/creatorbrio/issues/274) | Grounded research into the dossier, independent verification, chaptered script, editorial review, pluggable narration (ElevenLabs and local), word-timed spine, captions; claim, line and section-level reuse | #86, #84, #105 | ElevenLabs paid key, narration budget, brand voice |
| 4 | [#275](https://github.com/mk-global/creatorbrio/issues/275) | Style bible, storyboard, materialization, camera motion, transitions, diagram, map, timeline and typography capabilities, NASA and Commons connectors with rights, representative prototype gate against the quality bar; scene-level reuse | #87, #81, #89, #107, #88, #80, #95, #93, #105 | Prototype budget; prototype judgment |
| 5 | [#276](https://github.com/mk-global/creatorbrio/issues/276) | Chapter-parallel long form, short form, music and sound, mix, full-film QA, readiness policy, packaging, targeted revision intake and explanation report, measured render reuse | #90, #81, #93, #94, #96 | Budget |
| 6 | [#277](https://github.com/mk-global/creatorbrio/issues/277) | Apollo 13 documentary and a short from one instruction each; three to four founder corrections across artifact types, one by hand; recovery; measured time, usage and reuse; stabilization | #96, #265 | Playback acceptance, dogfood budget |

A seventh prompt is allowed only for these technical contingencies, each with evidence:

- a 15-minute 1080p render exceeding the measured bound (target: under twice real time on the founder's Mac);
- ElevenLabs long-form continuity failing the listening check with no per-chapter workaround;
- archival retrieval precision for mission-specific scenes too low without a curated-library fallback.

If prompt 3 overruns, its local narration adapter moves to prompt 5; it is never dropped.

### 12.2 Reconciliation with existing work

| Existing item | Relationship to this slice |
|---|---|
| #258 program | Sequencing changed by FD-N: this slice runs next; #260-#264 stay planned and unchanged |
| #265 Create Studio, #137 Campaign C, #75 | This slice is a subset; characters, illustration consistency and the remaining workflow B tests stay with them, so no Create Studio release is claimed |
| #264 Edit Studio, #135, #136, #72, #83 | Not part of this slice; they reuse the run controller, ledger and authority later |
| #78 WS1 | Gains the production-service actor, automatic advances and chapter grouping |
| #79 WS2, #80 WS3 | Gain generated-media registration and typed provenance |
| #81 WS4 | Gains storyboard materialization, camera motion, transitions, 16:9 and measured long renders |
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
| Actors are person and agent (07 §6, Production API) | A third, narrower in-process actor, `production-service` | Accepted with the plan; keeping and labelling its own runs and scene production states are engineering decisions | Section 6 |
| Storyboard has no chapters (04 §2) | Additive chapter grouping of scenes and script sections | Accepted with the plan | Long-form structure, parallel chapter work, chapter-level invalidation |
| Narration is local (AT-B3; 08) | Pluggable: ElevenLabs or a local engine; AT-B3 stays satisfiable through the local adapter | ACCEPTED (FD-P) | FD-P |
| Provider-agnostic agents across runtimes (AT-X4) | CLI runtime only in this slice; others in phase two | ACCEPTED (FD-O) | FD-O |
| Edit agent over MCP tools (07 §7) | Schema-bound scoped proposals; no MCP surface in this slice | Engineering decision (the plan had a tool-using edit agent) | Simpler to validate and scope; the tool loop stays future work |
| Create Studio gates G4 and G6 precede the workflow | Neither is on this slice's critical path; this slice claims no Create Studio release | Accepted with the plan | A documentary needs no characters; narration is pluggable |

## 14. Product acceptance contract

The slice is accepted when prompt 6 records all of the following on the founder's Mac with real material.

| Criterion | Measure |
|---|---|
| One instruction, no routine input | Documentary and short each produced from one instruction; interventions counted, and only genuine blockers allowed |
| Duration | 12-15 minutes for the documentary; within the short profile's limit for the short |
| Factual grounding | Every factual narration line cites at least one claim assessed as supported; no unresolved material factual finding |
| Technical correctness | Deterministic QA passes: no unintended black or frozen segments, loudness and true peak at the profile's targets, A/V offset within one frame, captions matching narration, re-transcription matching the script |
| Creative quality | Quality-bar plan checks pass; no unresolved material creative finding; founder playback acceptance recorded |
| Rights | Every asset has typed provenance; no blocked asset; credits complete; review flags decided |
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

Feedback from corrections is recorded per run; improving instructions or rubrics from it is a reviewed engineering change, never automatic.
