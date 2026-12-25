# What the Media Library knows about footage: evidence record

Record of [#533](https://github.com/mk-global/creatorbrio/issues/533), written 2026-12-25.
It keeps what was measured, compared and rejected while the Media Library learned to understand, find and use footage, so that the next change starts from it.
How the system works now is in [video-source-library.md](../../architecture/video-source-library.md#understanding-moments-and-stories) and [video-autopilot.md](../../architecture/video-autopilot.md#what-is-seen); this record does not repeat it.

Everything here was measured on privately held footage: episodes of about 44 minutes of one drama series, with subtitles, and other films about it.
The methods were chosen on three episodes, tried on fifteen and twenty-one, and then used on the whole library.
Its title, dialogue and pictures are left out ([What is left out](#what-is-left-out)).

## Objectives and scope

Footage is understood once, well, and every later video uses it: moments nobody speaks in are found, a request in ordinary words finds the moments that answer it, a short creative direction finds its material across a whole series, and narration plays over pictures that support what it means.

| Ticket | What it delivers | Merged as |
|---|---|---|
| [#534](https://github.com/mk-global/creatorbrio/issues/534) | Every video watched once with its dialogue: moments, people, story, connections | `a9496de` |
| [#539](https://github.com/mk-global/creatorbrio/issues/539) | What only the viewing can give: who says each line, how a scene is told, every usable picture | `92a31a0` |
| [#535](https://github.com/mk-global/creatorbrio/issues/535) | Moments found by meaning, in Media Library and for the server | `ae82ea8` |
| [#536](https://github.com/mk-global/creatorbrio/issues/536) | Footage under narration chosen for what each line means | `0646936` |
| [#537](https://github.com/mk-global/creatorbrio/issues/537) | Research that reads what is seen, in a collection of any size, and this record | the commit that adds this file |

Two faults found on the way were corrected under tickets of their own: [#540](https://github.com/mk-global/creatorbrio/issues/540) (`116ae2b`) and [#544](https://github.com/mk-global/creatorbrio/issues/544) (`7198f7d`).

Prior assessments: none of visual understanding or retrieval was found.
The dialogue-only scene summaries were measured in [video-source-library.md](../../architecture/video-source-library.md#scene-summaries).

## Baseline

Commit `b6d8210`, 2026-12-24.

- A scene summary was written from subtitles and shot times alone; no model saw a picture.
- Search found exact words only.
- Research read the whole of the chosen footage in one call of at most 120,000 characters, about three episodes, and refused more.
- Footage under a narrator's line was the shot nearest the passage it cites.

In the first real video made this way, reviewed by its creator, a line about one person could play over another, and a studio logo was once chosen as footage.

## Method

- **Understanding.** Several models and picture settings read the same part of one episode, and later the whole of it. The answers were compared with the pictures themselves, with moments an editor had listed beforehand as missing from the scene summaries, and with each other by two blind judges. The setting chosen then read three whole episodes, twice: with the first method (#534) and with the one in use (#539).
- **Checking the notes.** Reviewers wrote down who speaks, what is done without words and which shots they would use before they opened the notes, and then counted what the notes had.
- **Finding.** 24 requests in an editor's words were run over the 310 moments of the three episodes. A stronger model read every moment and listed the good answers to each request, and each method was measured against that list. The finished finder was then judged blind over fifteen episodes, its answers mixed with random moments.
- **Pictures under narration.** One video was made from a single sentence. For each of its narrated lines, two reviewers compared a frame of the footage chosen by meaning with a frame of the nearest footage, unlabelled and in random order.
- **Research.** One-sentence directions were researched, and every quote was checked by the code that admits it and every claim by the verifier. The whole route, from the sentence to the exported video, was run once in a separate copy of the app, and its frames were looked at.

Models graded models here.
The pictures were also looked at by the person's agent, and the creator's own judgement of a finished video is still to come.

## Results

### Understanding

Three whole episodes of about 44 minutes, prices as the API would charge them; the work ran on the creator's included subscription.

| | First method (#534) | Method in use (#539) |
|---|---|---|
| Time for each | about 9 minutes | 14.5, 16.5 and 15.5 minutes |
| Cost for each | about US$2.40 | US$4.04, 3.86 and 3.94 |
| Moments of each | 95 to 112 | about 115 |
| Speaker of a line | named for 22 of 40 important lines | every line, marked sure or not |
| Shots an editor picked beforehand | 10 of 28 could be pointed at | 12 of 12 in the two stretches checked |
| Notes of what is seen, for each minute | baseline | 12% to 21% longer |

What the notes of the method in use were worth, against answers written down beforehand:

- Of 596 lines marked sure in the first episode, 594 had the right speaker; in five other stretches all 105 sampled ones did, and three wrong ones were found outside the sample.
- 20 of 26 small wordless acts were caught in two stretches, and 43 of 51 in five others.
- In 47 random moments one sentence was wrong and one could not be confirmed; 69 of 70 random pictures showed what is said of them.
- All moments listed beforehand as missing from the scene summaries, each without words, were found and described.

**The whole library.**
Watched on 2026-12-24 and 25 on the included subscription: 211 videos, up to six at a time, in 8 hours and 40 minutes including restarts, and the last five by the app itself, two at a time, in 46 minutes.

| | Episodes | Other films about the series |
|---|---|---|
| Videos | 176, 129.6 hours | 40, 6.7 hours |
| Cost at API prices | US$711, 4.04 each | US$49, 1.23 each |
| Moments | 19,894 | 1,582 |
| Pictures described | 70,450 | 4,700 |
| Lines of dialogue, and how many have a sure speaker | 132,258, 86% | 5,381, 79% |
| Links, relationships and statements that matter later | 10,204 | 1,606 |
| Stored | 1.3 GB | 0.1 GB |

- The quality stayed level from the first season to the last: 84% to 88% sure speakers, 2.4 to 2.7 moments and 8.3 to 9.8 pictures for each minute. Two episodes stood out, and each led to a correction ([below](#verification-and-acceptance)).
- US$17 more was counted for work that was not kept: US$12 for four calls stopped by hand, each taken at its highest possible cost of US$3; US$4.31 for one episode first read with its makers' commentary; and US$0.38 for a story that ended early and was asked for again.
- Of 1,424 calls those 4 were stopped by hand and none failed.
- This is paid once. New videos cost the same for each, by themselves, and a video already watched costs nothing again.

**Which model watches.**
Each watched the whole of one episode; two blind judges then scored ten stretches of 45 seconds from 0 to 5 and counted wrong statements.

| Model and effort | Cost of the viewing | Moments | Scores | Wrong statements |
|---|---|---|---|---|
| Opus 5.6, medium, chosen | US$2.14 | 117 | 4.3 and 3.7 | 3 and 2 |
| Opus 5.6, low | US$2.00 | 104 | 3.9 and 3.4 | 2 and 5 |
| Sonnet 5.6, high | US$1.45 | 148 | 4.1 and 3.3 | 3 and 3 |
| Sonnet 5.6, medium | US$1.21 | 131 | 3.5 and 3.0 | 5 and 5 |
| Haiku 5.5, medium | US$0.10 | 210 | 1.5 and 1.8 | 49 and 40 |

The lead of the chosen model over Sonnet at high effort is modest, and it is one episode.
It was taken because the difference in price is paid once and the difference in quality every time the library is used.

**One picture every two seconds or every four.**
On the same footage the first caught 20 of 26 small acts and the second 16, so the first is used.

**Size of the pictures.**
One part of the first episode, 191 pictures, read four ways, each once and with a first version of the instructions:

| Model | Picture width | Cost | Moments |
|---|---|---|---|
| Opus 5.6, chosen | 504 | US$0.59 | 24 |
| Opus 5.6 | 672 | US$0.81 | 22 |
| Sonnet 5.6 | 504 | US$0.32 | 34 |
| Sonnet 5.6 | 672 | US$0.44 | 32 |

Compared and not chosen:

- **Sonnet for watching.** In that first reading it named people from too little and folded silent moments into the talk around them.
- **Larger pictures.** They cost about a third more and changed little that an editor would search for.
- **Structured output.** It took a second turn that sent every picture again and cost about a third more; plain JSON checked by the server does the same.
- **Asking the model for times.** Moments are runs of the video's own shots, cut again where the stored ones miss a cut, and a picture is chosen by its number. In a prototype that asked for times, stills showed the picture before or after the one described.
- **Face recognition.** Never used: a name comes from what the footage says or shows in writing, with its basis.

### Finding

| Candidates from | Good answers among the first 100 | Ranking after the model's choice (nDCG@10) | Results usable |
|---|---|---|---|
| The request's own words | 59% | not measured | not measured |
| Rephrased, keywords | 81% | 0.78 | 98% |
| Rephrased, keywords and local embeddings | 87% | 0.78 | 98% |

Embeddings brought more candidates and no better answers after the model's choice, so no embedding model, index or service was added, and questions across episodes did not need a graph database: links, relationships and statements are kept as text with the moments they rest on.
Over 115 watched episodes and 13,300 moments the keyword index is built in 1.2 to 1.5 seconds and answers a search in 10 to 25 milliseconds; how good its answers are at that size was judged only through the research below, not against a list of known answers.
With the notes kept now, two reviewers judged twelve requests over fifteen watched episodes, blind, among random moments: of 60 answers 50 were right, 9 partly right and 1 wrong, and of 36 random moments 1 looked right and 3 partly; all 57 pictures fitted.
A request takes 13 to 16 seconds and would cost about US$0.14 at list prices, twice what it was with the shorter notes of the first method; the same request is then free.

### Pictures under narration

**Footage by meaning against footage by nearness, judged blind.**
One trial video of about three minutes was made from a single sentence, from 21 watched videos.
For each of its 25 narrated lines the frame on screen in the middle of the line was set beside the frame the earlier rule, the film nearest to what the line cites, would have shown.
The sides were shuffled, and two reviewers rated all pairs without knowing where a frame came from.

- They preferred the frame chosen by meaning for 18 and 17 lines, the nearest one for 5 and 5, and neither for 2 and 3; they agreed on 22 of 25 lines.
- On a scale from 0 to 3 the frames chosen by meaning averaged 2.2 and the nearest ones 1.2.
- A frame that had nothing to do with its line: 2 of 50 ratings by meaning, 17 of 50 by nearness.
- Both reviewers preferred the nearest frame for four lines: one choice showed other people than the one the line is about, one showed a single person where the line needed all three together, one came from an earlier scene, and one was a soft close-up with no place to it.

Limits: it is one video, one frame stands for each line, the nearest film was worked out by a script that follows the earlier rule's first choice and not its later fallbacks, and the times of the lines are estimates because the video has no narration.

### Research

One sentence over 21 watched episodes, about sixteen hours of film, far more than one call reads:

- 20 of 20 claims were assessed as supported, and the script used scenes of different episodes.
- 17 scenes, 191 seconds, finished in 10 to 13 minutes for what would be US$5.30 at API prices.
- Looked at afterwards, the story holds together across episodes. Its captions break in mid-sentence, one picture does not fit its line, and two pieces of footage last only 0.8 seconds.

**Finding scenes in a whole series.**
Eight directions were tried over the 115 episodes watched by then, twice each, with little and with more room for what the planning call reads of every video.
Each pair of scene lists was judged blind, twice, in both orders.

- Every direction found material in many episodes, 12 to 30 of them, from three to six of the six seasons, 49 to 85 moments each.
- With about 760 characters of each video the scenes were preferred for 2 directions, with 1,560 to 2,300 for 6. The mean scores were 7.5 and 8.1 of 10, and the scenes beside the point 9.5 and 5.9 for each direction.
- The larger room costs US$0.12 to 0.50 more for each video at API prices. It was taken, at 320,000 characters in all.

Limits: one plan for each side of a pair, the judge is a model that read the notes and not the film, and eight pairs do not rule out chance.

## Decisions

- The creator asked for quality and long-term use first, with each cost justified on its merits: a dearer method only where it is materially better, a one-time cost judged apart from a recurring one, and unchanged footage never paid for again.
- What is seen, what is said and what it may mean are kept apart from the note to the narrated line. A claim that states an interpretation as a fact is not narrated.
- Understanding starts by itself for every collected video, as scene summaries do, with a pause in place of a budget.
- A production keeps the research and the footage choices it was started with, whatever the library learns later.

## Verification and acceptance

Each ticket's pull request names its tests, its independent audits and what they found.
The creator has not yet judged a finished video made this way; until then the blind comparisons above are the evidence.

What reviews and real footage found that tests had not, each corrected before or with the ticket named:

- A name such as `@path` in the text given to Claude Code attached that file to the call (#534 for the library, [#540](https://github.com/mk-global/creatorbrio/issues/540) for the Design Agent).
- Five films carry their makers' commentary as the first sound track, and the library had taken it for the film's own sound; it showed as one episode in which few speakers were sure ([#544](https://github.com/mk-global/creatorbrio/issues/544)).
- One story in more than a hundred ended early and lacked its last sections, with nothing to say so; such an answer is now refused and asked for again (#535).

## Limits

- Quick wordless acts are missed about one time in five, a run of quick lines can be given to the wrong person, and a dream inside a longer moment is told in words but not marked. ([#549](https://github.com/mk-global/creatorbrio/issues/549))
- A picture can still miss its line, and a video made this way can hold captions that break in mid-sentence and pieces under a second. ([#549](https://github.com/mk-global/creatorbrio/issues/549))
- A claim can cite at most three passages, and one long episode read whole is above what one research call takes, so scenes of it are chosen instead. ([#549](https://github.com/mk-global/creatorbrio/issues/549))
- Speech recognition's remaining faults are [#467](https://github.com/mk-global/creatorbrio/issues/467).

## What is left out

- The series' title, its dialogue, its pictures and the scripts made from it: private footage, and this repository is public.
- The creator's instructions as written, because they name the series. The decisions taken from them are above.
- The requests used for finding and their graded answers, which describe that footage.
- The judges' answers, line by line, because they describe that footage; their counts are above. No report was copied into this record, so it holds no checksums.
- The prompts of the trials that were not chosen were working files and were not kept. The prompts in use are in the source, at the commits of the tickets above.

## Where to start next time

1. **Finding, once the whole series is watched.** The keyword index was measured on about 300 moments. Repeat it on several thousand, with requests whose answers are known to be in different seasons. If good answers no longer reach the first 100 candidates, local embeddings are the first thing to add.
2. **Pictures, after a creator's edits.** Count the chosen clips a creator keeps, moves or replaces.
3. **A new model.** Watch the same three videos and compare moments found and names, before changing the method for a library: a new method applies to videos not watched yet, and never makes the others again by itself.

These conclusions stop holding when the pinned models change, for footage without dialogue or subtitles, which was not measured, and for collections of many unrelated short videos.
