# Videos worth finishing

Recorded 2026-12-28 for [#576](https://github.com/mk-global/creatorbrio/issues/576), against `main` at `03a450d`.

This is an assessment of how automatic videos are made, asked for after their creator watched three of them and would not have subscribed to a channel that published them.
It answers one question: what would make a stranger finish one of these videos and want another.

> **Status.** The [findings](#what-was-found) are conclusions, each with its evidence.
> The [architecture](#the-proposed-architecture) and the [answers for the product](#the-six-questions) are proposals.
> What has been decided is in [Accepted decisions](#accepted-decisions), the founder's direction of 2026-12-28 after reading this assessment included. The proposals were changed to follow it.
> The founder has since judged the film made by hand and approved building: [what was built, and how it differs from the proposal](#what-was-built).

| Ticket | What it is | State |
|---|---|---|
| [#576](https://github.com/mk-global/creatorbrio/issues/576) | This assessment | Delivered by the pull request that adds this file |
| [#577](https://github.com/mk-global/creatorbrio/issues/577) | The epic it opened | Open |
| [#578](https://github.com/mk-global/creatorbrio/issues/578) | The gate, a test that decides what is built: people judge a film made by hand | Judged by the founder on 2026-12-28, see [Accepted decisions](#accepted-decisions) |
| [#579](https://github.com/mk-global/creatorbrio/issues/579), [#580](https://github.com/mk-global/creatorbrio/issues/580), [#581](https://github.com/mk-global/creatorbrio/issues/581), [#582](https://github.com/mk-global/creatorbrio/issues/582) | Four confirmed faults: chosen moments dropped in silence, repairs that damage a story, black film shown, and film sound that jumps or opens onto a song | Delivered on 2026-12-28: #579 by [PR #588](https://github.com/mk-global/creatorbrio/pull/588) (`7931232d`), the others by [PR #590](https://github.com/mk-global/creatorbrio/pull/590) (`563cc84f`) |
| [#583](https://github.com/mk-global/creatorbrio/issues/583) | Whole scenes offered to the writer | Partly answered by what was built, the rest open |
| [#584](https://github.com/mk-global/creatorbrio/issues/584), [#585](https://github.com/mk-global/creatorbrio/issues/585), [#586](https://github.com/mk-global/creatorbrio/issues/586), [#587](https://github.com/mk-global/creatorbrio/issues/587), [#589](https://github.com/mk-global/creatorbrio/issues/589) | A draft that is watched, an idea before any footage, a script shaped by its length, episode labels, motion graphics for telling a story | Delivered on 2026-12-29 by [PR #596](https://github.com/mk-global/creatorbrio/pull/596) (`b8cca011`) |
| [#592](https://github.com/mk-global/creatorbrio/issues/592), [#593](https://github.com/mk-global/creatorbrio/issues/593), [#594](https://github.com/mk-global/creatorbrio/issues/594), [#595](https://github.com/mk-global/creatorbrio/issues/595) | What the first real videos and the last reviews left open: a stalled request, exact privacy notes, lines a person brings back, words shown twice | Delivered on 2026-12-29 by [PR #597](https://github.com/mk-global/creatorbrio/pull/597) (`a6309e5e`) |

**Objectives.** Learn what excellent commentary does that ours does not, find what in our way of working prevents it, and choose the next step.
**Scope.** Research, three finished videos, the whole way of making one, a comparison of architectures, and the design of one film made by hand.
**Not in scope.** Building, buying narration, changing a production, indexing again, motion graphics ([#531](https://github.com/mk-global/creatorbrio/issues/531)).

**Earlier records this one starts from:** the [storytelling guide](storytelling-guide.md) (#511), [library intelligence](library-intelligence.md) (#533), [creative direction](creative-direction.md) (#553) and [autonomous video production](autonomous-video-production.md) (#272).

## The answer in short

Found:

1. **The footage is found and understood, and then the writer may not use it.**
   Scenes become notes, notes become claims, claims become sentences, and pictures are chosen for the sentences.
   What a viewer gets is an illustrated article.

Proposed:

2. **Build from scenes that finish, not from sentences with pictures.**
   Narration is written for what the scenes leave out.
3. **Make nothing final until somebody has watched it.**
   A complete draft with a free voice comes first, and the final voice is recorded after that.
   A person may watch and react wherever they like, and a routine video must not need it.
4. **Prove it before building it.**
   A seven-minute film has been cut by hand from the same footage, at no cost. The founder judges it first. Other viewers, fans and newcomers, inform that judgement and are not a condition for engineering.
5. **Let longer videos wait.** Length multiplies the present faults. The six to eight minute film comes first, then 12 to 14, then 20 and more.

## How it was done

Labels used below:

- **Observed:** seen in frames, on a page or in the code.
- **Measured:** counted or computed from files or public pages.
- **Read:** from a transcript or a first-hand account.
- **Machine:** reported by a model that was given the video, and checked only where this record says so.
- **Count:** one reader's classification, which another reader could draw differently.
- **Judgement:** a reading of the rest.

**Every reader, judge, filmmaker, editor and engineer in this record is an AI model given that role.**
The founder is the only person who has judged any of these films.

| Part | Method |
|---|---|
| Three finished videos | Frames throughout, exact timelines, words, sound levels every 0.05 seconds. A local audio model was tried as a listener |
| Reference videos | Eight complete transcripts. Nine complete videos watched by a model at their public addresses, as described [below](#reference-videos) |
| How professionals work | First-hand accounts from essayists, documentary editors, radio producers and trailer editors, read as published |
| Audience and rules | YouTube's own help pages, public channel pages, published research |
| Our way of working | Source at `03a450d` and the stored records of the last run |
| Film treatments | Three written independently, judged by two readers who wrote none of them, then one corrected and checked edit by edit against the footage |
| Architectures | Three designed independently, one of them told to argue for the least change, then challenged by a filmmaker's and an engineer's reading |

**None of the models involved can hear.**
Every statement about how a voice, a mix or a piece of music feels is a machine's or a judgement, and is marked.
The local audio model reported music that was not there and gave the narrator's lines to actors, so nothing here rests on it.
The model that watched the reference videos quoted nearly every line correctly in the longest one, compared with an independent transcript, and did worse where several people speak.
What it says about music and voices could not be checked.

## What was found

### What excellent commentary does

Machine, in percent of the running time, except the last row, which is measured from our own timeline and counts a scene's pauses as the film's own words. Shares do not have to add up to 100.

| Video | Minutes | Narrator | Film's own words | Nobody speaking | Music cues | First clear argument |
|---|---|---|---|---|---|---|
| [Every Frame a Painting, on structure](https://www.youtube.com/watch?v=1GXv2C7vwX0) | 4.5 | 52 | 38 | 10 | 5 | 0:48 |
| [Every Frame a Painting, on editing](https://www.youtube.com/watch?v=3Q3eITC01Fg) | 9.4 | 50 | 30 | 20 | 8 | 0:45 |
| [Lessons from the Screenplay](https://www.youtube.com/watch?v=uQ1Rbdi189w) | 15.2 | 55 | 38 | 7 | 9 | 0:48 |
| [Thomas Flight](https://www.youtube.com/watch?v=dluP9Lo5uos) | 18.2 | 68 | 28 | 4 | 9 | 2:15 |
| [Like Stories of Old](https://www.youtube.com/watch?v=Lsc8mGKkP5I) | 21.1 | 78 | 12 | 10 | 14 | 0:53 |
| [Just an Observation, on a hitman](https://www.youtube.com/watch?v=Z3vK0wh7JC4) | 15.5 | 90 | 6 | 4 | 5 | 1:52 |
| [Just an Observation, on an office](https://www.youtube.com/watch?v=loNMR8fZQiI) | 18.4 | 88 | 6 | 6 | 8 | 0:50 |
| [The Blue Horn](https://www.youtube.com/watch?v=wvayg3IfkB4) | 28.9 | 93 | 5 | 2 | 1 | 0:06 |
| A further essay, not named | About 20 | 94 | 4 | 2 | 1 | Late, its question early |
| **Our last automatic video** | 5.6 | 82 | 14 | 7 | 0 | About 1:07 |

**Much narration is not the fault.**
This was the first suspicion, and the table speaks against it.
There are two working forms: an argument told by a narrator, and an essay carried by scenes.
"Play more dialogue" is one of them, not a law.

What the best of them do, though none does all of it, and ours does not (judgement, from the table, the transcripts and the frames):

- a question or a verdict about people, early, that the viewer can judge for themselves;
- the best case against it, given its own scene;
- events that get room: 55 to 63 seconds on average in the three Blue Horn successes that were read, and nearly two minutes in one long essay, where ours has twelve events of 28 seconds by one count and 27 of 12 seconds by another (counts);
- a viewer who knows who, when and why it matters;
- something planted early that returns changed;
- music that starts and stops for a reason;
- a narrator who adds a meaning and does not repeat the line just heard.

The Blue Horn itself breaks three of these at times: its music hardly changes, it repeats lines, and it does not always introduce people.

The Blue Horn is a good model for clarity and a poor one for loyalty.
Its form is a trial of one named person, tested across the series, nearly lost at the end and then confirmed.
Nine of its 84 essays hold half of its views, and it has about 1.2 subscribers for each 1,000 views it ever had, against 5.8 for Just an Observation.
That compares two totals and is not a conversion rate: [how it was calculated](#how-the-subscriber-figures-were-calculated).
None of the four of its videos read in full names a next film or a reason to return.

Among makers, the order of work differs in almost everything.
Some start from argument, some from clips, some from music, some from silent pictures.
They agree on one thing: no important decision is final until somebody has experienced it in the running cut.
Narration is a cheap stand-in until late ([documentary editors](https://www.routledge.com/rsc/downloads/Art_of_the_Cut.pdf), [Every Frame a Painting](https://web.archive.org/web/20190124150820/https://medium.com/@tonyszhou/postmortem-1b338537fabc)).

### How the subscriber figures were calculated

**Subscribers a channel has now, divided by all the views it ever had, times 1,000.**
Both numbers were read from each channel's public "About" page on 2026-12-28.

| Channel | Joined | Subscribers shown | Views, all time | Videos | For each 1,000 views |
|---|---|---|---|---|---|
| The Blue Horn | April 2026 | 4.7K | 3,953,706 | 89 | 1.19 |
| Scripted Chemistry | 2016 | 19.4K | 10,381,762 | 31 | 1.87 |
| captainmidnight | 2017 | 747K | 185,003,016 | 455 | 4.04 |
| Tronn | 2019 | 116K | 26,440,458 | 76 | 4.39 |
| Just an Observation | 2020 | 513K | 87,805,339 | 188 | 5.84 |

| Measured | Inferred, and how sure | Not known |
|---|---|---|
| The two totals, as YouTube shows them. It shortens subscribers to three digits, which moves a result by less than 1% | That an author people recognise earns more subscribers for its views. It fits the table and the table cannot prove it: low to medium | Subscribers gained by any one video |
| The division | That The Blue Horn is a poor model for loyalty. Its low figure may come from its age: it is under nine months old, and people often subscribe after meeting a channel several times: medium | Subscribers lost, returning viewers and how long anybody watched. YouTube shows them only to a channel's owner |
| How The Blue Horn's views are spread, from the watch pages of its 84 essays | Any forecast of how many views our channel would need. It assumes that their figure would be ours: low | What part of the views came from Shorts, advertising, or videos since deleted |

Two young channels of the same kind have 0.8 and 1.0, so age explains part of the gap, and how large a part cannot be told from outside.
The figure that would settle it for us is our own: subscribers gained for each video, in YouTube Studio, after publishing.

### What our videos are like to watch

One private character study was made three times: a first version, a second cut of the same script, and a third made fresh after everything in #553 was live.
Their subject stays out of this repository.

- The two people the story is about answer each other aloud once in three videos, for ten seconds (measured).
- Nearly half of the narrator's sentences in the two scripts retell what happens. Another reader, counting words, put the last video at 63% (counts).
- The film is heard for 13 to 14% of all three. New controls for pauses, moments and sound moved it by less than one point on the same script, and a new script did not move it either (measured).
- The third asks a good question and answers it 45 seconds later.
- In the third, a newcomer is never told who the main people are or what situation they are in.
- The third has eleven frozen pictures, 3.2 seconds of black at its most important moment, and 53 places where the volume set for the film jumps between silent and clearly audible (measured).
- Its best passages are the ones where a scene is left alone.

The app's own review of the third video had six findings.
In order of their importance to a stranger:

| Finding, in general terms | Right? | Why production let it through |
|---|---|---|
| The viewer has to know one fact about a person before the decisive event | Yes, and the most important | Found before the voice was bought, marked "minor", and passed over: only "material" findings stop anything |
| An event the story turns on needs room | Yes. Whoever it happens to also has to be introduced | The same |
| Let the viewer discover the payoff | Right to remove the explanation. Its remedy would probably have lost the moment altogether (judgement) | An automatic chapter repair had been asked to add the explanation |
| Do not repeat a line the film has just said | Yes | Another automatic repair added it. The repairer is not shown the film's lines |
| Give the ending more room | Partly. The answer is given away after a minute, so room alone does not help | Nothing asks when the answer is given |
| Explain why an exchange matters | Partly. Starting the quotation earlier is better than explaining it | Quotations are cut to the evidence for a claim |

It missed the black picture, the early answer, the missing introductions, the scenes retold instead of played and the weak opening.
The founder's own list was right on every point that could be checked, with one difference: there are many pictures, about one every three to four seconds, and what is missing is a reason for each.
Every reviewer in the system reads the plan.
None sees the film, and none can say "I would stop here".

### Why it happens

| Step today | What goes wrong | Evidence |
|---|---|---|
| The library describes its moments | Reliable. Of 35 picked by a reader and checked in still pictures, 31 matched fully, four had a detail that could not be seen, none was wrong | Count |
| Moments are chosen for the video | Good. They held most of the main scenes of the film later cut by hand, but few warm ones: 9 of 63 | Count |
| Research reads whole scenes until 120,000 characters are full | 22 of 63 chosen moments were read. 41 were dropped and nothing said so | Measured, [#579](https://github.com/mk-global/creatorbrio/issues/579) |
| Research returns claims with short quotes | A scene arrives as evidence. One of 44 quotes crosses from one speaker to another | Measured |
| The script may quote only the short quotations attached to claims | 45 of the 63 moments are exchanges, with a middle length of 28 seconds. The limits for a quoted scene, 3 lines in 20 seconds, would refuse 40 of them, though this video never got that far | Measured, [#583](https://github.com/mk-global/creatorbrio/issues/583) |
| The mix suggested to a new brand asks for 30 seconds of dialogue in 300 | The writer did as it was told: six dialogue scenes, one line each | Measured |
| The whole story is read once, then chapters are repaired | Repairs added a repeated line and an explanation, and led to the black | Observed, [#580](https://github.com/mk-global/creatorbrio/issues/580) |
| The final voice is bought | Everything after it has to fit finished sentences | Observed, [#584](https://github.com/mk-global/creatorbrio/issues/584) |
| Pictures are chosen for each line | One picture about every three to four seconds, often in equal pieces, chosen as the least wrong | Measured |
| Checks look at one frame of each scene | Black under a caption passes | Observed, [#581](https://github.com/mk-global/creatorbrio/issues/581) |

**What already works and should stay:** the library and its understanding, claims with verified quotations, the production document with its history and undo, budgets, conversation with the assistant, the brand's playbook, music as the creator's choice, the renderer and its checks.
Indexing is not the bottleneck.

## Can a machine watch and listen to a film?

Five ways were tried.
They are kept because reviewing a finished film without a person is needed for automation, and because one of them failed in a way worth remembering.

| Way | What it was good for | What it could not do | Verdict |
|---|---|---|---|
| **Still pictures through the whole film**, read by a model | Found the black passage, frozen pictures, the wrong person on screen, a picture that contradicts the words | Movement, timing, anything heard | Works for faults that can be pointed at |
| **Measuring** the timeline, the levels and the light | Found 53 jumps in the film's sound, the silences that are empty, and black to a hundredth of a second. Exact, free and repeatable | Whether a thing measured matters | Works, and should come first |
| **A local speech reader** on short extracts | Confirmed which words can be made out in a mix | Tone, music, who speaks | Works for "can the words be understood" |
| **Google's `gemini-helium`**, given a whole public video | Shares of narration and film, structure, music cues, times. Nearly every quotation right in the longest video, far fewer where several people speak | What it said of music and voices could not be checked. It may not be given our footage, so it has never seen a video of ours | Useful for studying others. Unproven for ours |
| **A local listening model**, `Qwen3-Omni-30B-A3B-Instruct` at 6 bits | Runs on this computer in 2 to 7 seconds for each 24, at no cost, with nothing leaving it. Often noticed that a voice from the film begins | Heard a "somber score" in videos without music, gave the narrator's words to actors, and described the same narrator as "felt" and as "read aloud". Given a piece of about three seconds, it described more than twenty, with music and silences that were not there | Failed as a listener, with this model, this setting and this question |

**What the listening experiment does not show.**
One model was tried once, with one open question ("say what you hear"), on pieces of 24 seconds cut every 22.
It was never given a piece whose right answer was known beforehand, so its error rate was not measured, only its errors noticed.
Still unproven, for any model:

- a narrow question with a yes or no ("is there music under the voice?") asked of pieces with known answers, some of them with nothing to find;
- one that sees and hears at the same time, on our own films, on this computer;
- that any of them agrees with a person about what bored, confused or moved them.

This stays open with [#577](https://github.com/mk-global/creatorbrio/issues/577).

The next honest test is small: some forty pieces with known answers, made by us, and a model counts as a listener only when it is right about the empty ones too.
Until one passes, automation can rest on what is measured, and not on a machine's opinion of a film.

## The six questions

Each answer is a proposal unless it says "found".
They are the founder's own six observations, and each keeps a place in the [plan](#where-the-six-observations-go).

| Question | Answer | Confidence |
|---|---|---|
| **Length** | Found: YouTube names no best length, and comparable channels work at 11 to 28 minutes (medians). Ours are 5. Length should be a result of how many events the footage has earned, and the app should offer the shorter film. Six to eight minutes first, then 12 to 14, then 20 and more. The ten-minute limit was one number, but a script held at most 32 scenes and 20 researched facts at any length, so raising the number alone would have given a thinner film. #586 has since changed both, up to 30 minutes | High that it should wait, medium on the steps |
| **Graphics and identity** | Found: graphics that earned their place said where in the series we are, or marked one point of the argument. Nothing shows that more of them hold a viewer. A channel is recognised by its point of view, its voice, its form and a few constant details. Global by default, then the brand's, then the video's, as #531 already has it | Medium |
| **Seasons and episodes** | Say it when time is part of the argument ("two seasons later"). Show a small label for two to three seconds at each jump, taken from the library and never from a model's memory. Not on every picture. This is the cheapest help a newcomer can get | High |
| **Emphasis on words** | Found: in [one study of lessons](https://sites.lifesci.ucla.edu/psych-bjorklab/wp-content/uploads/sites/13/2016/07/YueBjorkBjork2013_redundancy.pdf) (Yue, Bjork and Bjork, 2013), text identical to the narration was slightly worse than none and shortened text did better. A wider analysis (Adesope and Nesbit, 2012, known here only from papers that describe it) finds text helpful overall, less so beside moving pictures. Neither is about essays. For wide videos: no burned-in narration, a subtitle file instead, captions for the film's own quiet lines, and a few large words where the argument turns. A silence is often the stronger emphasis | Medium |
| **An early argument** | Yes: a question or a verdict that can be disputed, within about 45 seconds. Its answer waits. Answering within a minute is the fault the last video has | High on the question, medium on the delay |
| **Transitions** | A plain cut is right most of the time. Let sound lead a picture when it should make us curious, hold when a face is still changing, and go to black only for a real break. One decision for each join, after the scene plays, never a default. Dissolves and effects would not have repaired any fault found here | High |

## The proposed architecture

**One way of making a video: choose scenes, write into them, make a free draft, then record the voice.**
It runs from beginning to end without a person.
The last column is where one can step in, and never has to.

| Step | By itself | A person may |
|---|---|---|
| 1. **A premise** | A question, the best case against it, an opening and a last picture. This is where the video gets an author | Pick another, or write their own |
| 2. **Scenes** | The chosen moments are read with their neighbours and joined into stretches with a natural beginning and end | Ask for a scene, or refuse one |
| 3. **Words** | The writer gets facts it may state, each with a verified claim, and scenes it may play, which need none. It points to where a scene starts and ends, and the app copies the exact words. How much is narrated is a result, never a target | Change a line |
| 4. **One reading of the whole**, before the script is kept | After it, repairs only correct facts | Read its notes |
| 5. **A draft with the free local voice** | Checked for what can be measured, and corrected | Watch it, and say what bored, confused or moved them. The assistant turns that into changes |
| 6. **The final voice** | Recorded within the limit the person set when starting | Ask to be asked first |
| 7. **Music, rights and publishing** | Stay a person's decision, as today | |

**It is a commentary with a narrator one recognises, and its scenes have room.**
It is not a collection of scenes with a few words between them.
The film made by hand lies far on that side on purpose, to show what scenes do. It is an experiment and not a format.

**It has no length built in.**
A premise, scenes and one reading of the whole have to hold for 30 minutes as they do for six, so a longer film is planned as a whole and written in chapters by the same steps.
Shorter films come first because they show faults sooner, and nothing in the first version may assume that a film is short.

**What is not solved.**
Without a person, nothing in step 5 can tell that a film is dull: see [above](#can-a-machine-watch-and-listen-to-a-film).
An automatic film can be held to what is measurable, and its author's judgement about form has to be in the steps before it.
It stays open with [#577](https://github.com/mk-global/creatorbrio/issues/577).

Machines report what can be counted: black, a repeated line, somebody never introduced, words that do not fit.
They do not say that a film is good.

### What was compared

| Design | Idea | Judged |
|---|---|---|
| **Least change** | Keep the order. Offer whole scenes, narrow the repairs, draft with a free voice | The engineer's first choice. Its own author concluded that direction and settings alone cannot do it, and that the unit has to change |
| **Scenes first** | Choose and time all film, under narration too, before any sentence. Nine steps and a new route beside the old | The filmmaker's first choice, cut by a third. The engineer: a second pipeline built before anyone has shown that the first cannot do it |
| **Chapters** | One plan for a long film, then research and writing by chapter | Last for both. Its thinking about minute 14 is kept for later. Built now it would make a longer version of the same fault |

**The recommendation takes the engineer's route to the filmmaker's film.**
Both agree on the unit, the free draft, the narrower repairs and the shorter film first. Both also wanted a person to watch every draft, which the founder has since made optional.
They differ on the order.
The filmmaker calls words first and pictures after them the same illness in a smaller dose.
The engineer answers that this is only harmful while the words cannot be changed any more, which a free draft ends.
Whether the writer chooses scenes well once it is offered them can be tested on a separate copy at a small cost, so it should be tested and not argued.

**What this route does not cure:** pictures under narration are still chosen after the words.
A passage carried by the narrator can still look illustrated, and a film with many of them will.
If that is what viewers say, choosing the film before the words is the next step, under [#577](https://github.com/mk-global/creatorbrio/issues/577).

The choice belongs to the founder, after the film made by hand has been evaluated.
What follows was proposed for each result:

| Result | What is built |
|---|---|
| The hand-made film wins, and so does an automatic draft made from whole scenes | #583 and #584 as proposed |
| Only the hand-made film wins | #584, and choosing and timing the film before the words. A person choosing the scenes would only be a step on the way, because it cannot be the routine |
| Neither wins | Nothing. The subject and the form are thought through again |

The four faults are repaired in any case.

### Cost, time and operation

At API prices. The model calls run on the creator's Claude subscription.

| | Measured, last video, 5.6 minutes | Estimate, 6 minutes | Estimate, 20 minutes |
|---|---|---|---|
| Model calls | US$6.73 for 44 calls, 1.97 of it chapter review and repair | US$4 to 8 | US$11 to 22 |
| Time until something can be watched | The end of the run, 18 minutes of work | 10 to 20 minutes | 25 to 60 minutes |
| Final voice | 1,981 characters charged | At most the same, and much less when scenes carry the film | Up to about 6,500 characters |
| The creator's time | None planned | None needed. 25 to 40 minutes for one who watches and reacts | None needed. 1.5 to 2.5 hours for one who does |

The saving in money is small and is not the reason.
What is bought is that changing a story costs minutes instead of a new voice, for a person or for the app itself.
Rendering is not the obstacle to length.
A test film of 20 minutes with 200 cuts took 1,277 seconds, and real videos took 1.3 to 2.7 times their own length on a computer shared with other work, one of 21.5 minutes among them ([#404](https://github.com/mk-global/creatorbrio/issues/404)).
It counts for more now, because a draft is rendered again after each look ([times measured](#what-it-made)).
No new service, store, queue or index is needed.

### Proposed order

This is the order proposed before the founder's evaluation.
[What was built](#what-was-built) says what came of it.

| Now | After the gate | Later | Not at all |
|---|---|---|---|
| The gate, #578 | #583 with [#562](https://github.com/mk-global/creatorbrio/issues/562), #584 | 12 to 14 minutes by chapter, once shorter films on two subjects hold up | A model that scores or passes a film |
| The four faults: #579, #580, #581, #582 | Speech without the song beneath it, and lifting dark scenes, if the chosen form needs them, as the hand-made film does | 20 minutes and more, with [#411](https://github.com/mk-global/creatorbrio/issues/411) and [#288](https://github.com/mk-global/creatorbrio/issues/288) | Quotas for film, narration or number of scenes |
| | | The rest of [#275](https://github.com/mk-global/creatorbrio/issues/275) and [#276](https://github.com/mk-global/creatorbrio/issues/276) | Better picture search for finished sentences, more review rounds, indexing again |

### Where the six observations go

| Observation | In the research | What came of it |
|---|---|---|
| Long-form storytelling | Length, above, and [creative direction](creative-direction.md) | Up to 30 minutes in one plan and one writing call (#586). [#411](https://github.com/mk-global/creatorbrio/issues/411) and [#288](https://github.com/mk-global/creatorbrio/issues/288) stay open |
| Motion graphics and identity | Graphics and identity, above | #531 chooses them. In a video with a treatment that choice now knows the argument and its turns (#585) |
| Seasons and episodes | Seasons and episodes, above | Labels where the story moves to another episode (#587) |
| Emphasis on words | Emphasis on words, above | Through motion graphics at the turns. Marked words in captions are not built, and stay with #577 |
| An early thesis | An early argument, above | The treatment holds the question and the thesis, and the opening asks it (#585) |
| Transitions | Transitions, above | #582 for sound across a cut, and [#276](https://github.com/mk-global/creatorbrio/issues/276) for the rest |

## The film made by hand

It takes the subject of the last automatic video and its first event.
The argument, most scenes, the length and the voice differ, so a win speaks for this film and its form together, not for one change.

| | By hand | Last automatic |
|---|---|---|
| Length | 7:06 with its end card | 5:33 |
| Narrated words | 161 | 791 |
| Film heard, with its own pauses | 270 seconds | 45 seconds |
| Longest scene left whole | 64 seconds, with one cut inside | 10 seconds |
| Episodes used | 4 | 16 |
| Frozen pictures | 0 | 11 |

Three treatments were written: about six minutes led by scenes, about fifteen as a comedy, and about fourteen in five acts.
Both judges put the shortest first and the act-structured one last.
It opens on one scene, plants something small there, and ends by returning to that scene without narration, where the same thing now means something else.

**A rough cut exists.**
It was assembled outside the product with the film's voices kept and most of its music left out, a brightness lift on the dark scenes, labels at jumps in time and a free local voice as a stand-in.
Every narrated line fits its picture, no frame is black, and a speech reader could follow the mix (measured).
It has no music, and it was checked without anybody listening to it.
The founder has since watched it ([what that led to](#what-was-built)).

**How it is judged** (#578): by the founder, whose evaluation decides.
Other viewers are worth having and no work waits for them: some who love the series and some who do not know it, each seeing both films, told only to stop when they would stop.
The two groups are read apart, because a fan forgives a missing introduction and a newcomer does not mind a scene everybody knows.
The automatic film keeps its better, paid voice, so the test is unfair to the new form on purpose.
Where six or more take part, four of six who finish the new film and prefer it is a clear sign.
That shows a large difference and cannot show a small one.
After publication, the first 30 seconds, the average view, subscribers for each 1,000 views and the share who watch a second film outrank every opinion here, including this record's.

**What it does not prove:** a careful cut by hand can win where an automatic one would not. The automatic draft in #583 is a separate proof.

## What was built

The founder watched the film made by hand and found better emotional continuity than in the automatic videos, but too much of the programme and too little that is the channel's own.
The assignment that followed asks for both strengths in one video, and for mostly original narration.
That moves the centre of the proposal: the unit is not the scene that finishes, but **an argument told through events**, with the footage's own words where they do what a narrator cannot.

| Proposed here | Built | Why it differs |
|---|---|---|
| A premise, picked from a few | [An idea and a treatment](../../architecture/video-autopilot.md#the-idea-and-the-treatment) (#585): what everybody would say, what this video says instead, the best case against it, and events joined by cause, contrast or discovery | A premise alone still let the script report scenes. The treatment is direction and never a source, so every fact still rests on a verified claim |
| Whole scenes offered to the writer, no claim needed (#583) | Not built. The writer quotes words the server finds, as before, and film may play a moment | At 75 to 85% narration scenes are chosen exceptions, and the treatment already names what is worth hearing |
| A free draft, checked for what can be measured, with a person watching if they like | [The app looks at its own rendered draft](../../architecture/video-autopilot.md#watching-the-draft) (#584), mends what it finds, at most twice, and only then buys the final voice | The finding stands that no model can say whether a film is good. It can see a wrong face, a repeated point, a reveal given away early and a dead stretch, and those were the faults in the first drafts |
| Shorter films first | Eight to twelve minutes as the usual length, and one plan and one writing call up to 30 (#586) | Nothing had to be rebuilt for the longer length |
| Season and episode for a label | Episode labels (#587) | |

### Why automatic production could use so few motion graphics

When this was built, 7 of the 13 graphics in the library could be chosen automatically, none of them a title.
It was a combination, and most of it was the rules ([#589](https://github.com/mk-global/creatorbrio/issues/589)).

| Cause | What it kept out | What was done |
|---|---|---|
| Rules that refused a kind of design and not a fault | Every title that dims the film, words drawn twice for an edge, dust in the air | A graphic over film is judged by what is lost: its words and the captions, over black film, white film and any between, for as long as it is shown |
| Pictures were left to people | Two designs that show a photograph | They are given a picture of the film's own, only of somebody it cannot be mistaken for |
| Layouts at fault | Two learned titles whose words leave the safe area or leave captions no room | Left out still, and rightly |
| Nothing for the need | A part title, a question, decisive words, a jump in time | Four new designs that take the look of any brand |

Now 15 of 17 can be chosen in a wide video and 13 of 17 in a vertical one, in every brand tried.
No rule on evidence or on naming people was weakened, and three became stricter.
How many a video uses is still the editor's judgment: a graphic has to say something the film does not.

### What it made

Three different instructions were each given once and finished without anybody stepping in, and the third was given again after what it showed had been corrected.
All used a free local voice in place of the brand's, and the seasons, subjects and scripts stay private.

| | Serious essay | Light, opinionated essay | A third essay, first time | The same, after corrections |
|---|---|---|---|---|
| Length made | 10.5 minutes | 8.5 minutes | 8.5 minutes | 8.1 minutes |
| Narration, of all speech | 77% | 82% | 78% | 81% |
| Motion graphics, and episode labels | 4 and 9 | 1 and none | 3 and 8 | 4 and 8 |
| Model cost at API prices | US$24.02 | US$18.88 | US$27.28 | US$22.60 |
| Of it, chapter review and repair | US$12.18 | US$7.48 | US$13.30 | US$8.31 |
| From start to finished file | 4.0 hours | 3.3 hours | 2.5 hours | 1.5 hours |
| Of it, rendering | 2.7 hours, 4 renders | 2.6 hours, 5 renders | 1.6 hours, 4 renders | 0.7 hours, 4 renders |
| Paid narration | None | None | None | None |
| Material findings left | None | None | 1 | None |

The times come from the stored records of each run, on one computer.
The first two videos were made side by side while it did other work, and a render of each was interrupted or cancelled, so the last column is the closest to what one video takes alone.

What was learned from making them:

- The app's look at its own draft reported a second of black film in the serious essay. The scene had been measured and no black film had been chosen: a held picture was let go into it. The cause was corrected in how pictures are held (#581), and the same video rendered again shows no black before its closing fade.
- One of its looks switched the episode labels off in the light essay. Whether episodes are named is the creator's decision, so a look can no longer change it (#587).
- Reviewing and repairing chapters is the largest cost, 37 to 51% of each video, more than research and writing together. It is where a cheaper process would have to begin.
- Strict checking had taken out who people are. The third essay left a newcomer without the names and relations, because research had brought no evidence for them and nothing may be said without it. Research now looks for that evidence, and the second time everybody was introduced.
- Taking out a line that no correction settles left the lines after it pointing at nothing. Such a line now goes back to an earlier wording that a review had passed, and is taken out only when it has none.
- First reviews of the chapters found 33 material faults the first time and 15 the second, with 14 and 9 repairs.
- One request that stalled for three minutes cost a draft all its chosen pictures. It is asked once more now (#592).
- A graphic over film printed the words that the caption under it printed as well, every time it was looked at. The caption now gives way in the picture and stays in the subtitle files (#595).
- The dark pictures its last look complained of are as dark in the source, measured on the same frame, so nothing was changed.
- It still listed faults it could not settle, such as a name said over the wrong face for a second, and used one plain text card where film would have said more. Both stay with [#577](https://github.com/mk-global/creatorbrio/issues/577).
- The serious essay did not watch itself a last time, because too little of its budget was left, and said so.

**Left out on purpose:** a separate agent for each craft, a score that passes or fails a video, a quota for narration, and any step that waits for a person.

## Risks

- **Rights.** Two thirds of the hand-made film is the series' own sound, against 14%. Claims are likelier, a song in a scene has a second owner, and YouTube names no safe length. A narrator who says what to look for and then uses it is both the better film and the better defence. A private upload shows which claims arise.
- **Sameness.** [YouTube's rule](https://support.google.com/youtube/answer/1311392?hl=en) against "generic or repetitive content" judges a whole channel, and it describes what a fixed template would make. This is the strongest reason not to turn these findings into quotas.
- **No author.** 161 words may be too few to be remembered by. If viewers praise the clips and cannot say what the film argued, the narrated form is the next one to try.
- **Nobody watches a routine video before it is finished.** That is the aim, so the form has to be right before the draft, and a dull film will not be noticed by the app.

## Accepted decisions

- On 2026-12-28 the founder approved up to 40 requests to Google's model for watching public reference videos, with nothing about this product, its footage or its scripts in them. 24 were used, failures included.
- From the assignment: no production work, no paid narration, no change to a live video and no new indexing in this ticket.
- From before: a basis for third-party material is recorded once for each collection, and no copyrighted commercial music is used (F2 on [#398](https://github.com/mk-global/creatorbrio/issues/398), 2026-12-14).

**The founder's direction of 2026-12-28, after reading this assessment:**

- The four faults are repaired now, whatever form is chosen.
- The film made by hand is an experiment and not an approved format. The aim is storytelling led by scenes with strong commentary of its own and a narrator one recognises, and not mainly a collection of television footage.
- Watching and reacting stays optional. A routine video must not need 25 to 40 minutes of a person's supervision.
- The architecture must be able to hold videos of 20 to 30 minutes. Trying shorter ones first is right, a permanent limit is not.
- Viewers are people who already love a series as well as people who do not know it, and a test with viewers is never a condition for engineering.
- The work on machines that watch and listen is kept, with what is unproven.
- The six observations stay in the research and in the plan.
- The larger change of architecture does not begin before the film made by hand has been evaluated.

**The founder's direction of 2026-12-28, after watching the film made by hand:**

- The evaluation is finished, and the improved way of making videos is to be built, shipped and installed without waiting for a test with viewers.
- Long stretches of a programme's own dialogue are not the default for publishing. For the entertainment channel about 75 to 85% of a video is original narration, with chosen dialogue and room for silence. It is a preference that can be changed, and never a quota or a promise about copyright.
- How much of a source is used stays visible to the creator.
- Eight to twelve minutes first, and 15 to 30 without building the process again.
- A complete first version is made on request. No step has to be approved by a person, and changes are made in conversation afterwards.
- Drafts are made cheaply, and the configured brand voice is kept for the finished video.

## Changes this record makes

- [Creative direction](creative-direction.md) said that videos over ten minutes are held back by a renderer sized for ten.
  That is corrected there: the limit was in how a script is researched and written, and #586 has since raised it to 30 minutes.
- No product behaviour, prompt, playbook or default is changed.

## Tried and left out

- **More scene time as a rule.** Widely viewed videos narrate 88 to 94% (machine).
- **A model as the film's audience.** In a [2026 benchmark](https://arxiv.org/pdf/2609.35143) a panel of models agrees with most editors about a single edit barely more often than chance would (kappa 0.15; one editor against the others reaches 0.14), although it ranks whole systems well.
- **A local audio model as a listener,** for now: it invented music and mistook speakers ([what was tried and what is unproven](#can-a-machine-watch-and-listen-to-a-film)).
- **Watching on YouTube through an unattended browser.** The site refused it, and that was not worked around.
- **Longer limits for quotations alone.** In the last video no quoted scene had more than one line, so the limits were never reached. What the writer is offered comes first.
- **The better comedy treatment.** Its opening is the best five minutes written here, its rule stops holding after ten, and it is the candidate for a second film.

## Verification

The architectures and the film were each challenged by readers who had not written them, and their corrections are in the text above.
The film's list of cuts was checked edit by edit against the footage by a second reader, who corrected three real mistakes.
The limits, the repair of a kept script, the single-frame check and the way sound is mixed were read again in the source for this record.
The independent acceptance is the audit and review of the pull request that adds it.

## Limits

- None of these findings comes from listening. The founder has watched the film made by hand, no other viewer has been tested, nobody has listened to the four automatic videos, and the thresholds are choices. ([#578](https://github.com/mk-global/creatorbrio/issues/578))
- The reference videos are a small, chosen set. Ten requested ones could not be watched by the model, among them one from The Take; six of the videos were studied by transcript only, or by transcript and stills of the first minute. ([#578](https://github.com/mk-global/creatorbrio/issues/578))
- Events, retelling and interpretation were counted by one reader at a time, and two readers of the same video differed widely. ([#577](https://github.com/mk-global/creatorbrio/issues/577))
- The first estimates of cost and time were for the proposed way; what four videos of 8 to 10.5 minutes took is in [the table](#what-it-made), on one computer. One of 21.5 minutes was written and rendered as a draft and then stopped, so no video of 20 minutes or more has been finished this way. ([#577](https://github.com/mk-global/creatorbrio/issues/577))
- The subtitles printed inside some source files differ from the library's transcript in lines that matter, so a quotation can be slightly wrong. ([#549](https://github.com/mk-global/creatorbrio/issues/549))
- Preview of a long video, and memory while rendering one, are not settled. ([#411](https://github.com/mk-global/creatorbrio/issues/411))

## Reference videos

The nine videos in the table were given whole to Google's `gemini-helium` at their public addresses, with one fixed list of questions about argument, structure, sound, pictures and endings.
Four Blue Horn videos and four others were read as complete transcripts, two of which are also in the table.
Some of the videos studied are not named, because naming them would name our subject.

## Left out of this record

- The three videos, their scripts, subject and brand; the rough cut, its cut list and the two other treatments; and the names of some of the videos studied. They are private or would identify what is.
- The audits, reference studies, designs, challenges and model answers in full, which quote that material.
- The founder's four messages of 2026-12-28, for the same reason.
  Each is kept as it was received, and what it asks is stated here in general terms.

  | Message | SHA-256 |
  |---|---|
  | The brief | `0681574106159a3a4434f575d1c07ac2b1e853f035e38f4e82fbdb661c3e52d6` |
  | After reading the assessment | `48131832e7eca723f55ce231d14d8561b2b55112c8ce5e35915caf4b1218ce16` |
  | After watching the film made by hand | `6039414ad1f931687b6e605ff26818ab391b6651f77b4b32db53c858eca85088` |
  | On motion graphics | `5dde3bc18c4427cff2ebf6ec52fd4a971ad8738054e1c913a4528a74b2ed3e29` |

- The channel pages behind the subscriber figures, the listening model's answers and the short programs that asked it.
- The questions given to the watching model, SHA-256 `01b294f85ba1aaba8d09365626ea7d2d545f261a20fb719e444998165657d0d7`.

All of it is kept by the repository's maintainer in this initiative's private folder, outside every repository.
Each file has a checksum, except those of an early trial of the treatment.
No original report is copied into this record, so there is none to compare with it.
**Missing:** the instructions given to the readers, judges, filmmakers and designers were not kept as files of their own.
They exist only in the working session's private transcript, which has no checksum and may not be kept.
Their answers are kept.

## Starting again

Start with what the founder and any viewers said (#578), not with this record's opinions.
Then take the newest automatic video and count four things: how many scenes finish, how long two people speak to each other, how many of the chosen moments reached the writer, and whether a newcomer is told who everybody is.
Watch it once without stopping before measuring anything else.

These conclusions stop holding when strangers finish the present form as readily as the hand-made one, when a model that sees and hears a whole film agrees with people about a single edit, when the final voice can be changed at no cost, or when a published film's audience contradicts them.
