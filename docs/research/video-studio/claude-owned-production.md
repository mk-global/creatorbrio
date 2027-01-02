# One Claude session owns the video

Recorded 2027-01-01 for [#622](https://github.com/mk-global/creatorbrio/issues/622), begun on `feat/creative-direction` at `b374958d` and finished on `main` at `b93cb68d`, which holds that work ([#615](https://github.com/mk-global/creatorbrio/issues/615)) and the session engine it shares ([#634](https://github.com/mk-global/creatorbrio/issues/634)).

The question: how should the Video Studio be built so that Claude is its filmmaker, with everything the studio can do as its tools?

> **Status.** Built and tested as software.
> No video was made with it, on the founder's instruction: the founder makes and judges the first one in the app.
> Nothing here says that its videos are better.

How it works now is in [Claude makes the video](../../architecture/video-director.md). This record is why.

**Objectives.** Replace the way new videos are made, keep what the studio does well, and let a person work with Claude in the app as they would outside it.
**Scope.** Making and editing videos: architecture, server, Studio pages, tests.
**Not in scope.** Making any video, narration, music, thumbnail or picture; removing automatic production.
**Tickets.** #622 is the whole of it. [#642](https://github.com/mk-global/creatorbrio/issues/642) is its successor and delivers it: the two rounds of repair of #622 were spent, and the founder approved one more with the change described under [laying a part again](#laying-a-part-again-was-given-up). What it leaves open is [#621](https://github.com/mk-global/creatorbrio/issues/621) (real videos and their comparison), [#624](https://github.com/mk-global/creatorbrio/issues/624) (removing automatic production), [#625](https://github.com/mk-global/creatorbrio/issues/625) (a video without the web) and [#628](https://github.com/mk-global/creatorbrio/issues/628) (the most one video may use).

**Earlier records this one starts from:** the assessment of 2027-01-01 (#620, its record not merged when this was written), [videos worth finishing](videos-worth-finishing.md) (#576), [creative direction](creative-direction.md) (#553) and [autonomous video production](autonomous-video-production.md) (#272).

## The answer in short

1. **Give the video one owner.** Not a better order of calls: no order. One session reads, looks, writes, cuts, watches and changes its mind.
2. **Give it tools, not summaries.** What a call can know is otherwise fixed by whoever wrote the call.
3. **Keep the timeline as the only truth.** Then a person can edit, undo and export as they always could, while Claude works.
4. **Let checks speak and never act.** A repair nobody decided is how a video loses its author.
5. **Keep every protection that is not about taste:** spending, privacy, evidence, what is the person's.

## What was known before

Measured in #620 on stored records of two automatic runs, and not measured again here.

| Finding | What it led to here |
|---|---|
| 97 calls made one video, and 81 of them checked something | Checks are one tool, used when there is something to check, and a critic is asked by the one who owns the work |
| No call that planned, wrote or chose footage saw a picture | `look_at_film`, `watch`, `preview_graphic` |
| One call read at most 120,000 characters; 57 of 115 chosen moments were never read | Nothing is preloaded. Any part of any film can be read when it is wanted |
| A finding could change only what a closed list allowed | The one who made it changes anything |
| About 21,500 words of instructions in some 35 prompts | One prompt of about 600 words, and advice that is asked for |
| One session with tools made a film in about 75 calls | The evidence that this is worth building. It is one film |

## What was decided

| Decision | Instead of | Why |
|---|---|---|
| The installed Claude CLI, one session a video | Calls to the API with our own loop | It has context management, resuming, web search and the person's plan. Our loop would be a second-rate copy, paid by key |
| Tools over a local connection to the running app | Letting Claude use a shell with the app's routes, as the slide designer does | A session that reads pages and subtitles from anywhere must not hold a shell |
| Every change is a change set of the production, kept at once | A draft of Claude's own, handed over at the end | The person sees and edits the real video all along, and every step can be undone |
| Parts of beats, laid on ordinary clips, for as long as only Claude changed them | Giving Claude only the timeline's operations | One line of narration with its pictures is some twenty operations with frame numbers. Claude should think in lines and pictures. The operations are there for the rest |
| Each line of narration is a take of its own | One take for each scene | A changed line costs that line, and a cut stays on its word |
| A person's clip is protected in one place, and only their own words open it | Trusting the prompt | A prompt is a request. Who changed what must hold when Claude is wrong |
| A rule is a sentence with a strength, and a figure if it has one | Fields for each preference | Brands differ in what they care about, and a field is a limit somebody chose for them |
| Length left to Claude, if the person likes | A length always | A number nobody cares about makes padding |
| One conversation, on the video's page and in the editor | A page for progress and an assistant that forgets | It is the same Claude, who knows why the cut is as it is |
| The old way stays for videos made with it | Moving them over, or deleting it | Those videos are laid out again by its code whenever they change |

## Tried and left out

- **Keeping the old steps as tools** ("write a script", "choose the footage"). It would have put the same chain behind another door.
- **Several agents with roles.** The published results read for #620 favour one agent with tools and its own view of the result. The critic is the exception, because it is useful for not having made the video.
- **A plan document that Claude must fill in first.** Its notebook is free text. What it decided is in the video.
- **Stopping for approval of a treatment or a script.** The founder asked not to be a mandatory step. Claude can ask, and goes on with what does not depend on the answer.
- **A default balance of narration and footage.** The start screen sent one that nobody had chosen, and Claude would have read it as a wish. It now says "Claude decides" until the person chooses.
- **Blank timelines as footage only.** They could never be narrated, so Claude could not have helped with one. New ones can be. Older ones cannot, and it says so.

## What was found while building

- The CLI gives up on a tool after about a minute without a first byte, so an answer begins at once and is kept open.
- The CLI writes an answer that is too long for it to a file, which this session could not read, so the tool says how long its answers may be.
- The cost the CLI reports goes on counting when a session is resumed. Adding it up again each time would have charged the person's allowance several times.
- A draft of a stretch is not normalised as an export is, and was refused for its loudness by the check of exports.

## What an independent review of the first version found

Four reviewers who had not built it read it before it was finished: one for editing, one for the work and its money, one as the filmmaker who would use the tools, one as the creator who would use the page.
They found it did what was decided, and that much of it broke as soon as two were editing.

| Found | Now |
|---|---|
| A part written again laid a second copy of a clip the person had moved, filled the gap of one they had trimmed, and brought back one they had deleted | A part they changed is not laid again |
| Recording the final voice lost every finer adjustment made before it | The voice is laid in place, and nothing else is laid again |
| A change made in the minute Claude was preparing a part was overwritten | Refused, and Claude looks again |
| A take that was paid for and came back unusable was bought again at each try | Never asked for twice |
| What a stretch had used was forgotten when it was stopped or the server ended | Kept with every answer |
| A message that reached a broken connection counted as read | It waits until Claude has answered after it |
| A few words out of a sentence of the person's could allow a change they had not asked for | Whole sentences only |
| A finding once answered stayed answered when it became worse | The answer holds for what was found |
| A must without a figure was never asked about | Asked once, and answered where the person can read it |
| The thumbnail library, the creator's pictures, kept versions and lessons were out of reach | Tools of their own |
| Claude could not help with a video made by hand that had no footage | It can choose some |
| The footage screen still limited a choice to what one call of automatic production reads | It opens with every film that is ready |

Writing the tests for these found three more: a video waiting for the plan never went on when the limit had passed already, the version a finished video leaves behind was never kept because its name was refused without a word, and other pictures over film without sound failed without saying why.

A fifth reviewer then read the repairs, and found that the first of them was made in the wrong place.
A clip the person had touched was kept at its moment while the words around it moved, so a longer line, or the final voice, left their picture under the wrong sentence and cut the words beside it.
An undo could be reversed by the next revision, because the version written last was taken for the one on the timeline.
And permission to replace one clip gave up all of theirs in the part.
Now a change belongs to the thing it was made on, the timeline says which version it holds, and permission names what it is for.

A sixth reviewer read only that repair, and found ten more, three of them serious.
An ordinary cut in the Studio, a caption split in two or a frame held, could leave clips that would lie over each other, and then no revision of the part and no final voice was accepted any more.
Each of those had an answer of its own, and answering them one by one would have left the next one to be found.
So the last step of laying parts became one rule that always gave every clip a place, and the test for it did not list cases: it cut parts at random with the Studio's own edits, had Claude lay them again, and asked that nothing was refused and nothing of the person's went without a word.

It also asked whether the CLI's own limit counts a resumed session from its beginning, which would have stopped long videos at once.
Measured with CLI 2.1.358 in four calls without tools, for US$0.01: the cost it reports goes on counting, and the limit does not.
A stretch given a third of what the session had used went through, and one given less than it needed itself was stopped.

Last, the browser tests were run again with a real browser, because a run without one had skipped them, and every screen was looked at from 1440 down to 390 pixels wide.
That found what no reading had.
The conversation with Claude waited for an answer about automatic production, and did not appear when that answer failed.
A turn that ended without a word said nothing to the person who was waiting.
And a video that had used its allowance told them to press a button that was off.

The audit before shipping passed it, and found two more things worth holding it back for.
A clip or a line of the person's was no longer protected after Claude had changed it once as they asked, outside the parts where that was kept.
And help with a video made by hand began with an allowance of paid narration that nobody had been shown.
Both were mended, with a stretch that could have run on into paid usage of the plan.

The next audit passed the repair, and two of its three reviewers showed that it was made in the wrong place.
Whose a clip is was now written down twice, once with each part and once beside them, and everything that failed was known to one of the two and not to the other.
The worst of it bought the final narration and then refused to lay it.
So there is one record now, which every tool asks, and nothing else says whose a thing is.
The random test had missed it because its two voices spoke at the same pace and Claude never changed anything of the person's in it.
With both put right it found one more fault by itself, a fade longer than the clip it was on, and then none in 250 videos at three paces.

The third audit refused it.
Something the person took out was kept under the name its clip would have had, and when Claude added a line, another clip got that name.
A picture they had cut to 50 frames became one of 7, and a line they had taken out came back.
The random test had passed 250 videos because it always laid the same lines in the same places: it repeated what its author had thought of.
The reviewer's own, which moved lines, held frames and undid, broke it within minutes, and now is part of ours.
Ours found two more once it could do the same: a line said over another because its part came first, and a caption that had given way and was then told as taken out by the person.
Three things had been taken for each other: what the person changed, what only moved along with it, and what had given way for want of room.
Each is told apart now, and the final narration is paid for only after laying it was tried.

The fourth audit refused it too.
Where a part begins had been taken from where most of its clips had moved, so a person who swapped two lines, or held a frame, moved the whole part: three seconds of black, or a line spoken over their quotation.
A narrator they had moved counted as Claude's again, and the last words of a recording they had cut were heard twice.
It also found that a conversation the CLI had lost was told to the person as not being signed in, and was never begun again.
The repair was refused by two of three reviewers: where nothing of a part had stayed, its beginning was still a guess, and the random test left out exactly those videos.

What each audit found, in short:

| Audit | In keeping a person's change when a part is laid again | Elsewhere |
|---|---|---|
| First | A change made for them by Claude no longer counted as theirs | Paid narration nobody had been shown; a stretch that could run on into paid usage of the plan |
| Second | Two records of whose a thing is, and a final voice bought and then refused | A start over HTTP that was given paid narration nobody asked for; music added while Claude worked, which it could not see; a used-up allowance that told the person to allow more than they can ([#628](https://github.com/mk-global/creatorbrio/issues/628)) |
| Third | What they took out was known by a name another clip could get | |
| Fourth, and the audit of its repair | Where a part begins; whose a moved clip is; words of a cut recording heard twice or left behind | A lost conversation told as not signed in; rules that refused joined letters and emoji, and were lost on Back |

## Laying a part again was given up

The left column is one fault in many forms.
Laying a part again over somebody's changes means to guess, for each thing, what it was made on, where that is now, and whose it is.
Each repair made the guess better, and each review found a case where it was wrong.

On 2027-01-02 the founder approved doing without it ([#642](https://github.com/mk-global/creatorbrio/issues/642)): **Claude lays a part freely until a person has changed something in it, and from then on edits its clips.**

| Weighed | Why not |
|---|---|
| Repair the guess once more | Four audits had shown where that leads |
| Ask the person before each such change | They would be asked all the time, for something they cannot judge |
| Let Claude lay the part again and say what it lost | It is the person's work that is lost |

What it costs: in such a part Claude works with clips and moments, and not with lines and the pictures on their words.
It was given steps for what is tedious by hand, to say a line in other words, to say a new one and to make room, and its changes are now judged by what comes out and not step by step, so it can take one thing away and put another there.

The video's own voice could not be left to that, because it replaces every recording.
It is laid in place now, each word set against the same word of the draft, and everything else goes along with its moment.
Order never changes, so nothing has to be made room for, and nothing has to be known about whose a clip is.
This replaced both the merging and the rule that gave every clip a place.

Measured before it was kept, on videos without any real footage: pictures cut on words, recordings cut in two and moved apart, holds inside and at the edges of quotations, two lines or two shots swapped, the first line of an opening taken out and the rest pulled forward, and a video of sixteen minutes in which a person had changed every part.
Each is a test now.
In the random test a person's edits go before everything Claude does, and it found three faults before any reviewer saw them: captions made anew over ones somebody had moved, a word won or lost where a recording was cut close to it, and a line left in the draft voice, and told as recorded, because another part said the same.

The audit of #642, by three reviewers, passed without a fault that blocks it, and found that the rule holds: no part a person changed was laid again without their words.
It found four faults of the new step all the same, each measured: shots a frame long or a line put in another's pause made it refuse after paying; captions a person had made went with a line they had worded; pictures came in up to 1.4 seconds off their words when the draft had been silent; and a pause was lost, with the level set after it, where the voice left no quiet.
The cause was one: it replaced whole lines where it should have followed the pieces on the timeline.
The random test had passed 480 videos over them, because its two voices differed by one constant pace, a draft was always spoken, no line had a pause and nobody worded one.
It has all of these now and found one more fault at once, a word heard twice beside a cut.

The audit of that repair passed too, and two reviewers found again what the random test could not see: a line that only gained words kept its old captions, a pause Claude asked to take out stayed, and a cut at the first sound of a word moved pictures off theirs when a voice leaves no time between words.
The first two were made by the repair itself.
The random test now compares lines people worded, has such a voice, cuts at words and lets Claude say lines again, and it found two more at once: captions moved away from a line went on showing its old words untold, and a line nobody had spoken, whose captions lay on another line, could not be laid.
How many videos it has cut since without a fault is in the pull request.

**What this teaches.** The first version was tested with one author at a time, and each of its parts was right.
Nearly everything that was wrong lay between two authors, or between an action and the record of it.
A random test is as good as what it may do: ask what it never does before believing that it finds nothing.
And a rule that keeps somebody's change has to say what the change was made on, or it keeps the wrong thing.
Where two people can do anything in any order, a list of cases is never finished: what must always hold is worth more, and so is a test that looks for what breaks it.
And when one mechanism fails review after review, the next question is whether it has to exist.

## What remains, and why

| Still a limit | Why |
|---|---|
| The engine admits what a production may be: known clip kinds, no overlap on a track, media with rights | The editor, the preview and the export depend on it |
| A quotation must be found in the film or page it is from | An invented quotation is the one mistake that cannot be edited away |
| Library animations are data and not code | They are drawn in the same document as the preview, and must not be able to act |
| An allowance, and the plan only | It is the person's money |
| No shell and no files | It reads text from strangers |
| Claude cannot hear | No model it has can. It is given words and loudness |
| What it knows could leave through an address it is talked into reading | It needs the web to research. It has no secrets to lose, and what it does know is in the [limits](../../architecture/video-director.md#limits). [#625](https://github.com/mk-global/creatorbrio/issues/625) |

## What was removed

Of the way a new video is made: the fixed order of steps, the fixed amount of reading, the lists of allowed repairs, automatic repairs, the gates between steps, the limit to three looks, and the split into a progress page and an assistant that did not know how the video came about.

Of the code: nothing yet.
Automatic production is about 23,000 lines and stays while videos depend on it.
What replaces it for new videos is about 6,300 lines with its page, beside the engine it shares with [conversations in the app](../../architecture/conversations.md), because the library, the voice, the change sets and the renderer were there already and are used as they are.
It can be removed when no video needs it, and that is a decision of its own ([#624](https://github.com/mk-global/creatorbrio/issues/624)).

## Verification

- A scripted stand-in for Claude makes a video through the real tools, answers a finding, goes back on an earlier decision, is stopped, is interrupted and goes on, in the built app and below it, with no step of automatic production involved.
- It shows that Claude **can** do these things. It does not show that it will do them well.
- The installed CLI was connected to the tool connection once by hand, with a made-up tool and no video: it found the tools, called one, and remembered the answer when the session was resumed. It used US$0.09 of the plan at API prices.
- Media in the tests are flat pictures and tones. No voice service was called.
- The independent acceptance of this record is the audit and review of its pull request.

**Not verified:** a real video from beginning to end; a session of hours; a real plan limit; a library of many seasons; how a narrator's voice sounds; whether the videos are good.
All of these wait for the founder's first videos ([#621](https://github.com/mk-global/creatorbrio/issues/621)).

## Left out of this record

The founder's message of 2027-01-01 that asked for this is private and is kept by the repository's maintainer outside every repository.
SHA-256: `d3329bdf884c1a63c62a17b28dfc94ea2a53b261c4406e03edf7de71558e1dda`.

**Missing:** the working notes of the session that built this exist only in its private transcript, which has no checksum and may not be kept.

## Starting again

Start with the founder's first video made this way, and what they said of it.
Then read three things of its record: what Claude looked at before it wrote, what it changed after it had watched its own draft, and what the person had to ask for twice.

These conclusions stop holding when videos made this way are weaker than those of automatic production on the same briefs, when sessions of real length lose their thread, or when a person finds themselves making the decisions Claude was given.
