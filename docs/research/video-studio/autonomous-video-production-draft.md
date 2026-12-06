# Autonomous video production in CreatorBrio — research draft

**Date:** 2026-11-30  
**Status:** DRAFT / non-normative research and design hypotheses. Not an ADR, approved product specification, or implementation authorization by itself.  
**Tracking:** #272 (Step 1), #265 (Create Studio), #264 (Edit Studio), #258 (product program), #68 / PR #67 (approved video specification).

## 1. Product outcome

A creator selects a configured brand and supplies one instruction, for example: “Create a 12–15 minute cinematic historical documentary about Apollo 13.” CreatorBrio independently plans, researches, verifies, writes, storyboards, produces, narrates, edits, renders, reviews and packages a video. The user should not need to manage agents or provide routine intermediate instructions. The output is a playable, editable CreatorBrio production with source evidence, rights/credits, captions, thumbnail, title, description and a concise quality/usage report. Publishing is explicitly excluded.

Support short-form (vertical), long-form (horizontal), script-first animation and footage-first editing/hybrid work through one shared production pipeline. Initial dogfood prioritizes topic-to-animated-documentary plus a real short smoke test; full footage-editing acceptance remains with Edit Studio unless explicitly admitted. Default creative decisions are autonomous within configured brand, provider, rights and spending policy. Escalate only genuine blockers, conflicts or unauthorized actions; never falsely claim completion.

## 2. Existing foundation and gap

Repository CLAUDE.md and README describe Next.js/React, local-first JSON storage, an existing Claude CLI design agent, structured research/Visual Director launch, brand data and a working manual Video Studio. The current video foundation includes:
- Production v2 schema, admission and typed revision-checked atomic change sets with undo/redo.
- Durable content-addressed production store and cross-process CAS journal; run decisions and recovery.
- Credential-scoped Production API, local human authority, paired browser sessions and per-run agent tokens.
- Immutable originals, media registry, ffprobe metadata and durable proxy jobs.
- Compiler, script-free overlays, sandboxed Chromium, FFmpeg cuts/mixes and verified export jobs. Current documentation identifies an Instagram export profile; long-form support and arbitrary animation capability must be verified, not assumed.
- Current API documentation says agents are refused direct media import and render requests. Preserve that boundary: if autonomy needs these actions, design narrow trusted application-service commands with explicit job authority and validation, not broad agent privilege or human key reuse.

