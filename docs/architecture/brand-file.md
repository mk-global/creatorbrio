# Brand file

A brand can be downloaded as one JSON file, edited by hand or by an AI assistant, and imported into a new or an existing brand (#522).
The Brands screen has **Download Brand JSON** and **Import Brand JSON** on both the new-brand and the edit-brand screens.

The file is the stored brand itself (`BrandConfig` in `src/types/brand.ts`), not a second model.
`src/lib/brand-file.ts` writes and reads it, and checks it with the rules the save routes use.
A setting added to the stored brand and not to the file does not compile.
A file from before a setting existed still imports, with that setting not set.

## Making a brand from a file

1. Download the brand, or a starter from **New brand**.
2. Edit the file.
   With an AI assistant, give it the whole file, say what the brand is, and ask for the same JSON back.
   The `help` list inside the file tells it the limits.
3. Import the file, check the form, and choose **Create brand** or **Save brand**.

The download is the form as it stands, unsaved changes included.
For a starter that already tells stories, choose **Fill the gaps with the commentary starter** before downloading.

## What an import does

- It fills the form and stores nothing until the brand is saved.
- It replaces every setting.
  A setting that is empty (`""`, `null`, `[]`, `{}`) or left out is not set: colours and fonts go back to their defaults and everything else is cleared.
  On an existing brand the screen names the settings the file leaves out before anything is saved.
- An existing brand keeps its id, its creation time and its projects.
  A new brand gets its own id when it is created.
- A file with anything wrong in it changes nothing, and the screen says what is wrong and where.
  A setting that does not exist is refused, so a misspelt name is never dropped without a word.
- Videos already made keep the voice and playbook they started with.

## Settings

| Setting | Value |
| --- | --- |
| `formatVersion` | `1`. Required. |
| `help` | Notes for whoever edits the file. Ignored. |
| `name` | One line, at most 120 characters. Needed to save. |
| `colors` | `primary`, `secondary`, `accent`, `background`, `surface`, each `#` and six digits. |
| `fonts` | `heading` and `body`, each a Google Fonts family name. |
| `customFonts` | A list of `{ "name", "path" }`. See [Logo and custom fonts](#logo-and-custom-fonts). |
| `logoPath` | An uploaded image's path, or `null`. |
| `styleKeywords` | A list of words, each at most 40 characters. |
| `narration.engine` | `elevenlabs` or `local`. |
| `narration.voiceId` | The engine's own id for the voice. Without one the brand has no narration voice, and no other narration setting but `engine` and `model` may be filled in. |
| `narration.voiceName` | What you call the voice, at most 80 characters. |
| `narration.model` | For ElevenLabs, `eleven_v4` is recommended. Empty uses the engine's default model. |
| `narration.direction` | `rate` 0.8 to 1.25; `energy` `calm`, `neutral` or `energetic`; `tone` `curious`, `warm`, `amused`, `dry`, `reflective`, `serious` or `tense`; `pitchShift` -12 to 12 semitones. |
| `narration.pronunciations` | Each word and how it is said. |
| `playbook.channelName`, `playbook.channelUrl` | At most 120 and 300 characters. |
| `playbook.audience`, `personality`, `language`, `structure`, `tone`, `hooks`, `humor`, `ending`, `dialogue`, `pacing`, `visuals`, `captions`, `avoid` | Text, at most 600 characters each. |
| `playbook.examples` | Text, at most 2,000 characters. |
| `playbook.mix` | `dialogueSeconds` and `breathingSeconds`, whole seconds of a five-minute video. The rest is narration. |
| `playbook.mix.pictures` | `dialogue`, `moving`, `stills`, `graphics` and `other`, whole percents that add up to 100: all five, or none for no preference. |
| `playbook.music` | `mediaId`, `name` and `level` (`quiet` or `present`) of a file in the media library, found again by its content. On a computer without that file, new videos have no music until it is imported there. Leave `mediaId` empty for none. |
| `playbook.graphics` | How the motion graphics chosen for its videos are: `energy` `calm`, `medium`, `high` or `any`; `pace` `slower`, `as-designed` or `faster`; `size` `smaller`, `as-designed` or `larger`, for those that leave the film in view; and in `kinds`, for each of `character`, `title`, `lower-third`, `timeline`, `comparison`, `statistic`, `quote`, `list`, `explainer`, `wellness`, `other`, `never` or `allowed`. Empty is no preference, so what the brand's videos [taught](video-playbook.md#what-two-videos-teach) applies; that is in a file only once it was kept. |
| `playbook.rules` | At most 40 of `{ "text", "strength", "measure" }`. `strength` is `must`, `prefer` or `idea`. `measure` is optional: `what` is `narration`, `dialogue`, `narration_of_speech`, `no_speech`, `stills` or `graphics`, with `min`, `max` or both in whole percents. |
| `playbook.lessons` | At most 30 of `{ "text", "example" }`, at most 400 and 600 characters. |
| `thumbnails.direction` | What makes a thumbnail recognisably this brand's, at most 1,000 characters. |
| `thumbnails.prefer`, `thumbnails.avoid` | At most 60 each of `{ "id", "name" }`: patterns of the [Thumbnail Library](video-thumbnail-library.md). An id belongs to one CreatorBrio; on another the name still says what was meant. |
| `thumbnails.kept` | At most 20 texts of at most 240 characters: what was decided while [making thumbnails](video-thumbnail-making.md) and kept for the next ones. |
| `thumbnails.automatic` | `true` when thumbnails and titles are prepared by themselves once a video of the brand is finished. |

What each part of the playbook is for is in [video-playbook.md](video-playbook.md).

The file never holds an API key, a brand or lesson id, or a date.

## Logo and custom fonts

The file names a logo and custom fonts by their path in this CreatorBrio's uploads, and does not contain them.
Importing on the same CreatorBrio keeps them.
On another computer the files are not there: the import leaves them out and says so, and the logo is uploaded again on the form.

Two brands that share a logo path share one file.
CreatorBrio stores custom fonts with the brand but does not use them in designs yet.

## Example

```json
{
  "formatVersion": 1,
  "name": "Second Look",
  "colors": {
    "primary": "#171B22",
    "secondary": "#F5F1E9",
    "accent": "#F26C44",
    "background": "#FFFFFF",
    "surface": "#F4F2EE"
  },
  "fonts": {
    "heading": "Space Grotesk",
    "body": "Inter"
  },
  "customFonts": [],
  "logoPath": null,
  "styleKeywords": ["bold", "modern", "minimal"],
  "narration": {
    "engine": "elevenlabs",
    "voiceId": "your-voice-id",
    "voiceName": "June, warm",
    "model": "eleven_v4",
    "direction": {
      "rate": null,
      "energy": "calm",
      "tone": "dry",
      "pitchShift": null
    },
    "pronunciations": {
      "Nguyen": "win",
      "Siobhan": "shi-vawn"
    }
  },
  "playbook": {
    "channelName": "Second Look TV",
    "channelUrl": "https://example.com/second-look",
    "audience": "Curious people who watched it once and missed something.",
    "personality": "A well-read friend who noticed the thing you did not.",
    "language": "Plain, spoken English. Short sentences.",
    "structure": "Open on a contradiction, follow one question, turn once, answer it.",
    "tone": "Warm, with a dry edge.",
    "hooks": "Start with the most surprising true thing.",
    "humor": "Bone dry, once a minute, never at a victim's expense.",
    "ending": "Finish on an image, not a summary.",
    "dialogue": "Let a line play when the performance says more than we could.",
    "pacing": "Quick through setup, slow at the turn.",
    "visuals": "Faces before places.",
    "editing": "Plain cuts inside a scene, a soft dissolve when years pass. Never a glitch.",
    "captions": "Short lines, no more than seven words.",
    "avoid": "Rhetorical questions in a row. The words iconic and masterpiece.",
    "examples": "He says he is fine. Watch his hands.",
    "mix": {
      "dialogueSeconds": 60,
      "breathingSeconds": 20,
      "pictures": {
        "dialogue": 20,
        "moving": 20,
        "stills": 30,
        "graphics": 15,
        "other": 15
      }
    },
    "music": {
      "mediaId": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "name": "Slow morning.wav",
      "level": "quiet"
    },
    "graphics": {
      "energy": "calm",
      "pace": "slower",
      "size": "as-designed",
      "kinds": {
        "character": "",
        "title": "",
        "lower-third": "",
        "timeline": "",
        "comparison": "",
        "statistic": "",
        "quote": "never",
        "list": "",
        "explainer": "",
        "wellness": "never",
        "other": ""
      }
    },
    "rules": [
      {
        "text": "The narrator carries the story; the film speaks only where it says it better.",
        "strength": "must",
        "measure": {
          "what": "narration_of_speech",
          "min": 85,
          "max": 95
        }
      }
    ],
    "lessons": [
      {
        "text": "Name the person before the clip.",
        "example": "This is Mara, and she already knows."
      }
    ]
  },
  "thumbnails": {
    "direction": "One face, close and serious. At most three words.",
    "prefer": [
      {
        "id": "pat-00000000-0000-4000-8000-000000000001",
        "name": "Two rival verdicts, pick one"
      }
    ],
    "avoid": [],
    "kept": [
      "Words stay on the left."
    ],
    "automatic": false
  }
}
```

## Tests

- `tests/brand-file.test.ts`: the round trip, partial and refused files, the save routes, and the example above.
- `tests/app-brand-file.test.ts`: both actions in the built app.
