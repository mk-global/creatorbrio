# A creative workspace around Claude

Recorded 2027-01-01 for [#629](https://github.com/mk-global/creatorbrio/issues/629), against `main` at `6999a59e`, with the unmerged work of [#622](https://github.com/mk-global/creatorbrio/issues/622) read at `ec9a7e23`.
What is said of its later audits and of its plans comes from the audit reports and from the session that works on it.

The question: if CreatorBrio were built today around Claude, what would it be, how much of it is needed, and is it worth going on?

> **Status: accepted** on 2027-01-01, for steps 1 to 3 of the [order of work](#order-of-work), with one change: the conversation inside the application is a requirement of the product and not a test that may be dropped.
> What follows is the proposal as it was decided on; what was built since and what is left is in [What is left to move and to remove](#what-is-left-to-move-and-to-remove).
> *Measured* means counted or tried here, *read* means found in code or official documentation, and *judged* is an opinion.

**Objectives.** Give the founder a decision to act on, with the evidence for it.
**Scope.** The whole product: code, stored runs, earlier records, Claude's supported ways of being embedded, and small experiments with neutral data.
**Not in scope.** Changing the application, or making any creative work.
**Tickets.** #629 is the whole of it.
What follows from it is [#630](https://github.com/mk-global/creatorbrio/issues/630), which waits for the founder.
**Earlier records this one starts from:** the [Video Studio records](../video-studio/README.md), above all [videos worth finishing](../video-studio/videos-worth-finishing.md) (#576) and [library intelligence](../video-studio/library-intelligence.md) (#533), and two that are not merged yet, of [#620](https://github.com/mk-global/creatorbrio/issues/620) and #622.

## The decision

1. **Go on, with a smaller product.** Keep the libraries, the editors, the versions and the renderer. Stop building and then remove the workflows that do the thinking in Claude's place.
2. **One Claude, with the application as its memory and its hands.** One lasting conversation for each project, one index over everything kept, a few tools, and a folder of its own with a confined shell.
3. **Do not build an agent framework.** The installed Claude CLI already has the loop, sessions, context management, a shell and its sandbox.
4. **Begin with the connection and not with a chat.** Let the person's own Claude find, open and save everything CreatorBrio keeps ([#630](https://github.com/mk-global/creatorbrio/issues/630)). It is the smallest step that is useful the same day, and it tests whether an own chat is needed at all.
5. **Delete only what has been replaced and used.** About 32,000 of 139,000 lines of source could go, in four steps, and roughly 20,000 net of what replaces them.

## What CreatorBrio is today

*Measured:* 138,673 lines of source, 129,502 of tests, 113 API route files.

*Read:* about sixty kinds of model call, each started by code, in fixed workflows.
**One of them keeps a conversation**, the slide designer, and the browser holds its session: another browser starts from nothing.
The project record has a field for the session, which no screen ever fills.
*Measured:* it is empty in all 47 stored projects.

All others begin with nothing, get what code chose to send, answer in a prescribed form and forget.
In automatic production, no call that plans, writes or chooses footage is shown a picture.
Some parts read one or two others: the video assistant is given the creative library, and the thumbnail maker reads videos and footage.
Nothing knows of all of them or searches across them, and the slide designer knows of none.

So it is several good libraries and editors, with a separate small Claude locked into each step between them.

## Why working directly with Claude does better

| | Directly | In CreatorBrio |
|---|---|---|
| Who owns the task | One Claude, from the wish to the result | Code. Each call owns an answer |
| What it knows | What it goes and looks up | What the author of the call thought of, cut to a size |
| When something is missing | It writes a script, or asks | The step fails, or says it is not possible |
| When something is wrong | It looks, finds out why, changes anything | A closed list of repairs, some made by code without telling |
| A new kind of wish | Is a sentence | Is a feature to build |
| Next week | **Scattered files, and it has forgotten** | **Kept, versioned, visible and editable** |

The last row is why the application is worth having, and the others are why it is hard to use.

### By task

| Task | Easier in CreatorBrio | Harder in CreatorBrio, and the reason |
|---|---|---|
| Learning from a reference | What is learned stays, with its source | An address on another platform is turned away by the page before anything is tried, together with any other address beside it. A saved file of the same video works |
| A long video from footage | Every moment of the footage is described and found in seconds; exact quotations; render checks | 97 calls and no owner (#620). Footage is chosen after the voice is made, mostly unseen |
| Editing by conversation | Undo, preview, a real timeline | A list of 28 actions, and memory of eight turns. Position, colour and type are not on the list |
| Applying a brand | Kept once | The slide designer gets colours, fonts and style words. The brand's playbook and lessons never reach it |
| A carousel | Preview, versions, export | A planner that cannot see the conversation runs before the designer, and decides the number of slides |
| Finding earlier work | Each library has its own list | There is no search across them. Each part shows Claude one or two others at most |

### The film of #620

One session made a film from the brief of an automatic one, and the founder calls it the stronger result.
**Supported:** it had a first version after 17 minutes against 63, and its last after 40 minutes against more than five hours.
It used about 75 calls, and 15 more by its reader, against 97, it looked at pictures before choosing them, it changed its argument after a fresh reader objected, and it wrote its own tools, about 850 lines.
**Not supported:** that it is better for viewers, or that it would happen again.
It is one film, its maker had read the automatic script first, and more of it is the programme's own dialogue.
Both films rest on the same index of the footage: without that, neither exists.

## The restrictions

Three readers went through the code by area, and a sample of their findings was checked again.
This is what matters, grouped by what a restriction is for.

### Needed: keep

| Restriction | For |
|---|---|
| Only this computer, and no requests from other sites | Security |
| Pages are read through a guard against private addresses, and their text is marked as not an instruction | Security |
| Slides and graphics cannot run scripts or load from elsewhere | Security, and exports that match the preview |
| The plan's sign-in only, a cap for each run, a yes before a paid voice, and never a second request that may have been charged | Money |
| What a person changed is protected, a save over something newer is refused, versions and undo | Their work |
| A quotation must be found in its source | Truth |
| Nobody is named from their face, and no real face is redrawn | Privacy, likeness |
| YouTube videos are not downloaded, and its figures are dropped after 30 days | Provider terms |
| Originals are never written to, and rights are recorded | Data, law |
| The finished file is measured | Technical |

### Not needed: remove, or hand to Claude

| Restriction | What it does to the person | Instead |
|---|---|---|
| The fixed order of steps, and calls that start cold | Nobody owns the result; later insight cannot change earlier work | One session |
| A separate planner before the slide designer; exactly eight slides when none are named; a stated count that binds; no answer without a design | A question becomes a design; "the 3 slides from my talk" makes three | The designer plans. The brief stays as the project's notes |
| One planned picture that fails stops all slides when the plan marks it as required; a plan with one mistake is thrown away | "Send the same message again" | The mistake goes back to Claude |
| An address from another platform ends the whole request | Nothing is tried | The request goes to Claude, which does what it can and asks for the file |
| A repair of a finished script may only reword or take out the named lines; only a draft can be rewritten whole, once or twice | Weak structure stays | Claude changes what it wants, and a person's lines stay protected |
| Code merges short shots, puts in film nobody chose, moves or drops a shot, and takes the first search result when a choice failed | The cut is not what was chosen, and nobody is told | Report it, and let Claude decide |
| Films are left out as unfit, and refusals come back as counts | Claude does not know what it was not shown | Give the full reason |
| Found techniques are ranked by code, a pattern is written up only from two examples, unknown kinds are dropped | A good single example is kept, and used by its short description without a written method | Claude judges, and keeps its own words |
| A provider key for one feature blocks the slide designer | Setting up a voice ends carousels | Goes with the unconfined shell |
| Pictures are reduced to fit 1080 by 1080 on upload | A tall photograph loses almost half its width | Keep the original |
| The slide designer is given no picture of its slides (the record of #620 says otherwise; the code gives it none) | It cannot judge them | A look at any item as a picture |

### Taste written as law: make it advice

Opening words, type sizes and two fonts for slides; number of chapters, lines and words a quotation must have; the place of the counter-argument; the narrator's manner of speaking; shots every three seconds; fixed sound levels; thumbnails without arrows or with at most four words; how fast a graphic may enter.
Each was a fair lesson from one piece of work.
Some are checks in code and others are standing instructions, a few with an exception, and both push every brand towards the same voice.
They belong in notes that Claude reads when it wants them and a person can edit, and in the brand's own rules.

### Numbers: make them settings, or let them go

Three links a message, 20 slides, 20,000 characters of a page, five undo steps for a slide, twelve versions of a graphic, one size of thumbnail, English speech only.
A limit that protects money or memory stays as a setting with its reason.
Most others were the size of what one call could hold, and go with that call.

### Tests

*Measured:* about 27,000 lines of tests are mainly about the workflows below, counted by what each file imports, two files of them only to keep old prompts from changing.
They go with what they test.
Before that, the cases on spending, crash recovery and who may start something are carried over.

## The simplest architecture

```mermaid
flowchart LR
    P[Person] <--> UI[CreatorBrio: projects, libraries, editors, preview]
    P <--> C[Claude: one conversation for each project]
    C <-->|a few tools| A[CreatorBrio server]
    C <--> W[Project folder: confined shell, own scripts]
    UI <--> A
    A --> I[Index over everything]
    A --> S[(Stores with versions)]
    A --> M[Render, measure, media jobs]
```

- **Claude** is the installed CLI on the person's plan, started and resumed by the server, as #622 does it: about 400 lines to launch it and connect its tools, and about 750 more to run, stop, resume and recover it. The Agent SDK runs the same program. It is worth a change only when its finer control is needed.
- **Tools** do and measure, and do not decide: `find`, `open`, `look`, `save`, `history`, `restore`, `check`, `render`, `read page`, `bring in`, `ask`. Special ones, such as the timeline's, are loaded when they are wanted.
- **Checks** answer with what they measured. Claude corrects it or says why not.
- **Long work**, such as describing a season of footage, stays a background job that Claude starts and the server finishes.
- **A second Claude** is used for one thing: reading finished work that it did not make.

### How work is kept and found

| | |
|---|---|
| Truth | Today's stores stay where they are. Nothing is moved |
| Index | Built from the stores in seconds, and can be thrown away. Kind, name, summary, brand, project, date, who made it, what it was made from, where it is, and whether its drive is connected |
| Scope | For everyone, for a brand, or for a project. The person's words come before the brand's, and those before the general |
| Saving | Always a new version, with a reason. Nothing Claude saves is out of the index |
| Conversations | Kept by the server with the project, with Claude's own notes. The CLI deletes its copies after 30 days by default, so a lost session goes on from the notes and the saved work |
| Claude's files | A folder for each project, and one for tools it wrote. A script worth keeping is saved like any other work |
| Footage | Stays on its drive, as now. Only what is known of it is indexed |

## What to keep, and what can go

Lines of source, by file; upper bounds, because a file holds more than one thing.

| | What | Lines |
|---|---|---|
| **Keep** | Media registry and footage index, with search | about 10,300 |
| | Production model, change sets, store and API | 9,255 |
| | Rendering, capabilities, picture effects, narration | 12,168 |
| | Layout, sound and measuring now inside automatic production and the assistant | 9,270 |
| | Graphics and thumbnails as data, drawn and measured | about 11,800 |
| | Slides, fonts, export, brands, templates, images, page reading, research's quotation check | about 8,000 |
| **Simplify** | Studio screens: one conversation in place of a form for each workflow | not counted |
| | The sandbox around the slide designer becomes the one around every conversation | 3,717, of which about 400 stay |
| **Replace, then delete** | Automatic production's run and prompts, and the assistant beside the editor | 18,069 |
| | Learning, searching and making, where code leads Claude from step to step | up to 7,000 |
| | The slide planner, its run and the chat route | about 4,100 |
| **Do not add** | Agent roles, a plugin system, a second store, a database server | |

Together about 32,000 lines of source, or 23%, and about 27,000 of tests, or 21%.
That is before what replaces them: #622 alone adds about 7,900, so the net saving is, *judged*, nearer 20,000.
The counts are of whole files: in `src/lib/video/autopilot` and `src/lib/video/assistant` without layout, sound, measuring and the list of changes; the parts of `library`, `motion` and `thumbnails` under `src/lib/video` that call Claude in a fixed order; the planner, creative run and chat route of the slides; and the sandbox around the slide designer but for what stays.
About 560 lines of the footage index stand in two rows, because those files both keep and lead.
The saving is not chiefly in size: about sixty places where code decides what Claude may know become one.
*Judged:* built new today, the application would have about half its present source, nearly all of it from the rows to keep.
That is not a reason to build it new.

**Worth protecting above all:** the description of the indexed footage, 1,430 calls and about US$800 at API prices.
It is finished and must never be made again because of a version number.

## Experiments

With CLI 2.1.358 and Agent SDK 0.3.358, which carries the same program, Claude Opus 5.6 at medium effort, on the person's plan, without paid usage.
The neutral data is a shop's box labels.
The workspace had a page of instructions, as the product would: search first, keep what the person changed, and write a missing tool after looking for an earlier one.
So the results show that Claude does this when told once, and not that it would untold.
The timeline experiment had its own instructions, and they stated the rule it tested: what a person made moves with its line, and what they took out stays out.
Its server also refused to change the length of a person's clip unless Claude said that the person had asked for it.
It shows that Claude can carry the rule out, with that check behind it.
Everything together used US$3.70 at API prices.

| Question | What was done | Result |
|---|---|---|
| Does it find and use what was learned? | "Use the techniques we learned last week" for a shop named only by what it sells | The three techniques of that week and not the three older ones, the right brand, one saved label naming its sources |
| Does it help itself? | There was no way to see a label | It wrote a renderer, looked, corrected and saved again |
| Does it go on later? | New process, the same conversation; the person had changed a line meanwhile, untold | Their change was kept |
| Does it find its way with no memory? | New conversation: who changed the label last, and what was different? | Right, from the history, in 10 seconds |
| Does a tool it made last? | Measure a picture in a format no tool reads; a second picture in a new conversation | Both exact. The second conversation found and used the first one's script |
| Does a crash matter? | Killed during a task of six saves, resumed, and given a new wish while it worked | No step lost or done twice, the wish was met |
| Can the shell be confined? | Ten ways out: private files, home folder, kept items, this computer's ports, the internet | 10 of 10 refused by the system. Its own folder and FFmpeg worked |
| Does it scale to the real libraries? | 22,055 items of 13 kinds in one index of 26 MB, built in 5 seconds. Four questions in plain words, each in a new conversation | 14 to 18 seconds each, and all 39 ids named exist |
| Can it edit a timeline two people work on? | Six random timelines with a person's trim, held picture, removed caption and own clip. Make a line longer, swap two, add one | 6 of 6 passed all nine checks, with one or two edits each |

**What they do not show.** That creative work made this way is good, how a conversation of days holds up, whether hostile text could misuse the tools, or editing at the size of a real video.
The timeline experiment had no pictures timed to words, no take cut in two, no quotation beside a held picture, and no replacement of every take by one of another length.
Those have to be measured, on 15 minutes or more, before anything rests on it.
Whether the four answers were the best ones was not scored.

**A correction on the way.** In the first try the shell did write outside its folder.
The folder had been put inside the CLI's own temporary folder, which is always writable.
The project folders must not be there, or that place must be denied by name, as the contained slide designer does already.

### What the last experiment means for #622

Each of the last three audited versions of #622 had a serious fault in the same place: laying a part of the video again and putting the person's changes back into it.
Earlier rounds also found serious faults elsewhere, which its session says are repaired.
In the experiment Claude edited the clips themselves, and the server only calculated and refused what cannot be.
*Judged:* a part should be laid as a whole only while nobody else has touched it, and after that be edited clip by clip.
The last of those audits, of `a7879347`, refused the branch for it.
Its session has stopped repairing that design and puts this one to the founder as its recommendation, so #622 is not a base to build on until that is decided.

## Security without a cage

| Risk | Protection |
|---|---|
| Text from strangers gives orders | The shell has no network, no secrets and one folder. Tools cannot publish, buy or delete for good |
| Something leaves through an address Claude makes up | Pages are read only at addresses the person gave or a search returned. Still open for video as [#625](https://github.com/mk-global/creatorbrio/issues/625) |
| Work is lost | Saves are versions, and kept items cannot be written by the shell |
| Money | The plan only, a cap the person sets, and a yes before anything paid |
| The server's own keys | Never in Claude's environment or folder |

Anthropic says that the shell's sandbox ["isn't a security boundary"](https://code.claude.com/docs/en/sandboxing), and that file tools and local tool servers run outside it.
So it is one layer, running commands outside it is switched off, and the file tools have rules of their own.
For one person's computer, *judged*, that is enough.
For other people's it is not.

**Whose plan.** *Read:* a person may sign in to the unmodified program with their own plan, and use on a plan [still counts against its limits](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-plan).
Products for others may not run on a plan for them, and developers building with the Agent SDK [are told to use an API key](https://code.claude.com/docs/en/legal-and-compliance).
The application is used by its owner only.
If it is ever offered to others, this has to be settled with Anthropic first.

## Order of work

Each step is useful alone, and each has a reason to stop.

| | Step | What the person has after it | Stop when | Claude's working time |
|---|---|---|---|---|
| 0 | Decide how #622 treats a part a person has touched, finish it, and let the founder make one video with it | The first judged film by this way of working | The film is worse than the automatic ones: find out why before going on | its own ticket |
| 1 | **The connection** ([#630](https://github.com/mk-global/creatorbrio/issues/630)) | Their own Claude finds, opens and saves everything, and it appears in CreatorBrio | It is not used. Then the rest is not needed either | 2 to 4 hours |
| 2 | **One conversation in the application** for slides, thumbnails, graphics and learning, with the project folder and the shell | One place to ask for anything. The planner, the refused addresses and the blocked key are gone | The person goes on using their own Claude beside the application: keep step 1, and drop the chat | 6 to 10 hours |
| 3 | The video's tools join that conversation | "Change the opening, keep the ending" in the same place | | 2 to 4 hours |
| 4 | Delete what was replaced, one area at a time, automatic production last ([#624](https://github.com/mk-global/creatorbrio/issues/624)) | Less to go wrong | An older project would no longer open | 2 to 3 hours an area |

The times are estimates for a Claude session with this repository's tests, audits and reviews, which take most of it.
They rest on #622, about 7,900 lines of source built and audited several times within about a day.
The founder's own time to try each step comes on top, and decides the pace.

**Cost.** *Measured:* US$0.07 to 0.60 at API prices for each small task here; *read:* up to US$14 for the film of #620.
It counts against the plan.

**Largest risks**

1. One good film is thin evidence. Step 0 is there for that.
2. A conversation uses more of the plan than a fixed call, and a limit stops it. Work is saved step by step, so that it can go on.
3. Two authors in one document, which is where #622 struggles. Everything but the timeline is saved as a whole.
4. Two ways of doing everything for too long. Each step names what it deletes.
5. Freedom does not give taste. It lets Claude look and change its mind; whether the result is good stays the person's judgement.

## What is left to move and to remove

Added with [#634](https://github.com/mk-global/creatorbrio/issues/634), for the initiative that follows, [#635](https://github.com/mk-global/creatorbrio/issues/635).
Nothing was removed with steps 1 and 2: each old way works until its replacement was used for real work.

| Today's way | Does a conversation do it now? | Before it can go |
|---|---|---|
| The Visual Director, the creative run and `/api/chat` with its chat panel in the slide editor | Yes: it designs and changes slides, with references, research and the brand | The founder makes carousels they publish in a conversation. Then the editor's chat becomes the conversation about that carousel, and an unfinished design of the old way is finished or given up |
| The learning screens turn an address on Instagram, TikTok and other platforms away by name before anything is tried (`src/lib/video/thumbnails/address.ts` and the motion graphics' learning) | Yes: a conversation tries every address, says what it could not see, looks elsewhere and asks for the file | The thumbnail screen hands such an address to a conversation now. The rest goes with the two learning rows below |
| Topic research with its own run, and its confirm step | Yes, without the server's check of each quotation | Decide whether that check becomes a tool. Stored research stays readable |
| The Design Agent's two profiles and its own listener and sign-in | Yes: one confined shell for every conversation | It goes with the chat route. About 400 lines that `confined.ts` uses stay |
| Making a graphic in words, as a fixed order of calls | Yes, over the same checked format | The founder prefers the graphics a conversation makes |
| Making thumbnails and changing them in words | Yes, over the same checked format, one design at a time | The same, and a way to begin several at once if it is missed |
| Learning from a whole reference video, and the Thumbnail Library's studies | No: they read long videos and hundreds of pictures in bounds | A tool that looks through a video; then compare on one reference |
| The assistant beside the video editor | No | The video's tools join the conversation, after [#622](https://github.com/mk-global/creatorbrio/issues/622) |
| Automatic production | No | [#624](https://github.com/mk-global/creatorbrio/issues/624), last |

The engine in `src/lib/claude-session/` was made from the one of #622.
The copy in that work is deleted when it takes this one, so that there is one.

Keep through all of it: the stores, the checked formats, drawing and measuring, the footage that was understood, versions, and rendering.

## Is it worth going on?

**As it has been built, no.** More workflows would not get closer to what it was meant to be, and for a single task a direct conversation is better today.

**As a workspace, yes**, for three things that a direct conversation does not have: footage that is already understood and can be asked, work that is kept, found and put to use again, and editors where a person can touch the result.
The index experiment shows how near that is: what was missing was one list and one tool.

**The much smaller alternative is step 1.** The person's own Claude with CreatorBrio's tools, and the application as the place to look and edit.
If that turns out to be enough, it is the product, and steps 2 and 3 should not be built.

## Limits

- The audit read the code by area. Parts of the video controller, the rendering internals and most screens were not read line by line. ([#629](https://github.com/mk-global/creatorbrio/issues/629))
- The lines that can go are counted by file and are upper bounds. ([#624](https://github.com/mk-global/creatorbrio/issues/624))
- How the founder gives a reference from another platform to Claude directly was not seen. The [decision register](../../roadmap/content-platform/DECISION-REGISTER.md) proposes no downloaders (TD-08), and nothing here argues for changing that. ([#619](https://github.com/mk-global/creatorbrio/issues/619))
- The tools were not tested against hostile text. ([#630](https://github.com/mk-global/creatorbrio/issues/630))
- No film made with #622 exists yet. ([#621](https://github.com/mk-global/creatorbrio/issues/621))

## Tried and left out

- **Building it new.** What would be written first is what is there and works.
- **Only giving today's calls more permissions.** They would still start cold, and own nothing.
- **Several Claudes with roles.** That is today's design in another form.
- **Anthropic's hosted agents.** The footage, the drive and the renderer are on this computer, and hosted agents are paid for as API use.
- **Showing CreatorBrio inside Claude's own app.** Widgets there [exist](https://claude.com/docs/connectors/building/mcp-apps/getting-started), and can be large or hold a whole editor. As read, holding an existing editor needs a connector reachable from the internet, and CreatorBrio answers only on this computer. It was not tried. The tools of step 1 would serve it later.

## Left out of this record

The founder's message and the answers from the real libraries are private and are kept by the repository's maintainer outside every repository.
The message of 2027-01-01, in its second and complete form, has the SHA-256 `c76bdd27950baacfacbe84a87c87a63272347d84266385a9c48d594f4a5205a2`.

**Missing:** the prototype's code, its results, the three readers' reports and the instructions they were given were in a temporary folder that is not kept.
What was tried is described above closely enough to do it again.
**Acceptance:** the independent audit and review of this record are those of the pull request that delivered it, which #629 links.

## Starting again

Start with what the founder decided here, then with the first film made with #622, then with whether the connection of step 1 is used.

These conclusions stop holding when that film is clearly weaker than the automatic ones, when conversations of real length lose their thread or the plan's limits stop ordinary work, when Anthropic changes what a plan may be used for, or when the person does all of their work without opening the application.
