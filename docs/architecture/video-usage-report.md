# Video usage report

The Export panel's **What this video is made of** says how a video's time is shared between the narrator, the film and original work (#514).
It is measured on the compiled render plan of the current revision, the same plan the export renders, so an edit changes it at once and nothing is bought or rendered.

It is a description and a creative aid.
It gives no score, no opinion on copyright or fair use, and no warning, and it never stops an export.
The rights a collection records are shown under the numbers, apart from them, and are unchanged by them ([video-rendering.md](video-rendering.md)).

## Where it is

| Part | Where |
|---|---|
| The measurement, a pure function | `src/lib/video/usage/`: `measure.ts`, `passages.ts`, `suggest.ts`, `report.ts` |
| Where a media came from | `src/lib/video/usage/origin.ts` |
| Names and transcripts read for it | `src/lib/video/usage/read.ts` |
| The route, for a person only | `GET /api/video/productions/:id/usage`, `src/lib/video/production/api/usage-handlers.ts` |
| The panel | `src/components/studio/Usage*.tsx` |

The preview, the render request and this route compile through one function, `compileForExport()`, so they cannot describe different videos.
Only the transcripts of film that is heard in this video are read, never a whole collection.
A revision that cannot be exported answers with the compiler's issues, as the preview does.

## What counts as film

A media is told apart by what the registry and the production record, in this order (`originOf`):

| Kind | Rule |
|---|---|
| Narration | CreatorBrio's narration generator made it |
| Original graphics | CreatorBrio's brand background generator made it |
| Unknown | Any other generated media |
| Film | It is in a source library collection |
| Film | Automatic production named it as footage it took (`Quoted footage N`, `Source footage N`) |
| Film | A script line quotes it, in a `hybrid` production; in a `footage` production those lines are the person's own recording |
| Narration | The production uses it with the role `narration` |
| Own or licensed | Its importer answers for it (`person-supplied`) |
| Unknown | Anything else, and the panel says so |

A film imported on its own, in no collection, is counted as the person's own, because nothing recorded says otherwise.
Put it in a collection to have it counted as film.

## Sound

Every frame, asked at its middle, is exactly one of these, the first that applies:

1. **Narrator**: a word of a narration is being said, and it can be heard.
2. **The film's own words**: a word of the film's transcript is being said, and it can be heard.
3. **Other sound from the film**: the film can be heard and nobody in its transcript is speaking.
4. **Music, effects and your own sound**: anything else that can be heard, sound of unknown origin included.
5. **No speech or other sound**: none of the above.

**Without speech, in all** is the last three together, and is what a playbook's breathing room is compared with.

- A sound is heard while its gain is at least -50 dB: its level, fades and ducking together.
  Film muted under narration is at -96 dB, and ducked music is far above -50 dB.
  This is the gain the edit gives a sound, not how loud the recording itself is.
- A gap of less than 0.7 s between two words is part of the speech, and a longer one is a pause.
  Gaps are read in the recording's own time, so splitting a clip changes nothing.
  A pause between two clips is always a pause.
- The narrator speaking over the film's words is counted once, as the narrator, and the overlap is shown on its own line.
- Nothing listens for words in your own sound, music and voiceovers alike, so where it plays without the narrator or the film's words the time counts as without speech, as an estimate, with a note that names it.
- A narration that pauses adds no other sound, so its pauses are quiet unless something else plays.

**Measured or estimated.**
Narration takes and film heard by speech recognition have a time for every word, and are measured.
A time that says "about" is an estimate:

- film with no transcript is all counted as other sound from the film;
- a subtitle's words are spread over the time it is on screen, so their edges are approximate;
- a narration without word times is counted whole;
- time without speech in which your own sound plays may hold words.

## Picture

Every frame is exactly one of these, by the frontmost picture:

1. **The film, with its own words**: film is moving, the sound counted for this frame is its own words, and the two are within a second of each other.
2. **The film, moving without its words**: all other moving film, usually muted under narration.
3. **Still frames of the film**: a held frame, or an image in a collection.
4. **Original cards and drawings**: the brand background, with or without a title, or a title or lower third with no picture under it.
5. **Other original or licensed pictures**: the person's own media, moving or still.
6. **Pictures of unknown origin**.
7. **Black**.

**From the film, in all** is the first three together.

- Captions, lower thirds and title cards over film leave it counted as film.
- A cropped or moving still is still a still of the film.
- A motion graphic whose ground hides the film ([video-motion-graphics.md](video-motion-graphics.md)) is an original drawing, unless it shows a frame or a picture that belongs to the film: then it is a still of the film.
  One that leaves the film in view, such as a label, changes nothing.
- A picture that may be partly transparent, such as a logo, does not hide the film under it, and the numbers then say they are estimates.
  The background CreatorBrio draws always fills the frame, so it does hide the film.
- Where clips overlap, only the one in front is counted.

## Passages and quotations

A passage is a stretch of one film that runs on, however it is cut.
Two neighbouring clips are one passage when the film jumps by no more than a second between them, so a split, a small trim or a pause on the frame the motion stopped at does not start a new one.
Something else on screen for up to half a second, other film included, does not end a passage, and a pause of up to two seconds does not end a quotation.

**Different footage** counts each moment of a film once, however often it is shown, and a held frame as one frame.

## Aims

The aims are the video's own copy of its playbook's mix ([video-playbook.md](video-playbook.md)), in percents.
A brand's numbers are changed under **Brands**, and those of one video when it is started.
A video with no mix, or with no film in it, shows no aims.

## Suggestions

At most six, each with what was seen, what could be done and a button that pauses the player, goes there and selects the clip:

| Suggestion | When |
|---|---|
| A long quotation | Over 15 s, or over 8 s and more than twice the usual length of at least two others; it points at the end of a sentence, so stopping there cuts no line |
| A repeated moment | At least a second of the same film is shown again, or the same frame is held again |
| A long stretch of film | Over 60 s with no card, graphic or other picture |
| An aim missed by a wide margin | The kind that is most over its aim, by 10 points or more, for sound and for picture |

They are choices to look at, not faults.
These limits are constants at the top of `suggest.ts`, `passages.ts`, `measure.ts` and `report.ts`.

## Examples

**Five minutes, 85, 10 and 5.**
Narration says words for 255 s, one clip of the film says its own for 30 s, and for 15 s nobody speaks.
Sound: 255 s narrator (85%), 30 s the film's own words (10%), 15 s without speech (5%).
Shortening the narration by 15 s in the timeline makes that 240, 30 and 30 s.

**Muted film under narration.**
One minute of narration over one minute of film at -96 dB.
Sound: 60 s narrator, and none of the film's words.
Picture: 60 s of the film moving without its words, so 100% from the film.

**A hold inside a passage.**
Film plays from 0:00 to 0:10, holds that last frame for 5 s, then plays on for 10 s.
That is one passage of 25 s, 20 s of moving film and 5 s of stills, from 20 s of different footage.

**The same shot twice.**
Film from 1:40 to 1:50 is shown at the start, and its last six seconds again after a card.
Two passages and 16 s on screen, from 10 s of different footage, with a suggestion at the second one.

## Tests

- `tests/usage-report.test.ts`: the arithmetic on timings whose answer is known.
- `tests/usage-api.test.ts`: the route, its authority, the transcripts it reads and the rights beside the numbers.
- `tests/usage-panel.test.ts`: the panel rendered in each of its states.
