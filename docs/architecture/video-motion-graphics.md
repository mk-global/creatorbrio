# Motion Graphics

The Video Studio's **Motion Graphics** section is a library of animated graphics a person makes by describing them (#528, the first of four assignments under #527).
A graphic is described in ordinary words, watched, changed in words or by hand, and used in any number of videos with other content.

## What a person does

1. **Describe** a graphic, optionally in a brand's look. It is saved as soon as it can be drawn, usually within a minute or two, and put right in place while it can already be used.
2. **Change** it in words, or set its words, pictures, colours, typefaces, pace and length of hold by hand. Every change is a version to go back to; the last 12 are kept.
3. **Organise** it: a name, a kind, tags, a collection, a star, and a brand it belongs to, or every brand.
4. **Make a variation**: at once in a brand's colours and type, or by saying what should differ.
5. **Use it in a video**, a new one or one there is. The video gets a copy of its own, edited in the editor's Properties with its own words, pictures, length, look, place and size.

Seven starters come with the app.
They are ordinary graphics: they can be changed, varied and deleted, and one that was deleted does not come back.

## The decisions that matter

**A graphic is a design, not code and not a video.**
A design (`src/lib/video/motion/types.ts`) is data: typed inputs, a palette of seven roles, two typefaces, and layers of text, numbers, shapes, paths, pictures, groups, lists and particles, each with keyframed motion.
The designer composes these freely, so it is not choosing among templates, and because everything that changes from use to use is an input, a graphic is said again with other content without being designed again.
Generated CSS, HTML or JavaScript was rejected: it cannot be checked, edited by fields, restyled for a brand or reasoned about later.
Pre-rendered video was rejected for the same reasons.

