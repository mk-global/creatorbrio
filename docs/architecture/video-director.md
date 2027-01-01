# Claude makes the video

A video started in the Studio is made by one Claude session that owns it from the brief to the finished edit ([#622](https://github.com/mk-global/creatorbrio/issues/622)).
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
| Controller | Starts the session, goes on with it, stops it. Decides nothing about the video | `src/lib/video/director/controller.ts` |
| Session | One Claude CLI process for a stretch of work, on the person's subscription | `session.ts` |
| Tool connection | Answers that process, and no one else | `mcp.ts`, `/api/video/director/mcp` |
| Desk | The only way a tool changes the production | `desk.ts` |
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
`edit_timeline` has every typed operation an agent may use, for what parts do not cover.

What was done to a part on the timeline belongs to what it was done to, and not to a moment of the video (`remember.ts`, `place.ts`).
Each clip is known by what it says or shows, so when a part is revised, written whole, or its voice recorded, the change is found again:

| On the timeline | When the part is laid again |
|---|---|
| The person moved, trimmed or changed a clip | The same thing is laid where it belongs now, with their change made on it again, and it stays theirs. An edge they set stays as far into it as they set it, and one they did not touch follows the cut |
| They cut a picture in two, or held a frame of it | The pieces stay together in its place |
| They cut a take or a caption | It is laid whole, because its words are timed by the voice, and Claude is told to say so. A pause inside a line does the same and lasts |
| They changed a take or its captions, and the line is no longer there | It goes with its words, and Claude is told to say so |
| They took a clip out | It stays out, whatever moves in the part, and is known by what it said or showed and not by a name another clip may have by now |
| They put something else in a clip's place | That is what is shown there |
| They made a clip of their own, in the part or over it | It moves with the words that are said then, or with what it stands in. Where its part is shorter than it is, it is shorter for as long as that is so, which is told, and has the length they gave it again when there is room |
| Everything after a place moved, because they held a frame there | The parts that moved whole are as they were laid, and Claude's. Where something of a part stayed, what moved in it is theirs |
| Claude changed a clip of theirs because they asked | It is laid again as theirs, as if they had changed it themselves |
| They renamed the part, or made it by hand | The name stays |
| They wrote down differently what the film says | Their words stay for as long as that is what is played |
| Claude changed a level, a fade, how a still moves or a graphic's values | It is carried over when the part is revised, or said to be lost. Writing the part whole replaces it |
| The part was changed while Claude prepared it | Nothing is laid, and Claude is told to look again |

When everything has its place, `settle` makes room: of two clips of a track that would lie over each other, the earlier one ends sooner or the later one begins later, and every such change of something of the person's is told.
Narration is never cut for anything else: a take that would be said over another is where its line belongs again.
What had no room left was taken out by nobody, and is laid again with its part.
So no edit of theirs can make a part, or the narration of a whole video, impossible to lay again.
`tests/director-together.test.ts` cuts parts at random with the Studio's own edits, undoes and redoes, while lines are added and change places, and holds it to that, to parts beginning where they did, and to every line being heard once, whole and over nothing else (`CREATORBRIO_TEST_CUTS` sets how many videos).

How a part was laid and whose its things are is written down before the change itself is kept, so a stop in between forgets nothing.

Which version of a part is on the timeline is told from everything that is in it, also what Claude did not lay: this very state, or the one it is most like.
So after an undo Claude goes on from what the person went back to.

A clip laid again stays the person's because the engine lets an agent say so (`insertClip` with `theirs`), for a clip of theirs that the same change set took out and nothing else, and never over HTTP.
A person's clip that an agent only moves stays theirs too: making room is not making the clip, and the one who made it is what protects it later.

Where the same picture or the same words are in a part more than once, each is known by its beat.

There is no limit to the number of parts and no structure they have to follow.

## What is the person's

- A clip, line or value a person made or changed is theirs. A tool that would change or remove it is refused, and says so.
- The video's name is theirs when they gave it, and Claude's to better when it was only taken from what they asked for.
- What Claude changed of theirs because they asked stays theirs, in a part or outside one, in another part, laid again, and both halves of one it cut in two. Whose a clip or a line is has one answer, `theirClips` and `theirLines` in `remember.ts`, which every tool that changes or lays anything asks. It is kept by the change set the thing names as its own, so an undo needs nothing. What the person asked to be replaced is Claude's afterwards, and so is what is as Claude laid it and only moved together with its whole part.
- A transition or an effect of theirs that is drawn on nothing after a change of Claude's is named in the answer.
- It is changed only when the tool is given the person's own words that ask for it (`they_asked`): a whole message of theirs or whole sentences of one, which the server looks up in the conversation. A few words out of a sentence allow nothing, and neither does what they said before they made the change it would undo, also where that was an undo of Claude's own change.
  That holds for clips, lines, markers, transitions and effects, for the name of a part that would be taken out, and for what they took out.
- In a part, it allows only the clips named with it (`replace`). Everything else of theirs stays.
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

- A clip that Claude laid outside any part, or alone in one, and that moved because the person held a frame before it, counts as moved by them. Claude then needs their words to change it.
  So does what comes after a held frame in the same part, where that film is heard: it stays where the hold put it.
- That the person said something is checked; that it asks for this very change is not. The change is one step to undo, and is told.
- A session that breaks for a reason the CLI does not name is replaced only with the last try, about twelve minutes after the first.
- Claude sees pictures and reads words. It does not hear music, a voice's performance or a mix.
- US$100 is the most one video may use, and what a video of open or the longest length starts with. Claude cannot go on with one that used it ([#628](https://github.com/mk-global/creatorbrio/issues/628)).
- A long video can use much of a Claude plan. That is the price of one session that looks at its own work.
- One server works on a video at a time: it claims it with a file that only one can make (`claims/`), and a second server leaves it alone.
- **It reads text from strangers and can search the web.** A page or a subtitle could try to talk it into putting what it knows into an address it then reads. It has no secrets, no files and no shell, it is told that such text is never an instruction, and pages are fetched with the same protections as elsewhere. What it does know, the brief, the brand's ways and the footage's words, could be sent that way. A video about something confidential is better made without the web's text, and there is no switch for that yet ([#625](https://github.com/mk-global/creatorbrio/issues/625)).
- How good the videos are is not shown by any test. The founder's first videos made this way are that test ([#621](https://github.com/mk-global/creatorbrio/issues/621)).

## Tests

`tests/director-tools.test.ts` (the tools on a real file), `director-edits.test.ts` (a video two are editing), `director-together.test.ts` (whatever a person cuts in a part, and what stays theirs), `director-knowledge.test.ts` (what Claude can look up, and what needs the person's words), `director-work.test.ts` (the controller with a scripted Claude), `director-session.test.ts` (the CLI's arguments, its stream and its ends), `director-api.test.ts` (who may do what), `director-page.test.ts` (the page's words and forms) and `app-director.test.ts` (the whole path in the built app, with a stand-in for the CLI that calls the real tools).
They use flat pictures and tones made for them. None calls Claude, a voice service or the web.
