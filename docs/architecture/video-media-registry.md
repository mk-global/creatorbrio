# Video Studio Media Registry

[← Architecture](README.md) · API: [video-production-api.md](video-production-api.md) · Store: [video-production-store.md](video-production-store.md)

The media registry keeps the footage, audio and images a production uses (#140, the first slice of WS2 #79, with parts of WS3 #80 and WS5 #82).
It lives in `src/lib/video/media/` and owns `data/video-media/`.
It is also the asset ledger the [production store](video-production-store.md) admits every new state against.

## What a media is

A media is an imported file's exact bytes, named by their SHA-256, which is the `mediaId` productions refer to.
Its record holds what ffprobe found (kind, container, duration, streams, frame rate, rotation, colour tags and dynamic range), the original file name without its folder, the import time and its provenance.
Records are version 2 since #282; a version 1 record, which could only describe a person's import, is read as one, and is written as version 2 when a person puts that media in a collection or its sound is chosen (both below).
A record may also name the collection a person put the media in (#432).
HLG and PQ video is recorded as HDR.

Originals are never rewritten, moved or served over HTTP.
Export renders from them (see the [ADR](adr-creatorbrio-video-studio.md), decision 3); the browser only ever sees derived preview files.

## Which sound track is used

A file can hold several sound tracks, and a commentary by a film's makers can come first and be the default.
One rule chooses the film's own sound when the facts are read (`filmSound` in `facts.ts`, #544), each step only narrowing what the one before it left:

1. one the installed FFmpeg can decode: some codecs, such as AC-4, it only recognises;
2. not a track marked (`comment`, `visual_impaired` or `descriptions`) or titled as a commentary or an audio description;
3. the language of the track the file would play by itself, which is its default or else its first; a track that names no language matches only another that names none;
4. the most channels;
5. the default;
6. the first.

A step that would leave no track is passed over, so a file whose only track is a commentary keeps it.
`facts.audio` holds that track's facts, with its place among the file's sound tracks, from 0, as `track`.
Every reader of an original names the track to FFmpeg through `soundStream()`: the previews and their waveform, speech recognition, the check of quoted dialogue and the export's mix.
The number of channels is a sign, not proof: a file whose commentary has more channels than its film, and carries no mark, is still read wrongly.

**Records from before.**
A record without `track` holds the facts of its file's first track, whichever that is.
The media jobs look at each such file once, at a start or before a job of it runs: ffprobe reads its header, and the choice is written into the record (`chooseSound`).
A render looks first too, so it never mixes a track that was not chosen, and so does [automatic production](video-autopilot.md#research-over-a-source-collection) before it reads a video's words.
Where the choice is the first track nothing else changes.
Where it is not, the preview and its waveform are made again, because their job recorded another track than the record names, and so is the transcript ([the source library](video-source-library.md#which-sound-is-heard)).
The record alone says what is left to do, so a stop at any point loses nothing and nothing is done twice.
A file that cannot be read now, as when its drive is away, stays as it is and fails nothing; it is looked at again every ten minutes and at every start.
The jobs of a media whose sound is not chosen yet or is a later track wait for their drive in the same way, queued, instead of failing as `source_unavailable` for a person to retry.
Generated media has one track and is never looked at.

## Layout

```text
data/video-media/
  objects/<sha256>/
    original.<ext>   the imported bytes, mode 0444
    record.json      the record
    job.json         the derived-files job
    job.lock         present only while a process runs one of the media's jobs
    collection-claim.json   which collection has claimed the media; present once it is put in a collection (#432)
    proxy.mp4 | proxy.m4a | proxy.png, poster.jpg, peaks.json
    analysis-jobs/   one job file per analyser version, for imported videos (#417)
    analysis/<analyser>@<version>/   what that version wrote, published whole
  folders/<id>.json  the folders indexed in place and each of their videos' state (#505)
  tmp/               imports and job attempts being built
```

## Importing by path

A person sends the absolute path of a local file (`POST /api/video/media`).
Browser upload is not offered yet: Next.js keeps only the first 10 MB of a body that passes `src/proxy.ts`.

1. The path must be absolute and name a regular file: folders, symbolic links, devices and anything inside CreatorBrio's data folder are refused.
2. Files over 32 GiB are refused before anything is read.
3. ffprobe reads the file in place; a file that is not video, audio or a still image is refused and never copied.
   For a still image ffprobe also decodes the first frame, whose orientation (EXIF in JPEG, `eXIf` in PNG) becomes the record's rotation, so the image is placed and previewed upright.
   An image that does not decode, or whose orientation is mirrored (EXIF 2, 4, 5 or 7) or not a quarter turn, is refused as `unsupported_media`.
   An FFmpeg whose PNG decoder has no eXIf support (8.0 has none, 9 has it) neither reads a PNG's orientation nor turns the picture, so where ffprobe reports none for a PNG its eXIf chunk is read directly, and a PNG asking for anything but upright is refused as `unsupported_media` rather than placed sideways (#142).
4. The file is cloned into its own folder under `tmp/` (copy-on-write on APFS, a full copy elsewhere), made read-only, hashed while streaming, and probed again: the copy is what the record describes.
5. The record is written next to it, and the folder is renamed onto `objects/<sha256>`.
   That rename publishes the media in one step.
   If the same bytes were already registered, the rename fails and the existing record is returned (`200`, `status: "existing"`); concurrent imports of the same file publish exactly once.

A crash before the rename leaves only files under `tmp/`.

## Referencing a video in place

Indexing a folder ([the source library](video-source-library.md#indexing-a-folder-in-place), #505) registers its videos where they are instead of copying them, so a series on an external drive takes almost no space on this computer's disk.
The record then carries `source: { path, workDir }`, and only a referenced media has one.

- The original is probed and hashed at its own path, and never copied, changed, moved or locked.
- Its derived files and analyses, and the scratch files of the jobs that make them, are under `workDir`, on the original's own drive: `<workDir>/objects/<sha256>/` and `<workDir>/tmp/`.
- The record, the collection claim and the job files stay in `data/video-media/`, because the claims need hard links, which drives formatted for other systems do not have; they are a few kilobytes a video.
- The same bytes imported before keep their record and their files.
  A referenced media whose original has gone from its path is given the new path when it is found again, as when a drive comes back under another name.
- `assertOriginal` checks that the original is there, has the recorded size and may be opened before a job or a render reads it.
  A drive that answers but refuses its files, as macOS can make one do, counts as away, and so does one that refuses its working folder to a job.
  One that is not fails with the configuration code `source_unavailable`: connect the drive, then retry.
- A run made from a source collection waits, with nothing changed or bought, while footage it draws on cannot be reached ([automatic production](video-autopilot.md)), and a video cannot be started from footage that is away.
- A referenced file replaced by another of exactly the same size is not noticed; adding or resuming its folder notices a changed size or time.

No media response holds the path; only the folder routes do.
A CreatorBrio from before #505 reads such a record without its `source` and cannot find its files, so going back to one loses the indexed videos until it is updated again; nothing is deleted.

## Provenance: origin and rights

A record's `provenance` is two separate facts (#282, under #278):

- `origin`: how the asset came to exist. `{ kind: "local-file" }` for a person's import, or `{ kind: "generated", generator, generatorVersion, model, inputSha256 }` for a file a CreatorBrio generator wrote.
- `rights`: whether it may be used. `{ status, basis, licence, attribution, decidedBy }`, with `status` one of `usable`, `unknown` or `restricted`.

How an asset came to exist never decides by itself what it may be used for, so a generated asset is not cleared just because CreatorBrio made it.
A person's import is `usable` on the basis `person-supplied`, decided by the person who supplied it.
A generated asset is `usable` only when its generator is declared in `GENERATORS` (`src/lib/video/media/registry.ts`) as taking no third-party input and using no model; its basis is then `brand-material`, decided by that `generator-declaration`.
Automatic production's narration takes (`creatorbrio.narration`, #348) are made by a model, usually at a provider, so their rights stay `unknown` until a rights policy decides (#275).
Every other generated asset, model output included, is `unknown` until a rights policy decides ([#275](https://github.com/mk-global/creatorbrio/issues/275)).
`usable` without a basis and a decider is refused when a record is read.

## Collections

A person can put an imported media in a collection of the [source library](video-source-library.md#collections) (#432, B2 of #398; the collections themselves and their routes are #420).
The collection records one rights basis for all of its media, so the media's rights are the collection's:

- `basis` is `open-licence` or `third-party-exception`, added to the registry's basis set, with the collection's `licence`, `status: "usable"`, no attribution and `decidedBy: "person"`.
  The basis is what the use rests on: under `third-party-exception` a recorded licence is information about the material, never what authorizes its use ([the library's rule](video-source-library.md#what-it-holds), #438).
  A record with either basis is refused when it is read unless a person decided it and its origin is a local file.
  Whether a collection may be published stays on the collection, which the render reads, so `restricted` stays free for the rights policy of [#275](https://github.com/mk-global/creatorbrio/issues/275).
- The record gains an optional top level `collection: { id, at }`, the collection's id and the ISO time of the assignment.
  A malformed one, such as an id the library contract does not allow or a time that is not ISO 8601, makes the record unreadable, as any other malformed field does.
  The record stays at version 2, and a record with no `collection` reads exactly as before: media in no collection keep their provenance and behaviour.
- **The record is the one authority for membership.**
  A collection's media are derived from the records that name it, in the order they were put in and then by media id, so no second write can disagree with it.

`assignToCollection(mediaId, collection)` rewrites the record once, atomically: the whole new record is written to a file beside it and renamed over it, so a reader sees the old record or the new one.
A version 1 record is written as version 2 by it.
Only a media a person imported can be put in a collection: generated media is refused, because its rights are its generator's declaration.
Putting a media in the collection that holds it already changes nothing.
Putting it in another collection is refused as `media_in_other_collection`.

Before rewriting the record, an assignment claims the media for its collection by creating `collection-claim.json` exclusively (a file written whole and linked into place, never removed to make room).
Exactly one assignment of a media can create it, in any process, so two collections asking at once cannot both win.
A second request for the same collection finds the claim, uses its time and writes the same record, so repeating a request completes an assignment that a crash interrupted after its claim.
Until it is completed, the claim reserves the media: another collection is refused as `media_reserved`, naming the collection it is reserved for, so an assignment in progress or interrupted is told apart from membership, and repeating that assignment completes it.
The claim only reserves; membership is what the record says.

The registry reads records again when the objects folder's modification time changes.
A rewrite inside one media's folder does not change it, so an assignment moves it forward, and every process reads the records again.

**Rollback.**
The record stays version 2 and older code passes unknown top level fields through, but it refuses the two new bases, so after a rollback the media that were put in collections are hidden: they leave the asset ledger, so a production that uses one cannot change until the code returns, and nothing else changes.
When the code returns, they read again as they were.

## Registering generated media

`registerGenerated(file, origin)` is the inverse of a person's import, and has no HTTP route.
The file must be inside the registry's own `generated/` folder (`data/video-media/generated/`), which a person's import can never read because it is inside the data folder, and the generator and its version must be declared.
The folder must be a real folder, not a link, and the file is compared by its resolved path, so neither a linked file nor a link to a folder elsewhere can bring outside files in.
The caller states the origin only; the registry derives the rights from the generator's declaration.
The file is then probed, cloned, hashed and published exactly as an import is, so it is content-addressed and in the ledger like any other media.

A media is its bytes, so the first registration of a given content decides its provenance.
If a generator writes bytes a person already imported, it gets the person's record, with the person's rights, and its own origin is not recorded; if a person imports bytes a generator already registered, they get the generated record.
The brand background is a deterministic gradient a person is unlikely to import byte for byte, and a caller that needs its own origin recorded checks the returned record (#275 owns this for model output).

## Derived files

Each media has one job that makes its preview files.
They are previews only.
An imported video also has one job per analyser version of the source library (#417; [video-source-library.md](video-source-library.md#analyses)), run by the same runner with the same lifecycle: what follows holds for every job, and the routes below are the preview job's; an analysis's routes are the source library's ([video-source-library.md](video-source-library.md#reading-and-retrying-analyses)).

| Media | Files |
|---|---|
| Video | `proxy.mp4`: H.264 yuv420p, BT.709 tagged, within 540×960 (or 960×540), upright with no rotation flag, a keyframe every 15 frames, source timestamps kept, AAC 48 kHz stereo, faststart. `poster.jpg`: a frame of the proxy. `peaks.json` when the video has sound. |
| Audio | `proxy.m4a`: AAC 48 kHz stereo. `peaks.json`. |
| Image | `proxy.png`: within 1080×1920 (or 1920×1080), transparency kept. |

`peaks.json` is `{ version, peaksPerSecond, peaks }`: the loudest sample in each bucket, from 0 to 255, at 100 per second, fewer for media longer than about 17 minutes so that a file never holds more than 100,000 values.
Peak i is at file time i / peaksPerSecond: a sound stream that starts after its file does is preceded by silence and gaps of 10 ms or more become silence, as in the export, so the waveform lines up with the exported sound.

**HDR.** HLG and PQ video is converted on VideoToolbox: the hardware decodes and converts the colour to BT.709 with `scale_vt` (the G2 record, #98), and the frames are then turned upright in software, because FFmpeg drops the rotation on that hardware path.
This FFmpeg build has no software tone-mapping, so on a computer without `scale_vt` the job fails with the configuration code `hdr_conversion_unavailable` rather than producing a washed-out preview.
The conversion was checked on synthetic HLG and PQ signals only; real iPhone footage and Dolby Vision are still to be qualified.

### The job

```text
queued ──▶ running ──▶ succeeded
              │  ▲
              │  └── transient failure, attempt < 3 (after 2 s, then 4 s)
              └────▶ failed: transient after the last attempt, permanent, or configuration
```

- An import queues its job; when the API starts, any media with a missing, queued or interrupted job is queued too.
- One job runs at a time in a process, whatever its kind.
  `job.lock`, created exclusively, keeps a second process from working on the same media; a lock whose process has stopped is taken over.
- Previews run ahead of queued analyses, after the previews already queued, and analyses keep the order they were queued in.
  A person waiting for a preview, whether of a new import, a narration take or a retry, therefore waits at most for the job already running, not for every analysis behind it (an analysis can take as long as its video plays).
  The runner never runs two jobs at once to get this: the media's lock would make a preview see its own process's running analysis as a live holder and skip it.
- A finished preview made from another sound track than the record names is queued again ([above](#which-sound-track-is-used)); until it is made, the media has no preview.
- A job found `running` whose owner has stopped was interrupted, for example by a server restart, and is queued again.
- Stopping the job runner also ends this startup recovery: it writes and queues nothing more, and waiting for the runner to be idle includes it.
- Each attempt builds its files in a scratch folder under `tmp/`, and they are renamed into the media's folder only when all of them exist.
  A derived file is served only after its job succeeded.
- Tool deadlines scale with the media's length: four times its duration for a video proxy, with a two-minute minimum.

| Failure class | Codes | What happens |
|---|---|---|
| Transient | `timeout`, `interrupted`, `io_error` (disk full or busy) | Retried up to three attempts in all, then `failed` |
| Permanent | `tool_failed` (FFmpeg could not read or convert the file), `internal_error` | `failed` at once |
| Configuration | `tool_missing`, `ffmpeg_too_old`, `encoder_missing`, `hdr_conversion_unavailable`, `source_unavailable` (#505) | `failed` at once; fix the installation, or connect the drive, then retry |

**Recovery.** A person retries a failed job with `POST /api/video/media/:mediaId/proxy`, which resets its attempts.
`job.json` keeps the last 20 events (queued, started, failed with its code, succeeded, interrupted, retried) for investigation.
Log events are `[video media] job_started`, `job_retrying`, `job_failed`, `job_succeeded`, `job_interrupted`, `job_retried`, `job_outdated`, `job_waiting`, `sound_chosen` (with the track), `sound_looked_again`, `imported` and `import refused`, with the media id, attempt and code, and never a path.

## The ledger

`MediaRegistry.ledger()` maps every registered media id to its kind and, for video and audio, its duration.
`apiContext()` gives it to the `ProductionStore`, which reads it fresh for every attempt to commit.
An unreadable registry fails the request as a storage error and writes nothing.

## FFmpeg

CreatorBrio needs FFmpeg 6.0 or newer, the first release with every option it uses; it has been tested with 9.0.2 on macOS and, in CI, with Ubuntu's 8.0.1.
With an older numbered release, jobs fail with the configuration code `ffmpeg_too_old`.
The media tests skip, saying why, where FFmpeg is missing or too old.
CI installs Ubuntu's FFmpeg package (8.0 on the `ubuntu-26.04` image), so they run on Linux there, and fails if it goes missing ([#142](https://github.com/mk-global/creatorbrio/issues/142)).
FFmpeg and ffprobe are found through `CREATORBRIO_FFMPEG` and `CREATORBRIO_FFPROBE`, then `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, then `PATH`.
They run as child processes without a shell, with a deadline, a bound on captured output and an abort signal, and every file is passed with the `file:` protocol so a name cannot be read as an option or another protocol.

## Not built yet

- Deleting media and collecting unused originals.
- Browser upload, and moving imports of very large files out of the request: [#141](https://github.com/mk-global/creatorbrio/issues/141).
- Transcription, and a rights policy for generated media that is not brand material ([#275](https://github.com/mk-global/creatorbrio/issues/275)).
