# Motion Graphics

The Video Studio's **Motion Graphics** section is a library of animated graphics a person makes by describing them (#528, the first of four assignments under #527).
A graphic is described in ordinary words or learned from a video (#529), watched, changed in words or by hand, and used in any number of videos with other content.

## What a person does

1. **Describe** a graphic, optionally in a brand's look. It is saved as soon as it can be drawn, usually within a minute or two, and put right in place while it can already be used.
2. **Change** it in words, or set its words, pictures, colours, typefaces, pace and length of hold by hand. Every change is a version to go back to; the last 12 are kept.
3. **Organise** it: a name, a kind, tags, a collection, a star, and a brand it belongs to, or every brand.
4. **Make a variation**: at once in a brand's colours and type, or by saying what should differ.
5. **Learn** one from a video, on this computer or public on YouTube: have its best graphics found, or point at one, and get original graphics that move the same way ([below](#learning-from-a-video)).
6. **Research** a subject: have successful channels found, and original graphics made from the techniques they share, to keep or discard ([below](#researching-a-subject)).
7. **Use it in a video**, a new one or one there is. The video gets a copy of its own, edited in the editor's Properties with its own words, pictures, length, look, place and size.

Twelve starters come with the app.
They are ordinary graphics: they can be changed, varied and deleted, and one that was deleted does not come back.
When the app puts a starter's own design right, a library gets it once, only in a starter nobody has changed (`STARTERS_VERSION`, `refresh()` in `store.ts`).

## One library for every brand

The library is a set of reusable, editable designs, however each was made: by hand, in words, learned from a video, or found by research (the owner's principle of 2026-12-25).

- **A graphic is for every brand unless it belongs to one.** What is made belongs to every brand unless the person says otherwise. A graphic of one brand is for a design that is that brand's own.
- **A look is decided in this order: the video, then the brand, then the graphic.** A graphic for every brand starts in a video with the look of the video's brand (`inBrandOf`); a graphic of one brand keeps its own. What the person sets in the video wins over both. A brand whose colours were never set has no look to give, so the graphic's own stays. A brand's pace, size and kinds are in the same place in that order for the graphics chosen automatically ([below](#chosen-automatically)).
- **A video keeps what it has.** Its copy, with its look, is changed only by the person in that video. A newer version of the design that is taken from the library keeps the video's look.
- What changes from use to use is an input or a setting of the use: words, pictures, colours, typefaces, pace, length, place and size. A second graphic is needed only for a different design, never for other content or another brand.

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
Two of a brand's colours can meet in a design and not read on each other; `readable()` moves the one that is not the brand's ground or text until its words have a contrast of 3, in the style only, never in the design.

## Where it is

| Part | Where |
|---|---|
| The format, and its reader for untrusted JSON | `src/lib/video/motion/types.ts`, `design.ts` |
| Fonts, measuring and layout | `fonts.ts`, `font-metrics.json` (made by `scripts/motion-font-metrics.mjs`), `text.ts`, `layout.ts` |
| Time, and the document's CSS and markup | `timing.ts`, `emit.ts` |
| The capability, and when a graphic hides what is under it | `capability.ts`, `coverage.ts` |
| Where its words are drawn and on what, and a look they can be read in | `measure.ts`, `readable.ts` |
| One graphic by itself, for previews and contact sheets | `document.ts` |
| The designer: its brief, its answers, its looks at the result | `prompt.ts`, `assistant.ts` |
| Requests in the background | `jobs.ts` |
| Learning from a video: its pictures, what Claude reads in them, what is kept, the API | `reference.ts`, `technique.ts`, `reference-store.ts`, `references-api.ts`; the page in `src/components/studio/motion/learn/` |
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
Making, changing or varying one graphic takes at most five calls, corrections and failed ones included; what studying and searching a video take is [below](#learning-from-a-video). A call may use at most USD 3 at list prices.
The CLI looks at its ceiling between answers and lets the one that passes it end, so it is told to stop at USD 2 and an answer is kept to 32,000 tokens.
A call is stopped after ten minutes, and a design that took so long is asked for once more with less thinking, within the same five calls.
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
The person's own photographs are never sent, and neither are frames of their footage, with one exception: small pictures of a video the person chose to learn from.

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

## Learning from a video

A person chooses a video on this computer and has CreatorBrio **find its best graphics**, or the ones they describe, in the whole of it, or goes to a moment and has **that one studied**.
Each ends as an ordinary graphic of the library, beside the original on the page, to be compared, corrected and changed in words.

What is learned is the technique, never the work: what moves, in which order, how it feels, and how it is arranged.
The words, names, faces, marks and artwork of the video are its own.

1. **Finding** (`findGraphics`, at most two calls): the video is looked through in pictures half a second to two seconds apart, up to 1,080 of them, further apart only in a video over 36 minutes. Claude says where the graphics worth having are, the best first and no two of a kind. A search makes at most eight, five unless the person says otherwise.
2. **Studying** (`studyTechnique`, one call): at most eight seconds are looked at in up to 120 pictures, thirty a second for a short stretch. Eight seconds limit one examination, not the video: every graphic a search finds has its own. The answer is a description in plain sentences with times, which the person can correct, and what could not be seen for certain.
3. **Making** (`makeGraphic`): the description is part of the designer's brief, as it stood when the graphic was asked for. When the designer looks at its own work it is also shown the original at the same moments, in grey and only twelve pixels across, so where things are and when they come can be compared, and not even a word that fills the picture can be read. A change or a variation asked for later is compared in the same way, for as long as the video is kept among the studied ones, and the page says so where it is asked.

### All unique graphics

A search can be asked for every different graphic of the video instead of a number of them (`count: "all"`, kept as `null`, #606).
It is meant to be started and left, and has no total on what it finds or makes.

- **Looking** (`findEvery`): a picture for every second, or closer in a video under two minutes, whatever its length, in parts of six minutes with one call each. A part is told what was seen before it, names repeats with their times, and leaves nothing out for being plain. One that is used several times is studied where it is seen best, which an opening that only flashes it seldom is. When the person described something, everything that fits it is given.
- **A part that fails** is tried once more and then told as a stretch that could not be looked through. Two in a row stop the search, and the first of them is looked at once more when it goes on. Where the pictures of a file end more than ten seconds before the length it states, the rest is told the same way.
- **Not twice** (`coveredBy`, one call): after its study, and before anything is designed, a technique is compared with the graphics of the library that are for every brand or for the search's own, those made earlier in the same search included. One learned from a video, this or another, is told with what was read of it there, unless it was changed since. Two are one when other words, numbers, pictures, colours or lengths would turn one into the other. In doubt both are made. One that is there already is named on the page, and the person can still have their own made.
- **Failures in a row**: three graphics that fail one after the other for no reason of their own stop the search and are left to be made when it goes on, once.
- **The report** (`foundReport`) is worked out from what is kept with the video, so it can be read at any time: how many were found and how often they are used, made, there already, only footage on a closer look, not possible, and still to be made, with the stretches not looked through.

Each graphic takes at most seven calls: the study, the comparison and five to make it.
What bounds a search is the length of the video, what is in it, and the rules above; the limits on one call and on one graphic are the usual ones.
A public video on the web is looked through by Gemini in one request, as for a number of graphics, and its techniques are compared in the same way.

An animation is described before it is made, instead of giving the designer the pictures, for two reasons.
The person can see and correct what was understood, and the designer never sees the words and artwork it must not copy.

**Against copying.** The description is kept apart from what belongs to the video (`LeftOut`: phrases, names, titles, marks), which is taken out of every sentence.
A longer name is also recognised in parts: a word of it written as a name leaves the description, and a design whose texts together show every word of it counts as holding it.
A title that is only a small word such as "It", and a short figure or a measure, are nobody's; a year or a number that is part of a name or a phrase is ("Paris 1944").
A design that holds a name or mark, or a phrase with two words that say something or three small ones, is sent back; a correction that does is dropped.
Words the person asks for, or wrote into the description, are theirs to use.
This compares words. That no picture, logo or artwork is imitated rests on the designer not being shown any it could recognise.

**Against guessing.** Every sheet of pictures has a code printed on it that the answer must give back, and a call in which Claude was not allowed to open a picture fails. An answer about pictures that were not seen is worse than none.
A graphic that could not be looked at after it was made is kept, and the person is told to check it themselves.

**The video** is read where it lies, by the rules of an import, and is never added to the media library.
What is kept of it is its place, the descriptions and what was made; no picture of it is written under `data/`.
Its place on this computer and its file name are never sent to Claude, and its place is never sent to the page.
A video that was moved or changed is refused, and the page says so when it is opened, until it is back or chosen again.
One the browser cannot play is shown as pictures and studied all the same.

**What it may cost in calls.** A study is one call, a graphic at most five, so a search for five makes at most 32, which the page says before it starts. One for all unique graphics has no such number, and the page says that too.
They run one after the other, on the subscription, under the rules above.
What is done is kept as it is done: a search that was stopped, or whose server was, goes on when the person says so, for the brand it was begun for, and repeats no call whose result was kept, the two halves of a long look included.
One search looks through a video at a time, and a request that is refused changes nothing that was there.
A video that holds fewer graphics than were asked for is told as that.
A graphic that cannot be made is told with its reason and stops no other; a failure every further call would meet, such as a used-up plan, stops the search.

## Public videos on YouTube

A person can name a public YouTube video by its address instead of choosing a file (#530).
It is another source of the same thing: a stored reference holds a `file` or a `web` video, and finding, studying, correcting, making and refining are the steps above.

- **What the address is** is read strictly (`youtube.ts`): only YouTube's own hosts and an id of the right shape, and `t=` becomes the suggested moment.
- **Whether it is public** is asked of YouTube's oEmbed answer, once, at one fixed address and following no redirect. It gives the title, the channel and the shape. A video that is private, removed or may not be shown elsewhere is told as that, and nothing is tried another way. That answer does not tell an unlisted video from a public one; Gemini takes only public ones and refuses it.
- **It is watched by Google's Gemini** (`gemini.ts`), which takes a public address, under Google's terms. CreatorBrio never downloads a video, a picture or a caption of it. Looking through a whole video is one request at one picture a second; studying at most eight seconds is one request at 24 pictures a second.
- **What Gemini is sent** is the address, the seconds, our instructions, what the person asked to look for in this video, and what Gemini itself saw there before. Never a local video, a brand, a script, the library, or the subject of a research.
- **It plays** in YouTube's own player without cookies, loaded only when the person presses play. That player is the one other site a page of CreatorBrio may frame (`frame-src` in `next.config.ts`).
- **The graphic says** the title, the channel, the seconds and the address, with a link to the moment. The channel's name is taken out of the description and is one of the things a design may not hold; a name of one word that may be an ordinary one is not told apart at the start of a graphic's name or description, or in its tags.

**It is less exact than a video on this computer**, and the page says so where a video is chosen.
In a trial on public references, blind judges preferred the graphics made from Claude's reading of the file in each of the four comparisons.
Gemini's descriptions had the right ideas and lacked detail: how many and how large things are, slow movement during a hold, what draws back before it moves, and what an exit covers.
The instructions for a video now ask for each of these (`MISSED` in `technique.ts`), which has not been measured yet.
A graphic of a video on the web is also not compared with the original when the designer looks at its own work, because there are no pictures of it here; the person compares the two on the page.

**Gemini is often overloaded**, and an answer can take more than five minutes to begin, so Node's own `fetch`, which gives up at five, is not used.
A request has ten minutes and is sent at most four times, half a minute, two and five minutes apart, or later when Google says so.
After that the work stops with everything kept, and goes on when the person says so; the same holds when the day's allowance is used up or the key is refused.
A refusal of one video is final for that video.
One request for a video on the web is worked on at a time, so the other place in the queue stays free for graphics asked for in words.

It needs `GEMINI_API_KEY` in `.env.local`, meant to be a key of a Google AI Studio project **without billing**, which cannot be charged.
On that free plan Google may use what it is sent to improve its products, which every button that sends something says.
The key is a provider secret like the others ([design-agent.md](design-agent.md#provider-keys-and-the-legacy-profile)): no Claude process has it in its environment, and it is sent only in a header to Google.
`GET /api/status` says only whether one is set (`webVideos.configured`).
`CREATORBRIO_WATCH_STANDIN` puts a server on this computer in the place of YouTube and Gemini, for tests; any other address is ignored.

## Researching a subject

A person says what their videos are about, and gets a set of original graphics made from what successful channels in it do (#530).
`research.ts` holds what Claude does, `jobs.ts` the steps, and `research-store.ts` what is kept.

1. **Finding videos** (one Claude call with its web search): channels that are successful with the subject and known for design, and videos of theirs, with the reason for each. Nothing of the answer is taken at its word: YouTube must know the video as public and name the same channel, and the title kept is YouTube's. At most two of a channel and six in all.
2. **Looking through** each video (one Gemini request each). One that may not be opened says so and stops nothing. When not one gave an answer that could be used, the research stops and can be gone on with.
3. **Choosing** (one Claude call): distinct techniques that are useful for the subject. The same technique seen in several videos is one choice that names all its places, which speaks for it, and one the library already covers is left out. The names and descriptions of the library's graphics go to Claude for this, and never to Gemini.
4. **Making** each, best first, exactly as from a video: studied, described, made, filed in a collection with the subject's name, for every brand unless the person said otherwise.

The person then sees each graphic with why it was chosen and where it was seen, and **keeps or discards** it.
Discarding deletes it from the library; a video that uses it keeps its own copy. One that was kept is an ordinary graphic, deleted on its own page.
While a research works on an animation, studying or making that one by hand is refused, so nothing is paid for twice.

Every step is kept as it ends, so a stop, an overload or a restart loses at most the one request that was under way, and **Go on** repeats nothing that was kept.
It never goes on by itself, and nothing is ever researched without being asked for: there is no schedule.
With the usual six graphics it takes at most 32 calls to Claude, on the subscription, and 12 requests to Gemini besides those asked again.
How good a channel's graphics are cannot be told from a web search, so they are judged only when its video is looked through.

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
| `data/motion-references/<id>.json` | One video that was studied: where it is, or its public address, title and channel, what was read from it and what was made. No picture of it |
| `data/motion-research/<id>.json` | One subject that was researched: the videos and why, what was seen in them, what was chosen, what was made and what the person decided |
| `data/motion-library.json` | Which starters were put in the library, and up to which version of their designs |
| `data/motion-jobs.json` | The latest requests, with what each used. A damaged file is set aside beside the new one when something is asked for next. Also what each month used, which then starts again |

## API

Under `/api/video/motion`, documented in `api.ts`: `graphics` (list, copy), `graphics/[id]` (read, change by hand, delete), its `restore` and `preview`, `preview` (one being edited), `pictures` (add, see), `jobs` and `jobs/[id]` (ask, follow, stop, dismiss).
Videos to learn from (`references-api.ts`): `references` (list, choose by path or by public address), `references/[id]` (read, correct a description, forget), its `video` (play it, in parts) and `pictures` (a stretch as one picture).
Studying (`study`), looking through (`search`) and making from a description (`create` with `referenceId` and `animationId`) are requests like any other, sent to `jobs`.
Researching (`research-api.ts`): `research` (list) and `research/[id]` (read, keep or discard a graphic, forget); beginning one and going on with it are requests of the kind `research`, sent to `jobs`.
A correction names the reading it was made on and is refused with `description_changed` when there is a newer one.
A save by hand names the version it was made on and is refused with `graphic_changed` when that is no longer the current one.

## Chosen automatically

Automatic production chooses graphics from the library for what the narrator says (#531).
It goes by a graphic's `editorial` (its purpose, when to use it and when not, mood and energy), its category and its typed inputs, so what those say decides whether and how well one is used.
It takes the graphic in the look of the video's brand, copies it whole into the video's plan and never writes to the library.
What the brand prefers (`playbook.graphics`, [video-playbook.md](video-playbook.md#what-it-holds)) is applied to that copy as it is chosen (`graphics-rules.ts`), from the video's own copy of the playbook:

- **Pace** is a step from the graphic's own speed, to 0.85 or 1.2 of it.
- **Size** makes one that leaves the film in view 0.85 or 1.15 as large, from the edges of the picture it stands nearest to, so a label at the lower left stays there.
  One that would leave the part of the picture that is always seen, have no room above the captions or, made smaller, have text too small to read stays as designed.
- **Kinds** the brand never wants are not offered. A person can still put one in a video.

So one library file gives two brands different graphics, and there is no second file for a brand.
Where the brand says nothing, correcting the pace or size of graphics the same way in two of its videos, or deleting every one of a kind in both, decides for the next ones ([What two videos teach](video-playbook.md#what-two-videos-teach)).
A transition, a graphic without a purpose and a use, one whose own example does not fit the video's format, and one that needs more pictures than the film has to give are not offered.

A graphic may lie over the whole film, as a title that dims it does (#589).
What decides is what can still be read, measured on the design as it is drawn (`measure.ts`) and not on real footage:

- Its words are told from what is behind them over black film, over white and over any between, at a contrast of 3.
  A soft shadow counts for a third of its opacity, which is what it really lays round letters.
  A copy of the words under them, which gives letters an edge, is not judged as words of its own.
- Captions, white in a dark outline, are read through it at a contrast of 4.5, and its own content leaves them room.
- What it lays over the film is a plain or graded shape. One made another way, such as stripes, a border, something turned or blurred, or a glow right under its words, cannot be worked out, and is refused.
- This holds all the while it is shown: what dims the film stays as long as its words do, and never hides the captions for a time.
- It is shown at the size and place it was made for, whatever size the brand likes: smaller, or moved up from the captions, it would leave an edge of the picture undimmed. One whose content reaches down to where captions can be is refused.
- In a brand whose pale ground would wash the film out, it keeps its own ground and text and takes the brand's accent and fonts.

So a design that dims the film should use a fixed dark colour and not `$background`, and be lighter where the captions are.
A caption that says what such a graphic writes is hidden while it stands ([video-rendering.md](video-rendering.md)).
Four of the starters are for telling a story: a part title, a question, a few decisive words, and a jump in time or place. All four dim the film and leave it in sight.
A fifth sets two events side by side (#602): two pictures of the film, each with a few words and, if wanted, what came of it, one entering after the other.
Only a video started since #602 is offered it, because only there are the pictures of the events a line cites offered too.

**Beside film** (`film-look.ts`, #602).
Between two shots of film a pale page is a flash of white.
In a video started since #602 a brand whose own background is light therefore has its graphics on its darkest readable colour, with its light one for the words and its accent as it is; a brand that is dark already is as it was.
What dims the film is tinted with that dark, and a design with a light half has none.
Only the video's copies are made this way: the library, the brand and every video made before stay as they are.
What may be said on one, when it is shown and what a person's edit keeps are in [video-autopilot.md](video-autopilot.md#motion-graphics).

## In the usage report

A graphic whose ground hides the film counts as original work, and as still frames of the film when it shows a frame of it ([video-usage-report.md](video-usage-report.md)).
A label over footage changes nothing: the film under it is still what is seen.
The media a graphic shows are inputs of the render plan like any clip's, so their collection's credits and internal-only marking reach the export.

## Known limits

- An exit that starts the moment the entrance ends is stretched with the clip instead of keeping its pace.
- An outline that draws itself has no fill when that fill is a gradient or a pattern.
- Typefaces are the eight bundled families in latin and latin-ext; a brand's font is matched to the closest.
- A graphic has no sound.
- A picture given to a graphic by itself is cut in the middle, because where a face is in a frame is not known, so a face at its edge can be cut.
- After a change to a list, the number of items it held then is what its pace was made for, so items added later share that time and arrive faster.
- When a field of a list was taken out and another put in, a video that takes that version has the new field empty, because what the old one said may have told who an item is.
- When a design's single name field is split or renamed, a video that takes that version shows the library's words in the new fields until they are filled in, which its preview shows before it is saved.
- A graphic is changed as a whole, in words or by its properties; there is no layer or keyframe editor.
- Movement is read from pictures up to thirty times a second, so a time is right to about a tenth of a second and how a movement settles is an estimate. A softly settling movement looks finished about halfway through its time, so the designer is told to give it longer than was read.
  The person's corrections win over it.
- A graphic learned from a video on the web needs a closer look before it is used than one learned from a file ([above](#public-videos-on-youtube)). Its times are Gemini's, and the length of a video is what Gemini said it is.
- Gemini's free plan limits how much can be watched in a day, and Google changes the limits. A video that is too long to be looked through at once can still have a moment of it studied.
- Only YouTube's addresses can be named.
- A search for a number of graphics sees one picture every half second to two seconds, and fewer in a video over 36 minutes: a graphic that is there for less can be missed. Going to its moment finds it.
  A search for all of them sees one every second, so one that is there for less than that can still be missed.
- Whether two graphics are one technique is Claude's judgement from descriptions; in doubt it keeps both.
- A search that stopped because the plan was used up does not go on by itself when it resets: the person presses **Go on**.
- A graphic longer than eight seconds is studied in its first eight.
- What the format cannot do, such as one shape turning into another or a camera moving through a scene, is replaced by something that feels alike, and the description says so.
- An export of full-screen graphics takes a few seconds for each second of video.
