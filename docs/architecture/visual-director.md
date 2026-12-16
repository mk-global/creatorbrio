# Visual Director

This document describes the Visual Director: the part of CreatorBrio that decides the visual strategy for a request before any slide is designed.
It is written for contributors and describes only what is merged.

## Status

| Part | Status |
|---|---|
| Director invocation, plan schema and server-side plan validation | Implemented (`src/lib/visual-director.ts`, `src/lib/director-plan.ts`); runs for every chat message sent from a carousel |
| Creative Brief: types, validation, merge rules and storage on the carousel | Implemented (`src/lib/creative-brief.ts`); updated when a run goes on to design |
| Capability table | Implemented (`src/lib/creative-capabilities.ts`) |
| Intelligence evaluation suite | Implemented as a separate, opt-in harness (`eval/director/`) |
| Running the Director inside a chat request, the image stage and the Design Agent handoff | Implemented; see [creative-workflow.md](creative-workflow.md) |
| Editing the user's photo | Background replacement only; other edits are refused with a message that names them |

## Why there is a Director

CreatorBrio's Design Agent is a capable designer.
It writes the copy, chooses the layout and typography and builds each slide in HTML and CSS.
What it does not do on its own is step back and ask what the content is for before it starts composing.
Left alone, it either uses no imagery or treats imagery as decoration.

The Visual Director answers that earlier question.
It reads the request, the brand, the carousel's history and the user's images, and decides which treatment will communicate best: typography alone, designed CSS visuals, the user's own images as they are, the user's own photo with a new background, or a newly generated image.
It is a creative director, not an image router.
A plan with no images at all is often its best answer.

## Responsibilities

The split is deliberate and enforced by the code that carries a plan out.

| The Director decides | The Design Agent decides |
|---|---|
| What the request is trying to accomplish, for whom, and what they should understand, feel or do | All copy and wording |
| The central message and its priorities | Layout, composition and hierarchy |
| The creative direction and treatment strategy | Typography and colour within the brand |
| Which slides need imagery, of what kind, and why | How an image is cropped, framed and combined with text |
| Each reference image's role: placed as content, or followed as style | The slide HTML and CSS itself |
| Which images to generate or reuse, and the brief for each | Everything the plan does not bind |
| The slide count, under fixed precedence rules | |

The Design Agent's system prompt is frozen and does not mention the Director.
The Director's guidance reaches it only as a delimited "Visual plan for this request" section after the user's message, built from a fixed template (`src/lib/creative-handoff.ts`).
A test pins the Design Agent's prompt to a recorded baseline so this boundary cannot erode silently.

## How the Director reasons

Before it chooses any capability, the Director works through five questions in order:

1. What is the user trying to accomplish?
2. Who is it for?
3. What must that audience understand, feel or do?
4. Which treatment communicates that best?
5. What would show, by looking at the finished slides, that they serve the objective?

Content types such as educational, technical explanation, founder storytelling, thought leadership, brand awareness, engagement, promotion and data-driven content are lenses, not routes.
A technical explanation usually reads best as diagrams and type, and an emotional founder story often benefits from a real photograph, but nothing in the code maps a category to a treatment.

The Director separates what the user said from what it inferred.
Every brief value and constraint carries a provenance, `explicit` or `inferred`, and the plan lists its main inferences as assumptions.
It is instructed never to invent audience research, statistics, performance predictions or user preferences.
When requirements conflict, the more recent explicit one wins, the rest are kept, and the choice is recorded in the plan's reasoning.

The Director's instructions live in `src/lib/director-instructions.ts`.

## The Creative Brief and continuity

Each carousel stores a small Creative Brief (`Carousel.creativeBrief`, typed in `src/types/creative-brief.ts`).
It records the objective, audience, central message, desired response and brand context, plus lists of constraints, visual decisions and what each reference image or asset is for.
Every entry has a provenance and a timestamp.

The brief is what lets "make it more dramatic" keep the original subject, audience and tone.
The Director reads the stored brief and proposes an update; the server validates the update and merges it under two rules:

- an `inferred` value never replaces or retires an `explicit` one;
- a newer `explicit` instruction replaces or retires an older value, and the Director must quote the retired item and give a reason.

