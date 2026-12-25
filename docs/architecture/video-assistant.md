# The assistant beside the editor

The editor's Assistant tab changes the open video from what a creator says in ordinary words (#556, part of #553).
The change is made, not described: it is an ordinary edit of the production, so it is previewed, undone, saved and exported like one made by hand, and the creator can go on from it by hand or by asking again.

The code is `src/lib/video/assistant/` on the server and `src/components/studio/assistant/` on the page.

## What happens to a request

1. The page sends the words with what the creator is looking at: where the player is, the selected clip and words highlighted in the Story tab.
   All three are shown over the field before they are sent.
2. The server writes the video down as an editor would read it (`digest.ts`): the script in the order it plays, with labels for scenes and lines, what is on the screen under each line, how each part is cut, notes on the footage from the library's understanding, the brand's playbook, what the last review found and the conversation so far.
3. One model call answers with a reply and changes from a closed list (`changes.ts`), a question back, or only an answer (`prompt.ts`).
   Several changes that belong together are one answer.
4. When changes ask for footage, the library is searched for all of them at once, and a second short call chooses from what is really there and writes the reply again, so that what is said of a picture is true of it.
   A picture the video shows elsewhere is marked as such; no change is better than a wrong picture.
5. The changes are worked into a copy of the plan (`draft.ts`) and compared with it.
   The difference is one change set, tried first and then committed as the person.
   A change that cannot be made goes back to the model with the reason, twice at most; after that what can be done is done, and the rest is told.
6. Automatic production follows at once and does again only what the change touches.

What is listed as changed is written by the server from the change itself, never by the model.

## What it can change

Pauses, the room around a quotation, film that plays by itself, quotations from the film, the words of a line and how it is said, lines and scenes added, removed or moved, footage and cards under a line, titles, captions, the level of the narrator and of the film's sound, and how the video ends.

Everything is a change to the plan, never to clips, so a scene stays one that automatic production can cut again.
Clips placed by hand outside scenes can be removed, and are otherwise never changed.
When scenes go or change places, such a clip keeps its place in the film: it moves with the scene it starts in, or with the end when it comes after the last one.
Over a scene that is taken out it starts where the film goes on, and the answer says so.
When it would then lie on another clip of its track, nothing is changed and the answer names it.
Music is not among them yet (#559), and the assistant says so.

A new kind of change is added to `Change`, `readChange` and `work` in `changes.ts` and to `prompt.ts` together.
The list is the boundary: no operation, id or path from the model reaches the store, which checks the change set as it does every other.

## When it asks first

Most changes are made at once, because they cost nothing and one press takes them back.
It asks before it

- replaces clips the creator edited by hand in a scene it has to cut again,
- changes or takes away words the creator typed in the script, when the request comes to more lines than that one and they had not highlighted it,
- gives a video made before #554 the newer cut, which cuts all of it again,
- has more than 1,200 characters or three scenes narrated again by a voice that may charge, or more than is left of the video's narration limit.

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
A change with words to speak says how many are spoken again, so the length that comes of speaking those scenes is accepted with it, and of no others; narration that waits for the person's decision about the length (#402) goes on waiting.

The calls run on the person's Claude subscription or not at all, with at most US$1 of usage a call and 240 seconds.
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
It is kept for the brand only when they press the button, in words they can change first ([video-playbook.md](video-playbook.md)); otherwise it stays in this video.
What they answered is kept with the conversation, so a lesson is offered once.

## API

| Request | What it does |
|---|---|
| `GET /api/video/productions/[id]/assistant` | the conversation, and which turn can be taken back |
| `POST /api/video/productions/[id]/assistant` | asks: `{ text, context?: { frame?, clipId?, words? } }`, answered with 202 and the turn |
| `POST /api/video/productions/[id]/assistant/[turnId]` | `{ action: "agree" \| "decline" \| "undo" \| "stop" \| "lesson_kept" \| "lesson_left" }` |

A person only; agents are refused.
Refusals are `busy`, `nothing_to_decide`, `not_undoable` and `not_following` (409, a yes while automatic production is stopped; the question goes on waiting), `no_video` (409, a video with no script or no automatic run) and `not_found` (404).

## Limits

- It reads notes about the footage, not the footage: what a picture looks like in motion, and how a take sounds, it cannot judge.
- It changes the order of scenes, not of the script's sections.
- It works while automatic production can follow; after a stop or a failure it asks for Resume first.

## Tests

`tests/video-assistant.test.ts` (each change, repair, asking first, undo, with a stand-in for the model), `tests/assistant-follow-up.test.ts` (what automatic production makes of it, with the real run, store and render jobs), `tests/autopilot-api.test.ts` (who may use the routes, what they refuse), `tests/autopilot.test.ts` (follow-up work undone with the edit) and `tests/studio-autopilot-e2e.test.ts` (the panel in Chromium).
