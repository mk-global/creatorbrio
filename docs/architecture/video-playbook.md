# Video Playbook

A brand's Video Playbook (#512) is how its videos tell a story, in the creator's words.
A new video starts from it, so a short topic is enough.
What good commentary does, and why, is in the [storytelling guide](../research/video-studio/storytelling-guide.md); its [starter playbook](../research/video-studio/starter-playbook.md) is what the Brands screen offers to fill the gaps with.

## Three things kept apart

- **The brand** is a creative identity: its look, its narrator and its playbook (`data/brands.json`).
- **A collection** is source material with its rights (`data/video-media/`). It says nothing about how to tell a story.
- **A production** is one video. It keeps its own copy of the brand's voice and playbook, so changing the brand never changes it. The creator can move a video to the brand's current voice from its run panel.

## What comes first

For every reader of a video's brief:

1. what the creator asked of this video: the direction, a choice in the panel, an edit in the editor;
2. the brand's playbook and voice;
3. for motion graphics only, what two of the brand's videos taught ([below](#what-two-videos-teach));
4. CreatorBrio's defaults.

A browser remembers the last platform, length and brand.
What it remembers is never put over what a brand says now (`startingChoices` in `creation-prefs.ts`): a brand's own balance, in numbers or in its words about dialogue or pictures, is where the balance starts, and narration turned off earlier stays off only for that brand, while the brand has not changed since.

## What it holds

`src/types/playbook.ts` is the shape and `src/lib/video-playbook.ts` its rules, one set for the form, the brand's routes and the production's admission.
Every part is optional.