Values a revision does not mention are kept.
When a carousel has confirmed research, the Director is told to record the confirmed direction as `explicit`, because the person confirmed it ([research.md](research.md#from-confirmed-research-to-the-design)).

A revision that only restyles existing slides, such as one word's colour or weight, a font, a size, spacing or the slide's background colour, keeps every slide's current images as they are: the plan places or reuses each one again and adds no image task (#168).
"Background" in such a request means the slide's background, not the backdrop of a photo on it.
When a kept photo's backdrop will no longer match a new background colour, the Director says so in its creative direction for the Design Agent to blend or frame, rather than editing a photo the user did not ask to change.
Lists are bounded; when one overflows, explicit items are kept first and the oldest inferences go.

The brief changes only when a run goes on to design: it is saved after the run's images are attached, just before the Design Agent starts.
A run that stops before design, for example because an image could not be made, leaves it unchanged.
A design that then fails, is stopped or fails to start keeps the updated brief, even if it wrote no slide.
A retry of that run applies the stored plan's update when it reaches design.

The brief is server-owned: update routes never accept it from a request body.
It belongs to one carousel, so it cannot cross to another carousel or brand.
Duplicating a carousel copies it, and the two copies then evolve independently.
Relationships to images the carousel no longer has are dropped before the Director sees the brief.

## Capabilities

The Director chooses among a small, fixed table of capabilities (`src/lib/creative-capabilities.ts`).
Each row says what the capability does, when it is useful, what it needs, what it produces, its limits and how it fails.

| Capability | Available when |
|---|---|
| Design composition (the Design Agent) | Always |
| Placing an uploaded reference image on a slide | The carousel has reference images |
| Following an uploaded reference image as a style source | The carousel has reference images |
| Generating a new image | Image generation is set up on this machine |
| Reusing an image this carousel generated or edited earlier | The carousel has an intact earlier asset |
| Replacing the background of the user's photo, keeping the person unchanged | Image generation is set up on this machine |
| Removing objects, relighting, combining two images | Never: listed so the Director can name the request, which is refused |

Availability is computed from local facts only, without a network call, so the same carousel always gets the same description.
Whether the image service is actually running is discovered only when an image is requested.

Image generation needs a separate local image service that is not part of this repository.
Without it, every other capability still works, and the Director plans typography, CSS visuals and the user's own images.

## The plan

The Director returns one structured plan with two parts of different authority.

`strategy` is advisory.
It holds the objective, audience, intended response, central message, content type, priorities, creative direction, treatment strategy, the reasoning behind important choices, success criteria and assumptions.
Code never acts on it; it is bounded, passed to the Design Agent as guidance and kept for evaluation.

`execution` is binding.
It holds the request type, the slide count and its basis, each slide's visual intent and treatment, which images each slide places, which references it follows as style, and the image tasks with their briefs.
Code acts on it, so the server validates every part against what it knows about the carousel (`validatePlan` in `src/lib/director-plan.ts`).
Plan asset keys must look like `a1`, and every placed image must be a plan asset or a reference image of this carousel.
No model-provided path, URL, command or file name is ever used.
There is no partial acceptance and no repair: a plan is used whole or refused.

A plan that needs a capability the machine lacks or that is not offered, for example removing an object from the user's photograph, is refused with a message naming that capability and what is possible instead, rather than silently replaced by something else.
An unsupported edit is answered with the whole editing limit (only the background can be replaced; removing things, relighting and combining photos are not offered), because one request often mixes several kinds and the plan may label only one of them.

An edit task names its kind (`replace-background`, or one of the unoffered `remove-object`, `relight` and `combine-images`), exactly one source (a reference image or intact asset of this carousel), an instruction that describes only the new background, an aspect ratio and the slides that place it, and is always required.
For the user's own photo the Director decides between placing it as it is, editing its background, following it only as a style source, or leaving it out, and it never generates an image of a person as a stand-in for the user.
A slide's treatment names what it shows: `edited` is a photo with its background replaced, either by an edit task in this plan or by reusing an earlier asset whose recorded origin is `edited`; `generated` places a plan asset, a new image or a reused one.
The origin comes from the server's asset record, never from the plan, so a plan cannot call an image edited that never was.
Before #168 only a new edit task counted, so every revision of a slide that kept an earlier edited photo was refused, however small.

A plan that is malformed in any other way is refused, and its violations go to the server log only.
The user is told that CreatorBrio could not use the plan it made, that nothing was changed, and to send the same message again, which plans it afresh.
They are not asked to rephrase: planning is done afresh for each message, and a request with a problem of its own, such as too many slides or a capability this machine lacks, gets its own message instead.

When a request depends on a page or document the Director was not given, such as "summarize my latest post" with no text or link, it returns `source-required` and asks the user to paste the text or share a public link.

### Slide count

The Director never picks a slide count of its own.
The first applicable rule wins, and the plan records which one it used:

1. A new request that states a count uses it (`user-explicit`).
   A count in slides always applies.
   A carousel exported as a document has one page per slide, so a length in pages ("10 pages", "a ten-page PDF") can also be planned as `user-explicit` (#124).
   So can a number of images (PNGs, images, pictures, graphics, cards, frames or panels: "9 PNGs", "a 7-card carousel"), since a carousel is posted as one image per slide, and a slide count with describing words ("9 Instagram slides") (#382).
   Up to three describing words may stand between such a number and its noun ("9 ordered Instagram PNGs").
   Linking words from a fixed list (such as per, of, more and across) and number words (such as "hundred" or "dozen") never count as describing words when they stand alone, so "3 tips per slide", "3 of the slides", "3 more slides", "12 tips across slides" and "one hundred page ebook" are not counts.
   The first part of a hyphenated word does not exclude it, so "9 one-sentence slides", "9 all-white PNGs" and "9 over-the-top images" are counts, but "3 per-slide images" is not, because it gives each slide its images.
   A count in pages, images or described slides followed by "per slide", "on each slide", "for every page" and the like ("one image per slide", "2 images on every slide", "3 images for each of the slides") is not a count either, because it gives each slide a number of images instead of stating how many slides there are.
   That holds only when, on the same line, per, each or every (optionally after on, in, for or to) is followed, through an optional "of" and "the", by the word slide, slides, page or pages.
   Any other word after them leaves the count alone: "9 PNGs each showing one habit", "9 PNGs every morning" and "10 pages each with one quote" are counts.
   None of these counts is binding, because each can describe a source instead ("my 40-page ebook", "use my 3 images"): the Director decides, and the validator only checks that a `user-explicit` count is one the message states.
   A count is read only from a number on the same line as its noun, never from the end of a ratio, decimal or compound ("4:5", "2.5", "twenty-five").
   Only a slide count over the maximum is refused before planning.
2. A revision keeps its current count (`existing`), unless the user asks to add or remove slides (`user-change`).
3. A new request for a cover is one slide (`single-cover`).
4. Any other new request uses the Design Agent's own default arc of eight slides (`baseline-default`).

A project format with a lower limit than a carousel's (a Reel cover has exactly one slide, #175) is stated in the Director's input with that limit, and the baseline default for it is that limit.
A request that states more slides than the format allows is refused before planning, and a plan with more is refused with advice that fits the format.
Every other project's input is unchanged.

At most five images are generated per request, and never more than the slide count.

## Isolation and limits

The Director runs as its own Claude CLI invocation, separate from the Design Agent's session.
Its isolation is recorded as `DIRECTOR_PROFILE` in `src/lib/visual-director.ts`, in the same execution profile model as the contained Design Agent ([design-agent.md](design-agent.md#profiles)), and tests pin its arguments to that record.
Its model and effort are the CLI's defaults for the signed-in account, as the recorded quality baseline ran it; because it loads no setting sources, no personal settings file can change them.

Director tools: `Read`

- `Read` is limited to a fresh temporary working directory outside the repository, holding neutral copies of the carousel's reference images and intact assets (`reference-1.png`, `asset-1.png`); a read anywhere else is denied.
- No user or project settings, no MCP servers and no automatic memory are loaded.
- Linked-page text reaches it inside an untrusted-page block whose delimiters page text cannot spell (`untrustedPageContent()` in `src/lib/source-text.ts`), and so do the findings of a carousel's confirmed research ([research.md](research.md#from-confirmed-research-to-the-design)).
- Its launch arguments come from `src/lib/structured-claude.ts`, which research synthesis shares (#252), so the two keep one isolation.
- No session is written or resumed, so the Director cannot touch the Design Agent's conversation.
- Its input arrives on standard input, never in the process arguments.
- Each run is bounded by a mandatory 120-second timeout, after which the Director is stopped (and killed if it ignores the stop); cancelling the request stops it the same way.
- There is no spending cap by default.
  An operator who wants one sets `DIRECTOR_MAX_BUDGET_USD` in `.env.local` to a positive amount in US dollars, such as `0.75`, and restarts the server; only then is the CLI given `--max-budget-usd`.
  A value that is not a plain positive amount is refused before anything starts, with the outcome "spending cap setting invalid", rather than ignored.
  A run that reaches a configured cap ends as "budget exceeded" and the user is told which setting stopped it.
  Each run's cost, duration and the cap in force are recorded in the `[director] plan finished` log line.

These are the CLI's permission rules, a policy boundary rather than operating-system isolation: the CLI runs as the same account as the app.

Every outcome is typed (`runDirector` in `src/lib/visual-director.ts`): planned, start failure, timeout, cancellation, budget exceeded, spending cap setting invalid, agent failure, no output, invalid plan, a plan refused only for its slide count (which tells the user to say how many slides they want), or a missing capability.
There is no automatic re-plan.
The server log records counts and outcome codes only, never the message, page text or plan text.

## Evaluation

Valid JSON is not success.
The intelligence evaluation in `eval/director/` runs the real Director against synthetic scenarios and scores whether its plans are good creative direction, not just well formed.
Its rubric and acceptance thresholds are in `eval/director/RUBRIC.md` and were committed before the scored run.
The scored results are summarised in `eval/director/REPORT.md`.

The suite is opt-in and costs real model usage, so it is not part of `npm test`.
It runs with `npx vitest run --config vitest.eval.config.ts`, and writes raw results to `eval/results/`, which is not committed.

## Adding a capability

A new capability, such as motion, is added in three places:

1. A row in the capability table, with an honest availability rule.
2. A plan operation or treatment that `validatePlan` accepts, with its own shape checks.
3. An executor in the creative run that carries the operation out and records its result.

The Director's reasoning responsibilities do not change, and the Design Agent's prompt is not touched.
