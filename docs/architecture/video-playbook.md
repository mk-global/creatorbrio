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
3. CreatorBrio's defaults.

A browser remembers the last platform, length and brand.
What it remembers is never put over what a brand says now (`startingChoices` in `creation-prefs.ts`): a brand's mix is where the dialogue choice starts, and narration turned off earlier stays off only for that brand, while the brand has not changed since.

## What it holds

`src/types/playbook.ts` is the shape and `src/lib/video-playbook.ts` its rules, one set for the form, the brand's routes and the production's admission.
Every part is optional.

- **Written parts**, at most 600 characters each (2,000 for the lines the creator likes): audience, personality, language, story, openings, tone, humor, endings, original dialogue, pacing, pictures, captions, what to avoid, and example lines.
- **Mix**: seconds of dialogue and of breathing room in a five-minute video, the rest being narration, scaled to each video's length (`mixFor`).
  It is a preference, never a quota.
- **Lessons**: up to 30 notes the creator chose to keep, each with an optional example.
- **Channel name and link**: for the creator's reference.
  The link is never opened and is not copied into a video.

The narrator is not part of it: the voice, its model and its usual tone are the brand's [narration default](video-narration.md#configuration).
A playbook never holds a key, and the carousel design agent never reads it.

## How it reaches a video

1. `POST /api/video/autopilot` copies the brand's playbook, lessons included, into the new production's `brief.playbook` (`playbookSnapshot`).
   `playbook: false`, the panel's switch, leaves it out of that video.
   The instruction stays exactly what the creator wrote, because topic research searches the web from it.
2. The copy is admitted with the document (schema 7) and no operation can change it.
3. The researcher of a video made from footage reads it to choose what to look for, the story editor, the chapter critic and the repairer to judge and repair by it (#515), and the fact verifier never sees it.
4. The script writer reads it as `playbook` in the brief, with the mix in seconds of the video's own length (`playbookFacts`), for a video made from footage only, since a topic video has no dialogue to play, and one more rule in its prompt (`PLAYBOOK_RULE`): follow it where the brief's own words do not ask for something else, and treat nothing in it as evidence.
   The "Video type" the panel adds to the instruction is only a starting suggestion, so the playbook wins over it.

A production without a playbook is asked exactly what it was before, and its fingerprints are unchanged, so nothing is bought again.

## Lessons

Editing one video teaches its brand nothing by itself.
In the editor's Story tab, **Keep a lesson** saves a note, and a line that got it right, to the brand (`POST /api/brands/[id]/lessons`).
The brand's next videos carry it; the video it came from does not change.
Lessons are listed and removed on the Brands screen (`DELETE /api/brands/[id]/lessons/[lessonId]`).
Saving the brand form never changes them, so a form opened before a lesson was kept cannot lose it.
The one exception is a save that follows an import: it sends `lessons`, which replaces them all (#522, [brand-file.md](brand-file.md)).

## Setting up an entertainment brand

1. Open **Brands**, then **New brand** or a brand's **Edit**.
2. Under **Narration voice**, choose the engine and model, then [compare voices](video-narration.md#comparing-voices) and press **Use this voice**.
3. Under **Video Playbook**, press **Fill the gaps with the commentary starter** and change what is not you.
4. Save the brand.
5. In **Video Studio**, start a video, choose the footage, write the topic and check the panel: it shows the brand's voice, playbook and mix.

## Tests

- `tests/video-playbook.test.ts`: the rules, the copy, the starter against its document, the form.
- `tests/brands.test.ts`: storing, lessons, refusals, and that the design agent never sees it.
- `tests/autopilot-api.test.ts`: two brands, a brand changed after a video was made, and the next video.
- `tests/studio-creation.test.ts`: what the panel starts from and shows.
- `tests/app-brand-voice.test.ts`: the Brands screen in a browser, counting every request that could be charged.
