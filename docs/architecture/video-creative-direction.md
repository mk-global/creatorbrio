# Creative direction: transitions, effects and the eye that sees a cut whole

A video is directed when its pictures do something for the viewer where that helps, and nothing where it does not (#615).
This is how the Creative Library's transitions, effects, editing techniques and graphics reach a video: by automatic production, by a request in ordinary words, and by hand.

## The parts

| Part | Where |
|---|---|
| Transitions and effects as data, and the ones every library begins with | `src/types/picture.ts`, `src/lib/video/picture/recipe.ts`, `channels.ts`, `starters.ts` |
| Where one lies in a timeline that changes | `picture/resolve.ts`, `picture/lay.ts`, `picture/place.ts`, `picture/handles.ts` |
| What is drawn at a frame, and the one rule that draws it | `picture/drawing.ts`, `picture/shader.ts`, `picture/engine.ts` |
| In the export and in the preview | `src/lib/video/render/treated.ts`, `src/components/studio/PreviewPictures.tsx` |
| What a described technique can be used for | `src/lib/video/motion/technique-works.ts` |
| The direction of a new video | `direct()` in `src/lib/video/autopilot/pass.ts`, `DIRECT_PROMPT` in `src/lib/video/assistant/prompt.ts` |
| Changing them at their shot | `src/components/studio/PictureTreatments.tsx`, `LookPicker.tsx`, `src/lib/video/studio/picture-edits.ts` |

## A treatment is data

A transition or an effect is a **recipe**: a few named channels (how far it is zoomed, moved, blurred, darkened, tinted) that move between keys over its length, how one picture takes the place of the next, and for an effect the part of the picture it is about.
It is read strictly, as a motion graphic's design is: it holds no code, no markup and no address.
One shader draws every recipe, so a new look needs no new code, in the preview or in the export.

A video keeps its treatments in `timeline.picture` (schema 17), changed as one list by `setPictureEdits`, each with who chose it and why.
Each holds a whole copy of its recipe, so changing the library never changes a video.

**A treatment belongs to a shot, not to a time.**
It names its shot by the clip and by the film it shows, or a scene, or the whole video, and is found again every time the video is drawn.
So it follows its shot when the cut moves or automatic production makes the scene's clips again.
A trim or a split changes what film a clip shows, so the operation itself tells its transitions and effects anew (`picture/follow.ts`): a transition stays on its own cut, and an effect goes on across a split as if it were not there.
An effect whose part of the shot is cut away goes with it, and Undo brings both back.
A frame held in a treated shot keeps the look its moment had (`studio/hold-looks.ts`), and returning to motion puts the whole look back.
When its film has left the video it lies on nothing, is never drawn on what came in its place, and the editor says why, with a button that removes it.

**A transition moves nothing.**
It lies over the cut, and what it shows beyond the cut is more of the same film.
How much more there is before the film changes to another shot, goes black or ends is measured from the preview file (`filmHandles`), once for each place.
The transition leans to the side that has more.
Where neither side has any, the film runs a little slower under the transition, because a picture that stops while the other moves reads as a fault.
It ends where another shot of its track begins, and begins after one that ends there.
A transition whose pictures change at once needs no film beyond its cut, and each shot plays at its own speed up to it.
Words, narration, captions, sound and every length stay as they were.

The preview draws them with WebGL; a browser that has none, or loses it, shows the film without them and says so under the picture, and the export has them all the same.
Only the frames that are treated are drawn by the export's own Chromium; the rest of the video is made as before, and a video without treatments exactly as before.
That browser may use the graphics chip: treated frames repeat on one machine and may differ slightly between graphics chips, so the manifest records its flags ([video-rendering.md](video-rendering.md#the-executor)).
The check of the finished video does not take a picture a transition hides on purpose, such as the dark of a dip to black, for missing film ([Film without a picture](video-autopilot.md#film-without-a-picture)).

## Using it from anywhere

None of this belongs to automatic production.
Whatever decides about a video, a director, a request in words or a page, uses the same few functions, and needs no run, no model and no other part of direction.

| To | Use |
|---|---|
| Read the whole library: the looks a video can use, and the ways of cutting | `readCreativeLibrary()`, or `creativeLibraryOf(techniques)` for techniques already read (`src/lib/video/assistant/looks.ts`) |
| Have the looks alone, by id, in the page too | `looksOf(techniques)` (`picture/catalogue.ts`) |
| Choose which to read for some words, in bounds | `shortlist(looks, words)`; `shortlisted()` for anything else (`src/lib/video/shortlist.ts`) |
| Tell a model of them, one line each with when to use them and when not | `looksInWords(looks)`, or `libraryInWords(library, words, used)` with the ways of cutting |
| Know whether an effect is about one place in the picture | `needsPlace(recipe)`: it means nothing without `point`; `wantsPlace(recipe)`: it may have one |
| List the shots, and name one so that it is found again | `shotsOf(doc)`, `anchorOf(clip)` (`picture/resolve.ts`) |
| Put a transition or an effect on them | `layEdit(doc, edits, edit, replaces?)` (`picture/lay.ts`): the whole new list, or why it cannot lie there |
| See what lies where now, and what lies on nothing and why | `findEdits(doc)` |
| Store it | one `setPictureEdits` operation with the whole list, in a change set |
| See it | the production's preview and its renders, which draw the stored list; nothing else has to be told |

An edit holds a copy of its look's recipe, `by` (set by the engine for what is new or changed), a `why` in words, and `from` with the look's id and name.
`layEdit` changes nothing by itself, and takes away what stood in the same place: compare the lists to say so.
The functions in `picture/` are pure and run in the page and on the server; only `handles.ts` reads files.

**What a technique can be used for** is `works` on a library technique: `recipe` is a look and is among them already, `how` is done by cutting and comes with the library's ways of cutting, and `cannot` says what is missing and is never to be offered as possible.
Without `works` it has not been read yet.

**Who may change what** is the change engine's to say, whoever asks (`production/changes/treatments.ts`, #626).
What lies on each scene is compared in the video before a change set and after the whole of it, with the shot, frames or cut it lies on, so an edit that stays as it was is in nobody's way, and a list sent whole refuses nothing by itself.
An edit nobody touched may come to a scene or leave it with a cut that moved, as it always could, and so may one that lay on nothing when it was stored and finds its shot in a later change.
A transition lies on both of its shots, and an effect on every scene it goes over.

| Who | May not change what lies on |
|---|---|
| The person | a scene they locked |
| An agent, with its run | a locked scene, and an approved or finished one its change set does not name in its scope |
| Automatic production | any scene the person holds: marked by them, edited by hand or made by hand; and a shot they placed outside the scenes |

Nor may automatic production change or remove an edit that is not its own, wherever it lies.
`picturesKept()` answers the same question before anything is stored, and names each scene and the reason.

## What a described technique can be used for

A library search leaves techniques that are no graphics as descriptions ([Four areas](video-motion-graphics.md#four-areas-and-what-a-described-technique-is)).
Each is read once, from its description alone, and becomes one of three (`TechniqueWorks`):

- **a recipe**, which is then a look like any other, with what is lost of the original in `misses`;
- **how** it is done with the editor's ordinary changes, for a way of cutting, timing or combining;
- **cannot**, with what would be needed, in plain words.

A search does this by itself in at most 12 calls (`SEARCH_WORKS_CALLS`), six techniques to a call, those it has just described first, and says when some are left.
The server reads a recipe as strictly as any other, and sends one back once.
So what is learned later becomes usable without anybody writing code, and what cannot be made is never offered as if it could.
`WORKS_VERSION` is raised when the drawing learns more: only what could not be made, or lost something, is then asked about again.
**Find out which can be used in your videos** in the Creative Library runs the same for all that are left, without that bound, and says beside it what is sent and in about how many calls.

Measured on 2026-12-31 with the 33 techniques learned from one film: 15 recipes, 8 done by cutting, 10 that cannot be made, in 67 seconds and 7 calls.
The ten need people or things cut out of their picture, a second film inside another, film at another speed, or light and objects placed on the picture.

## The direction of a new video

A video is chosen for line by line: its footage, then its graphics.
Direction is the one look at the whole, in runs started since #615 (`RunRecord.directs`, set at the start and never after).
It comes when every scene is made, narrated and checked, and before the first render, so it costs no render of its own.

It is one request to the assistant's own review, with the same closed list of changes, without words and narration (`DIRECTS_WITH`).
It reads what the assistant reads: every line with its timing, what is seen and felt under it, how long each picture stands, what lies on it already, the treatment, the creator's instruction and the brand's Video Playbook, and the library's looks and techniques.
It decides at most 16 things and is told that none is a good answer; there is no number to reach.
Each decision is stored with its reason, told in the conversation beside the editor, and can be taken back alone.
A decision about one thing in a picture is put where one look at that shot's frames finds it, or not at all.
Three small stills of the shot go to Claude for it, for at most eight things in a request or a review, and none twice.
Nothing is sent for a look that lies the same wherever the thing is, such as black and white.
It never changes, removes or replaces a transition or effect the creator made, nor a motion graphic they changed, and puts nothing on a scene they hold ([who may change what](#using-it-from-anywhere)): an idea that would is refused by itself, the model is told why, and the other ideas are kept.
An idea left out because its scene is the creator's is told to them with that reason, as such a scene is often one they would like treated; asked for in words, it is made.
A request that fails, or whose decisions cannot be stored, leaves the cut as it was, and every later report of the run says so (`not_directed`); it is never tried without end.

**The library is read in bounds.**
At most 56 looks, 16 techniques and 40 graphics are read, however many there are.
They are chosen in memory (`shortlisted`): those whose words answer the script and what the brand says, those the creator starred, and some of every kind, because what is wanted is often said in other words than the library's.

**A graphic is fitted to where it is shown.**
One that cannot be read as it was designed, because its words have nothing under them over film or stand too near the edge, may be a little smaller or stand on a ground of its own in this video, as a card (`suited` in `graphics-rules.ts`).
What it says is not touched, and every rule about its sources holds.
On 2027-01-01, of 116 graphics in a library 100 were neither transitions nor effects: 37 of them could be chosen as designed, and 63 so.

**In a video without film the graphics are the pictures.**
Wherever none is chosen the viewer sees a plain background with the chapter's title, and the chooser and the director are told so.
That background is the ground the graphics are drawn on in the brand's look (`groundOf` in `materialize.ts`), unless captions could not be read on it, so the video keeps one design from end to end.
A scene may then have several graphics, one after another, and one that fills the picture stays until the next line begins (`stay` in `graphics-layout.ts`).
The app finds no photographs for such a video; a creator can add their own.

**A request that finds nothing takes nothing away.**
A graphic asked for in the place of another remembers which (`GraphicWish.instead`), and the earlier one comes back, once, when no design can show what was asked with only what the sources say.

## In the conversation

`transition`, `effect`, `adjust`, `remove_treatment` and a wish for a motion graphic are changes of the assistant like any other ([video-assistant.md](video-assistant.md)).
A wish is kept in the plan and answered by the next pass with the same rules as any chosen graphic, so asking for one never puts an unsupported figure on screen.

## By hand

With a shot selected, the editor's properties show the transition into it and the effects on it, each with why it was chosen.
Each can be played, made stronger or longer, moved, replaced or removed, and one can be added from the looks of the library; those already in the video and the starred ones come first.
Each is one step in the history.
A treated clip has a mark on the timeline.

## Brands

How a creator likes pictures to change is a written part of the Video Playbook, **Transitions and effects** (`editing`), and direction reads it before its own taste.
It is copied into a video with the rest, and is part of a brand's file.

## Limits

- No layer of film inside another, nothing cut out of its picture, no change of speed, and nothing that follows a thing that moves.
- The part of a picture an effect is about stands still.
- A graphic of the kinds `transition` and `effect` is placed by hand or asked for, never chosen by itself.
- A transition needs shots of a few frames at least on both sides; between shorter ones it lies idle and says so.
- While it plays, the preview waits at the end of film that is to run slower; paused, and in the export, it runs slower.
- Direction reads the cut in writing and does not watch it; a source-driven video's draft is watched after it ([Watching the draft](video-autopilot.md#watching-the-draft)).

## Tests

`tests/picture-treatments.test.ts` (recipes, anchors, places, frames), `tests/picture-export.test.ts` (preview and export from real files), `tests/assistant-picture.test.ts` (in words, and who may treat which scene), `tests/studio-picture-edits.test.ts` (by hand), `tests/technique-works.test.ts`, `tests/autopilot-last-file.test.ts` and `tests/video-assistant.test.ts` (direction), `tests/graphics-rules.test.ts` (what is offered), `tests/autopilot-steps.test.ts` and `tests/render-execute.test.ts` (transitions and the finished video's check).
