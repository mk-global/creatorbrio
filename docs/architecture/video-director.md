# Claude makes the video

A video started in the Studio is made by one Claude session that owns it from the brief to the finished edit ([#622](https://github.com/mk-global/creatorbrio/issues/622), delivered by [#642](https://github.com/mk-global/creatorbrio/issues/642)).
It decides what the video is about, how it is researched and written, what footage it uses, how it is narrated, cut and titled, and when it is good enough.
CreatorBrio gives it tools, keeps what it makes, measures it, and keeps the person in charge.
No code decides the order of its work.

Why it is made this way, and what was measured before it, is in the [record](../research/video-studio/claude-owned-production.md).
Videos made before #622 keep [automatic production](video-autopilot.md) and [its assistant](video-assistant.md).

## What a person sees

1. They choose footage or a topic, a brand, and say what they want. The length can be left to Claude. Rules can be given for this video only.
2. **Make this video** opens its page: what Claude is doing, the newest version it rendered, what was measured and what it answered, its notebook, what its facts rest on, and what was used.
3. They write to Claude at any time. It reads that with its next step.
4. The editor is open all along. In its **Claude** tab is the same conversation, with the moment and the clip they are looking at.
5. They can stop it, and go on later. After a restart of CreatorBrio, or a limit of their Claude plan, the page says what happened and offers Continue.

A video made by hand has the same tab: the first thing said there asks Claude to help with that video, which stays the person's.

## The parts

| Part | What it does | Where |
|---|---|---|
| Conversation | One Claude CLI process for a stretch of work, on the person's subscription: begins it, goes on with it, stops it, and answers its tools and no one else | `src/lib/claude-session/`, which [conversations in the app](conversations.md) use too |
| Controller | What of that is different for a video: its allowance, its brief, when it is finished. Decides nothing about the video | `src/lib/video/director/controller.ts`, `/api/video/director/mcp` |
| Desk | The only way a tool changes the production: a working copy is changed, and what comes out is judged once | `desk.ts`, `draft.ts` |
| Tools | What Claude can see and do | `tools/` |
| Record | What has to outlive a session | `store.ts`, `data/video-director/<productionId>/` |

**The production's timeline is the only record of the video.**
Claude edits it through the same [change sets](video-production-api.md) as a person, as the engine's `agent` actor, in runs that are kept at once, each one step to undo.
What the record holds besides is the brief, the conversation, the notebook, the facts with their quotations, the answers to findings, and the accounts.
A video opens, edits and exports without it.

## The session

- It is the installed Claude CLI with a system prompt of its own of about 600 words (`prompt.ts`): who owns the video, what may not be crossed, and where things are. How a good video is made is advice it can ask for, not a rule it is given.
- It has the studio's tools and a web search. It has no shell, no files, no personal settings, memory or connections of the person's.
- It runs on the person's Claude subscription or not at all (`runOnSubscription`): never on paid extra usage, never with an API key.
- It works in stretches. A stretch ends when Claude ends its turn, the person stops it, the allowance or the plan is used up, six hours have passed, or nothing was heard for twenty minutes with no tool at work. The next one goes on with the same session.
- A session that cannot be gone on with is replaced, and one the CLI has no more, as after some weeks, at once. The new one is given the brief, the notebook, what was said and the video as it is.
- `CREATORBRIO_DIRECTOR_MODEL` and `CREATORBRIO_DIRECTOR_EFFORT` choose the model and how hard it thinks; `claude-opus-5-6` and `high` when unset.

### When its turn ends

| | |
|---|---|
| Something was said meanwhile | It goes on with that |
| The video is finished | `finished` |
| It is not finished | It is told so, and goes on. Told twice without changing anything, or when it answers that only the person can help: `waiting` |
| It helps with a video made by hand | `waiting` |
| Something broke | Tried again after 20 seconds, 2 minutes and 10 minutes, the last time with a new session; then `held` |
| The plan's limit | `held`, and it goes on by itself when the plan says it can |
| The plan is nearly used and paid extra usage is turned on for it | `held` at once, also in the middle of a stretch, because what follows could be paid for. Without extra usage it works on to the plan's limit |
| The allowance is used up | `held`, until the person gives it more |

## The tools

Nothing of the library is put in the first message. `studio_overview` says what there is, and Claude looks up what it needs.

| For | Tools |
|---|---|
| Finding its way | `studio_overview`, `help` |
| Footage | `list_films`, `read_story`, `find_moments`, `search_words`, `read_film`, `look_at_film`, `listen_to_film` |
| The creator's own | `list_media`, `look_at_images`, `choose_footage` |
| What was learned | the brand's rules, playbook and lessons (in `studio_overview`), `thumbnail_ideas` |
| The Creative Library | `list_graphics`, `preview_graphic`, `make_graphic`, `list_looks` |
| The web | `read_page`, and the CLI's web search |
| Writing and cutting | `read_video`, `write_part`, `revise_part`, `arrange_parts`, `lay_sound`, `set_looks`, `edit_timeline` |
| The voice | `record_final_voice` |
| Judging | `render`, `watch`, `listen`, `check`, `ask_critic`, `accept_finding` |
| Facts | `keep_evidence` |
| Working | `notes`, `versions`, `tell_person`, `finish` |
| What the person asks for beyond this edit | `keep_lesson`, `set_length` |

Each tool is described where it is defined. To add one, add it to `tools/index.ts`; nothing else knows the list.

**Hearing.** Claude cannot hear. `listen` and `listen_to_film` give it what whisper.cpp makes out on this computer and how loud each moment is. They say nothing of how a voice performs.

### Parts

A part is a stretch of the video as its editor writes it: beats, one after another.
A beat is a line of narration with the pictures under it, or film with its own words, a held frame, an image, a card, or nothing.
Pictures, graphics and sounds are placed by the words they belong to, so a part laid again with another voice keeps its cuts on them.

`write.ts` finds what a part needs, `parts.ts` lays it, and the result is ordinary clips in one scene.
The editor, the preview and the export know nothing of parts.
Writing a part again moves what follows and keeps the ids and authorship of lines that say the same.
Film that is heard can have other pictures in front of it while it goes on speaking.

**A part is laid from its beats only for as long as nobody else changed anything in it.**
Once a person did, it is what its clips are. Claude then changes those clips, around the person's, and never lays the part again unless they ask for that.
There is nothing to merge, so nothing of theirs can be taken for something else.

| | While the part is as Claude left it | Once a person changed something in it |
|---|---|---|
| Other words, pictures or beats | `write_part`, `revise_part` | `edit_timeline`: single clips, `sayLine`, `newLine`, `removeLine`, and `shift` or `moveClips` for room |
| The whole part anew | `write_part` | `write_part`, with their own words that ask for it (`they_asked`) |
| The video's own voice | `record_final_voice` | the same |
| Another place in the video | `arrange_parts` | the same |

`read_video` says which of the two a part is. What counts as a change: a clip, level, caption or line of it, a transition or effect on it, a clip laid over it, its name.
That a part only moved along, because something before it became longer, is none. An undo that brings back what Claude had laid makes it Claude's again.
What Claude itself changed in a part's clips is undone when it revises the part, which is said.

How it is known: when Claude leaves a part, what it is then is written down under a digest of all that is in it, seen from its own beginning (`remember.ts`).
A state that is on record as nobody else's is Claude's, and any other is not.

**The narration said anew** (`speak.ts`, `timemap.ts`), by the video's own voice or in other words, is laid in place, in every part alike.
Each word of the new recording is set against the same word of the old one, and everything else, pictures, film, sounds, captions, the levels inside a sound, the parts after it, goes along with the moment it is at.
Moments never change their order, so clips that met still meet and none come to lie over each other.
A recording that lies in pieces keeps them, cut by hand or for a pause: each says the same words again, wherever it is, and neither a word more nor a word less, with the level it had. Where the new voice leaves no quiet for a pause it is cut between two words, which is told.
Two moments that were apart stay apart, by a frame at least, so a shot of one frame is never pressed into the next.
A draft nobody spoke is matched on the times its words were estimated at.
Where a line has other words, its captions are made again, also when somebody moved or cut them, and others are left: what the person wrote on the picture themselves stays, and is named when it shows words that are not said.
Film that is heard and comes to last longer or less is named, and so is a recording that is over before the place it ended at.

**`edit_timeline`** has every typed operation an agent may use, and the steps above.
They are made in order on the working copy. On the way clips may lie over each other; at the end no two on a track may, and then nothing is changed and Claude is told which two, and where.
What is left without a picture that had one is told too.

A person's clip that an agent only moves stays theirs: making room is not making the clip.
Nothing is laid when a part was changed while Claude prepared it, and how a part was left is written down before the change is kept, so a stop in between forgets nothing.

`tests/director-together.test.ts` holds the cases that broke earlier versions, and cuts parts at random with the Studio's own edits, holds, undoes and redoes before each thing Claude does (`CREATORBRIO_TEST_CUTS` sets how many videos), with even and uneven voices, voices that leave no time between words, pauses, drafts nobody spoke, lines they worded and lines Claude says again.
It asks that the video's own voice is never refused; that the same words are heard in the same order; that pictures keep their order, still meet, and come in on the words they came in on; that no caption is shown twice or loses a word; that a part they changed is never laid again; and that everything of theirs is there and still theirs.

There is no limit to the number of parts and no structure they have to follow.

## What is the person's

- A clip, line or value a person made or changed is theirs. A tool that would change or remove it is refused, and says so.
- The video's name is theirs when they gave it, and Claude's to better when it was only taken from what they asked for.
- What Claude changed of theirs because they asked stays theirs, in a part or outside one, and both halves of one it cut in two. Whose a clip or a line is has one answer, `theirClips` and `theirLines` in `remember.ts`, which every tool asks. It is kept by the change set the thing names as its own, so an undo needs nothing. A part they asked to have written anew is Claude's afterwards, and so is what is as Claude laid it and only moved together with its whole part.
- A transition or an effect of theirs that is drawn on nothing after a change of Claude's is named in the answer.
- It is changed only when the tool is given the person's own words that ask for it (`they_asked`): a whole message of theirs or whole sentences of one, which the server looks up in the conversation. A few words out of a sentence allow nothing, and neither does what they said before they made the change it would undo, also where that was an undo of Claude's own change.
  That holds for clips, lines, markers, transitions and effects, for the name of a part that would be taken out, and for laying a part again that they changed.
- Other footage, another length, a lesson for the brand's next videos, and going back over what they changed need their words in the same way, and for going back they must have said it after their last change. In a video made by hand that has no footage yet, Claude may choose some.
- What they say counts as read only once Claude has answered after it. Until then it is given again.
- What others changed since Claude last looked, markers and the names of parts too, is told to it with its next tool's answer.
- Each change is made on the newest revision. A change that no longer fits is refused and nothing of it is kept.

## Rules

A brand can hold rules for its videos (`playbook.rules`), and a video its own beside them.
Each is **Must**, **Prefer** or **Idea**, in the person's words, and can have a figure that is measured: how much is narrated, how much is the film's own dialogue, and so on.
None is built in. A brand without rules has none.
A rule for one video never changes the brand.

## Checks

A check says what was found, when, and on what evidence. **It never changes the video.**

- `check` measures the timeline, and the rendered file when there is one of exactly this state: black pictures, silence, jumps in loudness, words cut in two, lines nobody speaks, repeated footage, graphics that cannot be read, and the rules that have a figure. It does not find a picture that stands still in the film itself, and does not read the captions in the file: Claude looks at those with `watch`.
- `ask_critic` is one fresh call that did not make the video, for its facts, its story or the finished film.
- A finding keeps its id while the same thing is wrong in the same place. It is gone when it is solved, or answered with a reason (`accept_finding`) that the person can read.
- An answer holds for what was found. When that becomes something else, it is asked again.
- A **must** of the creator that no figure says is put to Claude once: it looks for it and answers in words how the video keeps to it.
- The critic is given what was asked, what was said since, the rules, what the library knows of the film shown and, for the film, the whole file as it is now with what a listener makes out in it.
- `finish` needs every part to have been watched as it is now. After a change only the parts that changed, or that something was laid over, have to be watched again. Music alone asks for no new look: `check` measures the file's sound.
- Only what nobody could want, facts nobody but Claude has checked, or what the person said must hold, is a **must**. `finish` renders the full export, measures that file, and does not finish while a must is open. What is a matter of taste never stops it.

## Money

| | |
|---|---|
| Claude | An allowance for the video, counted at API prices although the plan pays: the starting budget the founder approved for the length, and the one for the longest video when the length is left open. The CLI is given what is left of it as its own limit. What a stretch uses is estimated with every answer and put right when the CLI says what it was, so a stop or a crash forgets nothing but the answer that was under way |
| Draft voices | Free, on this computer |
| The video's own voice | Only through `record_final_voice`, within the person's characters, and only when laying it was tried first and would be possible. In a video made by hand there are none until the person allows some under "What Claude may use", because nobody showed them a price, and a start over HTTP that does not ask for narration has none either. Every line is a take of its own, kept by what it says, so nothing is bought twice. A request that may have been charged, or a take that was paid for and cannot be used, is never asked for again |
| Renders | The same video is never rendered twice |

## API

A person only; agents are refused. The same rules for the page's own requests hold as in the [Production API](video-production-api.md).

| Route | |
|---|---|
| `POST /api/video/director` | Gives Claude a video to make: what the Studio's start screen sends, and `rules`. Without `durationSeconds` the length is left to Claude |
| `GET /api/video/director` | How each video Claude works on stands |
| `GET /api/video/productions/[id]/director` | The conversation, what is done, what was measured and used; null when Claude does not work on it |
| `POST /api/video/productions/[id]/director` | `{ text, context? }` says something; in a video made by hand the first time begins the help. Refused for a video of automatic production |
| `POST /api/video/productions/[id]/director/work` | `{ action: "stop" }`, or `{ action: "continue", allowanceUsd?, narrationCharacters? }` |
| `POST /api/video/director/mcp` | The session's tools. Only a token this server made for a stretch that is going on |

## Limits

- After a hold or a cut of theirs, what comes later in the same part and moved along with it counts as moved by them, and so does a clip of Claude's outside any part. Claude then needs their words to change it.
- A person who makes a part by hand exactly what Claude had left it as before, such as by taking out the one sound Claude added last, has done what an undo does: the part is Claude's to lay again. It is told what they took out, as of every change.
- A line nobody spoke has its place from its captions, or from the part as Claude laid it. Where its captions are gone or say something else, and the part was changed since, by the person or by Claude, it is not recorded, because nothing says where it belongs. Claude is told, and can say it anew.
- A pause asked for after a word with no quiet behind it is made in the nearest quiet, or not at all, and `write_part` does not say so.
- In a part a person changed, Claude places pictures by time and not by words: a beat's `on_words` is there only for parts laid from beats. When each word is heard is in the cues of the line's captions, which `read_video` shows.
- That the person said something is checked; that it asks for this very change is not. The change is one step to undo, and is told.
- A session that breaks for a reason the CLI does not name is replaced only with the last try, about twelve minutes after the first.
- Claude sees pictures and reads words. It does not hear music, a voice's performance or a mix.
- US$100 is the most one video may use, and what a video of open or the longest length starts with. Claude cannot go on with one that used it ([#628](https://github.com/mk-global/creatorbrio/issues/628)).
- A long video can use much of a Claude plan. That is the price of one session that looks at its own work.
- One server works on a video at a time: it claims it with a file that only one can make (`claims/`), and a second server leaves it alone.
- **It reads text from strangers and can search the web.** A page or a subtitle could try to talk it into putting what it knows into an address it then reads. It has no secrets, no files and no shell, it is told that such text is never an instruction, and pages are fetched with the same protections as elsewhere. What it does know, the brief, the brand's ways and the footage's words, could be sent that way. A video about something confidential is better made without the web's text, and there is no switch for that yet ([#625](https://github.com/mk-global/creatorbrio/issues/625)).
- How good the videos are is not shown by any test. The founder's first videos made this way are that test ([#621](https://github.com/mk-global/creatorbrio/issues/621)).

## Tests

`tests/director-tools.test.ts` (the tools on a real file), `director-edits.test.ts` (Claude rewriting its own parts), `director-together.test.ts` (a part a person changed, whose a thing is, the video's own voice laid in place, and any cut of theirs), `director-knowledge.test.ts` (what Claude can look up, and what needs the person's words), `director-work.test.ts` (the controller with a scripted Claude), `claude-session.test.ts` (the CLI's arguments, its stream and its ends), `director-session.test.ts` (what Claude is told and can look up), `director-api.test.ts` (who may do what), `director-page.test.ts` (the page's words and forms) and `app-director.test.ts` (the whole path in the built app, with a stand-in for the CLI that calls the real tools).
They use flat pictures and tones made for them. None calls Claude, a voice service or the web.
