# Automatic production

Automatic production turns one instruction, a brand and a format into a finished, verified video with no further input ([#278](https://github.com/mk-global/creatorbrio/issues/278), controller [#283](https://github.com/mk-global/creatorbrio/issues/283)).

> Since [#622](https://github.com/mk-global/creatorbrio/issues/622) the Studio starts new videos with [Claude as their maker](video-director.md).
> What is here keeps the videos made before, and `POST /api/video/autopilot` still starts one.

This page describes the run controller, its step ledger, how it decides what to run, and how to recover a run.
The architecture it implements is `docs/research/video-studio/autonomous-video-production.md`.

What ships today is the walking skeleton: a silent explainer of three to six title cards, each with one caption line, on a background generated from the brand's colours.
Research (#343) runs first in a `narrated` run, and within a narration budget the person sets each scene of it is narrated and captioned from its words ([Narration](#narration), #348); music and sourcing are later prompts of #278's six.

## Parts

| Part | Responsibility | Where |
|---|---|---|
| Controller | One per data directory; owns each production's run: start, stop, resume, continue, budget; schedules reconcile passes | `src/lib/video/autopilot/controller.ts` |
| Pass | One reconcile: decides which steps still hold, runs the rest, commits in short service runs | `src/lib/video/autopilot/pass.ts` |
| Production-service | The narrow in-process authority the pass commits through; never reachable over HTTP | `src/lib/video/autopilot/service.ts` |
| Step ledger | The run record, one record per step fingerprint, model attempts and reports | `src/lib/video/autopilot/ledger.ts` |
| Fingerprints | Which inputs a step read, without server stamps | `src/lib/video/autopilot/fingerprint.ts` |
| Model runtime | The one model call, through the person's Claude CLI with a pinned model, effort and cap | `src/lib/video/autopilot/runtime.ts` |
| Steps | Research, claim verification, the outline, narration and its check, the background, realizing and laying out scenes, the checks | `research.ts`, `source-research.ts`, `find-footage.ts`, `seen.ts`, `verification.ts`, `outline.ts`, `narration.ts`, `narration-check.ts`, `materialize.ts`, `checks.ts` |
| Source text | The text of each research source, content-addressed beside the production | `src/lib/video/autopilot/source-files.ts` |

## Steps

| Step | Kind | Reads | Produces |
|---|---|---|---|
| `research` (narrated runs only) | web search, page reading and model (`researcher`); for a run made from a source collection, the collection's transcripts instead | the instruction, the links in it and the brief's questions; for a collection, the instruction, the questions and the collection's research documents with their scene summaries | sources and claims with quoted evidence in the research dossier, in one change set, and each cited page's or document's text as a side file; see [Research](#research) |
| `idea` and `treatment` (runs made from a source collection with watched videos, started since #585) | model (`director.treatment`, twice) | the instruction, the playbook and what every watched video is about, then the chosen idea and the moments its searches propose | the idea the video argues and the chain of events that tells it, whose moments are the footage research reads; see [The idea and the treatment](#the-idea-and-the-treatment) |
| `find-footage` (runs made from a source collection too long to read whole, started before #585) | model (`footage.editor`, twice) | the instruction, the questions and what every watched video is about, then the moments the searches propose; its answers are kept for the instruction, the questions, the collection, its chosen media, the playbook and the prompt version | the moments research reads, the most important first; see [Finding what to research](#finding-what-to-research) |
| `verify-claim` (per claim, narrated runs only) | model (`verifier`), or deterministic | the claim's content basis (its text, sources, evidence and their stored text), the prompt and rubric versions | the claim's verdict, reason and quote check, through the service-only verdict operation; see [Claim verification](#claim-verification) |
| `script` (narrated runs only) | model (`director.script`) | the brief, its target length, the format, the brand name, the claims that may be narrated and the voice's measured rate ([Length](#length)); for a run made from a source collection, also each claim's evidence quotes and where each resolves in the collection's transcript now | the chaptered script with its hooks, and one title-card scene per section titled by its chapter, in one change set; a source script's dialogue sections hold quoted lines anchored to the footage, which the change set registers as a-roll; see [Script](#script) |
| `review-story` and `rewrite-story` (runs made from a source collection only) | model (`critic.editorial`, then `director.script`) | the draft of the source script, before it is committed; the brief and the claims are read as context | advice about the story as a whole, kept with the step, and at most one rewrite of the draft, which is what is then committed; see [The story as a whole](#the-story-as-a-whole) |
| `revise-line` (per line, narrated runs only) | model (`director.script`) | the line, its neighbours, what the claims it cites say now and the claims it may cite; for a run made from a source collection, also each of those observations' quotes in the transcript windows the verifier reads them in, under a prompt version of its own (#482) | that one line rewritten, in a change set scoped to the line and its scene; only after a claim it cites changed, and never for a line a person edited or in a scene they locked |
| `review-chapter` (per chapter, narrated runs only) | model (`critic.editorial`) | the lines automatic production wrote in the chapter, the titles it set on its scenes, the chapter's own title and the claims those lines cite, whether any claim assessed as supported may be cited at all, the rubric and prompt versions, and for a run made from a source collection the transcript windows of the observations those lines cite (#482) and the chapter's quoted lines, in place as the film's own words, never judged (#485); the brief, the neighbouring lines, the earlier chapters' lines and the chapter's earlier repair rounds are read as context only, and in a run that only corrects everything the viewer has met (#580) | findings against the editorial rubric, kept in the step ledger; see [Editorial review](#editorial-review) |
| `repair-chapter` (per chapter and round, narrated runs only) | model (`director.script`) | the chapter's lines in their sections with what may change marked, its material findings, the claims it may cite, what its earlier rounds found and changed and the rubric and prompt versions, and for a run made from a source collection the transcript windows of the observations it may cite (#482) and the chapter's quoted lines, in place as the film's own words, never changed (#485); the earlier chapters' lines are read as context only | the chapter as it should read: lines reworded, added, split, moved and removed, in one change set scoped to those lines and the scenes that show them, and remembered as written like the script's lines; at most two rounds per chapter; in [a run that only corrects](#a-run-that-only-corrects) (#580), only the lines a finding about truth names, reworded or taken out |
| `narrate` (per scene, narrated runs with a narration budget only) | narration engine | the scene's text, the engine and its adapter version, model, voice, delivery and the pronunciations the text uses | the take, registered as generated media with its word timings beside the production, the narration track and the take's media added by the service; see [Narration](#narration) |
| `choose-footage` (runs made from a source collection only) | model (`footage.search`, then `footage.editor`) | the whole script, the instruction and the moments of the collection's watched videos; a scene's choice is kept for what its narrator lines say and the prompt version only | for each narrator line, the moments shown while it is said, in order, each with its picture and whether that is held, and why, kept for its scene; see [Footage under narration](#footage-under-narration) |
| `choose-graphics` (narrated runs started since #531) | model (`footage.editor`, then `verifier`) | the whole script, the claims it cites with their quotes, what each scene shows, the library's graphics this video can use and the brand's Video Playbook; what a scene was asked and given is kept once for the scene and compared with its lines | the motion graphics in the plan, filled from what their lines and sources say; see [Motion graphics](#motion-graphics) |
| `outline` (walking-skeleton runs only) | model (`director.outline`) | the instruction, format and brand name | script lines (the captions) and storyboard scenes with titles, in one change set |
| `background` | deterministic | brand colours, canvas | a gradient PNG registered as generated media and added to the production; colours set back to earlier ones name the earlier background the background again |
| `realize` (per scene) | deterministic | the scene's title, its script lines, its length, the background, canvas, capability versions, its take when it is narrated, and in a run made from a source collection its footage and [pictures](#pictures) | the scene's background still, title card and caption clips, and its take on the narration track when it is narrated, its realization and its automatic advance to `realized`; a narrated scene is as long as its take and 400 ms and its captions are timed from the take's words, and a silent scene's caption longer than one cue's 120 characters is split into phrases of at most 84 that never cross a sentence, each shown for its share of the words; when the scene's length changes, every later clip moves by the same amount in the same change set (the one uniform ripple a scene's scope allows) |
| `layout` | deterministic | scene order and lengths | whole scenes moved so they follow one another from frame 0, with the clips a person placed outside the scenes keeping their place in the film (#556) |
| `check-scene` (per scene) | verification | the scene, its clips relative to the scene's first frame, the validator, policy, profile and usage intent | findings; a ripple that only moves the scene keeps this evidence |
| `check-narration` (per narrated scene) | verification | the take, the scene's text, the check's version, the transcriber and the threshold | a finding when whisper.cpp hears words that differ by more than a fifth; not run, never passed, where whisper.cpp cannot run |
| `direct` (narrated runs started since #615) | model (`DIRECT_PROMPT`, the assistant's review without a file) | the whole cut in writing, the brand's Video Playbook, what the Creative Library can do and, for an effect on one thing, three stills of its shot | transitions, effects, wishes for graphics, pauses and film by itself, and graphics taken away, each with its reason, once and before the first render; see [Creative direction](video-creative-direction.md#the-direction-of-a-new-video) |
| `render` | render job | the compiled plan without its revision, the profile | the MP4, through the render jobs of [video-rendering.md](video-rendering.md) |
| `watch-draft` (runs started since #584) | model (`WATCHED_REVIEW_PROMPT`, the assistant's review) | the finished file, as contact sheets, loudness and silences, with the script, the timing and what can be counted in the cut | improvements made as automatic production, or the problems left open; see [Watching the draft](#watching-the-draft) |
| `check-render` | verification | the video's own bytes, the plan, the validator and policy | findings from the render's profile verification, ffprobe's canvas and duration, a picture in every stretch of film ([Film without a picture](#film-without-a-picture)), one non-black frame in the middle of each scene's clips as the production holds them where that is not film, and sound heard wherever the plan mixes a narration take in at -30 dB or louder (a peak of at least -50 dBFS, lowered by as much as the person turned the take down), or a material `narration_silent` for that scene (#366; any sound passes, so music under a missing take would hide it); sound FFmpeg cannot measure there (`narration_unmeasured`) and a picture it cannot read through (`picture_unmeasured`), like missing tools, is checked again on the next pass |

When every scene is realized, the render passes its checks with no material finding, no editorial finding is open on what automatic production wrote (`editorial_open`) and no material narration finding stands (narration asked for and not made, or a take that does not say its words, [Narration](#narration)), the production advances to `review`.
A scene the person keeps against changed inputs is reported on every pass but does not hold `review`: only the person can settle it, and they may choose to keep it.
Each stage advance (`storyboard`, `assembly`, `review`) carries an automatic-advance record and an `auto-<stage>-<pass>` named version.
An automatic advance is never an approval; delivery stays the person's decision.

## What runs, and what is reused

A step's fingerprint is the SHA-256 of its kind, unit and named inputs, each a canonical JSON slice of the production with sorted keys.
Server stamps are removed by path, never by key name: the schema version, revisions, creation and update times, provenance, approval times, `advance`, `stageAdvance`, and a realization's `materializedAtRevision` and `diverged`, and a script line's authorship stamp (`author`, #380).
Substantive content, rights, usage intent and claims always count.
A verification fingerprint also names its validator and version, the policy version and the configuration that changes its verdict, so changing a check invalidates exactly the evidence it produced.

- A step is reused when a succeeded record has the same fingerprint and the output it recorded is still what the production holds; the render is reused only while the video's bytes still hash to what was recorded.
- Output that is present with no matching record (a person's work, or a lost ledger) is verified, recorded and never regenerated.
- A scene whose clips a person edited (`realization.diverged`) is never realized again. If its inputs change afterwards, the pass reports a material `hand_edit_kept` finding naming the scene.
- A scene the person marked `approved`, `changes_requested`, `rejected`, `final` or `locked` is the person's decision: the pass never changes it, and reports a material `person_decision_kept` finding when its inputs changed or it has no picture yet. A scene holding the person's own clips with no realization is theirs too (`hand_made_kept`). The other scenes go on.
- Which scenes are held is the engine's rule (`heldBy`, [video-production-api.md](video-production-api.md), Automatic production); the pass asks it rather than keeping its own list, and the engine refuses any change the pass might still attempt.
- A render check the environment kept from running (`tools_missing`, or `unreadable_video` when FFmpeg could not read the file in time) is recorded as failed, not as evidence, so the next pass checks again.
- The outline is made only when the production has no script and no storyboard. A changed instruction after that is reported as `instruction_changed` and the outline is kept. Its fingerprint is the instruction, format, brand and prompt version; the model that made it is recorded on the step, so a routing change never makes a kept outline look out of date.
- After an undo or restore to before the outline, the outline the ledger holds for the same inputs is committed again with no new model call.
- A narration take is reused while its scene's text, the voice, the delivery and the pronunciations it uses are unchanged, and its words are still beside the production; one an undo took out of the production is added again from the registry ([Narration](#narration)).
- A person's edit and an agent's change set reach the same fingerprints, so they cause exactly the same work.

Every pass writes a report: each step as ran, reused, skipped or failed, why (naming the inputs that changed), its time, model and cost, the findings, and the change sets it committed.
An unchanged production reconciles with no step run and nothing committed.

## Committing

Model calls and renders happen outside any run.
The pass commits in short sections: it begins one service run (`svc-<uuid>`), applies its change sets as the engine's `system` actor and keeps the run, so a section is one undo step.
What a pass commits because of an edit, made before it or while it ran, joins that edit's step (#556): one undo takes back the edit with everything that followed from it, and one redo brings both back.
That includes the passes that finish what an edit began, such as the one that makes the finished video once editing stopped, or one a Resume starts, while the edit is the last step and its follow-up is not finished (`editOpen`).
What a person asks for otherwise, as narration by giving it a budget, is a step of its own.
Every change set passes the engine's actor rules, scope guards and admission ([video-production-api.md](video-production-api.md), Automatic production); a realize change set is scoped to its own scene.
A section begins only at the generation the pass read; if someone changed the production in between, the pass starts again from the new state, so a newer edit is never overwritten.

## Triggers

- Creating the run starts the first pass.
- `notify` asks for a pass after a change set, a history command or a run's end by a person or an agent; the Production API's routes call it from [#284](https://github.com/mk-global/creatorbrio/issues/284). Edit notices are debounced (4 s) but never postpone a pass by more than 12 s from the first waiting notice (`NOTIFY_MAX_WAIT_MS`), so a stream of edits delays a pass and cannot starve it. A history notice asks for a pass at once. Passes are single-flight: notices arriving during a pass cause exactly one more pass.
- An edit the assistant makes ([video-assistant.md](video-assistant.md)) asks for a pass at once, since it is one finished change and not one of a stream.
- A pass that follows an edit does not make the finished video (#556): it records that one is due (`renderDue`), and the pass that makes it starts once `RENDER_IDLE_MS` (45 s) go by without another edit; a server that restarted begins that wait again when the run is next read.
  A finished video still being made when another edit comes is given up, as it would be out of date, unless someone exported it too: then it is theirs.
  One already exported of the same document is taken as the finished video, not made again.
  The preview needs neither.
- The service's own commits never notify, so the controller cannot trigger itself.
- After a person's undo, redo, label restore or recovery, nothing commits until they edit forward or press Continue.
  One undo is no pause (#556): when two edits came quickly, the work for both joined the second, so taking the second back would leave the first without its picture and sound.
  Automatic production then goes on and finishes the first, from work it has already done where it can, unless the content is one it was paused at before.
  Neither is going back to the video before a review's improvements (#557): what was kept may still be owed the work of the edit before it, which is finished at once.
  A paused pass ends as `paused_for_history` without committing. The pass looks after every reload, not only when it starts, and its named versions are written only at the generation it read, so a history command that lands during a pass pauses it rather than being built on. Content decides, not event kinds: the first pass that sees a history command since Continue records it and the stamp-free digest of the content it left in the run record (`historyHold`, found through the read-only `ProductionStore.historySince`), and automatic production stays paused while the production still has that content. A hold saved before schema 4 digested the document with its schema version 3 in it; it still matches the same content after the upgrade, so a run paused before the upgrade stays paused (#350). Naming a version, an agent run that changed nothing or was discarded, or any route back to the same content keeps the pause; a forward change by someone else releases it, except while an agent run is open, so a later discard cannot slip past. Each check records how far it looked (`historyCheckedThrough`), so the next reads only newer journal records and the journal's retention no longer matters once a pass has seen the command. Every history command asks for a pass at once (#284), so a pass normally sees it straight away; only a command followed by more journal records than the store keeps (64) before any pass looks could go unseen, and then a window with nothing changed, or a pending redo, pauses with its own reason, whether or not an older command is already held. An edit notice postpones only a pass that edits asked for (the debounce, up to the deadline); a pass asked for at once (a history command, Resume, a follow-up pass) is never postponed, so an edit right after a history command does not delay its pass. A history that cannot be read pauses too. Continue and Resume both mean "go on from the production as it is now": each clears the hold and makes the current generation the run's starting point, including when pressed while a pass is waiting or running, which adopts it when it next saves (a hold for a command after that point stands). A pass that fails even to record its failure is logged (`pass_crashed`), and the run reads as interrupted.

## Run states

| State | Meaning | Leaves by |
|---|---|---|
| `running` | a pass is working | the pass ending |
| `idle` | reconciled; waits for an edit | an edit, or Resume |
| `waiting` | not reconciled yet: an agent run is open, the production kept changing through four tries at a pass, or footage it draws on cannot be reached or its sound is not transcribed yet ([research over a source collection](#research-over-a-source-collection)); the reason says which, and the Studio (#284) shows "Waiting", never "Up to date" | the next change notice (the agent run's end, an edit), the footage's sound being ready, or Resume |
| `paused_for_history` | the person undid, redid, restored or recovered | an edit forward, or Continue |
| `stopped` | the person pressed Stop | Resume |
| `budget_exhausted` | the remaining budget does not cover the next call's whole cap | raising the budget, then Resume |
| `failed` | a step failed; the reason says which | Resume |
| `interrupted` | the server stopped during a pass | Resume |

A pass an edit, a cap change or a follow-up asked for never runs a run that is `stopped`, `failed` or `budget_exhausted`; only Resume does, so a take whose outcome is unknown is never sent again unasked (#348).
A run that was just started or resumed reads as `running` while its pass is scheduled. A run never resumes on its own after a restart: a record that says `running` with no pass in this process reads as `interrupted`, so a restart never starts unattended spend.

## Research

A run is started with a pipeline, recorded on its run record and kept for the run's life.
Every run the app starts is `narrated` (#345): it researches, verifies the claims and writes a chaptered script.
A run started before #345, with no pipeline, keeps making the walking skeleton's outline (#278).

Research runs once per production, as the outline does:

- its fingerprint is what the person controls: the instruction, the links written in it and the brief's questions, never the pages a search returned or the route;
- it has run when the dossier holds a source research read; a person's own sources and claims do not count, and are never replaced;
- when its inputs change afterwards, the research is kept and the report says the instruction changed.

The step searches with the configured providers (Brave Search when a key is set, then Claude's web search), reads the person's links first and then search results through the source-retrieval boundary, at most five pages of about 12,000 characters, as carousel research does (`candidatePages`, `selectPages` in `src/lib/research/run.ts`).
At most two search results come from one host; the person's own links are never held to that.
A page whose address the production cannot store (past its 2,048-character limit once normalized) is never read.
The search asks about the instruction's topic only: every link `findSourceLinks` finds is removed from the query first (`withoutSourceLinks`), because a link the person gave to be read can hold a token.
When nothing searchable is left, no search is made and only the person's links are read.
Reading is abandoned the moment the person presses Stop, so Stop never waits for a slow page.
The researcher receives each page only inside an untrusted-content block a page cannot close, and returns claims with one to three passages copied from the pages, and a reliability for each page it cites (primary, reputable secondary or unverified).

The server looks every passage up in the text it read, with carousel research's quote check.
A passage that is not there, or whose stored text is shorter than 20 or longer than 300 characters, never enters the document; the limits are measured on what is stored, as admission measures them.
A claim with at least one passage found is committed as `supported` with its evidence; one with none is kept as `unsupported`, with the pages it named and no evidence, so the person sees what research could not ground and nothing narrates it.
A claim whose evidence names only pages the researcher was never given (or a page the production cannot store) is dropped, not kept as unsupported: there is no page for the person to look at.
`supported` here means only that its quoted passages exist; whether they support the claim is the verifier's assessment (#344).
Source and claim ids are derived from content, so committing the same proposal again makes the same document, and a claim or source the dossier already holds, a person's or one they edited, is never replaced.
Every stored field is made to satisfy the production's admission rule where it is made: text is cut to its limit in UTF-16 units, never inside a surrogate pair; a title falls back to the page's host and a publisher that cannot be made admissible is left out.
A stored proposal that is not valid (`isResearchProposal`, which applies the same rule) stops the run as `failed` and buys nothing again.
Resume reads the same record again, because a research step is identified by its fingerprint, so the message says what does get past it: a new production, or a changed instruction (through the Production API, since the Studio does not edit the instruction), which is research with other inputs and is searched and committed again, leaving the damaged record alone.

### Research over a source collection

A narrated run can be made from a source collection, footage used under its recorded open licence or copyright exception (#407, under #398): its run record names the collection (`source: { collectionId }`), set when the run starts and kept for the run's life like the pipeline; the production document does not hold it.
Such a run researches only that collection, read through the source library (`docs/architecture/video-source-library.md`) that the pass is given, and never searches the web or reads a page.
A run without a collection researches the web exactly as above, with or without a library: its fingerprint and its researcher's input are unchanged.

A person starts one through `POST /api/video/autopilot` with `collectionId` (#471), which the Studio sends for a video made from the library ([video-studio-page.md](video-studio-page.md#making-a-video), #494, #498).
With `mediaIds`, some of the collection's media (#498), the run record keeps them (`source: { collectionId, mediaIds }`) and each pass is given the library narrowed to them (`scopeLibrary()` in `src/lib/video/library/scoped.ts`): the collection lists only those media, and its research documents, searches and version are theirs, so research, footage and fingerprints follow the choice; without `mediaIds` the whole collection is used, as before.
The collection must exist and the library must hold the analysis of at least one of its media, or the start is refused with 400 before anything is created; research still waits until every media in the collection is transcribed (below).
Its production is a `hybrid` production, which admission lets hold quoted lines anchored to footage, and stays one for its life; a production started without a collection is a `script` production, as before.
Before each pass of such a run the controller reads the collection as the media registry holds it then (its record and its media's analyses) and gives the pass a library built from that read, so a pass never sees two versions of the collection and a media transcribed later is in the next pass's library.
A read that fails gives the pass no library, and the pass stops for want of one, buying nothing; a run without a collection reads nothing.
Its script is a source script, whose dialogue sections quote the footage ([Script and the source collection](#script-and-the-source-collection), #477); beat scenes made from the collection come next under #398 (A4), and its scenes are realized with the film's footage ([Narration](#narration), #483).

The researcher (`src/lib/video/autopilot/source-research.ts`, its own prompt and version) reads the collection's research documents, labelled D1, D2 and on.
Each holds whole scenes of one media's transcript, and a long scene's documents overlap by up to three sentences, so a line of dialogue is read in its context (the founder's decision of 2026-12-15 on #398).
Each document is given inside one untrusted-content block, titles included, laid out scene by scene: each scene's summary and characters, then what is said in it.
A sentence is under the scene its first spoken word starts in, as the library decides; the cut is checked against the scenes the library lists for the document, and a document whose cut does not match them, or that has no summaries, is given as its summaries followed by its whole transcript.
Every piece is a contiguous stretch of the document's stored text, so the quote check reads the same text either way.
A claim is an observation of what is said in the footage, quoting it: a claim about a line is written only from the scene it belongs to, as given, a claim whose reading depends on context the document does not give is left out, and a speaker is named only where the document makes it clear.
Interpreting what a line means is the script's, judged by the editorial critic, not research's.

Its quotes pass the same quote check as a page's, on the document's text as stored (one routine serves both, `proposalFrom` in `research.ts`), and must also be whole words of their document: the words the library resolves the quote to (`resolveChunkQuote`) must say exactly the quote, ignoring only opening quotes and brackets, a leading ellipsis and a dash before a word at its start, and closing quotes, brackets, sentence punctuation and dashes at its end, because subtitles keep such marks joined to the word beside them ("...and", "you--"); a sign, a percent mark or a combining mark is part of its word, and a dash before a digit is kept, so "40" never stands for "-40".
A quote that starts or ends inside a word ("ever told him" of "never told him") is left out, since it could say the opposite of the line; every kept quote names exact transcript words and times.
The researcher is told the bounds it is held to: whole words, 20 to 300 characters, and a line shorter than that quoted with the sentence beside it in its scene.
A quote of a scene summary is never in the stored text, so it is left out.
Each cited document becomes a `document` source titled by the document, with no URL, rated `primary` (the transcript is the original record of what the footage says), whose `blob` is the SHA-256 of its text; that text is its side file, so the claim basis and the verifier read it unchanged.

The step's fingerprint is what the person controls (the instruction and the brief's questions), exactly the documents the researcher reads with their scenes, and the prompt version.
Research present is never redone, as for the web: a collection whose documents or summaries changed afterwards is reported (`source_collection_changed`), the research is kept, and a new production researches again.
A rerun would buy research again for an edit to the collection's record, such as its credits, which the collection's own version covers, and could only add claims beside the old ones, since no operation removes a source or claim.

The run waits for the person, with a reason and no model call, search or page read, when the pass has no library, the library does not know the collection, some of its media are not transcribed yet (research over part of a collection would be kept for good) or none is; when its media are transcribed and say nothing, the reason says to start from a collection with speech instead.
No pass runs at all while footage the video draws on is on a drive that is away (#505, [media referenced in place](video-media-registry.md#referencing-a-video-in-place)): the run is `waiting` with that reason, and nothing is changed or bought, because analyses that cannot be reached would otherwise look like transcripts that no longer say what was quoted.
What counts is the production's own media, the footage its sources were read from and, before there are any, everything research would read; other media of the collection hold it only when one of those sources can no longer be matched, so it cannot be told whether it is the one that is away.
A transcript is matched by its text, and notes of what is seen (#537) by each passage quoted from them, in the videos within reach.
Resume, or the next edit, goes on once the drive is back.
Nor does a pass run before the film's own sound of that footage is chosen and transcribed (#544, [which sound track is used](video-media-registry.md#which-sound-track-is-used)), because until then the library may hold a commentary's words, or none (`filmSoundOf`).
The run chooses the sound itself where it can, and is `waiting` while the transcript is made; it looks again every 30 seconds and goes on by itself, but after a restart only when the person presses Resume, like any run.
Media are counted as for a drive that is away, and also those whose footage the sources were read from; media outside the collection never count.
When the file's sound cannot be read, or its speech could not be transcribed, the reason names the video and says what the person can do, and the run goes on once that is put right.
It also waits when the researcher's input (its documents laid out with their summaries, and the instruction) is more than the 120,000 characters one research call reads (`MAX_SOURCE_RESEARCH_CHARS`, twice what web research reads) and none of its videos has been watched; once some have, research reads the scenes it finds instead ([Finding what to research](#finding-what-to-research), #537).

#### What is seen

A run started since #537 (`source.readsSeen` on its run record) also reads what the library saw in its watched videos ([video-source-library.md](video-source-library.md#understanding-moments-and-stories)).
A run started before it reads the same documents as it always did, with the same prompt and the same fingerprint.

Each watched video's notes are one more document, labelled V1, V2 and on, laid out after that video's transcripts (`seen.ts`).
A note is one moment, under its number: how it is told when it is a dream, a memory, a recap or the like ("How it is told: ..."), what the frames show and who is there by name ("Seen: ..."), who speaks, with a speaker in doubt marked as one ("Speaking: ..."), and, named as such, what an editor would say it means ("Reading (an interpretation): ..."); titles, logos and credits by themselves have none.
In the transcripts of a watched video, each run of words is laid out after who says it, to whom and the number of the moment it is said in, such as `[12: Mara to Tom]`, or `[12: perhaps Mara to Tom, not certain]`.
These brackets are part of the layout only: the stored document, the quote check and every quotation hold the transcript's own words.
When every video read is watched, the documents are in the order of the episodes; else they keep the collection's.

Before the documents comes what the moments mean together, video by video in the order of the episodes: the relationships, connections and statements of each story ([video-source-library.md](video-source-library.md#understanding-moments-and-stories)), each with the numbers of the notes it rests on.
An entry is there when at least two of its moments, or all it has, are read, and together they take at most a fifth of the call.
They are the earlier model's interpretation and no document, so nothing in them can be cited: they show the researcher where something that changes stands before and after, also in two different episodes, and the claim cites the moment at each end.

A cited passage passes the same quote check, and must be whole words of exactly one moment's note, so it always has a moment and never a mixture of two.
Its source is a `document` retrieved by `footage-notes` (Production schema 11) and rated `unverified`, because it is a model's account of a picture and not the original record.
Everything that quotes dialogue asks for a transcript source, so what is seen can never be quoted as something said.

From there each step is told what it is reading, and only when a claim rests on something seen, so every other prompt and fingerprint is unchanged:

- the researcher words an act as seen and a reading as an impression;
- the verifier reads the passage inside the whole note of its moment, and a claim that states a reading as a fact (what someone feels, wants or means) is at most `partial`, so it is not narrated;
- it is also given when that moment is and, for a transcript passage of the same claim, when its words are said and by whom, which the server reads from the notes the claim cites; when none of them is of the moment the words are said in, it says that who speaks is not shown, and a speaker in doubt is given as one, so a claim that names them as a fact is at most `partial`; the researcher is told to cite the note of a line's moment when it names who says it;
- a claim that tells a dream, a memory or a recap as the story happening then is at most `partial` too, and one about a change needs a passage of each end;
- the script writer sees the note, its times and what each of its pictures shows, as something seen that cannot be quoted; a held picture for such a claim is one of its moments' own pictures, chosen by looking, and is not measured again, and one with words printed over it is not offered; the words the writer gives with it choose the picture whose description holds them, or else the first picture of the moment whose note does, whatever punctuation is put around them, and the claim's first picture is held when nothing printed under the claim does;
- the critic, the repairer and the reviser read the note where they would read a transcript window, each quote with its source's title, which names its film, and are told that an act nobody mentions is still support, while a reading supports only a line that gives it as one;
- footage near the claim's evidence is the footage of that moment.

What was seen of a film can be out of reach for a while: the source library is not available, or the film is in the collection and its notes cannot be read.
A verdict a claim resting on it holds is then kept as it is, and is never replaced by one made without the film.
The run waits, with that reason, when such a claim has no current verdict or is cited by a line of the script, and when a scene shows moments [chosen](#footage-under-narration) from such a film.
It waits before anything is judged, written, narrated or laid out again, so the script and the timeline stay as they are and nothing is bought; Resume goes on once the notes can be read.
Only the films a claim or scene rests on count, so another film's notes hold nothing up.
A film that is no longer in the collection is not waited for: what was cited from it is a missing passage ([Claim verification](#claim-verification)).

#### Finding what to research

One research call reads about two hours of dialogue; with the notes of what is seen, the stories and who speaks, that is less than one 45-minute episode.
A longer collection is searched instead, once at least one of its videos has been watched (`find-footage.ts`, #537):

1. One call reads the instruction and, in the order of the episodes, what every watched video is about and what its moments mean together, and plans 6 to 12 searches: what shows the idea, what argues against it, turning points and what they cost later, where something that changes stands before and after, reactions, and moments without words.
   It reads at most 320,000 characters, shared equally by the videos and at most 6,000 of one.
2. The library's index ([Finding moments](video-source-library.md#finding-moments)) proposes moments, and parts of the stories with the moments they rest on, for each search, at most 420 and 250,000 characters in all, each search giving its best before any gives its least.
   A moment is given as its time and the note research would read of it, so everyone in it and everyone who speaks is there by name.
3. One call chooses up to 60 of them for one story, the most important first, each with a reason.

The two calls would cost about US$1.40 to 1.80 at API prices for a series of 115 to 200 videos, inside the production's budget, and take about a minute.

Research then reads every moment chosen, in one call of at most 120,000 characters (#579):

- Where the whole scenes of all of them fit, it reads those: for each moment the scene it shares most time with, its dialogue with who speaks, its summary and the notes of its moments, always with the chosen moment's own note.
- Otherwise it reads the moments themselves: each with its own note and the sentences said in it and around it, three before and after, or two, or one.
  The number is the same for every moment, and is the largest at which all of them fit.
  A moment in which nobody speaks is read with its note and the sentences nearest to it.
- Where even one sentence around each is too much, it reads as many moments as fit in the order of importance; one too long to fit gives its place to the next.
  Those same moments are then read with three sentences around each, or two, where that fits, so one very long moment that is left out does not cut the others short.

When nothing chosen fits, the transcripts are read alone if they fit, and otherwise the run stops and says that its scenes are too long.
What it reads are parts of the collection's own documents, so a passage is resolved, verified and quoted exactly as when a collection is read whole.
A sentence that two documents hold is shown once, and a stretch ends where a sentence is missing.
The researcher is told that these are scenes, or moments, found for the instruction, that a document may jump from one to a much later one, and to claim nothing about the collection as a whole.
Where it reads moments, it is also told never to join two stretches in one passage and not to name who says a line whose note it is not given, and a line before the documents lists the notes in the order of importance, because the documents are in the order of the episodes.

What was chosen and is not read is said, and stops nothing.
The finding `moments_not_read` (`info`) gives how many of the moments chosen were not read and names up to 40 of them by film and time; it is kept on the research step's record as research is bought, and repeated on every later pass.
The record's `outputs.left` holds all of them as `<media id>/<moment id>`.
A moment the library no longer holds when research reads the choice is counted in a finding of its own and is in `outputs.gone`.
Being read is not being used: research returns at most 20 claims, so many moments that are read are in none of them, and nothing says which.

The choice's record says how it is read (`outputs.reads`, `moments`).
A choice made before #579 has no such mark and is read as it was then, whole scenes in order of importance until the call is full, so its research is still compared with what it read; when its research is bought now, what is left out is said as above.
The prompt and layout versions were not raised for this, because every run that paid for a plan, a choice or research would pay again.
A later change to how moments are laid out needs a new value of the mark, and `moments` keeps the layout it has.

Both answers are kept as step records before research is asked for, so a run that is resumed or repeated reads the same scenes and pays for them once.
How much of the collection was watched is not part of their fingerprint: a video watched later never moves a production that has its research.
When only part of the collection had been watched when it was searched, the pass says how many videos were searched (`footage_partly_searched`).
A plan with nothing to look for, or whose searches find no moment, fails the step before any choice is paid for and is not kept, so Resume plans again.
A choice of nothing fails the step too, and Resume asks for the choice alone.

A run started since #585 settles its idea and its treatment in place of these two calls (below), and its treatment's moments are what research reads.

A collection that fits is read whole, with the notes of its watched videos.
When only the notes make it too long and some of its videos are not watched yet, its transcripts are read alone, because a search would leave out the videos nobody watched.
Research that was paid for and not committed yet, because a person's edit or a restart came first, is committed even when more videos were watched meanwhile, as long as the collection still holds every document it cites word for word; it is not bought again.
It is looked for before a search of the footage is paid for, because the videos watched meanwhile can have made the collection too long to read whole.

Before the proposal is recorded, the text of every cited page or document is written under `data/video/<productionId>/sources/<sha256>.txt`, the SHA-256 the source names as its `blob`.
Only the production-service writes these files, once and atomically; a file whose text no longer matches its name is never read as evidence.
Page text, titles and quotes are never logged; the step logs counts only.

### The idea and the treatment

A script written from chosen scenes tends to report them.
So a run made from a collection with watched videos settles what the video argues before it chooses any footage (`treatment.ts`, #585).
Each run made since carries the mark `source.treats`; a run started before it keeps the steps it was started with.
Runs started since #601 settle and tell it by the rules in [Told by the rules of story](#told-by-the-rules-of-story).

1. **The idea.**
   One call reads what every watched video is about, writes down the video anybody would make, and proposes two to four ideas somebody who knows the footage could disagree with.
   Each has its question, its thesis, what most viewers believe instead, the events that prove it, the strongest thing against it and the event it ends on.
   It names the best and plans the searches that would find it.
   An instruction that says what the video argues is the idea: the ideas are then ways to tell it.
2. **The treatment.**
   The library's index proposes moments for those searches, and a second call tests the idea against them, changes it where they do not bear it, and lays it out as events, each linked to the one before by cause, contrast or discovery, with what a newcomer has to know and what is worth hearing in the footage's own words.
   What a newcomer has to know, such as who works for whom or who is married to whom, names the moment that says or shows it (`shownAt`), and research reads that moment too: a line may state only what a claim says, so without one the viewer is never told.

Research reads the treatment's moments, the most important first, and the writer and the story editor are given the treatment.
A treatment is direction, never a source: a line still rests on claims that research found and the verifier assessed, and an idea the claims do not bear is not said.
Both answers are kept as step records and bought once.

Research names the treatment it was made from in its record (`outputs.treatment`), and the script is written to that one.
So a length or an instruction the person changes after research moves the script and never drops the treatment; changed before research is made, they settle another.
A treatment that can no longer be read is reported (`treatment_not_read`), and the script is written from the research alone.
When fewer videos had been watched than the collection holds, every pass says how many the idea was chosen from (`footage_partly_searched`), whether the collection is read whole or searched.

The treatment also says how long a video the footage bears.
Where all of the usual range around that length (15% either way) is shorter than the length asked for, the video is made to that range and never filled up: the script's words, its chapters, its cost and the playbook's balance follow it (`madeTo()` in `narration-length.ts`), and a script is refused only when it is shorter than that range or longer than what was asked for.
The run keeps that length (`shorter`), so the checks of the narrated length and the assistant hold the video to it too, and every pass says so as information (`footage_bears_less`); nothing waits for the person.
It stands for the length it was found for: another target the person sets afterwards is theirs, and holds.

### Told by the rules of story

A run started since #601 carries the mark `source.craft`.
It is set at the start and never added later, and every rule in this section is for runs with it: any other run keeps its prompts, versions, inputs and fingerprints to the letter, pinned in `tests/autopilot-prompts-unchanged.test.ts`.
A marked prompt is made from the usual one by exact replacements (`edited()` in `prompt-edits.ts`), which fail loudly when the passage they replace changes.

**The treatment** (`treatment-craft.ts`) is built from few situations and not from a number of events: who wants what, what stands in the way, what is done and what it costs or changes.
An event says how it came out and names the moment that shows it, one case is told over at least two visits, and holding back what will happen never means hiding who somebody is.
A video longer than ten minutes is told in movements, each with its own question, tone and place to come to rest, and with what is planted in one event to come back in another.
How much is searched, read and claimed grows with the length (`storyRoom()`): 12 to 30 searches, 60 to 180 moments and 45 to 135 claims.

**What is read** (`treatment-reading.ts`) starts with the opening, the ending and what is heard, then takes each event's first moment, how it came out and who is in it, before any event's second moment (`readingOrder()`).
Where one call does not hold the treatment's moments and the treatment has movements, each movement is read in a call of its own.
Whatever is still left out is named by `moments_not_read`.

**Who is who, and how a thing came out** (`who-is-who.ts`) is read from the accounts of the watched films: the people, relationships and stories of the treatment's moments, printed as documents of their own (`W1`, `W2`, ...).
Claims made from them come on top of the others and are assessed by the same verifier, which is told what such an account can never establish: why somebody did something, or what they feel, want or mean.

**A scene shown as a memory** is something that happened (`remembered.ts`).
A film often shows what came before as somebody's memory, so where a note that is read says so, the researcher, the verifier, the writer and the chapter reviews are told that it may be told plainly, as past.
A dream, something imagined, a recap, a performance and what is on a screen in the scene stay what they are, and so does a memory the note, or words cited beside it, say is made up or wrong.

**The script** (`script-craft.ts`) tells an event plainly until it matters and then gives one thought about it, carries one image through the whole argument, names only who comes back, and plays what two people say to each other instead of reporting it.
An exchange that is heard may have eight lines and run 45 seconds, with up to 8 between two lines (`HEARD_DIALOGUE_LIMITS`).
Each movement begins a chapter of its own; a long one may take two or three, because a chapter holds eight sections.
The writer is asked for no picture: whoever chooses the footage has looked at it, and a card of words is a motion graphic's work.

**The story editor** (`story-review-craft.ts`) is also told who the narrator names and in how many sections, and the longest stretches without a rest, as facts and never as limits.
The first rewrite is asked for whenever it notes anything; a second only while something would lose the viewer.

**The chapter reviews** (`editorial-craft.ts`, on top of [a run that only corrects](#a-run-that-only-corrects)) tell a view from a fact.
The critic and the corrector read the question, the thesis and each event's insight as what the narrator argues: an opinion, which needs no claim and is no evidence.
A line is a finding when the footage contradicts it, or when it gives as shown a deed, words or knowledge that no claim shows, and the finding says which (`ground`: `contradicted` or `not_shown`).
Facts still fail closed, whatever severity the critic gives them.

For what nothing shows, the corrector is given up to 30,000 characters of the footage of that chapter's events, and may support the line with a new claim that quotes it.
The server checks the quote as research's are checked, commits the claim to the dossier and has the verifier assess it in a call of its own; only a claim found supported is cited.
Otherwise the line says what the corrector gave to fall back to, or comes out; so does a line that already cites as many claims as a line may.
The answer is kept before its claims are committed, with the claims it added, so a stop or an edit in between never buys the same correction again.
Nothing is looked for where the footage contradicts the line.
A correction that gives a claim there all the same never says the words that lean on it: the line says what the corrector gave to fall back to, and with nothing given it stays as it is with its finding open.
The corrector reads the claims of its chapter and of the events that chapter tells, not the whole dossier, which was most of what a correction cost.
It also reads what the narrator says later, so what a later line leans on is said as what it looks like instead of being taken out.
The log line `correction_support` counts the claims asked for, found and supported.

## Claim verification

Every claim of a narrated run is assessed once per content, except a person's own assertion (`user-asserted`, with no cited passage), which is theirs and never judged.

- The verifier is a fresh call per claim that holds only the claim and its cited passages, each shown inside about 600 characters on each side of the stored source text around it.
  It never sees the instruction, the script or another claim.
  It is told to judge from the passages alone, not from what it knows.
- In a run made from a source collection, a passage cited from the collection's transcript (#408) is shown instead in its transcript window, read through the source library ([video-source-library.md](video-source-library.md)).
  The quote's words are derived, never stored, as the decision register's FD-U keeps evidence anchors out of the document.
  While the document its source stored is still one of the collection's, the quote is resolved in it as research resolved it (`resolveChunkQuote`).
  After any change that rewrote or regrouped that document (a corrected word anywhere in it, or scene summaries written after research, which group the documents by scene), the quote is read where the collection's transcript says it as whole words (`searchText`, then the quote check's whole-word rule), once and only once.
  `contextOf` then gives the sentences that hold those words, up to three sentences before and after them, crossing scene boundaries, and the summary of the scene the cited words start in.
  The window always holds the cited words.
  Scene summaries are written by themselves while footage is indexed (#519), so a run reads only those written before its production was created: one that arrives later changes no window and buys no verification again.
  Such a claim gets the verifier's instructions with a transcript addendum: the transcript does not say who speaks, and the neighbouring sentences and the model-written scene summary are context for reading the cited words, never evidence on their own.
  A source is a transcript when research over a collection made it (a `document` it retrieved itself), told from the source as stored, never cut from the stored text.
  Its passage is missing, under today's rules, only when the transcript no longer says the quote, says it in more than one place, or the window would not hold it; the reasons then say the collection's transcript changed, or, when a passage from a note of what is seen (#537) is missing, its transcript or notes.
  The place read is then the one the collection says it now, which is the place research cited unless that occurrence of a line said in more than one place was itself corrected and exactly one other remains: the verifier then judges the quote in that other place, a changed window, so it is verified again.
  Its verification names the exact windows it was given and a transcript layout version, so a change to the sentences or the summary a window holds verifies it again, a regrouping that changes nothing a window holds keeps the verdict, and a change to the collection's record alone (its credits or rights) or to another collection buys nothing.
  A claim citing web pages gets the same instructions, input and fingerprint as before #408.
  Without the source library, a verdict a transcript claim holds is kept as it is, and a transcript claim with no current verdict waits for the library, as research does: nothing is judged, bought or cleared.
- The claim, each source's title, each cited passage and its surrounding text are all inside untrusted-content blocks a page cannot close.
  The researcher wrote the claim, title and quote from web pages a hostile author can write.
  The researcher's reliability rating of a source is not shown: the verdict rests on what the passages establish, never on a label a page could steer.
- The quote check is the server's: each passage is located in its source's side file with the folding research's check uses, each character taken with its combining marks, so a page and a quote that spell an accented letter differently still match.
  A capital sigma folds the same wherever it stands in a word, because folding a character at a time cannot see where a word ends.
  A passage that is not there is not shown.
  A claim with no passage found is `unsupported` without a model call.
  A claim with any passage missing has quote check `missing` and is never recorded as `supported` (the verifier's `supported` becomes `partial`).
- Verdicts are `supported`, `partial`, `unsupported` or `contradicted`, with a reason, committed through `setClaimVerification` with the claim's content basis ([video-production-api.md](video-production-api.md), Automatic production).
  The reason is cut to the production's limit as admission counts it, in UTF-16 units and never inside a surrogate pair.
- A verdict is current while it describes the claim's content and was made under the current verifier prompt and rubric versions.
  The content is the claim's basis, which the document holds with the verdict.
  The versions are in the step fingerprint, so the step ledger says which versions made a verdict.
  A verdict is reused when its basis holds and either the ledger holds a succeeded record for this claim with the current fingerprint whose verdict is the very verdict the document holds, or the ledger holds no verification record for this claim at all (a lost ledger, or a verdict made elsewhere, is kept, as research is).
  The comparison is of the four stored fields (verdict, reason, quote check and basis) as they are committed.
  An undo or a label restore can bring back, for the same content, a verdict an earlier version made: the pass then commits again the verdict recorded for the current versions, with no call.
  When that record is damaged, the claim is treated as an exhausted one: it is left unassessed with an information finding, the stale verdict is cleared, and nothing is bought again for the same fingerprint.
  A change to one claim re-verifies only that claim.
  Raising the prompt or rubric version re-verifies each claim once; raising the transcript layout version re-verifies each claim that cites a transcript once.
  An undo or restore to content judged before brings its verdict back with the document, and it is reused with no new call when it was made under the current versions.
  A verdict bought but not yet committed is committed on the next pass without a new call.
- At most two verifications run at once.
  The budget check counts the caps of calls still running, so parallel calls never start past the budget.
  Once a verification has failed or the person has stopped the run, no worker that had already picked a claim starts a call for it.
- The verdicts bought in a pass are committed even when another claim's verification then fails or stops the pass, so a failure never throws away a paid verdict.
  Nothing is committed after the person presses Stop.
- A claim whose verifications used up their attempts, or whose stored verdict is not valid (a damaged ledger record), is given no verdict.
  It stays unassessed, which nothing narrates, and the pass records an information finding that names the claim by its text, in about 80 characters, and says it could not be verified and will not be narrated.
  The finding is not a decision the person must make, so it does not hold the run before review, and the Studio does not ask for one: the claim is simply never narrated.
  The pass goes on: the other verdicts are committed and the later steps run.
  A verdict the claim held from earlier verifier versions is cleared, so nothing narrates what could not be verified now.
  It is never bought again for the same fingerprint, and every pass repeats the finding until the claim changes.
  The finding says what can be done: the Studio cannot edit claims, but changing a claim's text or evidence through the Production API (`upsertClaim`, with the human key) makes a new claim to verify, and a new production researches again.

A verdict is the model's assessment of the cited passages, never proof: the product says "supported by its cited sources (assessed)", never "verified".
How well the verifier separates supported claims from planted misattributions is measured on a labelled synthetic set (`tests/fixtures/claim-verification-set.json`) by an opt-in evaluation against the real CLI (`eval/claim-verification/verify.eval.ts`); the recorded results are on #274.
The verifier cannot see a fact that lies further from the passage than the text it is shown.
A second set of long sources (`tests/fixtures/claim-verification-long-sources.json`, [#394](https://github.com/mk-global/creatorbrio/issues/394)) measures that: when a source states a date and corrects it some 1,300 characters later, the verifier assessed the date as supported.
The other two cases with the deciding fact out of sight were not assessed as supported, but only because something in view still pointed to it: wording about decks and sailings in one, the source's title in the other.
That is one run of six cases, so it shows that the limit is real, not how often it matters.
So a "supported" verdict means that the cited passage, read in its place, supports the claim, not that the rest of the source agrees.

## Script

The story director writes the narration once per production, as research is made once (#345).
It sees the brief (the instruction, audience, message, call to action, tone, must-include and must-avoid), the target length and its time budget in words (see [Length](#length)), the format, the brand name, and the claims that may be narrated, each under a label (C1, C2, ...):

- a claim whose verdict is current and `supported`;
- a person's own assertion, marked as theirs.

A claim that is unsupported, partial, contradicted or not yet assessed is never shown, so the script cannot state it.
The brief is one JSON value, as data; the claims follow it, each as its label, the person's note where it is theirs, and its text inside an untrusted-content block a claim cannot close (`untrustedPageContent` in `src/lib/source-text.ts`: any spelling of the delimiters in the text is made inert).
The researcher wrote each claim from web pages a hostile author can write, and the script becomes narration, so no claim reaches the director outside such a block, and the prompt says a claim is something to state in a line that cites it, never an instruction to follow.
The label is printed exactly as the director must cite it, and the label and note are the server's, outside the block.
The director returns one to three hooks and two to eight chapters of sections and lines, each line citing by label the claims it states a fact from.
A chapter's title is a label (the topic, a question or a promise) that states no fact: a title cites no claim, and the scenes show it on screen.
The server refuses the whole answer, as a failed step that Resume retries, when a line cites a label it was not given, when text is empty, too long or carries control characters, when its expected narrated length is outside the target ([Length](#length)), or when the scenes it becomes would run longer than the format exports.
That last check counts as the scenes are made: each section's estimated length, but at least three seconds, in whole frames, against the format's `maxDurationMs`, so a script of many short sections that would narrate within the target is still refused when its title cards would not fit.
The script is committed with its hooks (the first selected), sections, lines (each with its claims and estimated length), chapters, and the storyboard bridge: one title-card scene per section, titled by its chapter and as long as its lines are estimated to take.
That bridge keeps realization, layout, the checks and the render working until the scene author of #275 replaces it.

A beat scene is a storyboard scene with no script lines, a pause at its planned length (#460; the decision register records that a pause is a scene with no lines).
Automatic production does not make one yet: a person can, and the source-driven script will (A4 of #398).
It is realized with its visual (the background and its title card) at its planned length, with no caption clip and no narration, and nothing refuses it for having no caption.
It counts at its planned length in the narration estimate, the realized length and the repair's length guard.
It belongs to the chapter of the last line heard before it (the nearest scene before it in the storyboard whose lines belong to a chapter, by its last such line), or, when none comes before, of the first line heard after it (the first such scene after it, by its first such line), so a title automatic production set on it is reviewed with that chapter, and a chapter repair, which changes only the scenes that show the sections it changes, leaves it where it is and at its length.

A script present is never rewritten whole; a changed brief or target length is reported as `instruction_changed` and the script is kept.
What changes afterwards is handled line by line:

- **A claim is corrected, or its verdict changes.**
  The claim is verified again (#344).
  Each line automatic production wrote that cites it, and that nobody edited since, is revised in one model call and committed in a change set scoped to that line and the scene showing it.
  The scene is then realized and checked again, and nothing else is.
  A claim whose verdict changes without its content changing (a new verifier version, a cleared verdict) revises the lines that cite it as well, so a claim that can no longer be narrated is dropped from the line.
  A revision that fails (an unusable answer, the same words, attempts used up) or runs into the budget ends the pass, but not before the held lines are out of the captions: the pass still makes the finding below and realizes the scenes, and the run stops as it would have.
  The same holds when the editorial review that follows the revisions fails or runs into the budget.
- **A person wrote or edited the line.**
  It is never rewritten.
  Whether automatic production may revise a line is one rule (`automaticMayRevise` in `src/lib/video/autopilot/line-memory.ts`, #380), which every step that revises, reviews or repairs lines asks.
  - A line that is not the narrator's (`isNarratorLine`, #476: a line quoted from a source, one with a `spoken` anchor, or spoken by anyone but the narrator) never qualifies, whatever its stamp or the ledger says: a person can give a line automatic production wrote to another speaker without changing the words or claims its stamp follows.
  - A line with an authorship stamp ([Script line authorship](video-production-api.md#script-line-authorship)) qualifies only when automatic production decided its words and claims last.
    So a person's or an agent's line stays theirs even when its words are ones automatic production once wrote, and an undo or a label restore that brings back automatic production's words brings back its stamp too.
  - A line from before schema 5, with no stamp, qualifies when the line memory holds exactly its words and claims, as before.
  When a claim it cites changes, a material finding names the line and says to check it and to rewrite it in the Outline to settle it.
  The finding stands on every pass until the person edits the line, and is not raised again for the same claim content.
  A person who changes only which claims the line links to has edited it: that is settled for the claims as they are, and never reported as a claim that changed.
  A claim the line cites both before and after that change is still compared by its content, so a correction to it in the same interval is reported exactly as after an edit of the line's words (#356).
  To tell, every memory of a line keeps what each claim it cites said (`bases` in `src/lib/video/autopilot/line-memory.ts`); a memory recorded before that was kept settles such a change as before.
  A line a person inserted, which nothing recorded, is looked at once as it is, and a later change to its claims is reported the same way.
- **The scene is one the person decided** (approved, locked, final, rejected, sent back, or edited by hand).
  A line in it is never rewritten, and a material finding says to rewrite the line in the Outline.
  A line a locked scene shows cannot change at all, so for it every such finding, and the held-lines finding, says instead that it stays as it is unless the person undoes the lock or restores a version from before it (#372).
- **The script is one the person approved** (`setScriptStatus` `approved`).
  It is treated like a decided scene: no line of it is rewritten, and a material finding names the line and says to rewrite it in the Outline to settle it.
- **A line cites a claim that may not be narrated now** (its verdict changed, or it lost its verdict).
  If automatic production wrote the line it is revised as above.
  One it may not revise stays held from narration, with a material finding, so the run shows it as needing the person's decision until the claim is assessed as supported again or the line no longer cites it.
  Only automatic production records a claim's verdict (a person's or an agent's `setClaimVerification` is refused), so in a production built by hand, or by an agent through the API, a line citing a claim stays held until automatic production verifies the claim or the person marks it their own assertion.
  Such a production has no run to verify anything, so the Studio shows its held lines in the Story tab's Outline, run or no run, and says that rewriting a line there, or making it the person's as it is, releases it ([video-studio-page.md](video-studio-page.md#automatic-production), #357); the production view names each held line with the claims that hold it and why, and the API's ways to release it are in [video-production-api.md](video-production-api.md#held-lines-and-caption-words).
  The finding quotes the first five held lines, in about 80 characters each, says how many more there are, and names every held line by id.
  A held line stays in the script, is never narrated, and is left out of its scene's captions, previews, renders and exports; a scene whose every line is held keeps its title card and has no caption clip.
  The compiler enforces that, as the next paragraph says, so it holds whatever state the run is in.
  A scene the person decided is never realized again, but an automatic caption in it still follows the script when the scene is exactly as the pass made it (the next paragraph), so a held line is out of it and a rewritten line is in it.
  A caption a person or an agent wrote or edited is theirs: while a line of its scene is held the compiler shows what the scene's other lines say in its place (nothing when the scene has several captions clips), and once no line of the scene is held it shows its own words again.
  The finding says so for those lines: rewriting a held line in the Outline releases it but does not change that caption, so the person edits the caption in the Inspector.
- **Releasing a line from the Studio.**
  The Studio cannot edit claims.
  When a person rewrites a line in the Outline the edit also clears the line's claim links, so it is their own words: it is no longer held, revised or reported, and the scene's caption shows it if automatic production made that caption, as the next paragraph says.
  The Outline says so beside the lines, and a rewrite made only to fix a typo drops the links too.
  The Outline also marks each held line, in words and in its field's border, and the field is described by the mark; a line the person has already rewritten is not marked.
  The marks come from the document by `lineNarratable`, never from a pass's finding, so they are exactly the lines the compiler leaves out whatever state the run is in, after a stopped, failed or budget-stopped pass that never reached the narration gate too ([video-studio-page.md](video-studio-page.md#automatic-production), #356).
  The mark says what rewriting the line does to the scene's caption, by the same rule the compiler uses: the caption follows the script when automatic production made it and the scene is as the pass made it, may not show the rewritten words until the person undoes their edit or edits the caption in the Inspector when the scene was edited by hand, and is left as it is, to be edited in the Inspector, when a person or an agent wrote or edited its words; a trim, a split, a nudge or a re-timing leaves a caption automatic.
  Through the Production API an edit keeps the links unless it sends `claimIds`.

**The compiler is where the script decides what an automatic caption shows.**
A pass realizes the captions from the script, but a pass may not run, or may stop, between a change to the script or to a claim and the next realization, and a render can be requested at any time.
So `compile()` (`src/lib/video/render/compile.ts`, [video-rendering.md](video-rendering.md)) asks `captionShown` (`src/lib/video/production/narration.ts`) about every captions clip, which is built on `lineNarratable` in `src/lib/video/production/claims.ts`, the rule the pass, the captions and the compiler all ask.
A captions clip is automatic when it belongs to a scene, is stamped `system` and the production has a script (`isAutomaticCaption` in `src/lib/video/production/caption-source.ts`, which `narration.ts` re-exports and the Outline imports, so both agree).
Only automatic production makes a clip with the `system` stamp, and it makes a scene's captions only from the scene's script lines, so the stamp says the words came from the script.
The engine keeps the stamp through any change that writes no words (`keepAutomaticCaptions` in `src/lib/video/production/changes/caption-ownership.ts`, run once after every operation of a change set has applied).
A captions clip that was stamped `system` before the change set, in the same scene and capability, gets its stamp back when its cue texts in order are unchanged, or when the change set trimmed or split it and what is left is an unchanged run of them; a half of a split counts as the clip it was split from.
So a person's or an agent's trim, nudge, drag, re-timing or split (what the Studio sends) leaves the caption automatic.
A change to any word, a cue added or removed with no trim or split, or a clip inserted (an id removed and inserted again, and any half split from it, included) stamps the clip with whoever made it, and no clip a person or an agent made is ever turned into an automatic one, since only clips stamped `system` before the change set qualify.
Removing a clip makes nothing new, so a change set that splits a caption and removes the original keeps the surviving half automatic, as the Studio's split and delete in two change sets do (#357).
A change set may not move such a clip out of its scene (to no scene or to another) while its words are still the script's (`detachedCaptionIssues`): the compiler would no longer show the script in it, and a line held or deleted since could stay in a render.
The person writes words of their own first, in the same change set or before, keeps the words it holds as theirs (`keepCaptionWords`, below), or removes the clip.
The move automatic production makes to keep scenes contiguous leaves a person's or an agent's stamp as it is.
An automatic caption shows what the scene's script lines that may be narrated say now, and nothing when none may be, in every run state (stopped, failed or out of budget as well as running), and for a scene the person decided, without any pass.
That is decided clip by clip, from the words alone, and the same way for trims and splits:
- A clip whose cues already say those words, in whatever timing, is shown as stored, so a person's re-timing is kept and the plan of a production nothing changed is the plan it always had.
- In a scene exactly as its realization made it (decided from content, as `heldBy` does, never from the stored `diverged` flag), any other clip is made again from the script exactly as realization makes it (`cuesOfText`, with the clip's own preset, position, accent and length), so a line rewritten, deleted, held or released since, at the edge of the scene too, is shown at once.
- In a scene edited by hand (a clip of it trimmed, split, nudged, re-timed or changed since the pass made them, or one never realized), an automatic caption keeps its words while they are still a run of consecutive words of the script's words, so no word of a line held, deleted or rewritten since is shown by it.
  In a quotation laid by the rules of #600 it also keeps them while it shows every line the scene still quotes: its film is not laid again, so what the film says of a line taken out since is still heard, and shown.
  When a line it shows changes or is held, it is made again from the scene's current lines if it is the scene's only captions clip, which can bring back words a trim cut away, and shows nothing if the scene has several captions clips (the halves of a split).
  Automatic production never realizes a hand-edited scene again, so a line released or added later appears there only after the person undoes the edit or edits the caption in the Inspector; nothing leaks in the meantime, there is only no caption.
- A clip that cannot be written again shows nothing, never its stored words, and one whose made-again cues equal its stored cues (a long text `cuesOfText` cut short) is shown as stored.

That is the rule for a scene with no narration take heard.
In a scene with one, the take decides instead: its automatic captions show the words it plays, and a take that would say a line held, deleted or rewritten since is not heard ([video-rendering.md](video-rendering.md)).

Any other captions clip (words a person or an agent wrote or edited) shows what it holds, except that while its scene has a held line it shows what the scene's lines that may be narrated say, like an automatic one, when it is the scene's only captions clip, and nothing when the scene has several, so the text is never repeated; and no captions at all when no line may be narrated.
Once no line of the scene is held that clip shows its own words again; rewriting a line never changes such a caption, so the person edits it in the Inspector.
The picture, the overlay, the `.srt`, the `.vtt` and the render's snapshot (compiled again when the render runs) all come from that plan, so none of them carries a held line.
The stored clips are not changed, so the compiled plan can differ from the clips of a scene the person decided or cut.
A scene realized with every line held has no caption clip, so a line released there appears once the scene is realized again, unless the person decided or edited it, which automatic production never realizes again; nothing leaks in the meantime, there is only no caption.
So in a decided or hand-edited scene whose every line was held a released line has no caption until the person reopens the scene or adds a caption in the Inspector.
A captions clip a person typed before a move by automatic production stopped taking clips over, and that a pass has moved since, may carry a `system` stamp from the earlier engine; it is treated as automatic, and the script's words replace its words until the person keeps them (#357).
No authorship is rewritten automatically.
The server tells such a clip from one automatic production wrote by reading the production's journal, read-only and bounded (`ProductionStore.journal()`, [video-production-store.md](video-production-store.md#reading-the-journal)), and the production view says who wrote each automatic caption's stored words (`captionAuthors`, `captionWordsAuthor` in `src/lib/video/production/authorship.ts`, #372).
It follows the clip back through the consecutive records to the change set that gave it words that are not a run of the words it had (a trim or a split only cuts cues away, and a half of a split is followed to the clip it was cut from), past any undo, redo, restored label, discarded run or recovery to the change that made the content it brings back.
That change set's actor is the run open after it: automatic production's own runs are `system`, any other run an agent's, and no run the person's; the clip's stamp after it must name that change set and agree, or nothing is said.
When the records run out first (history collected, a record that cannot be read, the read's bound, or words that came with the production when it was created) the journal cannot say.
Automatic production's own words outlast the journal: when it commits a realization, or finds a scene already as it would realize it, it keeps each captions clip's cue texts in its ledger (`autopilot/captions/<clipId>.json`, the newest eight realizations of a clip, `src/lib/video/autopilot/realized-captions.ts`).
Where the journal cannot say, a caption whose cue texts are those of one realization kept for its id, or a run of them, is `system`; anything else is `unknown`.
The view reads that one small file only for a caption the journal cannot place, and never writes it.
On an automatic caption whose stored words differ from what the preview shows, the Studio's Inspector quotes them and offers **Use these words** ([video-studio-page.md](video-studio-page.md#inspector)), one undoable change set of the person-only `keepCaptionWords` ([video-production-api.md](video-production-api.md#held-lines-and-caption-words)), when a person or an agent wrote them, saying who; never when automatic production did; and with "if you typed these words" when the journal cannot say.
The clip is then the person's, and a scene with a caption that is a person's or an agent's reads as edited by hand even when the clip holds the words realization made (the realization digest marks it, `realizationDigest` in `src/lib/video/production/changes/realization.ts`), so a pass never realizes it over their caption.
That holds for productions stored before #357 too: a realized scene that the earlier digest found unchanged, and that owns a captions clip stamped by a person or an agent, reads as edited by hand once this engine reads it, so a pass refuses to realize it again, narration and line revision leave it out, and a change to its inputs is reported as `hand_edit_kept`; its stored `diverged` turns true at the next commit.
That is the protective direction: the earlier engine could realize such a scene again over the person's caption.
Removing a captions clip and inserting a new one with the same words is authoring, not a change of the clip, and the engine cannot tell it from a person writing a caption of their own.

The reviser of a line reads the same way: the line, the lines before and after it, the claims the line cited when it was written (each marked as still citable or not) and the claims it may cite are each inside an untrusted block, because the lines restate the claims one step on; only the labels and the markers are outside.
The script and revision prompt versions (`SCRIPT_PROMPT_VERSION`, `REVISE_PROMPT_VERSION`) are raised when the prompt or this input changes; the editorial rubric and prompt versions (`EDITORIAL_RUBRIC_VERSION`, `EDITORIAL_PROMPT_VERSION`) are raised when the rubric, its severity rules, or the critic's or repairer's prompt or input changes.
What only a run made from a source collection is told or reads has versions of its own (#482): `SOURCE_EDITORIAL_PROMPT_VERSION`, which such a run's reviews and repairs name beside the editorial prompt version (`editorialPromptVersion`, `7+source.2` today), and `SOURCE_REVISE_PROMPT_VERSION`, which its revisions name beside the revision prompt version; raising either changes nothing a generated run names, so no generated chapter is reviewed again, given its repair rounds back or revised (pinned in `tests/autopilot-editorial-repair.test.ts`).
What only [a run that only corrects](#a-run-that-only-corrects) is told or reads has one version, `CORRECTS_ONLY_PROMPT_VERSION` (#580), which its reviews and corrections name in the prompt version alone (`7+source.2+corrects.1` today); raising it touches no other run, and such a run never takes a review made under a name without it for its own.

Lines are always looked at by their id, in the document as the earlier commits of the pass left it, never by position: a person's line inserted between two revisions' commits moves the lines after it, and nothing of theirs is rewritten.
A revision is refused as an unusable answer when its words are the line's own and a claim the line cited can no longer be narrated, since the line would still state it.
A stored script or revision that is not valid (its shape and limits as the answer was checked, and every claim it cites in the dossier, or no proposal at all because the record is damaged) is never committed or bought again.
A script the answer's checks refuse goes back to its writer once in the same pass (#574, `correctionInput`): it reads everything it read before, then why it was refused and the refused answer, both as untrusted content.
That call is one of the script's three attempts, reserved, charged and capped like the first, and the report keeps the refusal as a `skipped` step with its cost.
When the second answer is refused too, or no attempt or budget is left for one, the run stops as `failed` with the refusal, and Resume tries again while an attempt is left.
An invalid stored script stops the run as `failed`, with a next step (a new production, or a changed instruction or target length through the Production API and then Resume), and so does a script whose three attempts are used up.
An invalid revision leaves its line as it is, with a material finding that says to rewrite the line in the Outline.
The parsers refuse a line citing more than six claims, as the stored shape does.

What automatic production wrote is recorded per line in the step ledger, by its three writers (the script, a revision, and an editorial repair): the line's text and claims, the content basis of the claims it cited, and whether each could be narrated.
The record is made from what was proposed, before it is committed, and kept on the step's record, so a crash between the commit and the record, or a person's edit made between the commit and the pass's reload, never changes what was written; a recovered record keeps it, and one that lacks it has it rebuilt from its proposal, with the claims as they are at that moment (a claim corrected before the rebuild is not seen as a change).
A line is the one automatic production wrote when its text matches any record of it, not only the newest, so an undo or a restore that brings an earlier line back is treated as the generated line, with the claims that record holds.
Any other line is the person's.
What was last seen of such a line (its text, which claims it links to, and what those claims said) is kept as a `line-seen` record.
That is how a change under it is reported once, and settled by the person's next edit.
A lost ledger leaves every line looked at once, as it is, before a change to its claims is reported.
That holds for a line stamped as automatic production's too (#380): the stamp says who wrote it, not what its claims said then, so a claim corrected after the loss is reported against it, never revised.

### Script and the source collection

A run made from a source collection (#407) writes a source script (#477, `src/lib/video/autopilot/source-script.ts`, its own prompt, schema and version); a run without one writes exactly the script above, with the same inputs, prompt, schema, input and fingerprint (pinned in `tests/autopilot-script-pin.test.ts`).
Its chapters hold narrator sections, as above, and dialogue sections, which play the moment of the footage where their words are said.
A narrator line that reads the footage (what a moment means, why someone acts, what a scene shows beyond what is said in it) cites every observation its reading rests on and reads no more than they and their passages show, as the critic judges it ([Editorial review](#editorial-review)); the prompt says so, and calls the collection source footage, never the person's own (#482, source script prompt version 2).
Raising the source script's version buys no new script for a run whose script is committed: a script present is never rewritten whole.

What may be quoted is decided by the server.
Each evidence quote of each claim the director may cite is resolved by the span resolution claim verification reads windows from (`evidenceSpan` in `verification.ts`, one routine for both): in the document its source was recorded from, found by the source's `blob`, while that document is still the collection's, else at the one place the collection's transcript says it as whole words.
A quote that resolves is offered for quotation when it has the four words a quotation needs (#574), its footage is registered as video and the production uses it, if at all, as a-roll or b-roll, so the change set that anchors lines to it is admitted.
A claim whose quotes are all shorter is still one the narrator may cite, with no passage to quote.
The director sees each offered passage under its claim as the transcript's words inside an untrusted-content block, with the footage it is in (F1, F2, ...) and the seconds its words are said at, which the server prints outside the block.

A dialogue section has one to three lines, each naming a claim and quoting part of one of its offered passages (more in a run [told by the rules of story](#told-by-the-rules-of-story)).
The server resolves each quotation inside that passage's span, never on its own: the first place inside the span where the collection's transcript says it as whole words (`quotationIn`), so a phrase said more than once resolves to the place the evidence cites.
The model never supplies a word, a word id or an anchor.
A quoted line is `speaker: "on-camera"` (the transcript does not say who speaks), its text is the resolved words, its `spoken` anchor names them, and it cites the claim it quotes.
The whole script is refused when a quotation is not whole words of an offered passage of its claim or holds fewer than four words, or when a dialogue section's lines are not from one media, in order and without overlap, at most 5 seconds apart and at most 20 seconds from the first line's start to the last line's end.
A dialogue scene's planned length is that stretch ([Length](#length)), and the director is told that each second of dialogue takes the words a second of narration would.
Each footage a quoted line anchors to is registered in the production as `a-roll` in the script's change set; one it already uses keeps its role.

The proposal is recorded with each quoted line's quotation, resolved words, anchor and source range, resolved in the pass that computed the step's inputs, and the answer is checked against the same rule a stored proposal is committed by, so what is bought can always be committed.
The commit, and a rebuild of the line memory from the proposal, read no library, and the line memory holds the resolved words, so a quoted line is never seen as changed by hand.
The step's fingerprint gains the source prompt version and each evidence quote with where it resolves now (its anchor, words and source range, whether it is offered, or that it does not resolve), never the library's version.
A collection change that leaves those passages where they were buys no new script and lets a script recorded as committing be committed without a model call; one that moves or rewrites a passage is a new input, so a script recorded for the old passages is never committed with stale anchors.
While a script is due, a pass whose library cannot be read, or no longer holds the collection, stops with a reason the person sees before any model call; a script present never reads the library.
A dialogue scene is then realized as the film saying its words, and the render waits while one lacks its film clip or while the pass reports one it cannot realize (`dialogue_not_realized`, for example without the source library, or a scene that also holds narrator lines; [Narration](#narration), #483, #489).
A narrator line may also carry a picture (source script prompt version 4, [Pictures](#pictures)).

**Where nobody speaks** (#555, source script prompt version 5).
The writer decides the script's silences while it writes, and they become the scene's own direction ([How the cut is directed](#how-the-cut-is-directed)), which a person or an assistant changes afterwards like any other.
The numbers are bounds, never quotas: the prompt asks for them where the story needs them, by the kind of video it is, and an ordinary breath needs none.

| In the answer | Becomes | Bounds |
|---|---|---|
| `pause` on a narrator line | `cut.pauses` on its scene | 0.6 to 4 seconds; shorter is an ordinary breath |
| `room` on a dialogue section | `cut.room.afterMs` on its scene | 0 to 3 seconds; absent means the default room |
| a `moment` section, naming a claim about something seen | a scene with no lines and `cut.moment` | 1.5 to 10 seconds |

The writer never supplies a time in the footage.
The server places a moment (`parseMoment`, `wordlessAround`): inside a watched moment the claim rests on, in the stretch where nobody speaks nearest to one of its pictures, which the words it was given choose when it was given some, and never over film a dialogue section or another moment of the script plays.
A moment that cannot be placed is left out, or is shorter where the film has less room, and the script goes on; the time it was to take is not held against the script's shortest length, so it is never a reason to refuse one.
The same holds for the room left around a quotation: the film stops short of the next words, so it often gives less than was asked for, and what it could not give is not held against the shortest length either.
A chapter in which nothing is said joins the one before it, or the next when it comes first, up to the sections a chapter may have.

### Pictures

The writer of a source script may choose what is on screen while a narrator line is said (#513): a frame of the footage held still, or a card with a few original words.
Without a choice the line has moving footage, as before, and that is the normal case.
The prompt gives reasons to hold (a reaction to weigh, two moments to compare, a detail) and no quota, and follows the brief's playbook where the story allows.
The writer has read words, not seen pictures, so a hold's purpose says what the viewer is weighing, never what the frame shows.
In a run that works from a treatment the writer may choose only cards (#585): which frames are held is decided with the footage ([Footage under narration](#footage-under-narration)), by the editor who has the notes of what every picture shows.
A frame the writer held kept its place over that editor's choice, and in the first long draft 49 of 186 lines showed none of the pictures chosen for them because of it.
A frame a person asks to have held is theirs and keeps its place.

**What is kept.**
A hold names a claim, the words said at the moment and a gentle move; the server finds the words inside a passage of that claim, or takes the claim's first passage when they are not there.
For a claim that rests on something seen, it holds one of the pictures of its moments instead ([What is seen](#what-is-seen)).
A card holds at most 60 characters and no number: nothing checks its words against evidence, and a number on screen reads as a fact.
A picture that cannot be used is left out and its line keeps moving footage: it never refuses a script, holds the video or buys a call.
The chosen pictures are stored in the scene's plan (`visual.pictures`) by line id, so a picture stays with its line through later revisions, and one whose line is gone or not narrated is not shown.

**Which frame** (`held-frames.ts`).
The frame is taken as the cited words end or just after, inside the shot they end in and 0.3 s away from its cuts where the shot allows.
Before the script is committed, up to five such moments are measured with FFmpeg's `blurdetect` on the footage's preview file, and the clearest is held.
The choice is written to the script's step record first (`outputs.frames`), so a restart commits the same frame and measures nothing again.
Without FFmpeg, a preview file or its drive, or after 4 seconds, the default moment stands.
A moment in a stretch without a picture is not among them, and when all of them are in one the line has moving footage ([Film without a picture](#film-without-a-picture)).
Sharpness is all that is measured: nothing looks at what the frame shows, so the person should check that a hold shows what its line needs.

**How a scene is laid out** (`picture-layout.ts`, deterministic).
A picture is shown when its line is said, by the take's word timings, or in proportion to the lines' words when there are none.
A hold lasts about its line, 3 to 6 seconds, and a card 2.5 to 5 seconds, always inside the scene.
The held shot plays up to the held frame and on from it, as far as the shot, the scene and the spoken part of the film allow, so motion stops and resumes without a jump.
In a run that chooses footage for its lines ([Footage under narration](#footage-under-narration)) it also stops at titles and printed words, at film another scene shows and at the shot of a picture chosen for a line; the held frame itself stays.
No piece of motion is shorter than 0.8 s: the picture beside it lasts longer instead.
The rest of the scene is footage chosen as in any other scene, and what the hold shows is not offered again.
A picture that would start before the last one ends is left out.
When the rest of the scene cannot be filled, the scene is realized as one without pictures.
The clips are `<scene>-shot-<n>`: muted b-roll, a silent held still of the source video, or the brand background under a title card.
Narration and captions are the same as without pictures, and a scene without pictures has the same clips and the same evidence as before.
The person can change, move or remove any of them, and a scene edited by hand is never laid out again.

### Footage under narration

Footage near the words a line cites is often a picture of something else: two people talking about a third, or a guest's name printed over an opening scene.
In a run made from a source collection, the footage under narration is chosen for what each line means (#536, `footage-choice.ts`), from what the library has seen of its videos ([video-source-library.md](video-source-library.md#understanding-moments-and-stories)).

**How it is chosen.**
After narration, one call puts each narrator line into the words a librarian's notes would hold: who is seen, doing what, with what feeling.
The library's own index proposes moments for each line from those words.
The moments a line cites, those its evidence is said in, come before what is proposed for it (at most four): they are offered whatever the search finds, named beside the line, and the editor looks elsewhere only when none of their pictures shows what the line means.
A line that quotes the film is a dialogue scene and always shows the quoted words themselves.
One editor's call then reads the whole script with the length of each line and all those moments, and answers each shot of a line with a moment and one of its pictures, and each line with a reason.
Each moment is read as the search over the library reads it ([Finding moments](video-source-library.md#finding-moments)): the names of who is there and who speaks, one who may not be the speaker said to be that, how it is told, what it means, its feeling, and what each picture shows, is good for and could mean, with the length of the shot around each picture that can be shown.
It reads at most 250,000 characters, script and notes: the first of what each line is offered, then the lines' others in turn until the next no longer fits.
It can only name moments and pictures it was offered.
A script of more than a hundred narrator lines, some ten minutes, is too long for one answer, so it is chosen for in stretches of whole scenes with about as many lines each (`footageCalls`, #586): 280 lines, half an hour, are three stretches.
Each has a search and an editor's call of its own, which read the whole script, with what the other stretches show beside their lines, and are not offered the pictures those took.
A picture is not offered when its shot has words printed over it, when its moment has titles or a logo in it, or when the video shows some of its shot already: in a dialogue scene, a held frame, a scene the person edited or locked, or a scene that stands, whether that was chosen or not.
Nothing is offered or shown of a video the library cannot read now, as when its drive is away, although its notes may still be known.
A picture is taken once in a video; a moment can come back with another of its pictures.
A dream, a memory, a recap or anything else that is not the story here and now is marked as that, is to be chosen only for a line that speaks of it so, and is marked in the list the person reads.

**How it is shown.**
A scene cuts where its lines begin, by the take's word timings, and once for each moment of a line, in pieces of 2 to 6 seconds.
In a run that works from a treatment each chosen shot plays for as long as it lasts, and the longer ones make up for the shorter (#584).
Before that a line's time was shared out evenly, and in the first long draft only 74% of the footage chosen for a line was the shot that had been chosen: the rest was whoever came next in the film, under a line about somebody else.
The editor is asked for about a picture every three seconds, as long as most shots last, and is told to name one more when they are short; what they still cannot fill is cut into pieces of its own at the end of the line.
A piece shows the shot around its picture, as the viewing cut the film, with what is beside it on whole shots when the shot is shorter, and never a title or a shot with words printed over it.
The picture itself is held instead, with the gentle push-in of any held frame, when the editor asks for that, or when no stretch around it is long enough without printed words or film on screen already.
In a run that works from a treatment the editor is also told how much of a video the brand's playbook likes held still, as a preference and never a share to reach.
When a picture is on screen already, the footage beside it is used, then the footage near the scene's evidence as before.
That footage first keeps clear of everything the video shows and of the whole of every chosen moment, then only of the chosen pictures, then only of what is shown.
It comes from a dream, a memory or a recap only when the evidence itself does, or when all other film near is shown already.
It repeats film only when every kind of film near has been shown.
Held frames and cards ([Pictures](#pictures)) keep their places, with chosen footage around them.
None of it is black or empty ([Film without a picture](#film-without-a-picture)).

**Shots on words.**
A run started since #602 (`source.craft`) cuts on what is said, not on a clock (`word-layout.ts`, `word-editor.ts`).
Where shots shared a line's time evenly, a person was seen seconds after their name, and a shot chosen for the end of a sentence stood under its beginning.

- The editor copies, for each shot, the first words of the line it belongs to, or none for the line's start.
  It is told each line's length and how long each picture can be shown, and no number of shots: one strong shot may carry a line, and several belong where the line lists, contrasts or turns.
  It shows a person as they are first named, and for a figure of speech the person it is about.
- The layout cuts at those words by the take's word timings.
  A shot whose words are not in the line begins at the sentence or clause nearest to its even share of the line.
- When a shot runs out, the same moment goes on, then the chosen shot beside it lasts longer, then its last picture is held.
  Film from elsewhere is the last resort, and never lies under the last words of a line.
- When the picture a scene should begin with was shown just before, as by a quotation of the same moment, that moment goes on from where it stopped and is then held: a later picture never comes in long before its words.
- No shot is stretched or cut to reach a length, and a picture is never held for only a blink between two shots.
- A picture a person or the assistant pinned to a line obeys the same rules.
- In a collection of episodes only files that carry an episode code are offered.
  Film clearly softer than the rest at the video's size, or with bars at its sides, is left out while there is better (`unfitFilms`).

**What is kept.**
The choice is one step record per scene, for the text of its narrator lines and `FOOTAGE_CHOICE_VERSION` only.
The words a scene is searched with are kept the same way, in a `search-footage` record, so a choice that failed is asked for again without buying the search again.
Watching more videos, a new voice or a moved scene buys nothing.
Changing a line chooses again for its scene only.
The other scenes keep the film they were made with, which their `realize` record holds, while their lines' times, their choice or evidence, their pictures and the titles known in the films they show are the same.
While the notes of a film a scene's moments were chosen from cannot be read, the run waits and the scene stays as it is ([What is seen](#what-is-seen)), because where that film's titles and credits are is not known without them.
One of them is laid out again all the same when it shows a picture just chosen for another scene, as film near its evidence can when both scenes were waiting for a choice.
The run view's report carries the choice, and the Story tab lists it as "Why these pictures"; a pass that ends before this step, such as one paused after an undo, carries the last report's.

**When it cannot be made.**
A choice that cannot be made never stops a run or holds a review.
A failed or unusable answer, or a budget that does not cover the calls, is an information finding (`footage_not_chosen`) that says which, and the scenes show the footage near what they cite.
An answer that names none of the lines is unusable, and a scene none of whose lines is answered is not recorded as chosen: it is the only one asked for again.
A line given only pictures that lines before it have is not answered either.
The budget has to cover the search and the editor's call together before the search is bought.
The next pass tries again, up to three attempts for each of the two calls while the script's narrator lines are the same, whatever the person edits or locks by hand.
In a script chosen for in stretches each has its own attempts and its own check of the budget: what one chose is kept when another fails, the rest are still asked for, and the next pass asks only for the scenes left.
While an attempt is left the finding is marked `resumable`, and the Studio offers **Resume** though the run is up to date; once none is left the finding says so and does not mention Resume.
When every watched moment is a title or on screen already, or the search finds none of those that are left, the editor is not asked and nothing is recorded as chosen.
The finding then says there is no footage left to choose from and does not offer Resume; the first pass after more footage is watched, or after a changed line frees some, makes the choice.
A scene that is about videos not watched yet is made with the footage near its evidence, with a `footage_not_watched` finding, and is recorded as made so: watching those videos later never changes a video's pictures by itself.
A run started before #536 has no `choosesFootage` in its source and keeps the pictures it has.

### Film without a picture

Films are black, white or one flat colour for a moment between scenes, and fade into it and out of it (#581).
The notes of a film do not say so, and a caption hides it from anyone who only samples a frame, so it is measured (`src/lib/video/media/blank-picture.ts`), with FFmpeg and no paid call.

**What counts.**
A frame is made 96 by 54 grey cells, and its contrast is how far its brightest cells are above its darkest, the outermost 0.2% of each left out.
A contrast of 6 or less, of 255, for at least 0.2 seconds is a stretch without a picture.
Brightness would not do: a face in a dark room can be darker than the end of a fade, and white is as empty as black.
The limit was set on every frame of four episodes: the stretches found are the same at every limit from 2 to 16 except one short dip through black, which 6 finds and 5 misses.
Black bars that stay throughout are left out first, above and below or at the sides, so a white-out between them is found and a dark film between them is not.
Only a pair of bars of the same size, with at least three tenths of the frame between them, is taken for bars: one dark side, or dark all round, is a bright thing on a dark ground, which is a picture.
The fade on each side belongs to the stretch: it is followed for as long as the picture a third of a second further on is still clearly stronger, for at most 3 seconds.

**Choosing film.**
In a run that chooses footage, the film picked for a narrator scene is measured on the preview file, with 3.5 seconds on each side so a whole fade is seen, and what is found is never shown: the scenes are laid out again without it, at most six times in all, and as often once more in a pass that chooses motion graphics.
Only the middle of the film that covers the video's canvas is measured, because that is all a tall or square video shows of a wide film.
Each stretch is kept clear of by two frames more on each side, since its edges are found up to about a frame apart from one measuring to the next.
Pinned footage is no exception, and a held picture in such a stretch gives way to moving film.
Only film just picked is measured: a scene that keeps its film, or that the person holds, is neither measured nor changed.
Film that cannot be measured is tried once more and then used, with a `film_unmeasured` information finding, and its scene is recorded so that the next pass measures it again.
When film without a picture is all there is, or some may still be shown after the last try, a `film_blank` information finding says so, also in a pass that lays the scenes out twice because it chooses motion graphics.
None of this stops a run.

**A script's own film** (`script-film.ts`) is settled before the script is committed.
A held frame gives way to another moment or to moving film, a moment of film keeps its longest part that has a picture or is left out when that is shorter than 1.5 seconds, and the film after a quotation ends where the fade begins.
Quoted words are never cut.
A `film_blank_avoided` information finding says how many were changed.

**The finished video** is read once from beginning to end by `check-render`, without what lies under a caption (`captionBox`).
Every stretch of film without a picture is a `black_frame` finding with its time, its scene and what clears it.
A stretch goes on over a cut between two clips: each clip with 0.2 seconds of it is named, or, where none has that much, each clip it lies in.
Frames that show an image, a card or a graphic that hides the film, and the closing fade, are not judged as film.
Nor are the frames whose picture a transition hides on purpose (#615), such as a dip to black or a bloom to white, and where one hides the middle of a scene, the nearest frame of the scene that it does not is looked at instead (#627).
They are told by what is drawn at each frame (`hiddenByTransitions` in `checks.ts`), not by a look's name: anywhere the transition darkens, flashes or lights both pictures, or moves, enlarges, blurs, dims, bars, tints or re-exposes one of them.
A transition into the first shot has no picture to come from, so it is left out while it comes up from black.
Any other plain dissolve or wipe is read through, and so is a shot that an effect blacks out.
The finding is material, and is an information finding while the person holds the scene or placed the clip: that is decided each time the finding is read, so it follows the person's decision without checking the video again.
A picture that cannot be read through in a minute and twice the video's length is `picture_unmeasured`: it never passes, and is tried again on the next pass.
A video checked before this existed (version 2 of the check) stays checked, and keeps its film.

### What an edit leaves of the work already done

A small edit buys nothing it does not need (#556, `earlier-work.ts`).

- A scene that lost a line plays the take it had without that line, when the take says every line that is left, alike and in order.
- The footage chosen for a line stays under it while the line is still about the same thing, which at least half of the words that carry either say.
- A picture or a card a person or the assistant put under a line is the plan's and stays until someone changes it.
- A scene edited by hand on the timeline is left as it is, as before.

### How the cut is directed

A video's plan says how it is cut (#554), in optional fields that automatic production, a person and an assistant change alike, each as one undoable step.
A video whose plan says nothing is cut exactly as it was before: it is never made again because the app learned to do more.
A scene is cut the new way when its video has a `direction` or the scene has a `cut` of its own (`directsCut`).
Its captions are phrased as thoughts, end with what says them and follow its take's pieces, and nothing beside it shows again the film it plays.
Every other scene is cut as before.

| Where | Field | What it does |
|---|---|---|
| `storyboard.structure.direction` | `filmSound` | How much of the film's own sound is heard under the narrator: `off`, `quiet` or `present` |
| | `dialogueCaptions` | Captions the film's own words while they are heard |
| | `ending` | How long the last picture stays after the last word, and how long the fade to black at the end of that lasts |
| | `episodes` | Names the season and episode on screen when the story moves to another one (#587) |
| `scene.cut` | `pauses` | The whole silence heard after a line, in milliseconds |
| | `room` | How much of the film plays before and after a quoted line |
| | `moment` | A scene with no lines plays this stretch of film, with its own sound |
| | `filmSound` | This scene's level in place of the video's |
| | `footage` | The footage shown while a line is said, in place of what was chosen for it |
| | `voiceDb` | How much louder or quieter the narrator is in this scene, from -18 to 6 dB (#556) |

A new video made from a source collection starts with `DEFAULT_DIRECTION` (`scene-cut.ts`): quiet film sound, captions on dialogue, and an ending that holds 1.8 seconds and fades over one.
An existing video gets it only when someone turns it on.

**Season and episode.**
A video that settles its treatment first also starts with `episodes`.
Its scenes then name where in the series they are, small and for three and a half seconds, worked out from the finished cut without a model call (`episode-labels.ts`).
A label begins where the film settles into an episode that is not the one last named: when one episode holds the scene, at its start or, where it opens on a glance, at the first shot of that episode long enough for the label, and otherwise where the film stays in one for ten seconds or more.
So a scene that opens on a glance at another episode is still named, where its own story begins, and a glance never is.
A scene has one label at most, is at least four seconds long, and the last label began at least twelve seconds before.
A label gives way to every title, card and motion graphic shown where it would be, also one a person placed, and the next place the film settles into that episode may carry it instead.
The look at a finished draft never turns the labels on or off, because nobody asked for it; a person's own request does.
Its clips are on a track of their own (`t-labels`), so a label never holds up a scene or the render.
The numbers are read from the names the files were imported with, and only from a clear code such as `S01E02`; footage without one, and season 0, where specials are kept, has no labels.
When the video's footage is from more than one series, a label names the series too, and a file whose series is not known has none.
A scene edited by hand keeps the label it shows, which counts as shown and is never a reason to ask the person anything.

In a run started since #602 a label belongs to a stretch of film and not to a scene (`episode-runs.ts`).
It comes as the film changes to another episode, or at the first moment of the same stretch that is free of titles and graphics, and is gone before the film leaves that episode, so it never lies over a picture of another.
A stretch counts from five seconds, or when it is most of its scene, and labels are at least eight seconds apart.
It says the episode's title too when the file's name has one, over the season and episode.

**Footage placed on a line** is always what that line shows.
It is taken clear of what the video shows elsewhere where that can be done, and is shown again where it cannot, because a story that goes back to a moment means to.
Only titles and printed words are still left out.

**Pauses buy nothing.**
A take covers a scene, and a pause is made by playing it in pieces (`take-pieces.ts`), cut in the quiet the voice itself left between two lines, which is found in the audio.
A pause longer than that quiet opens a gap, and a shorter one leaves some of it out.
A take is cut only inside a silence of at least 120 ms that was measured in it, never at a time an engine or a transcription named: those are off by up to half a second, and a cut there took the end off a word (#600).
A shorter one counts only where the voice's own times name the very same gap.
Where the voice left no silence between two lines the pause is not made, and a line is not taken out of a take there: the scene is narrated again.
All of this is for a run made by the rules of #600 (`source.craft`): in any other, a take is still cut where it was, so a video started before keeps every pause it has.
When a new take's words are written down they are corrected the same way (`take-times.ts`): each sentence's end is matched, in order, to one of the take's silences, and its last word ends and the next begins at that silence's edges.
The silence a take opens or closes on is between no two sentences, so it is never one of them.
Takes made before keep the times they were written with.
In a run made by the rules of #600 (`source.craft`) a pause is the silence heard: at a scene's end too, where the voice's own closing silence and the next take's opening one are part of it (`withHeardEnd`), so a slow local voice and the video's own leave the same silence (`JOIN_HEARD_MS`).
The words keep their times inside the pieces, so captions follow, and no caption stands through a silence, also one in the middle of a sentence: what comes after it has a caption of its own.
The quiet is read from the audio, so the scene's realization keeps where each piece was laid (`realization.take`).
Captions therefore follow a take that is moved, also when its clips were trimmed or split, and a time a person gave a caption stays theirs.

**The film's sound** under the narrator is one steady sound in a run started since #582 (`source.steadySound` on its run record, set only at the start).
Each picture's own sound changed wherever a picture did, fell away to nothing where a word was near, and left complete silences.

- One stretch of the film lies under a whole narrated scene at one level, and the pictures above it are silent (`room-tone.ts`).
  It is a scene's clips on a track of its own (`t-room`, shown as Film sound), role `ambience`, which the mix lowers by a further 12 dB while a voice is heard, as it does music.
- The stretch holds no word of the film's transcript, spoken or sung, with the room words are given, no titles, and no moment whose notes name a singer, a song or music.
- Nor does it hold music nobody named, which film without words often is.
  Held notes are lines in the spectrum that last, and a room has none: `tonality()` (`tonal.ts`) measures how far the strongest lines between about 120 and 2000 Hz stand above the noise beside them, for every second and a half.
  A part of the film where any of these measures more than 9 dB is never used, also when there is nothing else, because a phrase of a score that comes round under a voice is worse than no sound.
  Over whole stretches of real films plain noise measured 4.5 dB, rooms 6.7 to 12 and scores 13.4 to 28.8, but from about 9 dB up a score that comes in halfway, or lies under a noise, hides in such an average, so the limit holds for every moment and not for the average.
  Between about 2000 and 7000 Hz the same measure finds a beep, such as a telephone's or a monitor's, and a part where it is more than 12 dB there is never used either: plain rooms of real films measured 6.3 to 9.6 dB, and a beep heard in one 19.4.
  It cannot hear everything: music without held notes, such as a drum alone, dense music whose notes hardly stand out from the noise beside them, a beep much softer than the room, and any tone below 120 or above 7000 Hz all pass for a room.
- Nor is it ever an event that would come round with every repeat: a part that must be turned down more than 20 dB, such as a crowd, or whose loudest tenth of a second is more than 20 dB over its quiet ones, such as a bang, is never used, also when there is nothing else.
- The parts left are ranked: plain, near the level wanted (what is louder counts against it), even, long enough to repeat without being noticed, and near the picture shown in the scene's longest silence.
  At most 12 seconds are used, one shorter than 3 seconds only for want of another, and film before the first word or after the last only when there is nothing else.
  They are measured on this computer from what FFmpeg decodes, at most 24 stretches for a scene in its own films and 36 in all, each for at most 20 seconds; no model is asked.
  After a stretch that held only music or beeps the next one is taken from elsewhere in the film, and a film that does not answer is not asked again.
- Its level is 29 dB under the narrator's own loudness for `quiet` and 23 dB for `present`.
  A loud stretch is turned down, and a quiet one is played as it is, never louder than its file, because the preview cannot play that.
- A stretch shorter than the scene begins again under the narrator's words, in as few places as fill the scene, and in a silence only when no other way does.
- A scene whose own films have no such stretch, or only one that would play below about -60 dBFS or is shorter than 3 seconds, takes one from the films of the scenes nearest to it.
  When those have none either, an information finding names the scene (`no_film_sound`), its silences are silent, and the run goes on.
  The same finding names a scene that has to do with a stretch so faint (`faint` on its record), and a narrated scene that shows no film.
- When the film it would come from cannot be read, the scene stays as it was, with a finding that offers Resume (`film_sound_not_read`), and the video is not rendered until it can be read, as with a moment of film.
- The stretch and its level are recorded with the scene's film, and kept with it: a film that cannot be read later changes nothing.
  A scene a person changed by hand is given none, and keeps the one it has as they left it.
- Film that speaks or plays for itself has its own sound and nothing under it.
  A moment of film comes in and goes over half a second.

A run started before keeps the sound it was made with, also where its creator changes it, and `off` gives no sound in either.
There it is the gain of the footage's own clip (`film-sound.ts`), so the preview and the export play the same, and it moves with its picture.
It is low under the voice, comes up where the narrator is quiet, and is silent around anything said in the film while the narrator speaks, so two people are never heard at once.
A silence of 1.2 seconds or more is left to the film with all its sound: a song's words are in a transcript too, and muting them there would be a hole.
A held frame such a silence begins over is let go there: the film moves on from that very frame, with its sound, so the silence is the film's and not a stopped picture without any.
In a run with `directs` (#615) it is let go no longer than its own shot lasts: a picture chosen to end on would otherwise cut to whoever the film shows next.
It is held longer where the film ahead has no picture, so that what plays ends before that ([Film without a picture](#film-without-a-picture)), and it stays held when its shot or its picture ends too soon to be worth it.

**Film that plays with its own sound** is cut and levelled by what is heard in it, in a run made by the rules of #600 (`source.craft`; `film-edges.ts`, `film-cut.ts`).
A run without the mark never listens to a film and keeps its clips.

- **What was said** is taken from the film's own subtitles where they can be read (`film-words-read.ts`): once for a run, before anything is researched, in the whole scenes the treatment's moments are in.
  Their words correct the transcript for this video only, in its times, so research, claims, quotations, captions and cuts all say the same.
  The library, its version and every other video keep the transcript as it was.
  What changed is one step record of kind `find-footage`, which every later pass, the controller and the assistant read through `libraryOf`.
  Scenes that follow one another are read together for up to five minutes at a time.
  Where a film's subtitles cannot be read, around one line of it, in one stretch or in all, the transcript is kept there, with one information finding for the video (`subtitles_not_read`).
  Subtitles that match less than a quarter of the words heard in what was read of a film, such as a track for what is foreign only or one of another cut, say nothing about what is not said: no word is taken out for them, and the finding counts that film.
- **A quotation** plays whole sentences.
  Its edges lie in the quiet found between the words, never in one of them, with a fade as long as the quiet allows (`quotationEdges`).
  Its captions show everything said in it, unless a person worded one of its lines.
- **A moment** always has the picture it was chosen for in it, or it is left out (`stretchHolding`).
  Directly after a quotation from the same film it goes on from the very frame the quotation ended on, without a gap or a fade.
  It begins a little before a blow it shows, which is never faded in.
- **Music that belongs to the film's score** is not played: such a moment keeps its picture and is given the steady sound of its place.
- **One level for each stretch.**
  A quotation plays as loud as the narrator, and a moment 2 dB under.
  Nothing is turned up above its file: where a quotation is quieter than the narrator, the narrator and all that is laid beside it are turned down instead, by at most 4 dB, for the whole video.
  That is worked out once for the first draft's voice and once for the video's own, and kept.
- **No cut is a switch.**
  Up to 0.9 seconds of the film are heard before its picture comes, under the narrated scene before it, and up to 1.3 seconds after it is gone, under the scene after it, where nobody speaks or sings and no score plays.
  They are clips of the scene they lie under, on a track of their own (`t-beside`, shown as Film sound at cuts).
  The compiler takes that track as the sign that a quotation's captions are all that is said in it.
- Each stretch is measured once, on this computer, and kept as a step record, so a scene never moves by itself.
  A film that cannot be listened to now is cut by its transcript at its own level, with an information finding (`film_not_heard`), and is measured by a later pass.

**Room around quoted words** never reaches into the words before or after them, and never starts or ends on a flash of another shot (`withRoom`).
In a new script it also ends before a fade to black or white ([Film without a picture](#film-without-a-picture)).
Film a dialogue scene or a moment plays is not shown again in the scenes beside it.
When a video ends on film, whatever of the ending's hold the film does not give after its last word is given by holding its last picture, and the fade lies at the end of it.
The last picture stays at least as long as the fade lasts, so nothing said fades away.
A scene made into a moment shows none of the captions it had before the pass has put its film there.
A moment whose film cannot be read, or that lies past its end, is reported (`moment_not_realized`) and the video is not rendered until it can be shown, as with a dialogue scene.
A scene that would lie on a clip a person placed by hand, or push one onto another, is left as it was and reported with that clip and its time (`clip_in_the_way`, #556); the video is not rendered again until the clip is moved or taken away, which starts the next pass.

**Captions** of a scene cut the new way are phrased as thoughts (`caption-phrases.ts`): up to 60 characters, broken at a breath or before a new part of the sentence, with no word or two left alone.
The film's own words are captioned from the first one said and are gone soon after the last, so none stands through its silence.
Where a person put a caption of their own over a dialogue scene, theirs stays, and the film's words are captioned beside it.

In a run started since #602 each captions clip also says who speaks (`voice`), and that decides two things.

- The film's own words are in a light tint of the brand's accent, everywhere in the video, and the narrator's stay white.
- The phrases follow speech (`spoken-phrases.ts`).
  Two speakers are never in one caption: who speaks is read from the library's notes where they are sure (`film-turns.ts`), and else every sentence of the film stands alone.
  An answer is shown when it is said and not with its question, "Dr." ends no sentence, and one word of a sentence is left alone only after a silence of more than a second and a half.

The parameter is stored with the clip, so the compiler makes such captions again in the same way, and every caption made before is phrased as it was.

**One look.**
In a run started since #602 episode labels and title cards take the brand's typefaces, its dark, its light and its accent (`filmStyle`, `film-look.ts`), as the motion graphics beside them do.
The look is written into each clip, so a video keeps it when the brand changes until its scenes are made again.

### Music

Music is the creator's own file, in the plan as `storyboard.structure.music` (#559, schema 14): the media, how present it is (`quiet` or `present`) and the scenes it plays under, or null for every narrated one.
CreatorBrio never finds, buys or makes music.
A file can be used when it was imported by a person, its use is on record and it lasts at least 15 seconds.
Importing a file records that the person may use it, which the import form and **Use as music** say; CreatorBrio cannot check it.

After the scenes are laid out, every pass fits it to them (`music.ts`):

- It plays under narrated scenes and leaves wherever the film speaks or plays by itself, which has its own sound and score.
  A passage of less than six seconds has none, unless the creator named its scenes; then two seconds are enough.
- After film it goes on from where it was, begins again when it runs out, with a soft join, and fades out with the video.
  When it runs out within six seconds of a passage's end it ends there, instead of beginning again for a moment.
- Its level is set from what FFmpeg measures on this computer, 9 LU under the narrator's own loudness for `quiet` and 5 LU for `present`, and the mix lowers it by a further 12 dB while a voice is heard.
  A mastered song is far louder than a recorded voice, so a fixed gain would bury one narrator and be lost under another.
- It comes up in the breaths between lines, and stays down in a silence that was left to the film (about a second or more with the film's own sound opened, `filmsOwn`), whose words, score or quiet are what is meant to be heard.
  In a scene with one steady sound of the film's place under it (#582) that is every silence of 0.8 seconds or more between the narrator's takes.
  That sound is chosen without the held notes and the beeps CreatorBrio can measure, so it seldom adds a second tune to the creator's; what the measure cannot hear is under [the film's sound](#how-the-cut-is-directed).

It is separate from `direction`, so music on an older video never cuts it again.
A plan written again keeps the video's music; a new video has its brand's ([Video Playbook](video-playbook.md)).
Music a person placed or changed by hand on the timeline is theirs: no pass lays the plan's music again, with an information finding (`music_by_hand`), until they use a file as music again, which replaces it, or agree to the assistant replacing it.
A sound that is not music, because it is shorter than 15 seconds or was made by CreatorBrio, goes on a track of its own (`t-sounds`) when it is added to the timeline, so an effect never counts as the music.
The pieces beside it that they did not change then keep their place in the film like clips placed by hand, and are cut short for what they would lie on and at the end of the video.
Deleting a piece of the plan's music, as it was laid or changed by hand since, takes the scenes it was under for as long as any other piece out of the plan's music, and at least the one it was under longest, so it does not come back; with the last scene the plan has no music.
The plan names scenes and not moments, so in a scene longer than the piece the rest of that scene's music goes too.
Holding a frame of film that is heard moves what follows, but not the pieces automatic production laid, which it fits again in its next pass; while production is stopped they wait for **Resume**, and may until then be heard under film that speaks.
**Use as music** is refused with a message while the run does not follow edits, because nothing would lay the new music.
A file that is gone from the library leaves the video without music and is reported (`music_missing`), as is music that has no passage to play under (`music_nowhere`); neither stops a run.

### Motion graphics

**What is chosen.**
In a run started since #531 (`choosesGraphics` on the run), one editor's call reads the whole script and may put a graphic of the person's [library](video-motion-graphics.md) on any lines of a narrator scene (`graphics-choice.ts`); an empty list is a good answer.
It is never asked for a scene where the film speaks, one that is a moment of film, or one the person keeps.
It is offered at most 40 graphics, favourites first: those for every brand or this one that say what they are for and fit this format with their own example, ones that show pictures only where the film has as many to give them (below), and ones that leave the film in view only in a video made from footage.
One whose example could never be read or has no room above the captions is not offered, and a damaged file is left out alone.
A kind the video's playbook never wants is not offered, and the others are offered at its pace, so the seconds the editor reads are those they need; its energy is advice, and its size is applied to what was chosen ([video-motion-graphics.md](video-motion-graphics.md#chosen-automatically)).
The editor is told what a design draws round each input (quotation marks, a unit, a shape) and what it writes by itself.
It is told how many seconds there are from each line to the end of its scene and what each word takes to read, and when the video has no film, where a graphic is the only picture there is and more of them are welcome.

In a video made from a treatment (#585) the editor is also told what the video argues, its question and what comes back changed, and which turns of such a story earn a graphic: the question, a new part of the argument, somebody the argument turns on, words set against deeds, a jump of years, and the words that return.
Before that it chose two for the 187 lines of the first long draft, because it was only told that most lines need none.
No number is asked for, and every rule below holds as before.
The editor is also told which designs that fill the picture would do it with a light page in the video's brand, because between two shots of dark film that is a flash of white, and not to print words the film itself says there.

A design that shows a picture is given one of the film's own (#589, `graphics-pictures.ts`).
The editor chooses it by a label and by what was written of it, so only pictures are offered that cannot be of anybody else: somebody the lines or their claims name, known for certain, alone in the whole moment, named in the picture's own note, in the story's present and with nothing printed over it.
Two episodes may each have somebody called the same: a person known by one name, in more than one film and not in many, is only taken from the one film the asked scenes show, and not at all when that is not clear.
In a moment with others in it, even the picture kept of one person's face often shows another's.
A name several people share is that of the one seen most, and somebody who is only described has none.
At most sixteen are offered, four of one person, the weightiest moments first and from different films where there are some.
The film a picture is from is listed among the video's media, so its rights and credits reach the export.

In a run started since #602 who is seen is known shot by shot and not by moment (`people-on-screen.ts`).
A moment holds several people as a rule, so asking for one with a single person in it left few pictures, and a name could come over whoever was on screen.
A shot shows a person alone when a picture inside it is described, and the description names them and nobody else.
Read against twenty such pictures of real films, it was right in all of them.

- A name over the film comes with the first shot long enough to read it in that shows its person alone, and leaves with it. One whose person is not seen alone within six seconds after its lines is left out: by then it introduces nobody.
  Without such a shot it is left out and reported.
- Pictures of people are offered by the same rule.
- Both readers are told what each shot shows, one after another.
- The pictures of the moments a line cites are offered as well, for that line's graphics only (`eventsOffered`), so two events can be set side by side.
- The pictures the treatment had in mind are told to the editor as what was intended, never as evidence.
- What a graphic is for is said around what a listener cannot hold (`LISTENER_GRAPHICS_ADDENDUM`): who somebody is to somebody, two events against each other, a jump in time, and the question or the thesis with its return.
  It copies an unbroken run of the line's words, so the caption gives way, and never covers the face or the evidence the line is about.
  An empty answer is still a good one.

**What is allowed.**
The server fills the design from nothing, so its examples never stand for content, and refuses what breaks a rule (`graphics-rules.ts`, `figures.ts`): every figure drawn is in the lines, the claims they cite or the quotes under those, with the same value and decimals, and a percentage only for a percentage; a shape shows a number as a part of a whole, or beside others, only when a source does; a quotation is the evidence's words exactly, and whoever is named beside it has no word that one source does not have; and the words fit, can be seen and can be read in the time there is.
One that dims the film without hiding it, as a title over it does, is judged by what is lost: its own words have to be read over black film, over white and over any between, and captions through it ([video-motion-graphics.md](video-motion-graphics.md#chosen-automatically)).
A picture is one of those offered, and no graphic shows one twice.
What a claim rests on that was only seen in the footage (#537) can be shown, never quoted.
A second call, by the verifier in a fresh context, then reads what is drawn, with its place and what its shapes show, beside those sources, and passes a graphic only when a viewer would believe nothing they do not say.
Other units, months and eras are judged only there.
For a graphic that leaves the film in view it also reads who and what is on screen for as long as it can be there, which may be longer than its lines, because a person's name over a picture says that this is who is seen; when that is not known, no person is named.
Of each picture a graphic shows it is told who is in it, because a name beside a picture says so too.
That is read from the cut the scene is about to get (`filmShown`), so film pinned to a line, held or put in to fill the time counts.
What was on screen is kept with the verdict (#585).
When a line later gets other footage, as a look at the draft may give it, its graphic over the film is read once more by the same call, and one that does not pass, or could not be read, is left out and said to be (`graphic_not_shown`), with what the reader found wrong, which need not be the film.
It comes back without a call when the film it was passed for does.
One a person changed is never taken away: it is read again when the film under it changed where they put it, not because they moved it, and when it may no longer fit they are told (`graphic_film_changed`, information).
One chosen before verdicts were kept is not read again.
An answer without a usable verdict on it refuses it.
A check that fails or takes too long shows nothing either, but settles nothing: the choice could not be made, and only the check is made again.
The step's report counts what was refused by rule: R1 to R3 for naming something that is not there or taken, R4 to R15 for the server's rules in the order they are numbered in `graphics-rules.ts`, R16 for the second reader.
A refused graphic is left out, and nothing is asked again to repair it.

**What is kept.**
Each scene has one `choose-graphics` record of the lines it was asked about and everything chosen for them, written before the plan (`graphics-plan.ts`), so nothing is bought twice.
The editor's answer is kept before it is checked, for exactly what it read, so stopping between the two calls pays for nothing again.
A chosen graphic the plan lost, by an undo followed by Continue or a crash, is put back without a call; one the person deleted is not, nor one it had replaced.
When the lines of a graphic, or the claims behind them, change, only those lines are asked about again, and a new graphic of the same design keeps the look, pace, place and timing the person had given the old one, and the film under it is read at that time.
One with the person's own words stays, and is reported (`graphic_words_kept`, information).
So are the lines of one that changed while it was missing from the plan.
A changed line that had no graphic buys nothing, and a scene whose script was rewritten is asked about anew.

**When it cannot be made.**
The choice never stops a run or holds a review: without it the video is made with no graphics, and `graphics_not_chosen` (information) says why.
The budget has to cover both calls, up to US$1.50 at the shipped caps, before the first is made.
An error nobody foresaw counts as a choice that could not be made.
The next pass tries again, up to three times for each call and the same lines; while a try is left the finding is `resumable` and the Studio offers **Resume**.
A library with nothing this video can use is no failure and gives no finding.

**Where it is shown.**
A graphic chosen for the video is an entry in its plan, `storyboard.structure.graphics` (#531, schema 15): the graphic itself, filled and in its look, the first and last line it is about, the words it should be complete on, and what the person changed of it since.
Its clip lies over its narrator scene on a track of its own (`t-motion`), above the captions and below the closing fade, and every pass lays it out again from the entry (`graphics-layout.ts`), so it follows its words when they are said again:

- It is complete as the words it lands on are said, never starts before its first line, and never makes its scene longer.
- It is shown for as long as its lines, but no longer than its design lasts and no shorter than its words can be read: 0.3 seconds for each, and at least 0.8 for a text.
- Two are never shown at once: one ends where the next begins, or begins earlier.
  Between two that need the same time the later is left out, but never one the person changed.
- One that fills the picture hides the captions while it is shown; the SRT and VTT files keep them.
  One over the film moves up from the captions said meanwhile, and is left out where there is no room above them or no film behind it.

One that is left out stays in the plan and is reported (`graphic_not_shown`, information).
So is one that stayed in a scene edited by hand when its lines moved to another scene: it is not drawn there, and only the person takes it out.
One whose lines, or the claims behind them, say something else since is not laid out ([video-rendering.md](video-rendering.md)).

What a person does to its clip is theirs, never makes the scene theirs, and is kept when the narration is made again: when it begins, counted from where it would be, how long it is, its place in the picture, its look and its words.
Moving it or changing its length keeps both when it begins and how long it is, and it is not moved or cut again for a graphic they did not change.
Changing its look, pace or words alone moves nothing, because they saw it where it is.
Where they put it in the picture it stays, also over the captions and also where it was designed ("As designed" in the inspector).
One moved out of its scene through the API is brought back into it, and one they deleted does not come back.
A scene's `realize` step reads its graphics only when it has some, so every other scene's evidence is as it was.

### The story as a whole

A source script can have good chapters and still not be a story (#515).
So its writer plans before it writes, and one editor reads the whole draft before anything is committed or recorded.
What makes good commentary is in the [storytelling guide](../research/video-studio/storytelling-guide.md); the prompts apply it without naming any film.

**The plan** (`story` in the answer, `src/lib/story-plan.ts`) is the question the video raises, its point of view, its beats, each linked to the one before by cause, contrast or discovery, how the ending answers, and any point a still or an original illustration would make clearer.
The writer offers two or three openings that differ in kind and says why the first is the best supported.
The first section may be a dialogue section, so a video can open on the footage.
The plan is stored on the storyboard's structure (`structure.plan`, schema 8) and the openings with their reasons on the script; the recorded opening is always the script's real first line.
A plan that is missing or malformed is left out and never refuses a script.

**Tones.** A tone holds from the line it is given on to the end of its chapter or until another is given, also across footage, although each scene is narrated by a take of its own.
A narrator line may carry one of the seven narration tones, stored as that line's delivery, apart from its words, its captions and its transcript check ([Eleven v4](video-narration.md#eleven-v4)).

**The review** (`story-review.ts`, `STORY_REVIEW_VERSION`) reads the plan and every line in the order it is heard, the footage's own words included, with estimated times.
It also reads each silence, how long the film stays after a quotation, and each moment nobody speaks over, so it can say where a line explains what the footage just showed or where a hard moment is talked over.
It judges the opening, the reason to stay, how parts connect, repetition, what each quotation is for, whether it sounds spoken, and whether the ending answers the opening.
It judges no facts: the chapter reviews do that afterwards and still fail closed.
Nothing reads the whole again after them, so in a run started since #580 they correct what is wrong or unsupported and change nothing else ([A run that only corrects](#a-run-that-only-corrects)).

**One rewrite.** A material finding buys one rewrite of the whole draft, checked exactly as the draft was, quotations resolved again.
The rewrite is given the minor notes too, each with its weight, since it is the only one there will be.
The rewrite is reviewed once, and is kept unless that review finds more material problems than the draft had.
A rewrite the script's checks refuse leaves the draft in place.

**A run with a treatment** is also judged on whether it says something a viewer would not have seen for themselves (`insight`), and is rewritten up to twice while a material finding stands.
Its review has its own version; a run without one keeps the review it had before treatments, so a review already paid for is read again and never bought twice.
What is material and still open after that is reported as `story_open`, not as a note, so it is never passed over in silence.

**Advice.** What is still open is reported as `story_note` on every pass until the person approves the script, and the Studio's Story tab lists it.
It never holds the video, asks for a decision or buys a call.
A note about a line is dropped once that line changes.
A review with no usable answer lets the script go on and is reported as `story_not_reviewed`.
A call the provider fails stops the pass as any model step does, and after three tries the script goes on without the review.

This happens while the script is a draft in the step ledger, so it cannot reach a person's edit, a locked scene or a recorded take, and a committed script is never reviewed or rewritten whole again, whatever version changes.
The script's record names its review (`outputs.story`), and each call is stored under the draft it was made for, so a restart buys neither again.

**The playbook** ([video-playbook.md](video-playbook.md)) is read by the researcher, to choose what to look for, and by the writer, the story editor, the chapter critic and the repairer.
The fact verifier never sees it.
Its preferred seconds and picture shares are the brand's, or the balance the person chose for this video, and guide the writer's choices without ever being a quota ([The balance of one video](video-playbook.md#the-balance-of-one-video), #514).
What it says of motion graphics is for the step that chooses them only; where the brand says nothing of these, a start copies in what two of its videos taught ([What two videos teach](video-playbook.md#what-two-videos-teach), #531).

### Length

A scene's length has one authority (#396): a narrated scene lasts as long as its take and a short silence (`sceneMs`), and any other scene as long as it is laid out (`narratedFrames`).
The silence is 400 ms, except after a take Eleven v4 made through Text to Dialogue (#510), where it depends on what the viewer hears next (`joinTailMs`): 150 ms before the same chapter's next narrated scene, 250 ms before the film speaks, 500 ms before a new chapter and 600 ms at the end.
One pause at every join is part of what makes narration sound read aloud.
Every other take keeps 400 ms, so no video already laid out changes length.
Before a take exists, one estimator gives a narrator scene's expected length (`src/lib/video/autopilot/scene-length.ts`): its words at the voice's rate, counted as narration counts them, plus the same 400 ms.
The same module gives a scene's planned length (`durationTargetMs`), the length of its title card while it has no take and of the silent version: its words at the same rate, at least three seconds, without the 400 ms.
Both are built on one estimate of a line's words at the rate.
A measured length always replaces the estimate.
A dialogue scene (#477) plays a stretch of its source at the source's own pace: its planned length is that stretch, in whole frames (`dialogueSceneMs`), with no three-second minimum and no 400 ms, and a new script's length is checked counting it so.
Since #555 a dialogue section is planned and checked at the film its scene really plays (`quotedFilm`, the same for both): the whole sentences its words are in, with the room kept around them, and, when it ends the video, the hold its film does not give.
The check also counts each moment, what each pause adds to an ordinary breath, and the closing hold after a last narrated line.
A beat scene keeps its planned length, so there is no second timing system.

The voice's rate is measured, never assumed (`voice-rate.ts`): the median words a minute of the takes this installation already bought with the same engine, voice and model, each timed by its registered audio.
The takes are read from every production's `autopilot/takes/` with their narrate step records, and matched by what the step asked for (the engine the pass chose, the voice and the model), never by what an engine says of itself.
With fewer than 3 takes of at least 8 words it is 150 words a minute.
The voice is the production's own, else its brand's, with the engine and model it would be narrated with; with no voice or no engine it is 150.
The rate is derived whenever it is needed, never stored in the production, and nothing is bought to measure it.
The 12 takes of the first real run (#274) said 137 words a minute pooled and 143 as the median of their own rates, against the 150 the script had been sized at.
The median reads faster than the pooled pace because short takes run fast, so a script accepted at the very top of the target can still run past it, and the director is told the words that hold for a voice somewhat slower or faster than the rate, not only the words the check accepts (below).

A new script is written to a time budget: the brief's target at the voice's rate, less the 400 ms each scene keeps after its take.
The budget assumes one section, and so one scene, about every 15 seconds of the target's middle, from 2 sections up to the 32 a script may have.
The director is told the rate (`wordsPerMinute`), the number of sections the word limits assume (`sectionsAssumed`), what a section more or fewer moves them by (`wordsPerPause`), and two word ranges.
The range to aim for (`targetWords`) is the middle half of the target, narrowed to the words that keep the expected narrated length inside the target whatever the voice's true pace, within a stated uncertainty of the rate.
The uncertainty is 10% while the rate is the 150 default (the first real run spoke 9% slower) and 5% once it is measured (in that run the median of the takes' own rates read about 4.6% faster than their pooled pace).
So the lowest words to aim for are those that reach the start of the target at a voice faster than the rate by the uncertainty, and the highest are those that stay inside its end at a voice slower by it.
For a target of 153 to 207 seconds, which assumes 12 sections, the words to aim for are 408 to 454 at the default 150 (the middle half alone would be 404 to 472, and 472 words at 137 words a minute run about 211 seconds), and 369 to 431 at a measured 137.
When the target is too narrow for that, as for a 15 second Reel or a 90 second one, the director is told one count, given as both ends, and it errs short.
It is the middle of the target, but never more words than stay inside the target's end at the slowest pace within the uncertainty, and never fewer than the limits below accept.
Running past a target whose end is the format's maximum is what this guards against, because a video longer than its format exports is left silent after its takes were paid for (`narration_too_long`).
A 90 second Reel has a target of 77 to 90 seconds and assumes 6 sections, which keep 2.4 seconds of pauses.
The middle of that target is 203 words, which at the 137 words a minute of the first real run is 88.9 seconds of speech, 91.3 with the pauses, 1.3 seconds past the 90 the format exports.
The director is told 197 words instead, 89.96 seconds with the pauses at the slowest pace of 135, inside the 187 to 219 words that are accepted.
A 15 second Reel (15 to 17 seconds, 2 sections) is told 36 words at the default 150 rather than the 38 of the middle, which would run 17.7 seconds at 135, and 36 is also the fewest words it accepts.
The limits (`acceptedWords`) are the words at which the expected narrated length at the rate reaches the start and the end of the target, and the director is told that a script outside them is refused.
They matter most for a short target, where the accepted window is a few words and each miss is a paid attempt that fails the step, and the words to aim for always lie inside them.
Every section keeps a 400 ms pause, so both ranges and both limits hold for the sections the director is told they assume, and not for any number of sections.
For each section a script has beyond them, `wordsPerPause` words come off the minimum and the maximum of both, and for each one fewer the same number is added.
`wordsPerPause` is the 400 ms at the rate, in words to a hundredth: 1 at 150 words a minute, 0.91 at 137.
The told limits, at the default 150 and at a measured 137:

| Target | Sections | Aim for at 150 | Accepted at 150 | Aim for at 137 | Accepted at 137 |
| --- | --- | --- | --- | --- | --- |
| 15 second Reel (15 to 17 s) | 2 | 36 | 36 to 40 | 35 | 33 to 36 |
| 90 second Reel (77 to 90 s) | 6 | 197 | 187 to 219 | 179 to 190 | 171 to 200 |
| 153 to 207 seconds | 12 | 408 to 454 | 371 to 505 | 369 to 431 | 339 to 461 |

So a 15 second Reel with 4 sections is accepted from 34 to 38 words at 150, and the 153 to 207 second target with 16 sections from 367 to 501.
At 150 words a minute the arithmetic is exact, a word is 400 ms, and a count one word outside a limit is refused and one on it is accepted.
At any other rate each line's length is rounded to a tenth of a second, and a limit is a whole number of words rounded from a fraction, so a count within a few words of a limit can go either way; the director's instructions say so, and the tests hold a count one word inside to be accepted and three words outside to be refused.
The margin for the voice's pace is built for the sections the budget assumes; with others the words to aim for move by the same words as the limits, which keeps that margin to within a tenth of a word for each section of difference.
A script whose expected narrated length (each section's words at the rate, plus its 400 ms) is outside the target is refused; that check is the target at the rate itself, not widened or narrowed by the uncertainty.
New lines' estimated lengths (`estimatedMs`) and new scenes' planned lengths (`durationTargetMs`), whether the script, a revised line or a chapter repair writes them, and the critic's view of a line's length, are estimates at the same rate.
The rate only sizes what is newly written or shown: no narration, line-revision or editorial fingerprint includes it, and a step reads it only when it is about to write lines or buy a call, so a pass over an unchanged production never reads it, and a change of the rate alone buys, revises, reviews and commits nothing.
The script's fingerprint includes it, so a script still to be written is sized at the rate of the moment.
A script already bought for the same inputs at another rate is committed without a new call, its lines and scenes planned at the rate of the moment and its length not checked again, and the script's attempts are counted without the rate, so a moving rate never allows more than three.
So is a source script bought before its writer could ask for silences and moments (#555) and not yet committed.

## Editorial review

Before narration spends anything on it, each chapter of a narrated script is reviewed by the critic in a fresh call (#346), the critic role's editorial task in the architecture's routing.
The review covers what automatic production wrote.
The critic never sees the story director's reasoning or another chapter's review.
It sees:

- the chapter's narrated lines automatic production may revise (`automaticMayRevise`, above), each under a label (L1, L2, ...) with its cited claims under labels of their own (C1, ...) and the person's note where a claim is theirs;
- in a run made from a source collection, the chapter's quoted lines that may be heard, in place after the line each follows, as the film's own words and never as a line to judge (#485);
- the titles that automatic production set on the chapter's scenes (a scene whose plan it last changed), including a beat scene the chapter holds by its place in the storyboard ([Script](#script)), under labels (T1, ...), and the chapter's own title as context;
- the line right before the chapter and the one right after it, as context only and only when automatic production wrote them (a person's line is never shown, and none further off stands in for it), and the brief as data;
- what the listener has already heard (#386): the narrated lines of the earlier chapters that automatic production wrote, in order, as context only, with how many of the person's are left out;
- what the chapter's earlier repair rounds found and changed (#386);
- how many claims the video may cite at all, and how many of the person's own lines and titles are left out.

A chapter reviewed without the chapters before it was told that something the video opened with had never been introduced.
So the critic is told that whatever the listener has already heard is introduced, and, where a person's line before the chapter is left out, not to report a reference it cannot place.
None of this context is an input of the review, so a changed earlier chapter never makes a later chapter's review stale.

A line held from narration (it cites a claim that may not be narrated now) is not shown.
It is left out of the review as it is left out of the captions, and nothing repairs it.
A person's own content is left out too: lines they wrote or edited, and titles they set (a scene whose plan they last changed).
Only narrator lines count as the person's: a quoted line (#476, #477) is the source's words, so it is left out of the review without being counted among the person's lines, and a chapter holding one still has its whole-chapter findings reported and repaired.
The critic is told how many, so it does not judge structure or pacing as if they were missing, and they get no editorial finding.
The lines, titles and claims were written from web pages or restate them, and a finding quotes the lines.
So each is printed inside an untrusted-content block a page cannot close, never beside the server's own labels and counts.
Both prompts say so, as the script's and the reviser's do.
A claim marked as the person's own statement is support for a line that cites it, like any other claim, and the critic is told so.

The critic reports findings against a versioned rubric: factual accuracy against the cited claims, structure, clarity, pacing, repetition, audience relevance and storytelling.
Each finding has its line or title (or the whole chapter), a severity (material or minor) and a suggested fix.
The server refuses an answer naming a line or title that is not in the chapter, an unknown rubric item, or unusable text.
The rubric's own rules are the server's, not the critic's choice:

- **Facts are supported by a cited claim or not stated.**
  A statement of fact in a line that cites no claim, or that its cited claims do not say, is unsupported however well known it is.
  The critic judges only against the claims shown, never from what it knows.
  A factual-accuracy finding is always material, whatever severity the critic gave it.
- **In a run made from a source collection, a reading of the footage follows from its observations (#409).**
  Such a run's rubric adds `interpretation`: a line that interprets the footage (what a moment means, why someone acts, what a scene shows beyond what is said in it) follows from the observations that line cites and from what their quotes say, says nothing they do not support, and never presents its reading as something the footage states.
  The critic is shown each cited observation with its quotes, each inside the transcript window the observation's verifier read it in (the sentences that hold the quoted words, up to three before and after them, and the scene's summary, laid out as the verifier's, #482), or marked as no longer in the collection's transcript or notes, so a reading the verifier accepted on the sentences around a quote is judged on the same evidence.
  It is told the claims were read from the footage's transcript by another model rather than written from web pages, that a quote and the transcript around it are all it has of the footage, that the scene summary is context and never support on its own, and that a claim marked as the person's own statement has no quotes and is support like any other.
  A line that states no reading is judged by the other items only.
  An interpretation finding fails closed as a factual-accuracy one does: always material, never taken on by the person with the chapter, and settled only once no line automatic production wrote is left in it.
  The interpretation item has its own version (`INTERPRETATION_RUBRIC_VERSION`), named only in such a run's reviews and repairs together with the rubric's, so raising it reviews every source-driven chapter again and no generated one; a generated run's critic gets the same instructions, schema and input as before, and is never offered the item.
  Such a run's repairer and reviser (#482) read every observation they may cite, and the ones the line cites, the same way, in the transcript around its quotes, under prompts of their own (`SOURCE_REPAIR_SYSTEM_PROMPT`, `SOURCE_REVISE_SYSTEM_PROMPT`, the generated rules followed by the source ones): what the claims are, how the transcript around a quote is read, that a line reading the footage cites every observation its reading rests on, and, for the repairer, that a reading a finding calls unsupported comes out (narrowed to what the cited observations show and citing them, or the line reads nothing, or it is removed), never said again in other words.
  The windows come from the verifier's own routine (`transcriptWindows` in the pass, `observationPassages` in `verification.ts`), never a copy, and each review, repair and revision names the ones it read: a change to the collection that moves a passage a chapter's lines cite reviews that chapter again with what is now there, one that leaves those passages where they were buys nothing, and a repair or revision recorded but not yet committed is never committed for passages that have since moved.
  A review made before #482 recorded no windows, so, like any review from before then, it holds across a moved passage until the chapter is next reviewed for another reason.
  A review records each observation's window on its own and still holds while every observation the chapter cites now reads as it did, so a person's edit that takes the only line citing one out of the chapter costs no review.
  The reviser is shown an observation still citable once, under its label, and one no longer citable among the claims the line cited.
  Without the source library a review made for the chapter's lines still holds, whatever transcript it read; a review, repair or revision that must be bought stops the run with a reason before any call, until the library is set up.
- **A video with no claim it may cite states no fact.**
  The director still writes a script of the target length, which pushes it toward facts of its own.
  The critic is told the video has no claim to cite, so every statement of fact in it is a material finding, and the repair takes the fact out rather than keeping or replacing it.
  `no_narratable_claims` stays an information finding: it describes the video (a brand message or a mood piece may have no facts), appears once, when the script is written, and is not something the person can settle.
  A material one would park every such video at "Needs your decision".
  What is a defect is a fact with no claim under it, and that is a material finding per line, repaired, and held if it stays.
- **A title states no fact.**
  A title cites no claim, so one that states a fact is a material factual-accuracy finding; a finding about a title's wording is only ever a note.
  Only the titles the scenes show are reviewed: the chapter list's own titles are shown nowhere yet (the scenes copy them), and changing it is outside any scene's scope.
  A title is reported, never rewritten: the finding names every scene that shows it and says to retitle them in the Outline, which the Studio lets a person do.
  The finding records the title as reviewed (`title`, #498), so the Studio tells it from a finding about lines: approving the script settles the review's findings about its lines and chapters, never a title's, which stays open and holds review until the scene is retitled.
  The title is theirs then, so it leaves the review and the finding with it, at no cost.
  A chapter in which every line is the person's keeps its earlier review's findings about its titles, and is not reviewed again for them.
  Hook options other than the selected one appear nowhere in the video, and the selected one is the first line, which is reviewed like any line.

Material findings on lines are repaired by the story director, who returns the chapter as it should read (#386).
What changed is committed in one change set scoped to those lines and the scenes that show them, and the chapter is reviewed again in the same pass:

- **A repair returns the whole chapter, so it can do what a finding asks.**
  Most findings about structure ask for a line to be added, split, moved or taken out, which rewording lines one by one cannot do.
  The answer lists every section of the chapter once, each with its lines in order: a line by its label, kept as it is or reworded, or a new line.
  A line left out is removed.
  A repair is bought only for a material finding about a line it may change (or about the whole chapter, when it may change any), and may then change every line of the chapter that is its to change.
- **Which lines a section has changes only where nothing of the person's is involved.**
  Lines are added, split, moved and removed only in a section that exactly one scene shows, where that scene shows exactly its lines, automatic production planned the scene last, the person has not decided it, no line of the section is left out of the review, and none carries a comment or a delivery direction, which automatic production never sets.
  Any other section is only reworded, its lines staying the ones they are, in their order.
  A scene given other lines gets their planned length too, returns to `proposed`, and is realized again in the same pass.
  That length is the one the scene has, moved by the words the repair adds or takes out, both timed at the voice's rate of the moment, so a scene planned at another rate is neither stretched nor cut by a repair that changes no words, and the check against the format's length counts exactly the lengths that are committed (#396).
- **A line keeps its id however it is reworded or moved.**
  A scene whose words a repair leaves as they were keeps its narration.
  A new line's id comes from the repair's fingerprint, so a repair committed after a crash is the same change set.
- **A repair is refused whole** when it leaves out, changes or reorders a line it may not change, leaves a section with no line or gives it more than 8 (or more than it had, when that was more), cites a claim it may not cite, passes a line's limits, or makes the planned video longer than its format allows.
- **A second round reads the first (#386).**
  The critic and the story director are given what each earlier counted round found and what it changed, so a second round neither asks for the opposite of the first nor brings back what the first took out.
  The critic is also asked to report every material problem in one review.
  What the story director reads of the earlier rounds is an input of its repair; for the critic it is context, so a review is kept as any other.

- **At most two repair rounds per chapter, counted over its history, never over a clock.**
  The rounds a chapter has used are the highest round among its repairs under the rubric and prompt versions in force that followed the chapter's anchor.
  The anchor is the script and the revisions of the chapter's lines (the writes automatic production made for a reason other than a repair), each by its step fingerprint.
  Every repair records the history it followed: the current anchor and every record an earlier repair of the chapter named.
  It counts while it names every record of the current anchor, so a clock set back, or a ledger from a machine whose clock ran ahead, gives no round back.
  A record a repair of the chapter has named is never new again, wherever it returns: a deleted line brought back by an undo or inserted again with its id, or a section that a regrouping of the chapters takes out of the chapter and puts back, regains its revisions without regaining a round.
  A record no repair of the chapter named is new, and the repairs before it stop counting: a revision after a corrected claim, or a revision made earlier in another chapter whose section a regrouping moves into this one.
  A repair recorded before anchors were kept names none, and counts, so such a ledger gets fewer rounds, never more.
  Nothing else gives a round back: not a person's edit or deletion of a line (which only removes records from the anchor), an undo or a restore, a line inserted again with its id, a regrouping that brings in no revision the chapter's repairs did not name, a stop, a crash, or a repair that changed no line.
  A new rubric or prompt version, or a corrected claim that revises one of the chapter's lines, gives it two rounds again.
  Rounds made under an earlier version are not counted, and are not told to the models either.
  One pass makes at most two repairs of a chapter whatever the ledger says, the round rising with each, and a stop is honoured between one repair and the next.
  A finding still open after the second is reported as `editorial_open` with its suggested fix, and the production is not advanced to review; no third round starts.
  The rubric is never lowered to pass.
- **Repairs follow the script's rules for lines.**
  They work by line id against the document as it is.
  They may change only a line automatic production may revise (`automaticMayRevise`, above), and only when every scene that shows it is one the person has not decided (`heldBy`).
  No line of a script the person approved is changed, as no revision changes one.
  A repair naming a line that is not in the chapter, citing a label it was not given (a claim that may not be narrated), or citing more than 6 claims in a line, is refused whole.
  A repair stored before #386 holds only the lines it reworded: it is still read for what it wrote, and never committed again.
  A stored repair that is not valid, or that the chapter or the video's length no longer allows, is never committed or bought again: the chapter stays as it is with its findings and a material `stored_repair_invalid` finding, and the person edits its lines in the Outline.
  A stored review whose findings are not valid is passed over, and the chapter is reviewed again.
- **A repaired line is automatic production's own line.**
  It is recorded like the script's and the revisions' lines, on the record that commits the change (with the round and the anchor it followed, so a crash after the commit keeps them), and rebuilt from the proposal when a record lost it.
  The pass therefore never mistakes it for the person's, and a claim it cites changing revises it like any generated line.
- **A scene the person decided is reported, never held against the run.**
  A material finding on a line or title in a scene they decided (`heldBy`) is reported as `editorial_on_your_line`.
  So is a material finding on a line of a script they approved, which says the script is theirs.
  Like other decisions that are theirs, it never holds review.
- **A whole-chapter finding stops once the person edits a line of the chapter, except for a fact.**
  A finding about no line in particular names how to settle it: edit any line of the chapter in the Outline.
  Once the person owns a line there they have taken the chapter on, and its whole-chapter findings are dropped from the report and buy no repair, so what is repaired is what is reported.
  A factual-accuracy finding is never dropped this way: the review fails closed, so a statement of fact no cited claim supports stays held after the person's edit of another line.
  It is repaired only on the lines automatic production may change.
  Its review is kept for what is left of the chapter, so it is settled only once no line automatic production wrote and no title it set is left.
  Its message says so, and names what the chapter still holds: that an edit of one line does not settle it, and to rewrite every line of the chapter that automatic production wrote, to retitle every scene whose title it set, or both.
  A chapter in which the person has rewritten every line is asked only to retitle its scenes, and one whose scenes they have retitled only to rewrite its lines, so the message always names an action that settles the finding.
- **A finding about a line names it.**
  Every finding about a line carries its id (`lineIds`, as the narration gate's findings do), so the pass headline counts a material one as a line that needs the person's decision instead of saying nothing needed doing.
  The Outline marks each line a material editorial finding names (`editorial_open` or `editorial_on_your_line`) with the finding's message, from the latest pass's report ([video-studio-page.md](video-studio-page.md#automatic-production), #356).
  Such a finding also records what the line said when it was reviewed, its text and claim links (`lineContents`), so the mark can say when the line has changed since.
  The other findings that name a line, such as a claim changed under it (`claim_changed_*`), are counted by the headline but not marked in the Outline; a line held from narration is marked from the document itself.
  A material finding about a chapter as a whole or a title on screen names no line, and the headline counts it as a finding that needs the person's decision, so a pass that made nothing never says nothing needed doing while the production is held for one.
- **Minor findings** are reported as information.

A review is kept while nothing automatic production wrote in the chapter has changed: its lines and titles, the claims they cite, whether any claim assessed as supported may be cited, and the rubric and prompt.
Nothing a person does to their own content costs a review or a repair, because it is not in the review.
Retitling a scene, or editing, replacing or deleting a line, only takes items out of what the chapter holds.
A review made of at least the items left, in the same order and context, still holds for them, with its findings about what is gone dropped.
Its report says how many lines or titles it covered are no longer in the review, because they are the person's now or are held from narration.
A change to automatic content (a revised or repaired line, a corrected claim, a claim that may now be cited) is a new item and reviews that chapter again, and only that chapter.
So is a chapter a repair took a line out of, although its earlier review covers every line left: it reads differently because automatic production changed it.
A new rubric version re-reviews every chapter; a new interpretation version re-reviews every chapter of a run made from a source collection (#409).
A new prompt version re-reviews only the chapters whose review found something material: a review made under the version just before it, with the same rubric and content, that found nothing material is kept (#386).
For a run made from a source collection the version just before is either version one lower (`previousEditorialPromptVersions`), and a review made before #482, which named no transcript windows, counts as made under the version before, so the source prompt version's introduction reviews only the source-driven chapters whose review found something material.
A narrated production made before the editorial review existed is reviewed on its next pass (a change a person or an agent makes notifies an idle run), which may repair lines automatic production wrote and spends from its budget.
A person's own claim does not count as one that may be cited, for the same reason.
A changed brief does not re-review: an existing script is never rewritten for a new instruction, so its review is not redone for one either.

After a lost ledger the lines nothing attributes to anyone fail closed.
A stamped line is always attributed (#380): one stamped as automatic production's is reviewed and repaired as before the loss, and a person's or an agent's is not reviewed, so what follows concerns lines from before schema 5.
One exception: a claim that changes under a cited line stamped as automatic production's, when no record of writing its words remains, is reported (`claim_changed_under_edited_line`, naming the line as automatic production's whose record was lost) rather than revised, since a revision needs what the claims said when the line was written.
When the script is automatic production's own and the ledger holds no record of it, every narrator line without a record that matches it is reviewed, never changed, and its material findings hold; a line that is not the narrator's is not reviewed at all.
The first memory of a line (taken on the first pass after the loss, for uncited lines too) is its baseline, so the person's edit, with its claim links kept or cleared, makes it theirs and settles it.
A line the person inserts after the loss is reviewed the same way until they edit it.

### A run that only corrects

A script made from footage is read once as a whole and rewritten once before it is committed ([The story as a whole](#the-story-as-a-whole)), and nothing reads it whole again.
A chapter's review and repair used to come after that with less in view than that reader had: the film's words in earlier chapters, the silences and the moments nobody speaks in were not shown to them.
So a repair could add a line that said what a quotation had just said, or explain what the film was about to show (#580).

Every run started from a source collection since #580 carries a mark, `source.correctsOnly` on its run record.
It is set when the run starts and never added later, and the pass reads the mode from it alone.
A run without the mark, which is every run started before and every video researched from the web (its script has no reading of the whole), keeps the review and repair described above to the letter: the same prompts, inputs, severities and fingerprints, pinned in `tests/autopilot-whole-story-review.test.ts`.

In a marked run:

- **Both models read everything the viewer has met** (`StoryAround` in `editorial.ts`), in the order the storyboard plays it, before the chapter, between its lines and right after it.
  That is the narrator's lines, the film's own words, each planned silence, how long the film stays after a quotation ("up to", since the film may leave less room), and each moment of film with nobody speaking.
  Such a moment is shown only as its length, and the models are told that they are not told what it shows: what the writer hoped it shows was never checked against the film.
  A line of the person's own is said to be there and is never shown, a line held from narration is met by nobody, and the last chapter is told that the video ends after it.
  All of it is context, as the earlier chapters' lines are, so it never makes a review stale.
- **Only truth is material.**
  A factual-accuracy or interpretation finding stays material whatever the critic called it, with everything that follows from that above.
  Every other finding is a note (`editorial_note`), whatever the critic called it: it buys no repair, changes no line and holds nothing.
  The server decides this (`parseFindings`), and the critic is told it, and asked never to suggest a new line, another order or an explanation.
  That includes a line that breaks what the brief says to avoid (audience relevance): it is a note the creator can read, and is not repaired.
  A repetition finding names the earlier words it repeats, the film's included.
- **A repair corrects the lines named, and nothing else** (`parseCorrection`, `correctable`).
  The story director answers with a list of corrections, each one line reworded or taken out, and has no way to give a new line.
  It may change only the lines a finding about truth names, and of those only what a repair may change above, so a line the person wrote, a scene they decided or a script they approved stays theirs.
  Such a finding about the chapter as a whole names no line, and nothing says which line it is about.
  It opens every line of the chapter that may be changed only when no material finding of that review names a line that may be changed.
  Otherwise it stays open and is reported as the other open findings are; when the review after the correction finds it again and names no such line, the second round may repair it.
  A line is taken out only where its section may lose lines, keeps another line, and no planned silence or room depends on the line.
- **What an answer asks for beyond that is left out, and the run goes on.**
  That is a new line, a change of a line that was not named, the removal of a line that has to stay, and corrections that would make the video longer than its format allows.
  A finding this leaves open is reported as any other after the second round.
  Only an answer that cannot be read, names a line the chapter does not have or one line twice, or cites a claim it may not cite is refused, as a repair is.
- **Each line has a number of words to keep to**, its own and five more, room to say that something seems so and not for an explanation.
  A longer line is not refused, because a refused answer stops the run: the step's report gives the words of each corrected line before and after, says which passed the number, and counts what was left out.

So no line is ever added or moved, none changes without a finding about truth that names it or, where none names a line that may be changed, one about its whole chapter, and nothing else about the script buys a repair.
It is not a promise that a corrected line reads better: the model still chooses its words, and the chapter is reviewed once more after it.
A correction is stored, committed, counted as a round and recovered after a crash exactly as a repair is.

## Watching the draft

Everything above judges words on a page.
A video that reads well can still drag, talk over a face, show the wrong picture or repeat itself, and none of that is visible before it is rendered.
So a run whose record carries `watches`, which every run made from a source collection does since #584, looks at its own finished draft before the video's own voice is bought.

**A draft costs nothing to narrate.**
When the video's voice is a paid one and the local speech server offers a voice, the draft is narrated by the local voice, its pace matched to the video's own.
Such takes are replaced once the draft is settled, and the narration check and the length warning wait until then.
A scene the person edited by hand or marked meanwhile is never narrated again over them, so it still speaks with the local voice: the material finding `narration_draft_voice` names it and says what gives it the video's own (a change to the scene asked of the assistant, or an undo and Continue; only the undo for a scene locked or rejected), and the video does not go on to `review` until then.
Without a local voice, or when it fails, the video's own voice is used, within the narration cap as always; a Stop while the local voice speaks is not a failure of it.
Once the video's own voice has charged for a scene, placed or not, a look changes nothing that costs narration.

**A look** gives the assistant's reviewer the file itself: a picture every second and a half on contact sheets, how loud each half second is and where it is silent, beside the script, the timing and the measures a review always has ([video-assistant.md](video-assistant.md#a-review-of-the-whole-video)).
It names at most fourteen problems with the changes that mend them, and each change is worked into a copy of the plan and tried before any is made.
What can be made is committed as the `system` actor inside the run, never over anything a person wrote (words they had the assistant write included), placed or changed.
It is a step of its own to undo, never part of an edit before it, and what follows it is no part of that edit either.
The video before it is kept as a named version.
Only the file of the video as it is now is looked at: one edited since it was made is made again first.

**The rounds.**
1. The draft is rendered and looked at, improved and rendered again, at most twice (`DRAFT_LOOKS`).
2. The video's own voice is bought once and the video rendered.
3. One last look at that file changes only serious things that cost no narration.

In a run marked `craft` (#603) what is looked at each time is a small, quick [draft](video-rendering.md#render-jobs), and the video itself is rendered once the looks are done.
Before a draft is rendered, pictures that could not be chosen for the lines are asked for once more, so a look does not judge pictures nobody chose.
Problems a look left open are told of the video itself, never of a draft.
Where the budget does not reach a look, the video is made without it and says so.
A look whose changes the engine refuses changed nothing and is counted as a look, so it is not paid for again; the serious problems it found are told.
A clip a look takes out of a scene that lists it is taken out first, with the scene's record of its clips, because automatic production's own records are never stored together with what is planned (`clipsTakenFirst`).

A look that finds nothing to change ends the rounds early, and a draft that needed no other voice is then the finished video, which the next pass advances to `review`.
A look that fails before the voice is bought stops the run and says that Resume tries again; after three such tries the video goes on without it and says so (`draft_not_watched`).
Claude that could not be started or that the person's plan did not carry, a Stop, an undo (which pauses the run as always) and a video edited meanwhile are no tries and no looks, however often they happen, and no narration is bought because of them.
What a look had already cost is charged all the same.
Naming a version changes nothing, so it does not make a look be repeated.
Problems a look found and could not mend are reported as `watched_open` and shown in the Studio and in the conversation; they never hold the video, and nothing waits for the person.

**The finished file is measured.**
Nobody looks at what the last look changed, so a run marked `craft` measures the video itself after its export check, with FFmpeg and whisper.cpp and no model call (`last-file.ts`, #603).
It looks for:
- a join inside one narration take with the voice above -40 dB in the 50 ms on both sides of it (`voiced_join`);
- a quotation whose first or last word is not heard, each heard in its own clip because whisper.cpp passes over film dialogue in a whole mix (`word_cut`);
- a moment of film that never shows the picture it was described by (`picture_missed`), or that is a song at full level (`song_played`);
- a scene 7 dB or more away from what was said before it, and a moment of film that much louder than it (`level_jump`).

Each is told as `watched_open` and in the conversation, with its time, and holds nothing.
What could not be measured, because a tool, a model or a drive is not there, is named once (`last_file_not_measured`) and measured by a later pass that can.

When a scene the last look changed came out with a fault it did not have in the draft before, the look's change to that scene is taken back and the video is rendered once more.
That happens at most once in a run, never where somebody changed the scene since, and is said with what is left open.

**A line no correction settles is put back as it was, or taken out.**
A strict reader of an essay finds something new in every rewording, so a finding can outlive both repair rounds, and elsewhere such a finding keeps the narration waiting for a person ([Narration](#narration)).
In a run that watches its draft each line a material finding still names after the last round is dealt with instead, by the server and with no model call (`withoutOpenLines`), as one change that can be undone.
A line that said something else before, which a review read and none ever found wrong, says that again (`passedWordings`): a look at the draft may add a word nothing supports to a line the lines after it lean on, and taking the line out would leave them pointing at nothing.
Any other is taken out.
A chapter with a line put back is reviewed as it then reads, unless it was before, and a wording found wrong once is never put back, nor one that cites a claim which may not be narrated now.
A line that no correction was asked for as it is worded now, such as one a look at the draft wrote, is corrected first, for at most two rounds more in its chapter.
The chapter's review holds for the lines left, so a cut buys no review and never leads to another cut.
An information finding (`editorial_note`) quotes the line and says why, for as long as it is out or reads as it was put back.
A line the person brings back is never changed again, by a cut or by a correction of its own or of its neighbours (#594, `broughtBack`): one that a correction or a cut took out and that is there, or one that reads as one of them found it, unless the last to change it wrote just that.
Which was last is told by the video's own revisions, recorded with each script, revision and repair, and never by a clock.
A line automatic production wrote again since is its own, though it says the same: it is known by the order of what was stored and by the line's authorship stamp, which an undo brings back with the words.
A look at the draft keeps such a line as it keeps words of the creator's own.
A line that has to stay (the last of its section, one the person holds, one a planned silence depends on) stays, as does a chapter a finding is about as a whole.
Its finding stays open and holds `review`, but the video is narrated and finished around it.

The looks appear in the conversation beside the editor, marked as made before the video was finished, with what each change did.
A look costs about US$1 to 3 at API prices on the person's Claude subscription; the first one of a nine-minute draft, which made 23 changes, cost US$2.41.
US$4 (`WATCH_CAP_USD`) is reserved for each: a call or a search of the footage begins only while the most it may cost is left of that, and a look whose cost is not known is charged all of it.

A run made before this has no mark and is never watched, reviewed or changed by itself.

## Narration

Within a narration budget the person sets, a narrated run narrates each scene that says something, once per content (#348).
A scene is a script section, so its take is its section's narration; the engines are those of [video-narration.md](video-narration.md), the code is `src/lib/video/autopilot/narration.ts` and `narration-check.ts`, and the steps are `narrate` and `check-narration` in `pass.ts`.

- **What a scene says.**
  Its script lines that may be narrated now (`lineNarratable`), joined by single spaces in Unicode NFC (`narrationText`), never the hooks; a held line is never sent or spoken, and a scene whose every line is held stays silent.
  Only the narrator's own lines are narrated (`spokenLines`, #474): a quoted line, one anchored to words someone says in source footage (`spoken`) or spoken by anyone but the narrator, is never sent to the engine, placed as a take, charged or counted in the length estimate (`expectedSceneMs`), because the source's own sound says it; a scene that says nothing else stays silent, and a scene mixing both is held (below).
  This is automatic production's choice of what to narrate only: the shared caption and take rules (`captionShown`, `takeSaysOnly`) are unchanged, and a dialogue scene is the film with nothing over it, so its quoted lines have no captions (#483).
- **A dialogue scene is the film (#483).**
  A scene with any line that is not a narrator line (`hasQuotedLine`) is a dialogue scene, and it is never narrated.
  In a run made from a source collection it is realized as one a-roll clip of the film at its quoted lines' anchored words, snapped with `snapRange`, with its own sound and nothing over it; the clip is the snapped span's whole frames, rounded down, so it never runs past the media.
  An anchor names places in one transcript, so in another, as after the film's sound was transcribed again, it can name other words (#544).
  A scene with a line whose words are not where its anchor names them is not realized, with the material finding `dialogue_not_realized` (`quotedSpan`); a line a person reworded keeps its footage while the anchor is in the transcript it was quoted from.
  A scene that also holds narrator lines is not realized: it is held with the material finding `dialogue_not_realized` naming the reason, so its take and captions stay as they are, and narration waits for it (#489).
  A narrator scene shows the film's footage near the evidence of the first observation it cites (`footageCandidates`) on the b-roll track, in pieces of at most 6 s, muted at -96 dB, under its narration and captions, and keeps the brand background and title card when no footage is found; where footage was chosen for its lines it shows that instead ([Footage under narration](#footage-under-narration), #536).
  Narrator footage comes only from the stretch of each film between its first and last spoken words, so opening titles and end credits are not shown under narration (#485).
  Evidence that itself lies before the first word or after the last, as something only seen can (#537), is shown from there; titles known from the viewing stay out.
  Lines with a picture chosen for them show a held frame or a card there instead ([Pictures](#pictures), #513).
  Footage media the production does not use yet are registered as b-roll first.
  The render waits while a dialogue scene lacks its film clip, or while the pass reports one it cannot realize (the material finding `dialogue_not_realized`, for example without the source library), even when an earlier pass left its clip; the narrator's scenes are still narrated unless a mixed scene holds narration.
  A quoted line is never one of an editorial review's lines to judge and its section stays fixed for chapter repair, because automatic production may never revise it (`automaticMayRevise`); claim-driven revision leaves it as it is.
  In a run made from a source collection the critic and the repairer are shown the chapter's quoted lines in place, each after the line it follows, as the film's own words, which they hear but never judge or change, and the source critic counts them for structure, repetition and flow (#485).
- **No budget, no narration.**
  A run without a narration cap makes the silent version with an information finding (`narration_budget_not_set`), since narration spends the person's provider credits, and reaches `review` with estimated timings.
  The cap is set at start (`narrationCharacters`) or through the budget route; one set on an idle or waiting run narrates at once, one set while a pass runs is acted on by one more pass unless that pass failed or stopped at a cap, and each take's cap check reads the caps from disk.
  A raised cap never continues a failed or budget-stopped run by itself: the person presses Resume, as the run states say.
  Nor does a Resume pressed while a pass is still running (through the API, or a panel that has not caught up): it is followed by one more pass, which goes on only if the running pass left the run listening, so a take whose outcome is unknown when that pass fails is sent again only on a Resume pressed after the failure (#366).
- **Narration asked for and not made holds review.**
  With a cap set, no voice (`narration_no_voice`), no engine set up (`narration_engine_not_set_up`; for a voice on the local engine, the finding says what is missing, #349) or an engine whose plan refuses the production (`narration_<code>`, in the engine's words) makes the silent version with a material finding, and every material finding whose code starts with `narration_` holds `review`.
  In a video already narrated, no engine or a refusing one leaves every take in place and only the scenes that need a new one without narration, which the finding names (#566).
  The local engine charges nothing, so its takes are never stopped at the cap and settle to no characters, but a run still narrates only with a cap set.
- **The voice is fixed before the first take.**
  The production's voice, or else its brand's default, is written with `setVoice`, naming the engine and the model, so a later change to the brand or to an engine's default model never changes a narrated production ([video-narration.md](video-narration.md#configuration)), which only the person moves to the brand's voice, from the run's panel ([video-studio-page.md](video-studio-page.md#automatic-production), #512); it is written again whenever takes are placed on a production without one, as after an undo past it.
  A pronunciation entry the entry rule refuses is dropped, with an information finding (`narration_pronunciations_dropped`), and one engine is built per pass, whose plan check runs once.
- **What a take depends on.**
  Its fingerprint names the generator and its version, the engine and its adapter version, the model, the voice id, what the engine is sent of the delivery (`deliverySent`) and the scene's text; the delivery is the voice's defaults under the scene's own, with only the pronunciations the text uses (`pronunciationsUsed`, a line's over the scene's over the voice's).
  ElevenLabs is sent only its speed (the rate, clamped to 0.7 to 1.2), its stability (from the energy) and the pronunciations, or on Eleven v4 no speed and the tones ([video-narration.md](video-narration.md#eleven-v4)), so a pitch, a pause, an emphasis or a rate past the clamp buys no new take; the local engine is sent what its declared capabilities apply, the rate within 0.25 to 4 and the pronunciations, so an energy, a pitch, a pause or an emphasis buys no new local take either (#349, [video-narration.md](video-narration.md#the-engine-contract)).
  A spoken line's pauses, emphasis and tone are moved to the take's word positions; a line's own rate, energy and pitch, and a scene's own pauses and emphasis, are not sent.
  The narrator's nearest words before and after the scene are sent for continuity, also across the footage between them (#555), and recorded as digests, never fingerprinted, so a claim correction re-narrates only the scenes whose lines changed, a pronunciation change only the scenes that say the word, and a change of voice, engine or model every scene, with no research, verification or script again.
- **A scene the person holds is never narrated.**
  Nothing is bought for a scene `heldBy` names; it is compared with the take its narration clip plays, as its narrate record names it, so it is reported only when its narration would now be made otherwise, and when the rest is narrated and it has no take a material `held_scene_not_narrated` finding names it without holding `review`.
- **Editorial findings about lines gate narration, not the person's render.**
  A chapter whose review has an `editorial_open` finding about one of its lines or the chapter as a whole is not narrated (one about a title holds `review` but not narration): its scenes stay silent with an information finding (`narration_waits_for_editorial`), and the run does not reach `review`.
  The other chapters' takes are bought and kept, and no take is placed anew until every chapter is clear, while a take already placed stays as it is; the compiler reads no editorial finding, so the person may preview and render meanwhile.
  A run that watches its draft never waits this way ([Watching the draft](#watching-the-draft)).
- **A scene whose text cannot be shown holds all new narration.**
  While a scene's title or lines are ones realization would refuse (`title_too_long`, `caption_too_long` for a scene with lines, `unusable_text`), nothing is bought or placed, with an information finding (`narration_waits_for_text`) naming the scenes; the realize step's own finding holds review, and the takes already bought are kept.
  Every other scene whose current take is already placed keeps it, as with an editorial finding, so no scene is laid out silent and narrated again while the text waits, and fixing it lays out only that scene (#366); with no take placed yet, the video is silent until then.
- **Never longer than the format.**
  A narrated scene runs as long as its take and the silence after it (400 ms, or on Eleven v4 what follows decides, [Length](#length)), so after the takes are made and before any is placed the narrated length (narrated scenes as their takes, every other scene as laid out) is checked against `format.maxDurationMs`.
  When it is longer, the video is made silent with a material `narration_too_long` finding giving the seconds over, the brief's target and the three longest narrated scenes, and the takes bought are kept; buying stops once the takes made and 400 ms for each remaining scene pass the limit, and the finding then says "at least".
  A narrated length within the format but outside the brief's `targetDurationMs` is an information finding (`narration_off_target`).
  Here, and in the expected length below, a video made shorter because its footage bears no more is too short only below that length ([The idea and the treatment](#the-idea-and-the-treatment)).
- **Told before it is bought when the video will miss its length (#402).**
  Before a pass buys its first take, it estimates the narrated length with the estimator of [Length](#length): the takes there are as they are (those this pass has, and those recorded for later scenes, which it would reuse), every other scene to narrate as its words at the voice's rate, the pauses its plan asks for and the 400 ms, the last one with the hold of the video's ending, and every other scene as it is now (`expectedNarratedMs` in `narration-length.ts`).
  When that is outside the brief's `targetDurationMs`, nothing is bought: the scenes that play a take keep it and the others wait without narration (the video is silent when none has one), and the report gives a material `narration_expected_off_target` finding giving the expected length, how far it is from the target, the rate the estimate used and whether it was measured or the default, and how to go on: change the lines in the Outline, or press Resume to narrate it as it is.
  The check comes before anything a take would spend, so a "Try once more" press is not used up by a pass that warns.
  The run records the warning (`lengthWarning`): the digest of what each narrated scene says and of the target, the expected length and the target themselves (#451), never the text and never the rate, and the pass whose report gives it.
  Resume accepts it (`accepted`) only while the latest report is that pass's and shows the finding, so a warning the person has not seen is never accepted: a Resume pressed while the pass that gives it still runs, after a restart interrupted that pass, or after an undo whose pass shows another report, accepts nothing, and the next pass warns again.
  Once accepted, a pass that would buy takes for the same scenes and target buys them, after a stop at the narration cap too; "Try once more" and Continue resume the run the same way, so they accept a warning shown in the same way, and a pass that warns instead leaves a "Try once more" press unspent.
  After an accepted warning, another is given only when the target changed, when the video misses it on the other side, or when the miss is longer than the one accepted by more than a tenth of it and at least a second (`stillAccepted`, #451).
  Takes seldom last exactly what was estimated, so a miss no longer than the one the video's scenes have now is covered too (`takenFurther`), without a tolerance, so that small edits do not add up unseen.
  So correcting a line of a video whose length was accepted narrates its scene without asking again, and so does a change that brings the video closer to its target.
  A change the person asked the assistant for accepts the length it leads to, once, because its answer said what it does (`acceptLength`, #556); each such change carries its own.
  An expected length inside the target clears a warning not yet accepted and buys in the same pass, as before; an accepted warning stays, so an estimate that moves back outside the target with the measured rate does not warn again for the same scenes.
  A later scene's take bought before a crash and not yet registered is estimated from its words, not timed; with no target there is nothing to warn about.
  The information finding after the takes exist (`narration_off_target`) stays as it is.
- **Metering.**
  Before each take, its expected characters (the text sent, respellings applied, in code points) are checked against what is left of the cap, and the run stops as `budget_exhausted` before a take that would pass it, naming the scene; a take from an engine that charges nothing (the local engine, #349) is never checked, since the cap bounds only what an engine may charge.
  They are then reserved under the take's fingerprint (`budget.narrationReservations`), none for an engine that charges nothing (the local engine, `NARRATION_ENGINE_CHARGES`), and settled exactly once, in the write that removes the reservation, to what the engine reports: `provenance.characters`, `charactersCharged` on a failure, or all that was reserved when it may have been charged without an answer (`possiblyCharged`), which the run's reason then says.
  Possibly charged characters are kept apart from those charged, in `budget.narrationUncertainCharacters` (#366), as `uncertainUsd` is for model calls: both count against the cap, and the Studio shows them separately.
  Characters a run counted as possibly charged before #366 stay in `narrationCharacters`, so they are shown as charged: never less than may have been billed.
  Rolling back to code before #366 leaves `narrationUncertainCharacters` uncounted, so such a run has that many more characters left of its cap than it should; lower its narration cap by them before resuming it.
  A stop after the engine charged for a take it could not deliver records the failure first, and the stop's reason says what was charged.
  A pass after a crash settles each reservation left from the take kept for it, or else at what was reserved as possibly charged, with an information finding (`narration_outcome_unknown`).
- **A failed take.**
  It is never retried in the pass: the run stops as `failed` with a material `narration_take_failed` finding, and the failure (code, class, characters, whether it may have been charged, the provider's request id) is recorded against the take's fingerprint and logged as a `narration_failed` event, with no text or key.
  A take the engine charged for and could not deliver is not sent again until what the engine is sent changes, even when only its download broke, and the finding names what to change for the engine in use (for ElevenLabs the lines, the energy, the voice and the rate within 0.7 to 1.2, or on Eleven v4 the tone in place of the rate); any other failure is tried again when the person presses Resume.
  Its finding also offers "Try once more and resume" (`retryCharacters`, the characters it is expected to cost again; #366): pressed, the person's grant names that exact request (`narrationRetries` on the run, by scene, to its narrate fingerprint), kept beside any other scene's, and the run resumes, so that pass may also narrate other scenes waiting, within the narration budget.
  The next pass that narrates checks the narration budget as for any take, then marks the request's record `retried` (its `retryOutcome` "unknown" until the engine answers) and clears the grant before it sends the request.
  A request so marked is never offered, granted or sent again, whatever came of it (charged, possibly charged, unknown after a crash or a stop, or not charged), until what it sends changes; a second press while it is out is refused, and a grant written anyway is ignored and cleared.
  A crash after the mark and before the request left reads as a request whose charge is not known, and is blocked like any other, so it fails safe.
  The mark, the grant and every other file the ledger replaces are synced to disk before they replace the old one, and their folder after, so a power loss cannot undo a mark already acted on.
  A grant is cleared once a pass that narrates reaches its scene and sends that request or passes it over (a scene held, waiting or narrated differently); a pass that stops before the scene, at the narration cap or otherwise, leaves it standing for the Resume that goes on; an agent can never grant one.
- **A take paid for is never paid for again.**
  The moment it is paid for, before it is settled, its audio is kept in the registry's generated folder (`narration-<productionId>-<fingerprint prefix>.wav`) with one atomic record of it, its word timings and what the engine reported (`autopilot/takes/<fingerprint>.json`).
  Then it is registered as generated media (`creatorbrio.narration`, whose rights stay unknown until a rights policy decides, #275), its word timings are written to `transcripts/<mediaId>.json` by the production-service, and it is recorded as the step; a pass that stopped in between, or a take an undo removed, is restored from what was kept without calling the engine.
- **Placing.**
  The service adds the narration track (`t-narration`, an audio track of role `voice`) when missing, and each take's media with role `narration`, labelled with the words it says, in one change set.
  Realization places the whole take at the scene's start, makes the scene's clips as long as the take and the silence after it, and times its captions from the take's words as the compiler does (`wordCues`); a scene whose words cannot all be captioned is reported (`captions_unfit`) and not realized.
  The planned length (`durationTargetMs`) stays the estimate made when the scene's lines were written, at the voice's rate then ([Length](#length)), and later scenes ripple as for any change of length.
- **Never half spoken.**
  When a scene that needs a new take cannot get one (no engine, a take charged and not delivered), it waits without narration while the takes already placed stay, and with none placed the video is silent, with the finding that says why (#566).
  A take paid for and not placed yet, because the voice ran out after it, is placed with those that stay.
  A scene whose text cannot be shown, and the chapters an editorial finding holds, wait in the same way.
  A video longer than the format is silent as a whole, and the takes bought are kept.
  Before each purchase the pass looks whether the video was edited since it read it, and starts again if so, so words that were just changed are not paid for (#566); a take already asked for is kept and used again when its words come back.
- **Unchanged, nothing is spent.**
  A pass over an unchanged narrated production reuses every take and check, calls no engine and commits nothing.
- **The narration check (`check-narration`).**
  Each placed take is transcribed again with whisper.cpp (`whisper-cli`, found as FFmpeg is or at `CREATORBRIO_WHISPER_CLI`, with the ggml model at `CREATORBRIO_WHISPER_MODEL`) after FFmpeg resamples it to 16 kHz mono.
  The words heard are compared by word edit distance, ignoring case, punctuation and hyphens, with the scene's words both respelled and as written, the closer counting; more than a fifth different is a material `narration_mismatch`, which holds `review`, and numerals are compared as written.
  Its fingerprint is the check's id and version, the transcriber (tool, model file name and size), the take's media id, the scene's text, the text sent and the threshold.
  Where whisper.cpp, its model or FFmpeg is missing, or a take cannot be transcribed, it is reported as not run with an information finding (`narration_not_checked`), and nothing is recorded, so it is never counted as passed.
- **The provider key stays in the server.**
  It is read only by the engine, never put in a model's environment, a log, a finding, a document or the client's state ([video-narration.md](video-narration.md#no-provider-key-is-in-any-models-environment)); findings carry CreatorBrio's own words.

## Budget and model spend

Each production has a cap on estimated model spend, $8 unless the person chooses another (at most $100): a narrated run reserves each call's whole cap before it starts.
The meters are the spend the Claude CLI reports (`total_cost_usd`), narration characters charged and possibly charged against their own cap (`narrationCapCharacters`, metered as [Narration](#narration) says) and other paid media, which is zero so far.
The figure is an estimate from the CLI, not a bill.

Before every call the pass writes an attempt record reserving the role's whole per-call cap.
A call is started only when the remaining budget covers that cap; otherwise the run stops as `budget_exhausted` and says how much the next call may cost.
The cap is never shrunk to fit what remains, because the Claude CLI checks `--max-budget-usd` only between turns and an outline is one turn: a smaller cap would not bound it.
The budget is therefore an estimate-based limit, not a hard one: a call can still cost more than its cap, and whatever the CLI reports is charged.
After the call the attempt records its outcome: a reported cost counts as spent; an outcome with no reported cost (a timeout, a killed process, an unreadable answer) counts its whole reservation as `uncertainUsd`, and so does an attempt still `reserved` when a pass starts after a crash.
No call is claimed to happen exactly once.
The charge is saved before the attempt is marked finished, so a crash in between leaves a reserved attempt that recovery charges again in full: counted twice rather than never. Recovery follows the same order: it saves the whole reservation as uncertain spend before marking the attempt uncertain.
A step fingerprint gets at most three attempts per role, succeeded and uncertain ones included; then the run fails and says so, rather than retrying without limit.
A claim's verification is the one exception: its claim is left unassessed with an information finding and the run goes on ([Claim verification](#claim-verification)).
A call the person stopped is charged its whole reservation but does not count towards the three; the budget bounds those.
The step records the model that actually answered, from the CLI's per-model usage, not only the route's alias.

A model call that was cut off at its time limit, or whose answer never came whole, says nothing about what was asked, so it is made once more in the same pass while an attempt and the budget are left (#592).
The first is charged its whole cap as uncertain, as any such call is, and the step reports what both cost.
A second such call in a row ends the step as a failed one does, and Resume tries again.
A Claude web search that timed out is made once more in the same way, where the budget still covers it and the researcher after it.
A look at the draft is one attempt with an amount set aside for it, and a call of it that was cut off is made once more from that amount; its searches for footage are not.
A call that did answer, also one that did not say what it cost, and paid narration, are never made again by this.

A Claude web search is a paid call too, recorded as an attempt of the role `research.search` with a $0.50 cap: its reported cost is spent, and a search whose cost could not be read is charged its whole cap as uncertain.
A Brave search costs nothing here and is not recorded as an attempt.
Research starts only when the budget covers the search's cap and the researcher's together, which makes a search bought for a synthesis the budget then cannot pay for unlikely, not impossible: the CLI checks a cap only between turns, so a search can overrun its own and leave too little for the researcher, and the run then stops as `budget_exhausted` having paid for the search.
Before a search is bought, the researcher's attempts for the fingerprint are checked, so a step that can no longer ask buys nothing.
A search the person stopped, or that timed out, is charged its whole $0.50 reservation as uncertain, never the figure the CLI printed while it was stopped, as for a model call.
A search that reaches its own cap stops the run as `failed`, not `budget_exhausted`, because the cap is fixed for each search and raising the production's budget cannot help; the message says the search reached its per-call limit and that Resume searches again, or a new production can carry a link to a source.
It is not tried with the next search, and it is charged what it reported.
A search's reported cost counts only when it is a finite, non-negative number, as for a model call: any other figure is treated as unknown and the whole cap is charged as uncertain, so a bad figure can never reduce what the run has spent.
Once a Claude search has used its three attempts for a fingerprint, no fourth is bought: when the person's instruction holds links, research reads them and the pass records an information finding that web search was not run again; with no link it fails with the attempt-limit message.
A search that costs nothing (Brave) is never held to these attempts.
The attempt-limit message names the part that failed: the search found no pages research could read, or the researcher's answers were not usable.

The proposal and its cost are written to the ledger before anything is committed, so a crash between the call and the commit commits the stored proposal on Resume and never buys it again.

Model routes come from `data/video-models.json` when it exists (validated strictly) or the shipped defaults: `director.outline` on `opus` at `medium` effort, a $0.50 cap and a five-minute deadline; `researcher` on `opus` at `medium` effort, a $1 cap and a seven-minute deadline; `verifier` on `opus` at `low` effort, a $0.25 cap and a three-minute deadline; `director.script`, which writes the script, revises its lines and repairs chapters after an editorial review, on `opus` at `medium` effort, a $1 cap and a twenty-minute deadline (a script of more than ten minutes may cost 15 cents more for every minute after, up to $4, #586); `director.treatment`, which settles the idea and the treatment, on `opus` at `high` effort, a $2.50 cap and a ten-minute deadline; `critic.editorial`, which reviews one chapter per call, on `opus` at `medium` effort, a $0.50 cap and a five-minute deadline; `footage.search`, which words the search for footage, on `sonnet` at `low` effort, a $0.25 cap and a three-minute deadline; `footage.editor`, which chooses it, on `opus` at `medium` effort, a $1.25 cap and a seven-minute deadline (choosing for more than sixty lines may cost a cent and take six seconds more for every line after, up to $2, #586).
A cap set in that file is the installation's own: it holds for every call of its role, and is neither lowered nor raised for a video's length.
The child process gets `--model` and `--effort` explicitly, and the shell variables that would change the model, its aliases, the effort or thinking (`ANTHROPIC_MODEL`, the `ANTHROPIC_DEFAULT_*_MODEL` aliases, `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_EFFORT_LEVEL`, `MAX_THINKING_TOKENS`) are removed from its environment, as is the Brave Search key (`BRAVE_SEARCH_API_KEY`), which no model call needs; the web search's own Claude child is not given it either. Settings files the CLI reads itself still apply; the model that actually answered is recorded from the CLI's own usage report either way.

## Files

```text
data/video/<productionId>/autopilot/
  run.json                  the run record: state, reason, budget, passes, labels it created
  lease/<n>.json            the lease: numbered records, the highest current; it names the process
                            (id and start time), host and controller instance running passes, or a release
  steps/<fingerprint>.json  one record per step fingerprint: inputs, outputs, findings, proposal, cost
  attempts/<attemptId>.json one record per model call: reservation, outcome, cost
  takes/<fingerprint>.json  a narration take paid for, kept before it is settled: media id, word timings, provenance
  captions/<clipId>.json    the cue texts of a captions clip's newest eight realizations, which the production view reads (#372)
  reports/<n>.json          the newest 50 reconcile reports
```

Kept takes are also read, never written, across productions for a voice's measured rate ([Length](#length)).
Research source text lives beside it, in `data/video/<productionId>/sources/<sha256>.txt` ([Research](#research)), and each narration take's word timings in `data/video/<productionId>/transcripts/<mediaId>.json` ([Narration](#narration)); a take's audio is in the media registry.
The store's collection sweeps only its own folders, so none of these folders is ever collected.
Files are written atomically; a succeeded step record is replaced only by newer succeeded evidence for the same inputs.

## Recovery

- **Server stopped during a pass.** The run reads as `interrupted`. Resume runs a pass that first charges any attempt still `reserved`, keeps a service run the stopped process left open (refused while that process still lives), and settles step records that were committing against the change sets the store actually holds.
- **Another process holds the lease.** A pass that cannot take the lease does nothing. A lease is taken by creating the next number, which only one contender can do, and only when the current one is released or its owner is gone; nothing is deleted to take it, so a lease never disappears from under its owner. The owner is recorded as a process id with its start time, so a process id the operating system reuses for another process does not keep the lease. A lease owned on another host is never taken: if this machine's host name changed, stop the server, delete `autopilot/lease/`, start it and press Resume.
- **A step keeps failing.**
  A model step (the outline, research, a claim's verification, the script, a line's revision, a chapter's review or repair) gets three attempts per role; after them the run is `failed` with the reason.
  Change the instruction or report the issue; Resume tries again only for a step that has attempts left.
  A claim's verification is the exception: after its three attempts the run does not fail, the claim is left unassessed with an information finding naming it, and the pass goes on ([Claim verification](#claim-verification)).
  Change the claim's text or evidence through the Production API to verify it again; the Studio does not edit claims.
  A failed render costs no model spend and is tried again on every Resume.
- **The server stopped during a take.** A take whose outcome is unknown keeps its reserved characters, settled at what was reserved as possibly charged with a `narration_outcome_unknown` finding.
  A local take reserves none, so it is never counted as possibly charged and gets no such finding (#349).
  One paid for and kept but not settled or registered is settled from what was kept and registered on Resume without calling the engine again ([Narration](#narration)).
- **A take failed after a charge.** Its scene, or the whole video when no other take is in place, is silent with a `narration_take_failed` finding until what the engine is sent changes, as the finding names, or the person presses "Try once more and resume" once for that request; the failure's code, class, characters and the provider's request id are in the take's step record (`autopilot/steps/`) and the `narration_failed` log event.
  A request tried once more that still did not deliver, or whose outcome is unknown, can only be narrated again by changing its lines, voice or delivery, as the finding names.
- **The ledger is lost.** Delete nothing else: the next pass verifies and records what the production already holds, and makes only what is missing.
  A script is not made again, and a line's authorship stamp (#380) still says who wrote it, but what its claims said when it was written is lost with the records.
  Each line is then looked at once as it is, and is never revised; a claim corrected afterwards is reported against the lines that cite it, with a material finding that says to check them, instead of revising them.
  The editorial review still repairs a line stamped as automatic production's.
  A line from before schema 5 has no stamp, so which lines automatic production wrote is lost with the records, and the editorial review fails closed for them: those lines are reviewed again, never repaired, and their material findings hold the production from review until the person edits the line in the Outline, which makes it theirs ([Editorial review](#editorial-review)).
- **Stop.** Stop aborts the model call or render in flight, records the attempt as cancelled and leaves the ledger consistent. Once Stop answers, no pass of that production starts or commits until the person presses Resume: a change notice heard while Stop waits for the pass schedules nothing, and a pass about to start finds the run stopped in the same write that would mark it running. Stops and Resumes of one production take turns in the order they were pressed, so a Resume pressed while Stop is still finishing resumes after it, a Stop pressed while Resume is working stops after it, and the later press wins. After the controller shuts down (a test restart), no notice starts a pass. A render of the same revision already in progress is joined rather than duplicated (after a restart it is usually the run's own, queued again), and render records carry no requester, so Stop also cancels a render a person asked for of exactly that revision; rendering again is local. A Resume pressed while that render is still winding down gets a new render, never the one being cancelled.

## In the app

A person starts a run from the Studio's creative direction screen, choosing footage or a topic, a kind of video, a platform, a length, a brand, the balance of a video from footage and whether it is narrated, or with `POST /api/video/autopilot` ([video-production-api.md](video-production-api.md#automatic-production-runs)); agents are refused.
The instruction is the brief's objective, up to 10,000 characters with its line breaks kept (`VIDEO_INSTRUCTION_MAX`), so a long creative direction reaches research, the script, the critic and every step that reads the objective whole.
An intended length (`durationSeconds`, whole seconds inside the format's range: 15 to 90 for a Reel, 30 to 1,800 for YouTube) sets the brief's target to that length give or take 15%, kept inside the format's range (a 90 second Reel targets 77 to 90 seconds, and 10 minutes 8:30 to 11:30); without one the target is the format's own, 15 to 90 or 30 to 600 seconds.
A `durationRange` (`{ min, max }`, #558) is the target in place of that spread, and since the brief holds only the target, the script is written to its middle, not to the length sent with it.
The longest YouTube length is one constant, `YOUTUBE_LONGEST_SECONDS` in `new-production.ts`: 30 minutes (#586).
A script for up to ten minutes has at most eight chapters of four sections, and a longer one up to sixteen of eight (`scriptShape()`); either is written in one call, and one of 20 minutes, 13 chapters and about 3,400 words, was written so in eight minutes.
The API's default budget is $8, and the Studio starts a video at $3.50 for each minute of it, never less than $30 or more than the most a run may have (`studioBudgetUsd()`, #601), because a narrated run reserves each call's whole cap before it starts (the idea and the treatment, research and its search, a verification per claim, the script and its rewrites, a review per chapter and up to two repairs each, the looks at the draft), and videos from footage spent about $2.20 to $3.20 a minute at API prices.
One look at a finished video never costs more than US$4 (`WATCH_CAP_USD`) and its first reading never more than US$2, however long the video is, so a reading that was cut off can always be made once more; only the time that reading may take grows with the pictures it is shown (`lookLimits()` in `src/lib/video/assistant/types.ts`).
The narration budget, in characters, has no default through the API: left empty, the video is silent, and the panel sets one later; `narration: true` without one derives it from the length, which is what the Studio sends when narration is on.
With `narration: true` (what the Studio sends when narration is on) the server sets it from the length: three narrations of the target at 150 words a minute (`defaultNarrationCharacters()` in `budget-limits.ts`), 13,500 characters for 5 minutes; a local engine is never billed for them.
While a pass runs, the run view's `progress` lists the steps it has done so far and names the phase it is in (`current`, the kind of step under way, set as `execute` enters each phase), so the Studio's progress view shows the stage under way rather than the last one that ended, without waiting for the report.
The Studio's **Automatic production** panel follows the run, stops, resumes, continues and re-budgets it, and the Story tab's **Outline** edits titles and captions, or every spoken line of a narrated scene ([video-studio-page.md](video-studio-page.md#automatic-production)).
If the run cannot be started after the production was created (its run record cannot be written), the production stays as one made by hand, with no run; no route attaches a run to an existing production, so start again from the instruction.

## Limits

- Footage is chosen from notes made of the videos, not by looking at them again, so a wrong note is a wrong picture; "Why these pictures" shows each picture that was chosen.
- Black film before a quotation's first word or under its words, or after one the assistant added, is not avoided, only reported by the check of the finished video.
- Black film with something else drawn on it, as a label or a burned-in subtitle, and a clip that ends in a fade before it is black for 0.2 seconds, are not found in the finished video.
- A white-out in film with black bars all round is taken for a bright thing on a dark ground and is not found, and a flat bright band across the middle of a dark frame, from edge to edge, is taken for a white-out between bars.
- A held picture that moves closer to a detail is measured by the middle of its frame, not by the part it ends on.
- The whole-story plan, review and rewrite are for videos made from footage. A video about a topic keeps the script step above, with the brand's playbook.
- The story review reads a transcript's words and estimated times, never the picture or the recorded voice.
- A chapter repair after the story review can still change a join between two chapters; it is not reviewed as a whole again.
  In a run that only corrects (#580) a line can still be reworded into an explanation, or taken out from under the line that leaned on it; the corrector is told not to, given each line's length, and every line that grew is in the step's report.
- Each commit section is one undo step, under the store's 100-step history limit.
- Automatic labels beyond the newest ten that the run created are removed; a person's labels, and `auto-` labels a person made before #280, are never removed.
- The outline and the script are never regenerated whole, so a changed instruction does not change an existing video; only lines whose claims changed are revised.
- In the silent version, and in a scene with no take heard, a scene's length and its caption timing are estimates at the voice's rate when its lines were written ([Length](#length)), not measured speech.
- The voice's rate is one median per engine, voice and model; it does not separate takes bought at another delivery rate (only those of a voice that stood in for a draft, which are measured without the speed they were asked for), so a voice narrated often at a rate other than 1 is measured at the mix of its rates.
- A pause can follow a line, not a sentence inside one, because a line is the smallest part a plan names.
- Pieces of a take are cut in the quiet between its words; where the voice left none, a pause asked for there is not made.
- A take covers a whole scene, so a line's own rate, energy and pitch, and a scene's own `audio.pauses` and emphasis, are not applied; ElevenLabs applies no pauses or emphasis at all and names them in the take's provenance.
- A take's media stays in the production's media list after the scene is narrated again, unused, so an undo can bring it back.
- Editorial review and repair spend model budget per chapter.
  A chapter has two repair rounds in all over its history, each followed by a review (so up to three reviews in a row).
  It has two rounds again after a corrected claim revises one of its lines, or after a new rubric or prompt version.
  A repair that adds lines makes the narration longer, so it costs more of the narration budget.
  A long script can stop at the budget, and Resume or a higher budget continues it.
- A title that states a fact is reported by the editorial review, not rewritten: the person retitles its scenes in the Outline, which makes the title theirs and takes it out of the review.
  Titles cite no claim, and a change to the chapter list is outside any scene's scope.
- One render at a time per production, and one model call at a time, except that up to two claim verifications run at once.
- The run record is written by one server process; two servers on the same data folder are not supported.