**There is no second renderer.**
A design compiles to the script-free overlay document that captions and titles already use ([video-rendering.md](video-rendering.md#the-overlay-document)), as one more capability, `graphics.motion@1.0.0`.
Preview and export draw it with the same rules, and `tests/motion-in-video.test.ts` holds them to the same pixels.
HyperFrames, OpenMotion and Remotion were studied; each would have added a runtime that executes scripts in the renderer, or a licence to clear, for effects this format can express.

**A video holds a whole copy.**
The clip's parameters are the design with its content, style, pace and place.
Changing or deleting a graphic in the library never changes a video, and a production stays complete on its own.
**Take the library's version** in the editor brings a newer design in on request, keeping what the video says and shows.

**One design serves both shapes and any length.**
Values may differ between `wide` (1920x1080) and `tall` (1080x1920).
The first `intro` and last `outro` seconds keep their pace and only the middle stretches (`TimeMap`).
Text is measured on the server with the bundled fonts' own metrics, wrapped, made smaller to fit, and cut only at its smallest, which the page says in words.

**A brand needs nothing new.**
`brandStyle()` works a style out from the colours and fonts a brand already stores, so brand files ([brand-file.md](brand-file.md)) are unchanged and stay compatible.
The style is copied into the graphic or the clip: changing a brand changes nothing already made.

## Where it is

| Part | Where |
|---|---|
| The format, and its reader for untrusted JSON | `src/lib/video/motion/types.ts`, `design.ts` |
| Fonts, measuring and layout | `fonts.ts`, `font-metrics.json` (made by `scripts/motion-font-metrics.mjs`), `text.ts`, `layout.ts` |
| Time, and the document's CSS and markup | `timing.ts`, `emit.ts` |
| The capability, and when a graphic hides what is under it | `capability.ts`, `coverage.ts` |
| One graphic by itself, for previews and contact sheets | `document.ts` |
| The designer: its brief, its answers, its looks at the result | `prompt.ts`, `assistant.ts` |
| Requests in the background | `jobs.ts` |
| Storage, the starters and the API | `store.ts`, `starters/`, `api.ts` |
| Pictures for the document | `src/lib/video/render/pictures.ts` |
| Placing one in a video | `src/lib/video/studio/motion-library.ts` |
| The section, and the editor's part | `src/components/studio/motion/`, `src/components/studio/InspectorMotion.tsx` |

## The designer

`makeGraphic()` calls Claude through the person's Claude Code sign-in, with structured output and no tools but reading the pictures it is given.

1. It writes a design. The server reads it, bringing slips such as a number past its range into range, and compiles it for both shapes. What cannot be drawn goes back with the reasons, at most twice.
2. The first design that can be drawn is saved at once.
3. It is shown a contact sheet of its own work in both shapes, with what the layout measured, and may correct it, at most twice. A look that fails, or a correction that cannot be drawn, leaves the graphic as it was.

Two requests are worked on together and ten may wait; one more is refused.
Two changes to one graphic are made one after the other, each from what the one before left.
A request makes at most five calls, corrections and failed ones included, and a call may use at most USD 3 at list prices.
The CLI looks at its ceiling between answers and lets the one that passes it end, so it is told to stop at USD 2 and an answer is kept to 32,000 tokens.
A call is stopped after six minutes.
There is no total and no budget for a person to set.
A request that fails says why and stops nothing else, and one whose server stopped is told as that and never sent again by itself.
A correction never replaces what the person saved in the meantime, and a change keeps what they set by hand while it was being made.
What they set and have not saved yet is laid over the change when it arrives, only where they touched it (`rebaseEdits`).
The designer is shown a graphic with what it says now in place of the design's own words (`shownDesign`), as with its colours, so its answer is what the graphic should say and nothing has to be guessed.
A chosen picture stands there as a label such as `picture-1`, never as the picture or its media id: the designer leaves each label with the item or the name it belongs to, and only labels it was shown are read back.
Its corrections of how a graphic looks never take a picture away (`withPicturesOf`), because every picture is drawn as a stand-in there and it could take a chosen one for one that is missing.
What comes one after another is shown at the pace it is played at, because more items than a design was made with share its time.
A picture that stands alone and comes back without its label, not as none, stays where it was (`carryContent`).
What the person set meanwhile in items of a list, where they stand, is laid over the changed list field by field; when they added, removed, replaced or moved items, or an item they set is not known for certain among the changed ones, the list is theirs as a whole.
An item is known by most of what it held, never by its place in the list, and the words the change wrote for a list that stays theirs have to be asked for again.
A video that takes the library's version keeps its own items when their fields differ: a field that is gone is left out, and a new one is taken from an item that says the same or is empty (`keepValues`).
A change keeps the description the person sees in About.
Where words became a number or a number words, a plain figure is kept (`1867`, `3,400,000`, `85%`) and anything else is left empty.
Words that no longer fit their field are cut to it.

Claude is sent the request, the brand's name, colours, fonts and style words, the graphic it starts from with its words, and pictures of the graphic with a stand-in for every photograph.
The person's own photographs and frames of their footage are never sent.

### What it may use

Calls run on the person's Claude subscription and nothing else (`src/lib/claude-subscription.ts`; the founder's decision of 2026-12-24).
It covers graphics and changes a person asks for, one request at a time: nothing asks by itself, and nothing falls back to another provider.

- The CLI gets an environment without any variable that chooses another account, provider or address, or another configuration folder (`CLAUDE_CONFIG_DIR`), which would hold another sign-in. Of its own variables only those known to be harmless pass.
  Someone whose Claude Code sign-in is only in such a folder is told to sign in the ordinary way.
- Before a call, `claude auth status` must say that the CLI is signed in to claude.ai with a plan.
- The CLI's first message says whether an API key is in use, for example one an old Console sign-in saved. The call is stopped before it answers.
- A rate limit message says whether paid extra usage is in use. The call is stopped at once, and while extra usage is available and the plan is near its limit no further call is made for an hour (until the reset once it was used), also not one that was about to start.
  A warning that does not say whether extra usage is on holds nothing back; its use would still stop the call.
- When the plan is used up, the person is told so.

The first request that would use paid extra usage is only known by its first answer, so the account's own switch for extra usage (claude.ai, Settings, Usage) is what keeps it at nothing.

Each call is logged as `call_made` with its estimated cost at list prices.
The sum of each request and of each month is kept with the requests, and the library shows this month's.
It is an estimate the CLI makes, not a bill.
A call that was stopped says no cost and is counted as that, and one that was stopped because it did not run on the plan alone is named beside the sum.
A call that a restart of the server cut off is not counted.

## Safety

- A design, its content and its style are read field by field: colours, path data, input names and easing against strict patterns, every number in a range, every list bounded. Words are escaped. Nothing written in one can become a rule, an address or markup.
- A design is refused before it is saved when its words, elements or size are more than a video could hold or a server should lay out (`undrawable`), so what the library keeps can always be used. It may show at most 24 different pictures.
- The page never sends a design to be stored; it sends values, a style and a pace, which are read the same way. The production store accepts a clip only when the capability can draw it.
- A picture is named by its media id. An export serves it from memory at its own hash, under a policy that allows pictures from that folder only; a preview embeds it, once for every layer that shows it, up to 48 MB; past that it draws the stand-in. A document without pictures keeps the policy, and the bytes, it always had.
- The designer names no picture: one in its answer is dropped.
- An added photograph, of at most 10 MB, is decoded, stood upright, stripped of its metadata and imported into the media registry.
- Every route is for a person only. Agents are refused.
- Logs hold ids, codes and durations, never what a graphic says.

## Storage

| File | What it holds |
|---|---|
| `data/motion-graphics/<id>.json` | One graphic with its earlier versions. A damaged file hides that graphic only, and the page says so |
| `data/motion-library.json` | Which starters were put in the library |
| `data/motion-jobs.json` | The latest requests, with what each used. A damaged file is set aside beside the new one when something is asked for next. Also what each month used, which then starts again |

## API

Under `/api/video/motion`, documented in `api.ts`: `graphics` (list, copy), `graphics/[id]` (read, change by hand, delete), its `restore` and `preview`, `preview` (one being edited), `pictures` (add, see), `jobs` and `jobs/[id]` (ask, follow, stop, dismiss).
A save by hand names the version it was made on and is refused with `graphic_changed` when that is no longer the current one.

## In the usage report

A graphic whose ground hides the film counts as original work, and as still frames of the film when it shows a frame of it ([video-usage-report.md](video-usage-report.md)).
A label over footage changes nothing: the film under it is still what is seen.
The media a graphic shows are inputs of the render plan like any clip's, so their collection's credits and internal-only marking reach the export.

## What the next assignments build on

- **Learning from a reference video (#529)** ends in a design, made through `makeGraphic()` with what was observed as part of its brief.
- **Building a library from a domain (#530)** creates graphics through the same store, with collections, tags and `editorial` to file them by.
- **Choosing graphics automatically (#531)** reads `editorial` (its purpose, when to use it and when not, mood and energy), its category and its typed inputs, and places one with `placeGraphic()`.

None of that exists yet, and nothing here is a stub for it.

## Known limits

- An exit that starts the moment the entrance ends is stretched with the clip instead of keeping its pace.
- An outline that draws itself has no fill when that fill is a gradient or a pattern.
- Typefaces are the eight bundled families in latin and latin-ext; a brand's font is matched to the closest.
- A graphic has no sound.
- After a change to a list, the number of items it held then is what its pace was made for, so items added later share that time and arrive faster.
- When a field of a list was taken out and another put in, a video that takes that version has the new field empty, because what the old one said may have told who an item is.
- When a design's single name field is split or renamed, a video that takes that version shows the library's words in the new fields until they are filled in, which its preview shows before it is saved.
- A graphic is changed as a whole, in words or by its properties; there is no layer or keyframe editor.
- An export of full-screen graphics takes a few seconds for each second of video.
