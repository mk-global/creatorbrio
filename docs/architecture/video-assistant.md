# The assistant beside the editor

The editor's Assistant tab changes the open video from what a creator says in ordinary words (#556, part of #553).
The change is made, not described: it is an ordinary edit of the production, so it is previewed, undone, saved and exported like one made by hand, and the creator can go on from it by hand or by asking again.

> It serves the videos of [automatic production](video-autopilot.md), made before #622. In every other video the tab is the conversation with [Claude, who makes it](video-director.md).

The code is `src/lib/video/assistant/` on the server and `src/components/studio/assistant/` on the page.

## What happens to a request

1. The page sends the words with what the creator is looking at: where the player is, the selected clip and words highlighted in the Story tab.
   All three are shown over the field before they are sent.
2. The server writes the video down as an editor would read it (`digest.ts`): the script in the order it plays, with labels for scenes and lines, what is on the screen under each line, how each part is cut, notes on the footage from the library's understanding, the brand's playbook, what the last review found and the conversation so far.
3. One model call answers with a reply and changes from a closed list (`changes.ts`), a question back, or only an answer (`prompt.ts`).
   Several changes that belong together are one answer.
4. When changes ask for footage, the library is searched for all of them at once, and a second short call chooses from what is really there and writes the reply again, so that what is said of a picture is true of it.
   A picture the video shows elsewhere is marked as such; no change is better than a wrong picture.
   When an effect is to lie on one thing in a shot, the shot is looked at too (`places.ts`, #615): three small stills of it from the creator's footage go to Claude, for at most eight things in one request or review, however often an answer is asked for again, and none twice.
   A review, and the direction of a new video, do the same for their ideas; no other picture or sound goes with a request.
5. The changes are worked into a copy of the plan (`draft.ts`) and compared with it.
   The difference is one change set, tried first and then committed as the person.
   A change that cannot be made goes back to the model with the reason, twice at most; after that what can be done is done, and the rest is told.
6. Automatic production follows at once and does again only what the change touches.

What is listed as changed is written by the server from the change itself, never by the model, and from what a viewer gets of it rather than from what was asked (#603).
So the room around a quotation is told as the film leaves it, and a change that would leave the video as it is, a picture that is there already, a moment of film that cannot play where its picture is, and footage under a motion graphic that hides it are refused with the reason, which the model gets once to put right.
When a person asked for several things and one of them was so already, the answer names it as not done beside what was.

What is read is what is delivered (`delivered.ts`, #603): the room the film really leaves around a quotation and whether somebody speaks at once beside it, what the film says where it is shown and within four seconds of it, for how much of its line a chosen picture is seen, when each line really begins, what is heard in a moment of film where this computer can tell, and who the narrator names in which scenes.
An answer that wrote words which are not in the video any more is told what the line says now and why (`lasted.ts`).
What cannot be read is left out, and never stops an answer.

## What it can change

Pauses, the room around a quotation, film that plays by itself, quotations from the film, the words of a line and how it is said, lines and scenes added, removed or moved, footage and cards under a line, titles, captions, the level of the narrator and of the film's sound, the creator's own music (#559), a motion graphic automatic production chose taken away, and how the video ends.
Transitions and effects on the picture, and a motion graphic asked for where one would help (#615, [Creative direction](video-creative-direction.md)).
The caption of the film's own words can be put right when the transcript misheard them (`caption_words`, #603).
A quotation (`quote`) is taken from the place nearest the film its scene, or the one after it, shows, because common words are said in many scenes (#603).
A review may take it from nowhere else, and a refusal tells what is said there, so its second answer can use the words themselves; a person may still ask for words from anywhere in the source.
Only what is shown changes, over the picture and in the subtitle files: the place in the film and what a claim quotes stay as they are.
It is taken only when it sounds nearly the same as what was heard there (`captionFits()` in `caption-words.ts`) and the film's own subtitles, where they can be read, do not say what the caption already says.
One that would say the opposite, or another number, is taken only when those subtitles say it (`changesMeaning()`).
In a video started since #600 a moment of film can also play quieter or without its own sound.

Everything is a change to the plan, never to clips, so a scene stays one that automatic production can cut again.
Clips placed by hand outside scenes can be removed, and are otherwise never changed.
Film it lets play by itself keeps clear of black or empty pictures and their fades (#581, [Film without a picture](video-autopilot.md#film-without-a-picture)), and the answer says so when that could not be checked.
When scenes go or change places, such a clip keeps its place in the film: it moves with the scene it starts in, or with the end when it comes after the last one.
Over a scene that is taken out it starts where the film goes on, and the answer says so.
When it would then lie on another clip of its track, nothing is changed and the answer names it.
Music is only ever a file the creator brought to the media library, whose names and lengths the model is told; it cannot find or make any, nor hear what one sounds like.
Music can be taken out of some scenes and left in the others.
It asks before it replaces music placed or changed by hand, and a review never proposes to.

A new kind of change is added to `Change`, `readChange` and `work` in `changes.ts` and to `prompt.ts` together.
The list is the boundary: no operation, id or path from the model reaches the store, which checks the change set as it does every other.

## A review of the whole video

**Review my video** has the whole cut looked at as a creative director would, and **Improve it for me** makes what that finds at once (#557).
Both are asked for by a person.
The one review that runs by itself is of a new video's own draft, before it is finished: it is given the rendered file as well, makes what it finds as automatic production and is marked so in the conversation ([Watching the draft](video-autopilot.md#watching-the-draft), #584).
The direction of a new cut, before its first render, is the same request without a file (#615).
A finished video nobody asks about is never reviewed or changed.

A review is one more message of the conversation.
It is given what a request is given and also what can be counted in the cut (`measures.ts`): how long the narrator goes on without a rest, every rest, the pace of each scene, how long pictures stay, and film whose words have no captions.
It answers with what works, and at most seven improvements, the most useful first, each with its place, what is wrong for a viewer, what would be done and the changes that do it, from the same closed list.
Every improvement is worked into a copy of the plan and tried before it is shown, alone; one that cannot be made is asked for once more and otherwise left out, so what is offered can be done.

The person makes one, several or all.
They are one change, made like any request, with the same questions first, and it is one step to undo.
An improvement is left out and told when the words, scene, picture or setting it would replace was changed since the review, so nothing is put over newer work.
One with more than ten changes counts as one that cannot be made, never as its first ten.
An improvement is made whole or not at all: one that no longer fits with the others, because something it changes was removed or replaced by an earlier one, or because it would take away or set anew what an earlier one is made on, is left out with every part of it, is told by its title and stays on offer.
It reads the words of title cards, lower thirds and motion graphics (#528, #531); it can take away a graphic automatic production chose, and one the creator placed is changed by selecting it, or in Properties.
A review clears a graphic only when it still shows the words a new one starts with; what a person wrote or placed is taken away only when they ask.
Before it is made the video is kept as a named version (`before-<turn>`), and **Go back to the video before this** brings it back after any number of later changes, also after the video was closed; that too is one step, which can be undone.

It judges from the script, the timing and notes on the footage.
It does not hear the voice or see the film move, and says so under every review; a draft's review sees a picture every second and a half and how loud it is, never the voice itself.
On a five minute video a review took a little over two minutes and about US$0.32 at API prices.

## When it asks first

Most changes are made at once, because they cost nothing and one press takes them back.
It asks before it

- replaces clips the creator edited by hand in a scene it has to cut again,
- changes or takes away words the creator typed in the script, or the title they gave a scene, unless the request is about that line or title alone and they pointed at it: they highlighted most of it, were at its scene without naming the whole video, quoted it, or gave the words to put there; an improvement of a review always asks,
- replaces or takes away music the creator placed or changed on the timeline,
- gives a video made before #554 the newer cut, which cuts all of it again,
- has more than 1,200 characters or three scenes narrated again by a voice that may charge, or more than is left of the video's narration limit.

Until then nothing has changed, and the panel says so and lists what would.
What is tried before the question is what a yes to it does, so a yes can be kept.
A scene a yes gives up is handed back to automatic production as it stands: it keeps its place, and what lies over or after it, until it is made again.
A yes covers the scenes named in the question: if another was edited by hand meanwhile, it asks again.
What a change would replace is remembered as it was when it was asked for (`unchanged.ts`): when the creator has written or set the same thing themselves since, nothing is put over it, and the answer says so.
A setting of the whole video, such as the level of the film's sound, leaves a scene edited by hand as it is, and the answer says so.
A request that waits for an answer is given up when something else is asked.

## What it costs

A change of cut, picture, caption or level is not narrated again.
A changed line has its scene narrated again and no other, and the number of characters is shown with the change.
Narration is bought by automatic production under the video's own limit, as everywhere ([video-autopilot.md](video-autopilot.md#narration)).
While a stand-in voice speaks a draft that is being [watched](video-autopilot.md#watching-the-draft), a change made to it says so, and that the video's own voice is made once at the end.
A change with words to speak says how many are spoken again, and, when the video is then outside the length it was asked to be, that length too, which is accepted with it for just those words; narration that waits for the person's decision about the length (#402) goes on waiting.

The calls run on the person's Claude subscription or not at all, with at most US$1 of usage a call and 240 seconds, and US$2 and 600 seconds for the reading of the whole video a review begins with.
In a video started since #603 that automatic production watches, the first reading of a look may take longer the more pictures it is shown, and never cost more (`lookLimits()` in `types.ts`): one every second and a half in a video of up to about a quarter of an hour, and at most 640 in a longer one.
What a turn used is kept with the conversation and does not count against the video's own production budget.
Measured on a five minute video, an answer took 3 to 20 seconds and about US$0.05 to US$0.09 at API prices, a whole new opening with new footage under a minute, and the preview followed two to four seconds later.

## Taking a change back

*Take this back* undoes the change with everything automatic production did because of it, as one step, while it is the last step of the video's history.
So does the editor's own Undo, and so does saying it.
Whether a change is in the video is read from the video's history each time, so the conversation is right after an Undo or Redo made anywhere.
Automatic production then waits, as after every undo, until the next change.
When two requests came quickly, the work for both joined the second; taking that one back leaves the first to be finished, which happens at once and is undone with the first ([video-autopilot.md](video-autopilot.md#triggers)).
*Undo that*, in so many words, takes back the last change whoever made it, and says which.
*Undo your last change*, and anything the model reads as wanting its change taken back, means the assistant's own: when something was changed since, by hand or while it was thinking, it says so instead of taking that back.

## The finished video

The preview follows each change.
The finished file is not made after each: it follows once 45 seconds pass without another change, or at once with **Export**.
A finished file still being made when another change comes is given up, unless the creator exported it: that one is finished for them.
Until it is made the editor says that the preview is up to date, not the video, and a restart of the server does not lose it: it is made once the video is opened again.

## The conversation

It is kept in `data/video-assistant/<productionId>.json`, at most 60 turns, and outlives a restart.
A request that was being worked on when the server stopped is told as not done, unless the video's history shows that its change was stored.
Logs hold ids, times and codes only.

When a creator says something that is true of all their videos ("never do that"), the assistant offers it as a lesson.
While a change waits for a yes, or was declined, nothing is offered: a lesson is asked about only once there is something to judge.
It is kept for the brand only when they press the button, in words they can change first ([video-playbook.md](video-playbook.md)); otherwise it stays in this video.
What they answered is kept with the conversation, so a lesson is offered once.

## API

| Request | What it does |
|---|---|
| `GET /api/video/productions/[id]/assistant` | the conversation, and which turn can be taken back |
| `POST /api/video/productions/[id]/assistant` | asks: `{ text, context?: { frame?, clipId?, words? } }`, answered with 202 and the turn |
| `POST /api/video/productions/[id]/assistant` | a review: `{ review: "suggest" \| "improve" }`, answered with 202 and the turn |
| `POST /api/video/productions/[id]/assistant/[turnId]` | `{ action: "agree" \| "decline" \| "undo" \| "stop" \| "go_back" \| "lesson_kept" \| "lesson_left" }`, or `{ action: "apply", ideas }` with the ids of a review's improvements |

A person only; agents are refused.
Refusals are `busy`, `nothing_to_decide`, `not_undoable` and `not_following` (409, a yes while automatic production is stopped; the question goes on waiting), `no_video` (409, a video with no script or no automatic run) and `not_found` (404).

## Limits

- It reads notes about the footage, not the footage: what a picture looks like in motion, and how a take sounds, it cannot judge.
- It changes the order of scenes, not of the script's sections.
- It works while automatic production can follow; after a stop or a failure it asks for Resume first.

## Tests

`tests/video-assistant.test.ts` (each change, repair, asking first, undo, with a stand-in for the model), `tests/assistant-follow-up.test.ts` (what automatic production makes of it, with the real run, store and render jobs), `tests/autopilot-api.test.ts` (who may use the routes, what they refuse), `tests/autopilot.test.ts` (follow-up work undone with the edit) and `tests/studio-autopilot-e2e.test.ts` (the panel in Chromium).
