# Creative direction and editing by conversation

Recorded 2026-12-25 for [#553](https://github.com/mk-global/creatorbrio/issues/553), against `main` at `e21d416`.

This is the initiative's knowledge record: what was measured, what was decided and why, what was tried and left out, and where to start next time.
How the product works now is in the architecture documents it links to.

| Ticket | What it delivers | Merged as |
|---|---|---|
| [#554](https://github.com/mk-global/creatorbrio/issues/554) | How a video is cut, in its plan: silences, moments of film, film sound, captions as thoughts, an ending | [PR #561](https://github.com/mk-global/creatorbrio/pull/561), `f40eb08` |
| [#555](https://github.com/mk-global/creatorbrio/issues/555) | Scripts that leave room, and a voice that keeps its context and tone | [PR #563](https://github.com/mk-global/creatorbrio/pull/563), `347ffbc` |
| [#556](https://github.com/mk-global/creatorbrio/issues/556), with [#451](https://github.com/mk-global/creatorbrio/issues/451) | Changing a video by talking to it; an accepted length stays accepted | [PR #565](https://github.com/mk-global/creatorbrio/pull/565), `52f3f0f` |
| [#557](https://github.com/mk-global/creatorbrio/issues/557) | A review of the whole video, whose ideas can be made | [PR #568](https://github.com/mk-global/creatorbrio/pull/568), `7bcce9f` |
| [#566](https://github.com/mk-global/creatorbrio/issues/566) | One take that cannot be had no longer silences a whole video | [PR #568](https://github.com/mk-global/creatorbrio/pull/568), `7bcce9f` |
| [#558](https://github.com/mk-global/creatorbrio/issues/558) | A length of the creator's own | [PR #560](https://github.com/mk-global/creatorbrio/pull/560), `e29a9dd` |
| [#559](https://github.com/mk-global/creatorbrio/issues/559) | The creator's own music, and this record | the pull request that adds this file |

## Objectives and scope

- New videos are paced, sounded and captioned like edited films without extra instructions, in the style the channel's Video Playbook describes.
- A creator changes an open video by saying what they want, and gets an edit, not advice.
- A creator can ask for a review of a whole video and make all or some of what it proposes.
- A correction can be kept for the brand's next videos, only when the creator says so.
- Existing videos change only when their creator asks.

Out of scope: a new renderer, a second editor, an agent platform, mandatory reviews, sourcing or generating music, and the rest of [#276](https://github.com/mk-global/creatorbrio/issues/276).

Earlier records this one starts from: the [storytelling guide](storytelling-guide.md) (#511), [library intelligence](library-intelligence.md) (#533) and [autonomous video production](autonomous-video-production.md) (#272).
Those had settled what a good story does and how footage is found; this one is about what they left out, which is the cut.

## Baseline

One finished character analysis of 4 minutes 36 seconds, made by the app at `e21d416` and reviewed by the founder at about 7 out of 10.
Its subject, script and pictures are private and stay out of this repository.

What the founder found, in general terms: the opening's contradiction comes late; a title card repeats what the narrator says; several large events pass in about a minute; the narrator talks through a silence he is describing; a vulnerable line is explained as soon as it is said; the video ends almost on its last word; the voice sounds like reading; one picture shows another event than the line names although the right shot exists; dry narration is cut hard against the film's own sound; captions carry too much text, break in odd places and vanish during the film's dialogue.
What worked: the opening event, the callback that ends it, and the argument itself.

What was measured in that video and in the code:

| Measured | Found |
|---|---|
| Silence at sentence ends inside a take | 0.21 to 0.73 seconds, median 0.55, at all 66 places: nothing was ever given longer |
| A way to write a silence in a script | None. The word budget filled the whole target, and a script that left room was refused as too short |
| Film sound under narration | None: always silenced, although the renderer and the preview support levels, ducking and fades |
| Captions while the film speaks | None |
| Voice | About 176 words a minute, where scripts were sized for 150 |
| Loudness | -14 LUFS as intended, with a range of 3.7 LU |

The capability was mostly there and nothing asked for it: the gap was in what the plan could say, not in the renderer.

## Decisions

1. **One place for direction: the plan.**
   Pauses, moments of film, room around a quotation, film sound, levels, chosen footage, the ending and music are optional fields of the storyboard.
   Automatic production, the conversation and the review change the same fields through the same operations, so undo, preview, export and later passes needed no second mechanism.
   Editing clips directly was rejected: a scene whose clips were changed by hand is never made again, so the first conversational edit would have frozen it.
2. **Absent means as before.**
   A video whose plan says nothing is cut exactly as it was, which is how existing videos stay untouched while new ones improve.
3. **A pause is made from the take already bought.**
   The take is played in pieces, cut in the quiet the voice itself left, found in the audio.
   Word timings alone put the cut in the wrong place, because a word's end includes its full stop.
   Asking the voice engine for pauses was rejected: it buys the scene again and is not reliable.
4. **No new reviewer in production.**
   The existing writer and story editor were given silences, moments and rules of restraint.
   Another role or round was rejected as cost without a measured gain.
5. **The model proposes from a closed list, and the server edits.**
   The conversation's model names changes by the labels it was given; it never sees or sends an operation, an id or a path.
   What the panel says was done is written from the change itself, not by the model.
6. **It acts at once, and asks rarely.**
   Reversible edits are made straight away.
   It asks first when a request replaces work done by hand, music included, buys a lot of narration, or turns on the new cut for a video made before it.
7. **What a pass does because of an edit belongs to that edit's undo step.**
8. **A review is the same editor, asked a different question.**
   Its ideas are changes from the same list, checked before they are shown, so each can be made alone or together.
   It judges the cut from words, times, levels and notes of what is seen, and says that it did not watch or listen.
9. **Music is only the creator's own file**, in the plan but separate from the direction, so adding it never cuts an older video again.
   Its level is set from the measured loudness of the voice and of the piece.
10. **No ratios.**
    How much a video speaks, shows or stays quiet comes from the playbook and the instruction.

Founder decisions this rests on: the assignment of 2026-12-25, which takes precedence over their earlier pause on improvements; no commercial recordings (FD-T); music only original, licensed or supplied by the creator.

## Evidence

Everything was made on isolated copies with the real pipeline.
The evaluated video was never opened for writing, and its files were compared with checksums taken before the work.

| Shown | Result |
|---|---|
| The unchanged video passed through the new code | 0 of 97 clips differ, nothing spent |
| The same video with the new cut, its words and voice unchanged | 298 seconds, -14.0 LUFS, range 4.5 LU instead of 3.7, no narration bought |
| A new script for the same brief | About 298 seconds as planned: 10 silences of 0.8 to 2.2 seconds, a moment of film by itself, up to 3 seconds kept after a quotation |
| A new script for a contrasting brief, a comedy commentary | About 178 seconds as planned: 6 silences of 0.7 to 1 second, at most 1 second kept after a quotation, from the same rules |
| 16 requests in ordinary words, real model | 3 to 20 seconds each for a local change, about a minute to rewrite an opening |
| One pause asked for in the editor | Answer in 6 seconds, preview in 10, settled in 17, no narration bought |
| A review of the untouched video, without telling it what the founder had said | 98 to 135 seconds, 7 ideas; it found nearly all of the founder's points by itself, the missing shot included, and a starting text left on screen by hand that nobody had noticed |
| "Put my music quietly under the narrator, and show captions on the film's own words too", with an original test piece | Answered in 13 seconds; the music lies under 13 scenes, at the level `quiet`: measured at -10.7 LUFS against a voice near -25.3, it was set 9 dB under the voice in its pauses, and the mix takes it 12 dB lower while the voice speaks; it is absent wherever the film speaks, where the level is the same as before; the export passed its checks at -14.1 LUFS. Measured before the music also stayed down in silences left to the film |
| Two seconds of quiet asked for in a scene edited by hand | It asked first; after the yes the preview was current in about 3 seconds, and the later scenes had moved to fit |
| "That's better, but make it slightly shorter", and then an undo | 2 seconds became 1.4, and the undo brought the scene's clips back exactly |
| Four of its free ideas made in one press | Preview current after 38 seconds, 276 to 284 seconds long, nothing bought, one step to undo |

### What it costs

| Step | Added cost, at API prices |
|---|---|
| Writing a source script | About US$0.39 for 3 minutes and US$1.15 for 5 minutes in all, no new call |
| A request | US$0.05 to 0.09 |
| A review | About US$0.32 |
| A pause, a picture, a level, a caption, music | Nothing |
| A reworded line | Narration for its scene only, and about US$0.39 when its picture is chosen again |

These calls run on the creator's Claude subscription.

### Prompts

The prompts that ran are in the repository and versioned: `autopilot/source-script.ts`, `autopilot/story-review.ts` and `assistant/prompt.ts`, which holds the review's too, under `src/lib/video/`.

## Tried and left out

- **Muting the film for every word in its transcript.** A song's words are in a transcript too, so it left holes in a scored silence. A silence of 1.2 seconds or more now belongs to the film.
- **Holding a still through a pause.** It looked like a fault. The film moves on from the held frame instead.
- **Sending pictures of the video to the review.** The notes the library already holds were enough to find a wrong picture, and nothing new leaves the computer.
- **A smaller model for requests.** On the same requests it cost half as much and was no faster. Read side by side, it more often shortened or reworded lines where the larger one opened on the event itself, or left a silence for the picture. One reading, not a measured score.
- **A fixed gain for music.** Recorded voices measure near -25 LUFS and mastered music near -14, so one gain cannot suit two voices.
- **Longer videos than ten minutes on YouTube.** Not a creative question: the renderer and the format's limits were sized for ten.
  Corrected 2026-12-28 for [#576](https://github.com/mk-global/creatorbrio/issues/576): the renderer has made 20 minutes ([#404](https://github.com/mk-global/creatorbrio/issues/404)), and what was sized for ten was how a script is researched and written ([videos worth finishing](videos-worth-finishing.md#the-six-questions)).
  Since [#586](https://github.com/mk-global/creatorbrio/issues/586) a video can be up to 30 minutes long.

## Verification and acceptance

Each ticket's pull request names its tests, its independent audit and what that found.
The independent acceptance of this record is the audit and review of the pull request that adds it.

Not judged yet ([#567](https://github.com/mk-global/creatorbrio/issues/567)): the creator has not reviewed a video made or edited this way, and no narration was bought for this work, so nobody has heard a voice read a new script with its new context.
Whether a video is engaging is its creator's judgement; the measurements above say what changed, not that it is better.

## Limits

- Where someone in the film speaks close to the narrator, the film goes quiet for a moment, because a film's speech and its other sound are one track. ([#276](https://github.com/mk-global/creatorbrio/issues/276))
- Finer sound work, such as effects, ambience of its own and music matched to the cut, is not there. ([#276](https://github.com/mk-global/creatorbrio/issues/276))
- The library's notes, which choose pictures and which the review reads, miss quick acts and sometimes name the wrong speaker. ([#549](https://github.com/mk-global/creatorbrio/issues/549))

- Music the creator placed or changed by hand is theirs, so it is no longer fitted when the video's length changes, and the plan's music can be taken out of whole scenes only, not of a part of one. ([#276](https://github.com/mk-global/creatorbrio/issues/276))
- A script is sized by words and not yet told how much of the film can play by itself. ([#562](https://github.com/mk-global/creatorbrio/issues/562))

## Left out of this record

- The evaluated video, its script, pictures, subject and brand, the renders made from it and the founder's instructions, which name them. They are kept by the repository's maintainer, in this initiative's private folder outside every repository, and the video's files were compared with checksums taken before the work.
- Raw logs and model answers, for the same reason.

No original report is copied into this record, so there is none to compare with it.
The founder's instructions are two messages of 2026-12-25, kept in the same private folder as they were received, with SHA-256 `bf7ee89092179453e72635e71bc5844e51c9ff9ea0a3523c0bc43c00bfd6bf5a` and `d6ed207b62b02eb41af95f888c3df0c79546444397b55755159c5db7030b615d`; what they ask for is stated here in general terms.
Nothing was found missing.

## Starting again

Measure first: the silences at sentence ends and between scenes, loudness and its range, how much of the film's dialogue has captions, and whether the picture on screen belongs to the line being said.
Then ask for a review of the same video and compare it with what its creator says.

These conclusions stop holding when the voice engine changes how it leaves silence between sentences, when a voice engine can be asked for a pause without a new purchase, or when a model that hears and sees the finished video replaces one that reads about it.