Read the approved spec in spec/ (PR #67), roadmap and current workstreams before deciding implementation. #264 and #265 already own related outcomes; #85–#87 cover provider/agents, research/script and storyboard; #81/#84/#89/#90/#93/#94/#96 and campaigns #135–#137 are relevant. Reconcile actual code and ticket states, not issue titles. No competing timeline, media store, provider gateway or render engine. Do not assume personal CLI workflows are portable product runtime. The product is local-first and open source; no required paid provider, proprietary subscription assumption or private operating infrastructure.

## 3. Research and lessons

Research leads from prior design discussions, to be independently revalidated at activation. These are discovery references, not audited or executed dependencies. Verify current URLs, inspect actual configuration/source, pin revisions, check licenses and provider terms, record evidence and limitations. Discard stale/unavailable examples. No automatic installation.

| Source | Pattern to evaluate |
| --- | --- |
| https://www.anthropic.com/research/building-effective-agents | Orchestrator-workers, evaluator-optimizer, simpler workflows before autonomy |
| https://code.claude.com/docs/en/sub-agents | Scoped role instructions, context, tools, model selection and delegation |
| https://code.claude.com/docs/en/skills | Repeatable procedures and reusable renderer knowledge |
| https://code.claude.com/docs/en/settings | Effective permissions and inheritance |
| https://code.claude.com/docs/en/workflows | Candidate native workflow orchestration; verify availability, nesting, resume and programmatic use in installed version |
| https://www.remotion.dev/docs/agents/skills | Renderer-specific skills rather than agents per operation |
| https://github.com/coulditbecoley/claude-video-editing-skills | Long/short creator workflows, taste, transcript and review |
| https://github.com/Melvynx/video-agent-skills | Script/edit/render and repurposing skills |
| https://github.com/sunithvs/video-agent-skill | Format-specific editing profiles |
| https://github.com/gadirlabs/video-editor | Take selection, frame review, final transcription |
| https://github.com/ceykolov/claude-video-editing-skills | Timestamped edit plans and interchange |
| https://github.com/mhnadali/mh-video-editor-skill | Agent/skill separation, cached renders, QA |
| https://github.com/harperaa/YouTube-Editor | HyperFrames editing approach |
| https://github.com/heygen-com/hyperframes | Alternative renderer capability research only |
| https://github.com/imtamiliniyan/claude-video-skills | Transcript-driven editing and short/long workflows |
| https://github.com/salomonMuriel/media-production-skills | Director, script, voice and visual/audio roles |
| https://github.com/hassancs91/claude-youtube-editor | Talking-head production and packaging |
| https://github.com/sub-level/marketing-videos | Per-film compositions and visual review |
| https://github.com/DojoCodingLabs/remotion-superpowers | Renderer skills and review loops |
| https://github.com/ZetaZeroHub/agentic-video-foundry | Multi-stage audiovisual pipeline research |

Working hypotheses: separate creative judgment from deterministic execution; use structured artifacts instead of enormous conversational handoffs; use distinct reviews at material risk points, not a reviewer agent for every minor task; split long-form work into chapters while maintaining one canonical timeline and shared visual continuity; benchmark aggregate usage rather than mistaking smaller parent context for savings. Context isolation is not OS or credential isolation. No claim that public examples are production-grade.

## 4. Candidate architecture

One user-facing command or product action -> Executive Producer (creative decisions, production brief) + bounded workflow controller (enforce stages, dependencies, permissions, budgets, cancellation, checkpoints) -> editorial -> visual planning -> prototype -> chapter production -> final QA -> packaging.

Evaluate native Claude Code workflows/subagents where supported for local authoring and execution; do not hard-wire application behavior to undocumented CLI features or invent a new general-purpose agent platform. Prefer existing application job/run and provider abstractions. If native orchestration does not fit product constraints, implement only the smallest domain-specific stage controller within existing architecture, with supported provider paths. Validate current model, CLI version, account terms and deployment compatibility. Workflow semantics and canonical production artifacts must not depend on conversational history.

Candidate persistent roles (not a required count):
| Role | Inputs -> outputs |
| --- | --- |
| Executive Producer | User brief + brand -> normalized production contract, decisions |
| Audience Strategist | Topic or discovery brief -> audience angle, candidate topics if requested |
| Researcher | Brief -> source-linked evidence ledger |
| Fact-checker | Claims + sources -> verified claims, contradictions, uncertainty |
| Scriptwriter | Evidence + brief -> narration script, chapters |
| Editorial Reviewer | Script + evidence -> structured actionable defects |
| Creative Director / storyboard | Approved script -> visual bible, shot/scene plan, continuity |
| Chapter Producer | Assigned chapter + timing/assets -> scoped editable timeline changes, preview |
| Creative Reviewer | Actual media evidence -> timestamped defects, verdict with limitations |
| Packaging Specialist | Finished story/media + brand -> thumbnail candidates, title, description, chapters |

Reuse reviewer roles for topic and thumbnail assessment with fresh context; do not create separate permanent roles per chapter, transition or music cue. Temporary workers may handle chapters or bounded research in parallel. Start with maximum two delegated levels, two or three chapter workers, two correction attempts per stage as benchmark defaults, not universal constants. Keep parent context to job state, decision summaries and artifact pointers; give each worker only necessary inputs plus mandatory constraints. Reviewers should not edit the work they approve; software gates and independent engineering review remain distinct.

Skills/tools: TTS, transcription/alignment, audio cleanup, music/SFX selection and mix, media sourcing, animation component guidance, caption generation, rendering, encoding, technical checks, packaging and optional long-to-short repurposing. Use deterministic operations whenever possible; agents decide creative choices, not frame rate, hash calculation or file validation.

Model routing: logical roles (deep reasoning, creative writing, research, implementation, fast classification, vision review, local processing) resolved to supported configured providers/models; record actual versions and cost. Use capable writing/reasoning and multimodal review where quality warrants, faster models for simple tasks, dedicated TTS/ASR/image tools and local processing where appropriate. No new generic gateway if existing abstraction suffices, no forced provider, no assumed free or unlimited access. Benchmark real quality, aggregate tokens, cost and latency.

## 5. Production flow and handoffs

1. Normalize brief and lock per-run brand/format/duration, audience, required deliverables, rights, voice, tool and budget policies. Select topic only if user requested discovery; otherwise choose narrative angle without changing subject.
2. Research primary sources, record claims and citations, independently verify material facts; resolve or omit unsupported claims and quotes. Preserve user-approved script unless authorized to edit it.
3. Write master narration and chapter map; editorial reviewer tests narrative tension, coherence, repetition, accuracy and runtime against target. Correct before costly generation.
4. Establish a visual bible with reusable character/object/environment assets, typography, palette, diagram style, historical representation and continuity. Storyboard maps narration to scene IDs and expected visual beats; generate/align narration and exact timings.
5. Render representative short prototype with representative narration, animation, typography, transitions and audio. Creative review gates expansion; no routine founder approval needed within policy.
6. Produce chapters using bounded parallel workers and scoped typed change sets. Avoid conflicting writes, use base revisions and explicit ownership. Reuse common assets and canonical timeline. Review actual chapter frames and audio evidence; route defects to owner.
7. Assemble, mix, subtitle and render final master; validate actual export for duration, format, sync, loudness/peak, missing or black frames, caption legibility, safe zones, rights and continuity as supported. Inspect final transitions and whole-story coherence. Packaging reviewer checks thumbnail/title fit, accuracy and misleading claims.
8. Deliver editable production, MP4, captions, thumbnail, metadata, source/rights record, quality verdict, unresolved limitations, usage and cost. No auto-publish.

Short profile: 9:16, early hook, single arc, concise pacing, mobile safe zones and readable captions. Long profile: 16:9, chapters, continuity ledger, narrative pacing, selective chapter preview/rerender and final assembly. Talking head: transcript-based take/cut decisions, preserve originals, B-roll, graphics and approved edit policy. Animated: scene plan, reusable compositions, consistent visuals and narration-driven timing. Hybrid uses same canonical timeline.

## 6. Recovery, safety and quality

Persist run stages and artifacts using existing job/store mechanisms. A small machine-readable brief and stage manifest may supplement but never replace Production v2. Stable IDs, input hashes, versions, dependencies, output digests and terminal status support restart/resume and selective invalidation. Verify hashes and current revision before reuse. Thumbnail change invalidates packaging only; chapter visuals invalidate chapter and dependent assembly; corrected narration invalidates affected timing and dependent scenes; voice change may invalidate all timings. Do not promise chapter caching until actual renderer supports it.

Budget and failure controls: explicit per-production token/cost/paid media limits, concurrency, time/turn limits, cancellation and bounded retries; enforce through controller or tool wrappers wherever possible. Record unobservable usage honestly. Fail closed on missing mandatory approval, rights, permissions or unverifiable required output. Save partial work and report blocker; never lower rubric silently. Use narrowly scoped agent credentials and typed APIs; no broad shell or network permissions, no raw secret exposure, no untrusted media/instructions execution, no human authority reuse. Validate third-party assets, licensing, attribution, consent, privacy and provider terms, including commercial redistribution. No automatic publication.

Creative evaluation must inspect actual rendered artifacts: sampled frames/contact sheets, transcript, timestamps, audio metrics and supported audio/video capabilities; declare coverage limits, never claim full viewing if unavailable. Technical checks cannot prove creative quality. Human final playback is dogfood acceptance, not a mandatory intermediate checkpoint. Use approved/rejected reference clips and clear rubric; score evidence-linked findings and repair material issues, not endless subjective polishing. Keep research/QA separate contexts and compare review verdicts against actual output.

## 7. Learning and evaluation

Collect founder corrections, approved/rejected examples, runtime, total tokens and costs, manual interventions, failure rates and quality defects per run. After publication, permissioned CTR, retention and watch-time data can inform later learning work; distinguish confounders and small samples. V1 records feedback and proposes reviewed improvements only; no autonomous rewriting of brand, agent instructions, quality criteria or code. No speculative vector DB, dashboard, event bus, hosted rendering, custom general-purpose runtime, new renderer, self-modifying agents or automatic publishing.

## 8. Delivery target and acceptance

Proposed **five founder prompts** for a usable CreatorBrio vertical slice (not all Video Studio workstreams or public release). One tracked outcome per prompt; reconcile existing issues before creating new ones. Existing product roadmap gates remain binding; obtain explicit sequencing authorization if the focused video slice conflicts with prior approved dependencies. No arbitrary quality cuts to fit count.

1. #272 — Refresh research, inventory runtime, reconcile #258/#264/#265 and approved spec, decide architecture, dependency scope and acceptance, map existing tickets and admit missing work only. Record deviations with evidence. No speculative implementation.
2. Operational production foundation — single instruction enters CreatorBrio, resolves brand/profile, creates persisted bounded run, supported model routing and scoped agent/tool handoffs; verify cancellation/recovery and authority. Reuse existing job/production infrastructure.
3. Editorial and creative planning — autonomous source/claims/script review, visual bible, storyboard, voice/timing and representative prototype; real evidence and typed integration.
4. End-to-end media execution — chapter/scene production, short and long format rendering, selective revisions, final creative/technical/rights gates and packaging through canonical editable timeline. Test real small fixture, not synthetic-only claims.
5. Dogfood and stabilization — from one input produce a real 12–15 minute Apollo 13 documentary (configured brand) plus real short-format smoke test; demonstrate in CreatorBrio, editable production, targeted revision, interrupted-run recovery, actual playback, rights/source/cost report. Record gaps; close only satisfied tickets. Public release and complete Edit Studio remain separate.

Step 1 must establish whether five prompts are realistic after auditing existing capabilities, especially narration, animation, rights and horizontal rendering. If not, explicitly identify critical blockers and revised count rather than hide expansion. A prompt can own multiple pre-existing small PRs under one admitted outcome. Use existing governance, independent exact-head review and CI; no manual bypass. The draft guides engineering judgment; a better approach supported by current evidence is welcome, but authoritative constraints and product scope changes require normal approval.

## 9. Success criteria

A configured user can initiate the documentary with one instruction, no routine follow-up or operator orchestration, and receive a playable 12–15 minute artifact and editable CreatorBrio project with packaging, evidence and rights. Demonstrate a real short, targeted regeneration without unnecessary rework, interruption recovery, and bounded spend. Report elapsed time, all-agent usage where observable, number of interventions, technical/creative defects and human playback verdict. Missing capabilities are not silently marked complete. No promise of guaranteed creative quality, savings or production completion until tested.
