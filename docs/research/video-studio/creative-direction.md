# Creative direction and editing by conversation

Recorded 2026-12-25 for [#553](https://github.com/mk-global/creatorbrio/issues/553), against `main` at `e21d416`.

This is the initiative's knowledge record: what was measured, what was decided and why, what was tried and left out, and where to start next time.
How the product works now is in the architecture documents it links to.

Constituent tickets: [#554](https://github.com/mk-global/creatorbrio/issues/554) the cut, [#555](https://github.com/mk-global/creatorbrio/issues/555) scripts that leave room, [#556](https://github.com/mk-global/creatorbrio/issues/556) changing a video by talking to it (with [#451](https://github.com/mk-global/creatorbrio/issues/451)), [#557](https://github.com/mk-global/creatorbrio/issues/557) the review, [#558](https://github.com/mk-global/creatorbrio/issues/558) the length and [#559](https://github.com/mk-global/creatorbrio/issues/559) the creator's own music.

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
   It asks first when a request replaces work done by hand, buys a lot of narration, or turns on the new cut for a video made before it.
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
| "Put my music quietly under the narrator, and show captions on the film's own words too", with an original test piece | Answered in 13 seconds; the music lies under 13 scenes, about 17 dB under the voice and 5 dB under it in its pauses, and is absent wherever the film speaks, where the level is the same as before; the export passed its checks at -14.1 LUFS |
| Four of its free ideas made in one press | Preview current after 38 seconds, 276 to 284 seconds long, nothing bought, one step to undo |

### What it costs

| Step | Added cost, at API prices |
|---|---|
| Writing a source script | About US$0.39 for 3 minutes and US$1.15 for 5 minutes in all, no new call |
| A request | US$0.05 to 0.09 |
| A review | About US$0.32 |
| A pause, a picture, a level, a caption, music | Nothing |
| A reworded line | Narration for its scene only |

These calls run on the creator's Claude subscription.

### Prompts

The prompts that ran are in the repository and versioned: `source-script.ts`, `story-review.ts`, `assistant/prompt.ts` and `assistant/review.ts` under `src/lib/video/`.

## Tried and left out

- **Muting the film for every word in its transcript.** A song's words are in a transcript too, so it left holes in a scored silence. A silence of 1.2 seconds or more now belongs to the film.
- **Holding a still through a pause.** It looked like a fault. The film moves on from the held frame instead.
- **Sending pictures of the video to the review.** The notes the library already holds were enough to find a wrong picture, and nothing new leaves the computer.
- **A smaller model for requests.** On the same requests it cost half as much and was no faster. Read side by side, it more often shortened or reworded lines where the larger one opened on the event itself, or left a silence for the picture. One reading, not a measured score.
- **A fixed gain for music.** Recorded voices measure near -25 LUFS and mastered music near -14, so one gain cannot suit two voices.
- **Longer videos than ten minutes on YouTube.** Not a creative question: the renderer and the format's limits were sized for ten.

## Limits

- Whether a video is engaging is its creator's judgement. The measurements say what changed, not that it is better.
- No narration was bought for this work, so a voice reading a new script with its new context has not been heard yet.
- Where someone in the film speaks close to the narrator, the film goes quiet for a moment.
- The review reads the cut; it does not hear the voice or see the picture.
- The wider sound and revision work stays with [#276](https://github.com/mk-global/creatorbrio/issues/276), and known weak spots of the library's notes with [#549](https://github.com/mk-global/creatorbrio/issues/549).

## Left out of this record

- The evaluated video, its script, pictures, subject and brand, the renders made from it and the founder's instructions, which name them. They are kept privately, with checksums.
- Raw logs and model answers, for the same reason.

## Starting again

Measure first: the silences at sentence ends and between scenes, loudness and its range, how much of the film's dialogue has captions, and whether the picture on screen belongs to the line being said.
Then ask for a review of the same video and compare it with what its creator says.

These conclusions stop holding when the voice engine changes how it leaves silence between sentences, when a voice engine can be asked for a pause without a new purchase, or when a model that hears and sees the finished video replaces one that reads about it.
