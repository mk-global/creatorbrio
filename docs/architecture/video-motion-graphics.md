# The Creative Library: motion graphics and techniques

The Video Studio's **Creative Library** section holds motion graphics, transitions, visual effects and editing techniques (#608).
It began as a library of animated graphics a person makes by describing them (#528, the first of four assignments under #527), and its address is still `?section=motion`.
A graphic is described in ordinary words or learned from a video (#529), watched, changed in words or by hand, and used in any number of videos with other content.

## What a person does

1. **Describe** a graphic, optionally in a brand's look. It is saved as soon as it can be drawn, usually within a minute or two, and put right in place while it can already be used.
2. **Change** it in words, or set its words, pictures, colours, typefaces, pace and length of hold by hand. Every change is a version to go back to; the last 12 are kept.
3. **Organise** it: a name, a kind, tags, a collection, a star, and a brand it belongs to, or every brand.
4. **Make a variation**: at once in a brand's colours and type, or by saying what should differ.
5. **Learn** one from a video, on this computer or public on YouTube: say what to learn from it, or point at a moment, and get original templates that move the same way and descriptions of what cannot be a template yet ([below](#learning-from-a-video)).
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
| Learning from a whole video: reading it, looking, sorting and choosing, making several at a time, the run itself, described techniques | `film-pass.ts`, `catalogue.ts`, `workshop.ts`, `learning.ts`, `technique-store.ts`, `techniques-api.ts` |
| Studying a moment: its pictures, what Claude reads in them, what is kept, the API | `reference.ts`, `technique.ts`, `reference-store.ts`, `references-api.ts`; the page in `src/components/studio/motion/learn/` |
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

A person chooses a video on this computer and says what they want from it: its most useful techniques, every one of them, all of one kind, or anything in their own words.
A search makes five unless they choose another number, eight at most.
Only when they choose **all** does it make every one, without a total (#606): nothing is asked for in that way by itself.
Or they go to a moment and have **that one studied**.
What comes of it is kept in the Creative Library, beside the original on the page, to be compared, corrected and changed in words.

What is learned is the technique, never the work: what moves, in which order, how it feels, how it is arranged, and what it does for a viewer.
The words, names, faces, marks and artwork of the video are its own.

### A video is understood once (#608)

Until #608 every graphic of a video was found, studied, compared, designed and looked at by itself, one after the other, and each later question looked through the video again.
A film of twenty minutes gave 177 graphics to make at about seven minutes each.
What cost the time was not finding them, which took four minutes, but that nothing was sorted before it was made, that nothing was done together, and that a design was written anew whenever something in it was put right.

1. **Reading** (`film-pass.ts`, no AI): the video is decoded once. Its cuts, and changes that take several pictures, are found from small grey pictures, and sheets are made with one picture for every second and more around what happens fast. A sheet is drawn as soon as it is full, so the pictures of a long video are never held together; the sheets are in memory while they are looked at and never written under `data/`.
2. **Looking** (`lookAtPart` in `catalogue.ts`, one call for about four minutes of the video, side by side): notes of everything somebody made, in all four areas, however plain. Each part is kept as it comes. One that fails is asked once more and then told as a stretch that could not be looked through; when half of them fail, the search stops instead and looks at them when it goes on, because it is not about the parts.
3. **Sorting** (`sortNotes`, one call; a very long video in groups that are then sorted together): notes that are the same technique with other words, numbers, pictures, colours or lengths become one. What the library already has, from this video or another, is recognised here, before anything is studied or designed. The server puts every note in exactly one technique: one the answer forgot is a technique of its own, so nothing found is dropped. What was taken together is listed on the card, and any of its moments can be studied by itself. An answer that sorts nothing is asked for again.
4. **Choosing** (`choose` in `learning.ts`): a kind of technique, or a number of them, is chosen by the server from what is known, by how much a technique is worth and how often it is used. Only words of the person need a call, one, that reads the list and not the video.
5. **Making** (`learnAll`): what was chosen is studied up to eight in one call, designed up to three in one, and looked at up to five in one, six calls side by side at most, and what is furthest along goes first, so finished templates appear from the beginning.

The understanding is kept with the video (`film` in the stored reference): the notes of every part, and the techniques with their purpose, their worth and every moment they are used.
A later question starts at step 4, and one about techniques that were made already ends there.
What the library got since the video was last compared with it, from another video or by hand, is compared before more is made (`compare` in `learning.ts`): one call, and none when nothing came.
A technique the library has can be made all the same with **Make it anyway**, and one that was not found on a closer look or could not be made is tried again as the kind of technique it is.

**Fewer calls, not only calls at the same time.**
Side by side is what a service allows; the calls themselves are fewer because one call holds several techniques, and shorter because a correction is a list of **edits**, each a place in the design and its new value (`applyEdits` in `workshop.ts`), instead of the whole design again.
A design that cannot be drawn is repaired in the same way.
Edits are read like any design: together when they can be drawn together, else each by itself, so one bad value loses only itself; their places are always those of the design that was looked at.
A design is written by a lighter model (`LIGHTER_MODEL`) and looked at by the usual one; in the drawings compared it was as good, in half the time.

**When something fails.**
A call that fails is asked again with a quarter of what was in it, so what always fails ends up alone; a technique has three tries and then says why, and holds up no other.
Five failures in a row stop the search and mark nothing as impossible.
Moments that cannot be read from the file, which a busy computer can cause, are read again in the same way and never told as not there; at most eight are read at once, for all the calls together.
A template the answer of a look says nothing of was not looked at: it is looked at again, and told when it never was.
A failure every further call would meet, such as a used-up plan, stops it at once.
When only the watching of a public video stops, such as when Gemini is overloaded, what was watched before is still made.
Everything is kept as it is done, so **Go on** repeats nothing: not a part that was looked at, a description, or a design. A template that was saved and not looked at yet is looked at then, unless the person changed it.

**Measured** on real videos on 2026-12-31, on one computer and one subscription:

| | Before | #608 |
|---|---|---|
| The film of twenty minutes, all of it | 177 graphics, one at a time: 19 made in over two hours, about twenty hours projected for all | 130 distinct techniques in four areas in 33 minutes: 79 templates, 33 described, 17 the library had, 1 not confirmed |
| Calls to Claude for it | 96 for the first 19, over 800 projected for all | 85, with one stop and eight templates made a second time |
| Another question about it, in words | Looked through again | One call, 5 seconds, and nothing made twice |
| A film commentary of 2:16, with all that in the library | Not measured | 14 techniques in under 6 minutes and 8 calls, 2 of them known already |

The time for a video follows how many different techniques are in it more than how long it is.

**What the library saves.** Looking through a video and comparing it cost the same whatever is in it; everything after that is spent only on what the library does not have.
Measured on 2026-12-31 with a practice video of 69 seconds: twelve techniques of the library drawn again with other words, figures, colours, typefaces and pace, over other backgrounds, and learned twice, asking for all.

| | Library with 149 entries | Only the 12 that come with the app |
|---|---|---|
| Distinct techniques sorted out | 17: 11 recognised, 6 new | 26, all new |
| Calls to Claude | 6 | 20 |
| Usage, at API prices | US$1.49 | US$5.69 |
| Of it, for looking and comparing | US$0.47 | US$0.34 |
| Time | 7.3 minutes | 9.8 minutes |

Time falls less than usage, because what is new is made side by side and one round of making takes minutes however little is in it.
Eleven of the twelve were recognised; the twelfth, a burning title, no longer looked like fire in other colours and was made again.
A practice video drawn from the library's own templates is easier to recognise than somebody else's version of a technique: in the real commentary of 2:16 above, mostly unfamiliar, 2 of 14 were known.
In a first run eighteen were taken for new ones, many of them only parts of known techniques, such as a glow, a label or a backdrop; the rule in `SORT_PROMPT` that a part is no second technique came of that.
With it the film of twenty minutes sorts into 123 techniques instead of 130, with every note still in one of them.

**When the library grows.** The library goes into the one sorting call as a line for each entry, about 90 tokens: some 14,000 now and, estimated from the length of the text, 92,000 at a thousand entries.
Up to there it is a small part of what a video costs.
Somewhere below two thousand it may no longer fit in one call beside the notes, and recognising may get worse before that.
The first step then is to give each group of notes only the entries that could match it, chosen on this computer by area and words, and next by embeddings if words are not enough; nothing else in the pipeline would change.
It is not built, because no library is near that size.

A number asked for is never more than eight.
Asking for all has no total, by the owner's decision for #606; the page says so before it starts, and about how many calls what is known to be left takes.

### Four areas, and what a described technique is

| Area | What it holds | What it becomes |
|---|---|---|
| Motion graphics | Whatever is drawn: titles, charts, maps, documents, labels | A template |
| Transitions | How one shot becomes the next | A template when all of it is drawn over the footage, such as a wipe of shapes; else a described technique |
| Visual effects | What is done to the picture while it runs | The same |
| Editing techniques | Pace, order, sound against picture, holding back | A described technique, always |

A **template** is an ordinary graphic of the library: it can be drawn, previewed, edited and placed in a video today.
A **described technique** (`LibraryTechnique`, `technique-store.ts`) is knowledge and not a template: how it works step by step, what it does for a viewer, when to use it and when not, and what can be set with the value it had and a sensible range.
It changes the footage or the edit itself, which the editor cannot draw yet, and every card, dialog and report says so.
It is watched on the source video, at its moments.
Which of the two a transition or an effect is, is read while it is studied (`drawn`).

A search from before #608 is taken over when it goes on: what it made stays, and what it only found is sorted with the rest.

### Studying a moment

`studyTechnique`, one call: at most eight seconds are looked at in up to 120 pictures, thirty a second for a short stretch.
The answer is a description in plain sentences with times, which the person can correct, and what could not be seen for certain.
A graphic asked for from it is made by `makeGraphic`, with the description as it stood when it was asked for.
When the designer looks at its own work it is also shown the original at the same moments, in grey and only twelve pixels across, so where things are and when they come can be compared, and not even a word that fills the picture can be read.
A change or a variation asked for later is compared in the same way, for as long as the video is kept among the studied ones, and the page says so where it is asked.
Techniques made several at a time are compared with the original in the same way.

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

**What it may cost in calls.** A study of a moment is one call, and a graphic made from it at most five.
A whole video takes about one call for every four minutes of it and one to sort, once, and then about two for every three techniques; the page says the number before it starts.
They run on the subscription, under the rules above.
One search looks through a video at a time, and a request that is refused changes nothing that was there.
A video that holds fewer than were asked for is told as that.

## Public videos on YouTube

A person can name a public YouTube video by its address instead of choosing a file (#530).
It is another source of the same thing: a stored reference holds a `file` or a `web` video, and finding, studying, correcting, making and refining are the steps above. Gemini looks for motion graphics only, so nothing else is offered for such a video, and each technique is studied by one request of its own; sorting and making are the same.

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
| `data/motion-references/<id>.json` | One video that was studied: where it is, or its public address, title and channel, the notes and techniques of its whole length when it was looked through, what was read from it and what was made. No picture of it |
| `data/creative-techniques/<id>.json` | One described technique: how it works, when to use it, what can be set, and where it was seen. No word, name or picture of the video |
| `data/motion-research/<id>.json` | One subject that was researched: the videos and why, what was seen in them, what was chosen, what was made and what the person decided |
| `data/motion-library.json` | Which starters were put in the library, and up to which version of their designs |
| `data/motion-jobs.json` | The latest requests, with what each used. A damaged file is set aside beside the new one when something is asked for next. Also what each month used, which then starts again |

## API

Under `/api/video/motion`, documented in `api.ts`: `graphics` (list, copy), `graphics/[id]` (read, change by hand, delete), its `restore` and `preview`, `preview` (one being edited), `pictures` (add, see), `jobs` and `jobs/[id]` (ask, follow, stop, dismiss).
`techniques/[id]` renames, stars or deletes a described technique; the list of `graphics` carries them all.
Videos to learn from (`references-api.ts`): `references` (list, choose by path or by public address), `references/[id]` (read, correct a description, forget), its `video` (play it, in parts) and `pictures` (a stretch as one picture).
Studying (`study`), looking through (`search`) and making from a description (`create` with `referenceId` and `animationId`) are requests like any other, sent to `jobs`.
A `search` takes `areas`, a `count` from 1 to 8 or `"all"`, words in `instruction`, or up to eight `animationIds` to make techniques that were found and not made.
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

## What the next assignment starts from

#608 is the first of two: it learns and keeps techniques.
Applying them by itself in a production is the second, and nothing of it is built.

- **What there is to read.** `listLibrary()` gives templates and described techniques together. A template says what it is for in `editorial`; a described technique in `purpose`, `use.useWhen`, `use.avoidWhen`, `use.mood` and `use.energy`. Both are sentences and not a closed list, on purpose: match them by meaning.
- **What can be set** of a described technique is `use.settings`: a name, the value it had and a range, in words. They are what a renderer's parameters are to be made from, once for each kind of technique the editor learns to draw, and not a format to be run as it is.
- **How often and where** a technique was used is in `seenIn`, and a video's own pace in `film.rhythm`: the evidence for how sparingly to use it.
- **Not chosen automatically yet.** Graphics of the kinds `transition` and `effect` are kept out of the automatic choice (`graphics-rules.ts`), because placing them needs the cut they belong to.
- **What drawing them takes.** A transition needs two clips to overlap in the timeline and in the render plan; an effect needs a clip to carry a treatment of its own over time. Both belong in one rule that preview and export share, as a still's framing does ([video-rendering.md](video-rendering.md)).
- **When the editor can draw one**, a described technique can become a template by the way it was learned: its description and settings are kept, and its source moment is there to compare with.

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
- A whole video is looked through at one picture a second and closer where the picture changes fast, so something small that is there for less than a second in a still shot can be missed. Going to its moment finds it.
- Sound is not listened to: an editing technique that is only heard is not found, and what a cut does with sound is not described.
- Whether two are one technique is Claude's judgement from notes; in doubt it keeps both, and what was taken together is listed.
- A described technique cannot be placed in a video or drawn by CreatorBrio yet.
- A search that stopped because the plan was used up does not go on by itself when it resets: the person presses **Go on**.
- A graphic longer than eight seconds is studied in its first eight.
- What the format cannot do, such as one shape turning into another or a camera moving through a scene, is replaced by something that feels alike, and the description says so.
- An export of full-screen graphics takes a few seconds for each second of video.