- **Written parts**, at most 600 characters each (2,000 for the lines the creator likes): audience, personality, language, story, openings, tone, humor, endings, original dialogue, pacing, pictures, transitions and effects (`editing`, #615), captions, what to avoid, and example lines.
- **Mix**: seconds of dialogue and of breathing room in a five-minute video, the rest being narration, scaled to each video's length (`mixFor`).
  With it, optionally, what is on screen (`mix.pictures`, #514): five whole percents that add up to 100, for the film with its own words (`dialogue`), the film moving with the sound off (`moving`), still frames of the film (`stills`), original cards and drawings (`graphics`) and other original or licensed pictures (`other`).
  Both are preferences, never quotas.
- **Music** (`music`, #559): a file of the media library, by its content, and how present it is.
  A new video has it under its narrator from the first pass ([Music](video-autopilot.md#music)); no model is told of it.
  A brand saved before the picture shares has none until the creator fills them in; **Use the starting values** on the Brands screen puts the starter's there.
- **Motion graphics** (`graphics`, #531): how the graphics automatic production chooses for the brand's videos are, each part optional.
  `energy` (`calm`, `medium`, `high`, or `any` for none) is advice to the editor that chooses them.
  `pace` (`slower`, `as-designed`, `faster`) and `size` (`smaller`, `as-designed`, `larger`, only for graphics that leave the film in view) change the graphic in the video, and a kind that is `never` is never chosen; the server applies these three itself.
  Colours and fonts are not part of it, because a graphic takes the brand's own ([Chosen automatically](video-motion-graphics.md#chosen-automatically)).
- **Rules** (`rules`, #622): at most 40 sentences of at most 400 characters, each **Must**, **Prefer** or **Idea**, with an optional figure that is measured on the finished video ([Rules](video-director.md#rules)).
  They are given to Claude with a new video and are not part of the production's copy of the playbook, so automatic production never reads them.
  A video can have rules of its own beside them, which never change the brand.
  A version of CreatorBrio from before #622 refuses to start a video for a brand that has rules, so take them out before going back to one.
- **Lessons**: up to 30 notes the creator chose to keep, each with an optional example.
- **Channel name and link**: for the creator's reference.
  The link is never opened and is not copied into a video.

The narrator is not part of it: the voice, its model and its usual tone are the brand's [narration default](video-narration.md#configuration).
A playbook never holds a key, and the carousel design agent never reads it.

## How it reaches a video

A video [Claude makes](video-director.md) has the same copy, and Claude reads all of it with `studio_overview`, as preferences beside the rules.
What follows is how automatic production reads it.

1. `POST /api/video/autopilot` copies the brand's playbook, lessons included, into the new production's `brief.playbook` (`playbookSnapshot`).
   Where the brand says nothing about its motion graphics, the copy also holds what its videos taught (`withLearned`).
   `playbook: false`, the panel's switch, leaves all of it out of that video.
   The instruction stays exactly what the creator wrote, because topic research searches the web from it.
   `mix` replaces the whole mix in that copy, for this video only (#514); a video without a playbook gets one that holds only the mix.
2. The copy is admitted with the document (schema 7, schema 10 for the picture shares, and schema 15 for the motion graphics) and no operation can change it.
3. The researcher of a video made from footage reads it to choose what to look for, the story editor, the chapter critic and the repairer to judge and repair by it (#515), and the fact verifier never sees it.
4. The script writer reads it as `playbook` in the brief, with the mix in seconds of the video's own length (`playbookFacts`), for a video made from footage only, since a topic video has no dialogue to play, and one more rule in its prompt (`PLAYBOOK_RULE`): follow it where the brief's own words do not ask for something else, and treat nothing in it as evidence.
   Picture shares arrive as `preferredPictures`, in percents and in seconds of this video, with one more rule (`PLAYBOOK_PICTURES_RULE`): they settle a choice between two pictures or excerpts that serve the story equally well, and never call for filler, a needless graphic or a line cut short.
   Where the playbook's words about dialogue or pictures and its numbers differ, the numbers win, because they may be this video's own.
   The "Video type" the panel adds to the instruction is only a starting suggestion, so the playbook wins over it.

5. The editor that chooses motion graphics reads its words about pictures and pacing, what to avoid, the lessons, the share of graphics and their energy.
   No model is told the pace, the size or the kinds, and the script writer and its judges are told nothing of `graphics`: a playbook that holds nothing else is none for them.

A production without a playbook is asked exactly what it was before, and its fingerprints are unchanged, so nothing is bought again.

## The balance of one video

The creative direction screen shows the balance a video from footage starts with, under **Balance** (#514).
The creator leaves it to Claude (**Claude decides**, where a brand without a balance starts, #622), keeps the brand's (**Playbook**), chooses **Mostly narration** or **More from the footage** (`BALANCES` in `creative-presets.ts`), or presses **Set my own numbers**.
Left to Claude, no numbers are sent, and a brand's own are left out of this video (`mix: null`).
Any other choice is sent as numbers in `mix`, the brand's own included, so the video keeps the balance that was on screen even if the brand changes meanwhile.
A brand that describes its dialogue or pictures in words and has no mix also starts on **Playbook**, and then no numbers are sent: numbers win over words, so they are only sent when somebody chose them.
Nothing about it is written into the instruction, and the brand is never changed.
To change where every video starts, edit the brand.

| Choice | Narration, dialogue, breathing room (of 300 s) | Film with its words, moving, stills, graphics, other |
| --- | --- | --- |
| Mostly narration (the starter) | 255, 30, 15 | 10%, 25%, 30%, 20%, 15% |
| More from the footage | 150, 135, 15 | 45%, 30%, 15%, 5%, 5% |

A simple choice is remembered for a brand that says nothing of its balance; numbers typed for one video are not.

## Lessons

Editing one video teaches its brand nothing by itself, and what a person changes in two teaches only how motion graphics are ([below](#what-two-videos-teach)).
In the editor's Story tab, **Keep a lesson** saves a note, and a line that got it right, to the brand (`POST /api/brands/[id]/lessons`).
The brand's next videos carry it; the video it came from does not change.
Lessons are listed and removed on the Brands screen (`DELETE /api/brands/[id]/lessons/[lessonId]`).
Saving the brand form never changes them, so a form opened before a lesson was kept cannot lose it.
The one exception is a save that follows an import: it sends `lessons`, which replaces them all (#522, [brand-file.md](brand-file.md)).

## What two videos teach

When the creator corrects the motion graphics of two videos of a brand the same way, the next ones start that way (#531).
It is worked out from the videos whenever it is needed (`learnedGraphics` in `src/lib/video/motion/learned.ts`) and stored nowhere.

| What the creator did | What new videos of the brand start with |
| --- | --- |
| changed the speed of graphics by 5% or more, always the same way | one step slower or faster than those two were made with, or as far from the design as they went |
| changed the size of graphics that leave the film in view by 5% or more, always the same way | one step smaller or larger, in the same way |
| deleted every graphic of a kind the video showed | that kind is not chosen |

- The newest two videos that have a say in it must agree. For a pace or a size those are the ones in which it was changed one way; for a kind, the ones that showed a graphic of it.
  One in the plan that there was no room for is not counted.
  However much is changed in one video, it has one say.
- A step is from what the video was made with, so putting two videos back returns to how graphics are designed.
- Other words, colours, places and times, an edit that was undone, and graphics the creator placed themselves teach nothing.
- A deleted graphic with one of the creator's own in its scene was replaced, so its video does not say that the kind is unwanted.
- When the newest graphics learned from two different [videos](video-motion-graphics.md#learning-from-a-video) have the same energy, that energy is offered on the Brands screen.
  It says what the creator looks at and not what they do in their own videos, so it is a question of its own there, and no video has it before the creator says so.

The Brands screen says each in one sentence that names the videos (`LearnedGraphics.tsx`), and its fields show what a new video starts with.
**Keep** writes it into the form, **Change** goes to its field, and **Remove** writes that the brand wants none of it; the ordinary save stores that.
What the brand says itself always comes first, so what was removed stays removed, and what was kept travels in the [brand file](brand-file.md).
A field that is changed and put back before anything was stored or learned about it says nothing, so the videos can still teach it.
The creative direction screen's panel lists what was learned under the playbook, with the same switch, also for a brand without a playbook (`PlaybookRow.tsx`).

`GET /api/brands/[id]/graphics`, for a person only, answers `{ learned: [{ setting, value, kind?, from }] }`, `from` being the names of the two videos, the newer first; 503 `videos_unreadable` when the videos cannot be read within four seconds.
The videos are read there and when one is started, only the current document of each.
A production that cannot be read teaches nothing and stops no other, and a start that cannot read them in time goes on without (`learned_unreadable` in the log).

## Setting up an entertainment brand

1. Open **Brands**, then **New brand** or a brand's **Edit**.
2. Under **Narration voice**, choose the engine and model, then [compare voices](video-narration.md#comparing-voices) and press **Use this voice**.
3. Under **Video Playbook**, press **Fill the gaps with the commentary starter** and change what is not you.
4. Save the brand.
5. In **Video Studio**, start a video, choose the footage, write the topic and check the panel: it shows the brand's voice, playbook and balance.

## Tests

- `tests/video-playbook.test.ts`: the rules, the copy, the starter against its document, the form.
- `tests/brands.test.ts`: storing, lessons, refusals, and that the design agent never sees it.
- `tests/autopilot-api.test.ts`: two brands, a brand changed after a video was made, the next video, and one that starts from what two others taught.
- `tests/studio-creation.test.ts`: what the panel starts from and shows.
- `tests/motion-learned.test.ts`: what two videos teach, and all that teaches nothing.
- `tests/app-brand-graphics.test.ts`: Keep, Change and Remove in a browser, and the next video.
- `tests/app-brand-voice.test.ts`: the Brands screen in a browser, counting every request that could be charged.
