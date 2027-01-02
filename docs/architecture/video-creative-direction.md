# Creative direction: transitions, effects and the eye that sees a cut whole

A video is directed when its pictures do something for the viewer where that helps, and nothing where it does not (#615).
This is how the Creative Library's transitions, effects, editing techniques and graphics reach a video: by [Claude](video-director.md), who makes the video or is asked in ordinary words, and by hand.

## The parts

| Part | Where |
|---|---|
| Transitions and effects as data, and the ones every library begins with | `src/types/picture.ts`, `src/lib/video/picture/recipe.ts`, `channels.ts`, `starters.ts` |
| Where one lies in a timeline that changes | `picture/resolve.ts`, `picture/lay.ts`, `picture/place.ts`, `picture/handles.ts` |
| What is drawn at a frame, and the one rule that draws it | `picture/drawing.ts`, `picture/shader.ts`, `picture/engine.ts` |
| In the export and in the preview | `src/lib/video/render/treated.ts`, `src/components/studio/PreviewPictures.tsx` |
| What a described technique can be used for | `src/lib/video/motion/technique-works.ts` |
| Used by Claude | `set_looks` and `list_looks` in `src/lib/video/director/tools/` |
| Changing them at their shot | `src/components/studio/PictureTreatments.tsx`, `LookPicker.tsx`, `src/lib/video/studio/picture-edits.ts` |

## A treatment is data

A transition or an effect is a **recipe**: a few named channels (how far it is zoomed, moved, blurred, darkened, tinted) that move between keys over its length, how one picture takes the place of the next, and for an effect the part of the picture it is about.
It is read strictly, as a motion graphic's design is: it holds no code, no markup and no address.
One shader draws every recipe, so a new look needs no new code, in the preview or in the export.

A video keeps its treatments in `timeline.picture` (schema 17), changed as one list by `setPictureEdits`, each with who chose it and why.
Each holds a whole copy of its recipe, so changing the library never changes a video.

**A treatment belongs to a shot, not to a time.**
It names its shot by the clip and by the film it shows, or a scene, or the whole video, and is found again every time the video is drawn.
So it follows its shot when the cut moves or the scene's clips are made again.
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
The check of the finished video does not take a picture a transition hides on purpose, such as the dark of a dip to black, for missing film.

## Using it from anywhere

Whatever decides about a video, Claude or a page, uses the same few functions, and needs no model.

| To | Use |
|---|---|
| Read the whole library: the looks a video can use, and the ways of cutting | `readCreativeLibrary()`, or `creativeLibraryOf(techniques)` for techniques already read (`src/lib/video/picture/creative-library.ts`) |
| Have the looks alone, by id, in the page too | `looksOf(techniques)` (`picture/catalogue.ts`) |
| Choose which to read for some words, in bounds | `shortlist(looks, words)`; `shortlisted()` for anything else (`src/lib/video/shortlist.ts`) |
| Tell a model of them, one line each with when to use them and when not | `looksInWords(looks)` |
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

An agent never changes or removes an edit of the person's, unless they asked for it ([What is the person's](video-director.md#what-is-the-persons)).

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

## By Claude

Claude treats shots with `set_looks`, from the looks `list_looks` gives for the words it asks with, in bounds (`shortlisted`): those that answer the words, those the creator starred, and some of every kind, because what is wanted is often said in other words than the library's.
Each treatment is stored with Claude's reason and can be taken back alone.
There is no number to reach and no moment at which direction has to happen: it sees the whole cut with `watch` and decides.
An effect about one place in the picture needs that place, which Claude finds by looking at the shot.

## By hand

With a shot selected, the editor's properties show the transition into it and the effects on it, each with why it was chosen.
Each can be played, made stronger or longer, moved, replaced or removed, and one can be added from the looks of the library; those already in the video and the starred ones come first.
Each is one step in the history.
A treated clip has a mark on the timeline.

## Brands

How a creator likes pictures to change is a written part of the Video Playbook, **Transitions and effects** (`editing`), and Claude reads it with the rest of the playbook.
It is copied into a video with the rest, and is part of a brand's file.

## Limits

- No layer of film inside another, nothing cut out of its picture, no change of speed, and nothing that follows a thing that moves.
- The part of a picture an effect is about stands still.
- A transition needs shots of a few frames at least on both sides; between shorter ones it lies idle and says so.
- While it plays, the preview waits at the end of film that is to run slower; paused, and in the export, it runs slower.

## Tests

`tests/picture-treatments.test.ts` (recipes, anchors, places, frames, and who may treat which scene), `tests/picture-export.test.ts` (preview and export from real files), `tests/studio-picture-edits.test.ts` (by hand), `tests/director-edits.test.ts` (by Claude), `tests/technique-works.test.ts`, and `tests/render-execute.test.ts` (transitions and the finished video's check).
