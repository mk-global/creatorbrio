# Video Source Library

[← Architecture](README.md) · Media: [video-media-registry.md](video-media-registry.md) · Rendering: [video-rendering.md](video-rendering.md)

The source library is what CreatorBrio knows about the films a source-driven video is cut from: what each one says and when, where its shots fall, which characters each scene shows, and on what basis its collection is used (#398).
It is built so that research can read its transcripts as documents, the script can anchor quoted lines to its words, and realisation can place dialogue clips and footage from it.

Its contract is `src/types/source-library.ts` (C1, [#403](https://github.com/mk-global/creatorbrio/issues/403)).
Session B owns and implements it; automatic production is to read it, as Session A's work under #398 lands.
A change to the contract is agreed on #403 first.

## What it holds

- **Collections.** A set of media used under one basis: one film's files, or a series' episodes in order.
  Each media is in at most one collection.
- **The rights basis, once per collection** (F2 on #398).
  `open-licence` names the licence and keeps its attribution as credits; `third-party-exception` records material used under a copyright exception, as the person decided at import.
  The licence is what the use relies on only under `open-licence`, where it is required.
  Under `third-party-exception` the exception is the basis, and a licence the person records is information about the material, such as the licence its owner offers it under: it is optional, and recording it never implies that the licence authorizes the use (#438).
  `use` is `publishable` or `internal-only`, with a note saying why, for material whose terms forbid publishing what is made from it (a soundtrack under a no-derivatives licence, for example).
  The basis is always the person's decision, and covers every clip from the collection: there is no per-clip approval.
  A render of a collection's media carries its credits and internal-only marking in its export package ([rendering](video-rendering.md#credits-and-internal-use), #430).
- **An analysis per media**:
  - a transcript, the production's own `Transcript` type unchanged, from the media's text subtitles or from speech recognition;
  - shots, which tile the media from start to end without gaps;
  - scene summaries, each a run of whole shots naming the characters present as written and what happens.
    A character is a name, not an identity: there is no character registry and no face recognition.
- **The library version**: a SHA-256 of every collection record and every analysis it reads, and a version per collection.
  A fingerprint that names it reruns only the work whose library changed.

Times are integer microseconds into the media, as transcript words and a clip's `SourceRange` count them, so a resolved range is a clip's source as it stands.

## The transcript's guarantees

Beyond the `Transcript` type itself, the library guarantees the following, and refuses a snapshot that breaks them with a `SourceLibraryError` naming the collection or media and what broke, never a bare `TypeError`.
A snapshot is built from files that background jobs wrote, so it is untrusted: `src/lib/video/library/snapshot-validation.ts` checks every part of it before anything is read.
A snapshot of the wrong shape anywhere, such as a missing list or a part that is not an object, is refused the same way.

Words, sentences and corrections:
- words are in time order, inside the media, with times in whole microseconds, and each is a `word`, `filler` or `breath` whose text is non-empty and holds no white space;
- word ids are unique within the media, so a `spoken` anchor names them;
- each utterance is one sentence of consecutive words, so an utterance's last word is a sentence end;
- a word is in at most one sentence;
- a correction names a known word at most once, and its text is words separated by single spaces;
- a transcript belongs to the media it is stored with, and its origin is `subtitles` or `speech-recognition`.

Shots and scenes:
- a media's duration is a positive whole number of microseconds, so it has shots, and they tile it from start to end, with times in whole microseconds and ids that are not repeated;
- a scene's shots are consecutive shots of the media, in order, and the scene starts at its first shot's start and ends at its last shot's end;
- scenes are in time order, each starting at or after the end of the one before, with ids that are not repeated, a non-empty summary, and characters that are a list of non-empty names (the list may be empty);
- scenes exist only with a scene analyser: a media whose `analysers.scenes` is null has none.

Collections:
- the id is lowercase letters, digits and single hyphens, at most 64 characters, and not listed twice, and the title is non-empty;
- the rights basis is `open-licence` or `third-party-exception`, the use is `publishable` or `internal-only`, the licence is a name or null, and the note is text or null;
- there is at least one credit, each non-empty text; the decision is always the person's, and its time and the collection's creation time are given;
- a media is in at most one collection, and every analysis belongs to a media of a collection, one analysis per media.

Identifiers:
- every media id, in a collection or an analysis, is the media registry's SHA-256 in lowercase hex, so a research document's id (`<mediaId>:<first word id>`) is read back from its first `:` without ambiguity;
- word, sentence, shot and scene ids are text of 1 to 128 characters;
- each analyser identity (the transcript's, the shots' and, when there are summaries, the scenes') is a non-empty `id` and `version`.

## Readable words

Every read gives the transcript's readable words: each word as its correction says, `filler` words kept as they are heard, and `breath` words left out.
Span and document text, search and quote resolution all read these same words, so the claim quote check and quote resolution never see different text.
A word outside every utterance reads as a sentence of its own.
An anchor that starts or ends at a breath word reads from or to the nearest readable word inside it; one naming only breath words reads nothing.

## Reading it

The read interface is `SourceLibrary`: pure and synchronous, over one snapshot of collections and analyses.
`createSourceLibrary(snapshot)` in `src/lib/video/library/source-library.ts` answers it in memory, without side effects (#406).
What is worked out of one video's transcript is kept for as long as its analysis is held, and `readCollectionLibrary()` hands every run and review of the same footage the same library, so several videos made at once hold a long series in memory once (#600).
So nothing may change a library, or an analysis, that it was given.

| Call | What it answers |
|---|---|
| `collections()`, `collection(id)`, `collectionOf(mediaId)`, `analysis(mediaId)` | The records as stored |
| `searchText(query, { collectionId?, limit? })` | Spans whose words are the query's words, consecutive, compared by letters and digits as the narration check compares words, with their media, range and scene |
| `searchCharacter(name, options)` | Scenes naming a character, compared without regard to case or accents |
| `resolveQuote(mediaId, quote)` | The words that say a quote, found as the claim quote check finds it, as a `spoken` anchor and a source range; over the whole media, so a line said twice resolves to the first place it is said |
| `researchDocuments(collectionId)` | The collection's transcripts as research documents |
| `resolveChunkQuote(chunkId, quote)` | The words of one research document that say a quote, at the place that document holds it |
| `spanOf(anchor)` | The words a `spoken` anchor names |
| `contextOf(anchor, { sentences? })` | The transcript around a moment: its scene, every sentence with a word in that scene, the sentences holding the moment, and up to `sentences` (3 by default, at most 20) before and after it across scene boundaries |
| `version`, `collectionVersion(id)` | The fingerprints above |

### Quotes agree with the quote check by construction

A research document (`TranscriptChunk`) is a stretch of one media's transcript: its words joined by single spaces, with each word's character range in that text and the text's SHA-256 as the source's `blob`.
The claim quote check reads exactly that text, and quote resolution finds a quote with the same function the check uses (`locateQuote`, after `normalizeForQuote`), then maps the character range it found back to the words it touches.
So any quote the check accepts in a document resolves to words and times, and a quote that starts or ends inside a word is widened to the whole word.

Where a line is said more than once, which place a quote means depends on what it was read from.
`resolveQuote(mediaId, quote)` reads the whole media and gives the first place the media says the quote.
Evidence quoted from a research document resolves with `resolveChunkQuote(chunkId, quote)`, which reads only that document's text and gives the place in it, so a line said again later is anchored where the document that cites it holds it.

A document holds at most 6,000 characters (`CHUNK_CHARS`), half of what research reads of a page.
Its id is `<mediaId>:<first word id>`, stable for a given analysis, and it names the scenes its sentences belong to (`sceneIds`).

### Dialogue is read in its context

Research reads a line of dialogue with its scene and the exchanges around it before interpreting it (founder decision of 2026-12-15 on #398), so no document boundary may cut off the context a line relies on:
- With scene summaries, a document holds whole scenes, as many as fit; a sentence belongs to the scene its first word starts in.
- A scene longer than a document is cut at sentence ends, and each of its documents after the first repeats the last 3 sentences of the one before (fewer only when the next sentence would not fit beside them).
  A quote in the repeated sentences resolves to the same words from either document.
- Without summaries, the whole transcript is cut the same way.
- Only a single sentence longer than a document is cut between words.

`contextOf` gives the verifier and the researcher a cited passage with its surrounding lines; its `at` always holds the anchored words. The claim verifier reads each transcript passage through it (#408, [video-autopilot.md](video-autopilot.md#claim-verification)).

## Composition helpers

The contract declares the helpers realisation calls (B3).
`snapRange` and `footageCandidates` are implemented in `src/lib/video/library/composition.ts` (#461), and `VerifyDialogue` by `createDialogueVerifier` in `src/lib/video/library/dialogue-check.ts` (#462).
The first two read only the public `SourceLibrary`, pure and synchronous: a sentence is what `contextOf` says it is, and shots and scenes are the media's analysis, so they agree with search, quotes and research documents.
An unknown media, a range that is empty or lies outside its media, and a footage duration that is not a positive whole number of microseconds are refused with a `RangeError`.

### Snapping a range

`snapRange(library, range, { to, handlesUs })` moves a clip's edges so it starts and ends cleanly:
- The words a range holds are the readable words overlapping it, and the result always holds each of them whole.
- With sentences (`to` is `sentences`, or `both`, the default), the edges move to the start of the first held word's sentence and the end of the last held word's sentence, then out by the handles (`handlesUs`, 500 ms by default, at most 2 s).
  The default is half a second because subtitle cues often end before the speech does or start after it: with 120 ms, 4 of the first 9 dialogue clips of the qualification cuts cut off a quoted word ([#487](https://github.com/mk-global/creatorbrio/issues/487)).
  A handle never reaches into the readable word before or after those sentences, and never beyond the media; a neighbouring line whose cue starts late can still be heard for its first word or two.
- With shots as well (`both`), a shot cut inside that room becomes the edge, the cut nearest the words, so the clip shows no frame of the shot before or after.
- With shots alone (`shots`), or with `both` when the range holds no word, an edge moves onto the cut nearest it within the handles, never shortening a held word and never onto a cut inside a word; the start's cut is chosen first and the end's must lie after it, so the range never collapses. With `sentences`, a range holding no word keeps its edges.
- Words may overlap (nested subtitle cues give such words), so a sentence or a set of held words is measured from its earliest start to its latest end.

### Footage near the evidence

`footageCandidates(library, evidence, { durationUs, limit, exclude })` offers footage to show under narration about a piece of evidence, such as a quote's range:
- Each candidate runs exactly `durationUs`, lies inside the media and, where the media has scenes, inside one scene.
  It starts or ends at a shot cut, or lies inside a shot of the evidence long enough to hold it, nearest the evidence or right beside a range in `exclude` (such as the evidence's own dialogue clip, already placed).
- `relation` says how it relates to the evidence: `same-shot` (it shares a shot with it), `same-scene`, or `adjacent-scene` (the scene before or after); without scene summaries only `same-shot` footage is offered.
- Footage overlapping a range in `exclude` (such as footage already placed) is left out.
- Candidates come nearest first: by `distanceUs`, then by relation, then by time.
  Footage that spans several shots and shows less than half a second of one at an edge (a flash of it) comes after all footage that does not.
  None overlaps one offered before it, and at most `limit` come (5 by default, at most 50).
- Only the shots of the evidence's scene and its neighbours, and those within reach of every shot the evidence spans, are looked at, each found by search, so a call stays well under a millisecond on a feature-length film.

### Verifying dialogue

`createDialogueVerifier({ registry, hearer?, threshold? })` in `src/lib/video/library/dialogue-check.ts` returns the contract's `VerifyDialogue` (#462); the library holds no file paths, so the verifier is given the media registry that holds the originals.
- It reads the anchor's words through `spanOf`, cuts the clip's own source range from the original's [own film sound](video-media-registry.md#which-sound-track-is-used) with FFmpeg (16 kHz mono), and hears it with the source library's speech runner (`hearSpeech` in `speech.ts`: English, no text from one window conditioning the next, whisper.cpp's annotations of sounds left out), the same way every speech transcript is heard.
- It compares the words heard with the anchored words by `wordDifference` (the narration check's: word edit distance over the anchored words' count) and passes a clip whose difference is at most `MAX_DIALOGUE_DIFFERENCE`, 0.5; the result carries what it expected and heard and `transcriber`, the tool and model.
- It is `not-run`, never `passed`, when whisper.cpp or its model is not set up, when the registry does not hold the clip's media, or when FFmpeg cannot cut the clip's sound or the recognizer cannot hear it; a media without sound fails, since it says nothing.
  The reason names the tool and whether it is missing, took too long or failed, never the tool's own output, which can hold paths.
- An anchor naming words the library does not have, a source and anchor of different media, a range outside its media and a clip over 120 s are refused with a `RangeError`; the caller's abort stops it.

The threshold was measured on the qualification films ([#462](https://github.com/mk-global/creatorbrio/issues/462)), each sentence's clip snapped with its handles:
- No clip shifted onto the next sentence, or anchored to that sentence's words, scored below 0.67 (138 clips).
- Lines of four or more words passed in 28 of 30 at 0.5, against 19 at the narration check's 0.2, because names and contractions are heard differently ("Thom" as "Tom").
- Lines of one to three words passed in 16 of 39: recognition misses short shouts, and a subtitle cue timed early leaves its clip short of the words.
  A failed short line is weaker evidence than a failed long one, and so is a passed one: at 0.5 a two-word line passes with one word heard.
- A check takes a median of 0.86 s with `ggml-medium.en`, 4.3 s at most.

## Storage

The library is plain files keyed by media hash and analyser version, beside the media registry, built by durable background jobs as the registry's preview files are, except the scene summaries, which a worker of their own writes after them (below): no database, vector store or knowledge graph.
An analyser upgrade writes new files beside the old ones, and the library version changes with them.

## Analyses

Each analyser is a kind of media job (`src/lib/video/library/analysers.ts`), run by the media registry's job runner with the preview job's lifecycle: queued on import and at startup, one job at a time in a process (previews first: a preview runs ahead of every queued analysis and waits at most for the job already running), the media's lock across processes, transient failures tried three times, interrupted jobs queued again, and a person's retry ([video-media-registry.md](video-media-registry.md#the-job)).
Analysers run only for imported videos: generated media, sound alone and pictures alone have none.
A version is published whole into `objects/<mediaId>/analysis/<analyser>@<version>/`, and a new version is queued for every video at the next start and written beside the old one.

| Analyser | Writes | What it does |
|---|---|---|
| `creatorbrio.subtitles@1` | `transcript.json` | Reads the video's text subtitles as its transcript (below), or records that it has none. |
| `creatorbrio.shots@1` | `shots.json` | FFmpeg's scene-change detection on frames scaled to 256 pixels wide, at a score above 0.3; the shots tile the video. |
| `creatorbrio.speech@1` | `transcript.json` | Hears the speech of a video that has no text subtitles it could read, with whisper.cpp ([below](#speech-recognition)); a video with no sound, or in which no words were heard, gets a transcript with no words; a video with text subtitles is not transcribed. It runs last, because it is the slow one. |
| `creatorbrio.speech@1.later-track` | `transcript.json` | The same, in place of `creatorbrio.speech@1`, for a video whose film sound is not its file's first track ([below](#which-sound-is-heard)). |

`readLibrarySnapshot(registry, collections)` (`src/lib/video/library/snapshot.ts`) reads, for each media of the collections it is given, each analyser's newest published version, and a media is in the snapshot once it has both a transcript and shots.
Its transcript is its text subtitles' when they hold one (`transcriptOrigin: "subtitles"`), and otherwise the speech recognized in it (`"speech-recognition"`), and `analysers.transcript` names the analyser it came from.
It reads the media's [scene summaries](#scene-summaries) (`creatorbrio.scenes@<prompt version>.<hash>/scenes.json`, `src/lib/video/library/scenes.ts`, #440) made from exactly that transcript and those shots, of the newest prompt version, and none when there are none, or when a stored file was made from other inputs, is damaged, is in a folder other than its own version's, holds a scene the library's own validation would refuse or does not fit the shots, so one bad file leaves a media without scenes instead of refusing the library.
A stored scene is read with the contract's fields only.
`readStoredLibrarySnapshot(registry)` gives it the collections people created, so media in no collection are left out.
The job files record counts only, never subtitle text or heard words, and neither is logged.

### Text subtitles

The subtitles are what the film's makers wrote down for its words, so they are read before speech recognition is considered.
A stream is usable when FFmpeg reads it as text (SubRip, WebVTT, ASS or mov_text), it is not forced (forced subtitles hold a few lines only), and it is in English or states no language (another language is a translation).
English comes before unstated, plain before hearing-impaired, then the default stream, then the first.
FFmpeg converts the chosen stream to SubRip, bounded to 16 MiB and 50,000 cues, and each cue is cleaned of what is not spoken: markup, sound descriptions in square brackets or in capitals within parentheses, music notes and speaker labels.
The text is untrusted, so the reading is bounded: only the first 2,000 characters of a cue are read (a real cue is a line or two), every pattern that finds markup runs in time proportional to the text, and a transcript stops at 200,000 words.
Cues are laid out in batches that give the server's event loop a turn between them, so a hostile file costs about a second of background work, in pieces of a fraction of a second at most, and never freezes the server.
Each cue's words share its time in proportion to their length, start times never go back where cues overlap, and a sentence ends at its punctuation, at a new speaker's dash, at a silence of two seconds or more, or after 80 words.
Image subtitles (PGS, DVB, VobSub) never become a transcript.
A run made by the rules of #600 does read a film's PGS subtitles, for its own moments and its own video only ([what that changes](video-autopilot.md#how-the-cut-is-directed)): FFmpeg draws each line once and Tesseract reads it (`src/lib/video/media/film-listener.ts`).
Tesseract is found like FFmpeg (`CREATORBRIO_TESSERACT`, else the usual places) and is optional: without it the lines' times are still used, and the words stay the transcript's.

### Scene summaries

Scene summaries group a media's shots into scenes, each with what happens and the characters present (#419, F5 on #398).
They are a standard part of indexing (#519, the decision register's FD-Y): every video of every collection gets them by itself once its transcript and shots are there, and nobody starts them or enters a budget.
One worker writes them (`src/lib/video/library/scene-run.ts`), one call at a time and beside the analysis jobs, so indexing never waits for a model and a video can be used before it is summarised.

- **One call per media.** The model reads the media's shots, numbered with their times, and its transcript's sentences with their times (`scenes.ts`): never a picture.
  It answers with each scene's first shot only, so the scenes tile the shots by construction, and the server makes every id and time from the shots.
  The prompt asks for a summary of what the dialogue shows, and for "No dialogue in this scene." in a scene without dialogue instead of a guess; the server checks the answer's shape, not what a summary says.
  A character is kept only when the media's own dialogue names it.
  That is decided once, when an answer is written (`scenesFromAnswer` in `scenes.ts`), and never again when stored scenes are read.
  The name and the dialogue are folded for case and accents as `searchCharacter` folds a name (`names.ts`, the only part the two share) and cut at everything that is not a letter or a number.
  A name is kept when its words are consecutive whole words of the dialogue, so "Tom" is not found in "tomorrow" or "Ann" in "announcement".
  A name in a script written without spaces between words (Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar or Tibetan, every letter of it) has no whole words to find, so it is kept when its characters are a run of the folded dialogue, never across a space or sentence of the dialogue.
  A name inflected in the dialogue (as in Korean, Arabic, Hebrew or Russian) is not found in its other forms.
  A name that holds a hidden or control character (a left-to-right mark, a zero-width space, an override) is left out, as is any other name the dialogue does not hold, and each is counted in `droppedCharacters`; a paid answer is never refused for a name.
  A name given again in other case or accents is kept once, as first spelled.
  An answer that does not start at shot 1, goes backwards, names a shot past the last, or holds a blank or hidden-character summary is refused, and the media is left without scenes.
  A summary is model text drawn from untrusted dialogue, so any later prompt that reads one treats it as data and never as instructions, as research does with its sources (`src/lib/video/autopilot/source-research.ts`).
- **What it is written with.** The Claude CLI as structured output (`src/lib/structured-claude.ts`), with the model `claude-sonnet-5-5` at low effort pinned and the variables that would replace them removed from its environment, a budget for each call of US$1 for every started hour of the video, and a 15-minute deadline.
  An episode of 44 minutes cost about US$0.13, so the budget stops a call that goes wrong and not one that costs a little more.
  The CLI checks that budget only between the model's turns, so one call can cost more than its budget; its reported cost is recorded as reported, while a call whose cost is not known is counted at its budget.
  A media whose transcript has no words gets one scene over every shot without a call, and one whose shots and dialogue exceed 1,000,000 characters, some twelve hours, needs attention as too long (reading it in parts is not built).
- **Versions.** `creatorbrio.scenes@<prompt version>.<hash>` names the prompt, the model and effort, and the transcript's and shots' analysers, and `scenes.json` records the prompt version, model, effort and inputs with the call's cost and when it was written (`writtenAt`).
  The library reads the summaries whose recorded inputs are the transcript and shots it reads and whose folder is the version those inputs, the file's own prompt version, model name and effort name (`scenesIdentity`), so a file cannot claim another version than its folder's.
  A file written before the effort was recorded is read as made at the effort of the run, `low`.
  Of those it reads the newest prompt version and, at that version, the one the current model wrote, then the larger version, so the choice never depends on the order the folders are listed in.
  A file made from other inputs, damaged, mislabelled, or whose scenes do not fit the shots is passed over, so the media has no scenes (`analysers.scenes: null`) rather than the library refusing them.
  A media whose transcript or shots change has no scenes until it is summarised again, which happens by itself.
- **A video in production** reads only the summaries written before it was started (`writtenAt`; a file without one is always read), because summaries arriving by themselves would change what its claims were checked against ([video-autopilot.md](video-autopilot.md)).
- **What is summarised.** The worker looks at every collected media when the server's first video request is made, when a video's analysis is published, when one is put in a collection, when a folder is added or resumed, and every ten minutes while something is left, as after a drive came back.
  A media without a transcript and shots waits: it is not analysed yet, its analysis failed, its drive is away, or it is sound or a picture, which never gets them.
  The videos of a folder the person paused wait until it is resumed; a folder that paused by itself holds nothing.
  `CREATORBRIO_SCENE_SUMMARIES=off` in the server's environment makes no call at all, for tests and for development over a copy of real footage.
- **What bounds the spending** is what goes wrong, not a total: there is none, so a library of any size is finished without anyone raising a limit.
  A video is called for at most three times for the same transcript and shots, whether or not a call's cost was reported, and at most three times in a day whatever they are; then it needs attention, and the person's **Try now** allows as many again.
  A call that cost nothing (Claude signed out, out of usage or offline) never counts against its video.
  Once three different videos have got no summary with none succeeding between, no call is made for a while, then one is tried, and so on until one succeeds; the videos that never failed go first.
  While fewer have failed and no other video can be called, only those that failed wait, and one that becomes ready is called at once.
  Each wait since the last summary is twice the one before, from a minute up to an hour.
  A video whose stored transcript or shots cannot be read needs attention by itself and holds up no other.
  The folder a summary goes in is made before its call, so a full or read-only drive costs nothing.
- **The ledger.** `data/video-media/scene-summaries/ledger.json` holds an entry for every call: the collection, the media, the summaries' version it was for, what it counts for and how it ended.
  A call is reserved before it is made: an entry `reserved`, counted at the call's budget, is written durably first, and when it cannot be written no call is made.
  After the call, and once its scenes are published, the entry is settled in place at the cost the CLI reported, or kept at the budget when no cost was reported (a timeout, a stop or an answer without a cost may have spent all of it).
  A paid answer that cannot be published or is refused settles as `failed` at its cost.
  A ledger that cannot be read is never taken as empty: no call is made until it is repaired, and Media Library says so.
  A call whose settlement could not be written stays counted at its budget, which is the safe side.
- **One worker.** `data/video-media/scene-summaries/run.lock` keeps one call at a time across processes: it names its owner's process, host and start time, is created exclusively and removed when nothing is left to do, and another process holding it is left to its work.
  A lock whose owner process has gone is taken over.
  A lock owned on another host, or one that cannot be read, is never broken: once no server is running, an operator deletes the file.
  While the lock is another's and videos are left, Media Library says that another CreatorBrio is writing summaries for this library, or stopped and left its lock behind, and the lock is tried again every ten minutes and whenever something new arrives.
  Only the process holding the lock writes the ledger.
- **After a restart.** Summaries already written are found and never paid for again.
  A server that stops while a call is under way leaves its reservation; the next one marks it `uncertain`, still counted at its budget and as one of its video's calls, and calls that video again by itself.

| Route | Answers |
|---|---|
| `GET /api/video/library/collections/:id/scenes` | `{ collectionId, enabled, ready, media, trouble, spentUsd }`: for each media its `state` (`waiting`, `pending`, `running`, `summarised` or `attention`), how many scenes it has and why it needs attention; whether every media was looked at since the server started (`ready`); why calls are waited for, all or some videos', and when one is tried again (`trouble`, or null); and the ledger's total for all collections (null when it cannot be read). It is answered from the server's memory, so following a long series reads no transcripts. |
| `POST /api/video/library/collections/:id/scenes` | `{ action: "retry" }` has the collection's videos that need attention tried again and ends any wait (202). `invalid_id` and `invalid_field` are 400, `collection_not_found` 404. |

Both are a person's, over the Production API's authority; agents are refused.
No response, ledger entry or log holds dialogue, a summary or a path.
The log events are `[video library] scenes_media_summarised`, `scenes_media_failed`, `scenes_media_held`, `scenes_media_error`, `scenes_call_unsettled`, `scenes_paused`, `scenes_lock_held`, `scenes_lock_error` and `scenes_error`, with ids, states, counts and dollars; a paid call that fails, is uncertain or is refused is logged as `scenes_media_failed` by media id, code and cost only.

### Understanding: moments and stories

How this method was chosen, what it was compared with and what it is worth on real footage is in its [evidence record](../research/video-studio/library-intelligence.md).
Scene summaries are written from the dialogue alone, so what is only shown is not in them.
Understanding watches each video with its dialogue, once, and keeps what an editor would want to find later (#534) and what only the pictures can tell (#539): its **moments**, and the **story** of the whole.
It is made by itself for every video of every collection once its transcript and shots are there, beside scene summaries and never instead of them, and a video can be used before it is there.
The types are in `src/types/understanding.ts`, everything else in `src/lib/video/library/understanding/`.

- **A moment** is one thing happening over a run of whole shots of the viewing's own, and moments tile the video.
  It keeps apart what is **seen** and said, an editor's **reading** of it, which is an interpretation, and how each person's name is known: `named` by the footage there, from `context` established elsewhere, or `unknown`, a description.
  It also has a place, kinds (a reaction, a reveal, a silence, titles and so on), the feeling, and `worth`, its weight in the story from 0 to 3 whatever its pictures are.
- **How it is told** is `told`: `now` for what happens in the story as we watch it, else `recap`, `remembered`, `dreamed`, `imagined`, `shown` (on a screen, or as a clip in a documentary) or `performed`.
- **Who says what** is `said`: every line of the transcript, once, with who says it (`by`), to whom (`to`; "all" is a group and "viewer" an interviewer or the camera) and whether that is `sure`.
  Only the transcript's word ids and times are kept, never the model's words; the times matter because an understanding outlives its transcript, whose ids may then name other words.
  Once the transcript is another, the words read are those whose middle lies in that time.
  A line in doubt stays in doubt (`sure: false`), and is never to be quoted under a name.
  A line that two parts give to different speakers is in doubt too, and so is one whose speaker and listener the story finds to be one person.
  A line that holds the words of two people is split only where the answer's openings are the line's own words.
- **Its pictures** are one to six shots that work alone, the best first, which stands for the moment: when each is, what it shows, its uses (`reaction`, `hook`, `symbol`, `cutaway`, `freeze`, `transition`, `establishing`) and, for the first three, what it could mean elsewhere.
  Each is the very picture the model named: the pictures of a shot shown by several are numbered, because a long shot changes.
  The shots with credits, a title or a caption printed over the picture are kept as `printed` with the words, because opening credits run over scenes that are otherwise worth using; a picture of such a shot is kept only when the answer names no other, or when every shot of the moment has such words.
- **The story** has a synopsis, the people with what names them, the picture that shows each face best and whether they appear as themselves (`self`), storylines, relationships, themes, and **links**: moments that mean more together, such as a set-up and its pay-off or a claim and the act that contradicts it.
  Its **statements**, at most 20, are what someone states that matters later: a belief, a promise, a refusal, a lie, an admission, a secret, a decision or a fact about their past, with the words, to whom, whether it was meant seriously, and `sure: false` when it rests on a line whose speaker is in doubt.
- **None of it is evidence** for a narrated claim by itself, and none of it is part of `MediaAnalysis` or the library's version, so videos already in production are not changed by it.
  It is read with `readUnderstanding()`.
- **The shots it is watched by** (`cuts.ts`).
  The stored shots miss cuts between pictures of similar brightness, above all in dark scenes, and a moment cannot be shorter than a shot.
  So FFmpeg scores every frame of the preview copy once, 256 pixels wide, before the first part, which takes about 20 seconds for an episode of 44 minutes and no model.
  A frame starts a shot when its scene score is over 0.03, over 6 times the median score of the 12 frames before and the 12 after it, the highest within 6 frames either way, and at least twice that of all but at most two of those 24.
  The last keeps out repeated frames, which make every few frames of a steady movement stand out, and flickering light.
  These cuts and the stored ones together are the viewing's shots: every stored cut stays one, and a cut closer than 0.2 seconds to another or to an end of the video is that one.
  They are kept with the understanding (`shots`), whose moments name them by id; the stored shots, their version and the scene summaries made from them do not change, so anything else goes by a moment's times.
- **How a video is watched** (`watch.ts`, `said.ts`, `frames.ts`).
  It is shown in parts of whole shots, at most 240 pictures each, 504 pixels wide, from the preview copy: one picture for about every two seconds of a shot and at least one for every shot, each after its shot's number, times and numbered lines.
  Small acts fall between pictures further apart.
  A part takes the rest of the video along when that makes at most 285 pictures in all, and no part holds more, because the CLI refuses a call of about 500 pictures.
  No shot shows more than 240, so a very long one shows them further apart.
  Each frame is the picture on screen at its time, whatever the copy's frame rate.
  A part is told who was met so far and what happened just before.
  Its last moment may be cut by its end, or not say where it ends, so the next part watches that one again whole, as long as what is kept still covers half of the part.
  What an answer leaves out after its last moment, when that is more than five pictures, is shown again in the next part, at the end of the video too.
  Every part moves on by at least half of its shots, so the shots of a full part are behind after at most nine parts, and after one or two as a rule.
  The server makes every id and time from the shots: gaps and overlaps in an answer are closed.
  An answer gives each border between two moments twice, as the last shot of one and the first of the next, so a wrong shot number is known by its neighbours and loses at most its own moment.
  An answer is refused only when no moment in it can be used or it covers less than half its part.
  Anything else that is wrong loses only itself: a moment that does not say what is seen, a picture that was not shown, a line that is not there.
  A model may start its answer over, so the last whole JSON object in it is the one read.
- **The whole** (`story.ts`) is one more call, over the moments' notes and all the dialogue with who says each line, without pictures.
  Every distinct description the notes use is numbered, and the model says which numbers are the same person: a description given to exactly one person takes that person's name everywhere, where they speak or are spoken to included, and one given to two is left as it is.
  It also corrects notes that the rest of the video shows to be wrong, how a moment is told included, and names lines whose speaker does not fit the talk: such a line becomes unsure, and never another person's.
  It is told not to take a recap, a dream or something shown for an event of the story.
- **The order in a collection.**
  Videos whose file name carries a season and an episode number (S01E02, 1x02), read as the Media Library reads them (`bySeason` in `src/lib/video/studio/seasons.ts`), go first, by season and number, with season 0, the specials, after the others.
  The rest follow in the natural order of their names.
  The first three episodes, or videos of a collection without any, are watched one at a time, so that its cast is established; after that two are watched at once.
  A video whose predecessors are not ready or not understood yet does not wait for them.
- **Across a collection** the characters that finished videos name are told to the next ones, at most 40: those in most videos first, and on equal counts those met last.
  A quarter of the places is kept for the people of the three videos before it, so that someone new to a long series is not crowded out.
  Where a collection has episodes, every video is told only of characters from episodes, so the makers in a film about a series do not become people of its story.
  Nobody the story knows to appear as themselves is passed on either, and whoever does in one part does in the whole video.
  In a collection without episodes that rests on the story call putting a description of them under their name.
- **What it is made with.**
  `claude-opus-5-6` at medium effort, through the Claude CLI with no tools, settings, memory or session (`caller.ts`).
  It runs on the person's Claude subscription or not at all (`src/lib/claude-subscription.ts`): never on an API key or another provider.
  Paid extra usage is off in a Claude account unless the person turns it on, and that switch is what keeps its cost at nothing: with it on, a call that is found to use it is stopped at once, so the calls in hand may use a little.
  None follows until the plan resets, or until CreatorBrio restarts, after which one or two more, one for each video watched at a time, may be started and stopped the same way.
  At the plan's limit everything waits, and goes on by itself within an hour of the reset; Media Library says why it waits.
  A story that lacks one of its sections, as when the model closes its answer early, is refused and asked for again; a section that is there and empty is kept.
  The answer is plain JSON the server reads as untrusted text: the CLI's structured output takes a second turn that sends every picture again and cost about a third more.
  Three whole episodes of 44 minutes, measured on 2026-12-25, took 15 to 17 minutes each and what would cost US$3.86 to 4.04 at API prices.
- **It is an investment and is kept.**
  An understanding is `creatorbrio.understanding@<method>.<hash>`, with `understanding.json`, a JPEG of every picture of a moment and of the face of every person of the story in `pictures/`, and each part with its raw answer (`part-<first shot>.json` and `.txt`), among the video's analyses, so for a folder indexed in place it is on that folder's drive.
  The raw answers are there so that what a viewing said can be read again another way without paying for it again.
  The text of an answer that could not be used is there too, for a person to read and never read by the server: `part-<first shot>.refused-<n>.txt` or `whole.refused-<n>.txt`, the newest three at most of each part and of the whole, each at most 256 K characters.
  It is read as long as its own shots hold every stored cut and its moments tile them, whichever method or transcript made it, and a video that has one is never watched again by itself.
  The one exception is an understanding made from a sound track that is not the film's ([below](#which-sound-is-heard)): it is not read, and the video is watched again.
  Another prompt, model or effort is another `METHOD_VERSION` or identity for videos still to come, never a reason to redo those done.
- **Interruptions.**
  The cuts found and each finished part are kept in `analysis/.understanding-<version>/` until the whole is published by one rename, so a stop or a crash loses at most the calls under way.
  Every answer is written and synced before its call is settled, so a ledger that cannot be written then does not lose it.
  The story is kept there before its pictures are made, so a full drive costs no second call.
  A finished understanding or a kept part that cannot be read is waited for, never bought again, and a damaged finished one needs attention until the person's **Try now**.
  A damaged part is asked for again by itself, and the parts after it are kept as long as they still follow on.
- **What bounds the spending** is what goes wrong, as for scene summaries, and there is no total.
  A call may cost US$3.
  The same part is paid for at most three times, answers that could not be kept and calls of unknown cost included, then the video needs attention until the person's **Try now**.
  A call under way when the server is ended counts as one of a part's three, since what it cost is unknown.
  No call is reserved unless the video's parts folder takes a file.
  A video that has no preview copy, or whose finished understanding is damaged, also needs attention until the person acts.
  Its own ledger and lock are in `data/video-media/understanding/` and work as the scene summaries' do.
- **A failure holds what it belongs to**, and each wait is twice the one before, from a minute up to an hour.
  Claude's trouble holds everything: a call it did not answer (one that cost nothing and was not refused, or whose cost is unknown) makes everything wait at once.
  So do three calls in a row that gave nothing: paid answers that could not be used, and requests Claude refused at no cost (HTTP 400, 413 or 422), of which only a video's first counts, so a few videos that are always refused do not hold up the rest again and again.
  An account out of credit, at its limit or switched off is answered as an invalid request too, and is taken for Claude's trouble.
  A video's own trouble (its index folder cannot be read or written, its pictures cannot be made, or Claude refused its request) makes only that video wait, while the others go on.
  It is tried again by itself for as long as it takes, so a drive that comes back, a full disk that is freed or FFmpeg repaired needs no one.
  From its third such failure it is also shown as needing attention, with why, while it waits; **Try now** starts its count and its wait over.
  Videos that never failed go first, then the one that failed longest ago, so none starves the rest.
  Whatever goes wrong, it looks for something to do by itself no more often than once a second.
- **Pausing.**
  A long series uses the person's Claude sign-in for hours, so Media Library can pause it, for every collection.
  The calls under way are finished and kept, no other is started, and the pause lasts through restarts (`paused` in the same folder, and one that cannot be read counts as paused).
  A folder the person paused holds its videos too, the one in hand included, as does a wait for everything after failures.
  `CREATORBRIO_UNDERSTANDING=off` in the server's environment makes no call at all.

| Route | Answers |
|---|---|
| `GET /api/video/library/collections/[id]/understanding` | each video's state (`waiting`, `pending`, `running` with the share watched, `understood` with its moments, `attention` with why, and `retrying` when it is still tried by itself), whether it is paused, what is in the way and the cost of all collections |
| `POST /api/video/library/collections/[id]/understanding` | `{ action: "pause" \| "resume" \| "retry" }`; pausing and resuming are for every collection |
| `GET /api/video/library/media/[id]/understanding` | the moments, with the words of what is said in them, and the story; 409 `not_ready` before there is one |
| `GET /api/video/library/media/[id]/pictures/[name]` | a moment's picture (`m0001-1` is the first moment's best) or the face of the story's nth person (`p1`), also for a page's image |

A person only; agents are refused.

### Which sound is heard

The media registry chooses which of a file's sound tracks is the film's own ([the rule](video-media-registry.md#which-sound-track-is-used), #544), and speech recognition hears that one.
A transcript heard from the file's first track is `creatorbrio.speech@1`, as it always was, and one heard from a later track is `creatorbrio.speech@1.later-track`.
The version is part of what everything made from a transcript is known by, so the summaries, the understanding and the library version of a video whose film sound comes first stay exactly what they are.
A video has the job of one of the two, by the track its record names, and the library reads only that one's transcript.
So once an older record's sound turns out to be a later track, what was heard before is no longer read: the video is out of the library until it has been heard again, and then its scenes are summarised and it is watched again by itself.
Its old files stay where they are.
No summary and no watching is paid for while a record does not say yet which track is the film's.

### Speech recognition

A video with no text subtitle stream it could read is transcribed once, by whisper.cpp running locally (`src/lib/video/library/speech.ts`, #418); a video with one is never transcribed, whatever its subtitles hold.
No paid speech service is used, and only English is heard.
whisper.cpp's `whisper-cli` is found like FFmpeg (`CREATORBRIO_WHISPER_CLI`, else the usual places), and the model is the ggml file named by `CREATORBRIO_WHISPER_MODEL`, the one narration's check uses (`ggml-medium.en` is the one tested).

- **Reading a film.** The sound is extracted once to 16 kHz mono on the media's own timeline (a sound stream that starts late is padded, `aresample=async=1:first_pts=0`), nothing is read past the end of the sound, and FFmpeg's `silencedetect` finds its silences (quieter than -35 dB for 0.3 s) and its quiet stretches (-25 dB for 0.15 s), since a soundtrack can leave no silence at all.
  It is read in segments of about ten minutes, each written to its own file and read by its own whisper.cpp call, with a deadline of three times its length (at least five minutes), at most 4 MiB of output, and the job's abort.
  whisper.cpp runs with `-mc 0`, so the text it heard before never conditions what it hears next: without it, it repeated one line through a music passage of a real film.
  A segment is cut at the middle of the longest silence within a minute of its nominal end, else of the longest quiet stretch there, else of the first of either after it, and no segment is longer than twice the nominal length: with no quiet at all by then, it is cut there.
  So no word is split, heard twice or lost at a cut unless a film has no stretch quieter than -25 dB for twenty minutes, where a forced cut may split one word.
  Overlapping windows or a window into one long file do not work: whisper.cpp's word times are too loose near a window's edge to tell which of two windows a word belongs to, and given a window it reads past its end.
  A segment's file starts where the silence it begins in ends, because whisper.cpp dates its first words from the file's start.
- **The transcript.** whisper.cpp reports each word with its own time (one word per line, `-ml 1 -sow`); the words are held inside their segment and in order, and a word said to start in a silence it outlasts starts where the silence ends.
  Its annotations of sounds, in square brackets or parentheses over up to eight of its words ("[MUSIC PLAYING]", "(suspenseful music)"), and music notes are left out.
  They become the transcript by the same rules as subtitle cues (sentences at punctuation, a new speaker's dash, a silence of two seconds or 80 words), so the library treats both alike.
  Word times are close to the speech, not exact.
  On the first four minutes of Tears of Steel with its subtitles taken out, `ggml-medium.en` heard 88% of the official subtitles' words, 85% of what it heard matched them (most differences are spellings, such as "Tom" for "Thom"), the two runs gave the same transcript, and each took about ten seconds on this Mac; no silence under the soundtrack was quiet enough to cut in, so it was one segment.
- **What is recorded.** `transcript.json` holds the transcript with its source: whisper.cpp's version line, the model's file name and SHA-256, the segment length and where it was cut.
  The analyser's version stays `1` across models: a model with another name does not transcribe again by itself; raising the version does, and each transcript says which model heard it.
- **Failures.** A missing `whisper-cli` is `tool_missing` and a model that is not set or not a file is `model_missing`, both configuration failures naming what is missing.
  A model file put where the setting names is found by a person's retry; installing `whisper-cli` or changing the setting needs a restart first, because the server finds its tools and reads its environment once.
  A timeout or an abort is transient, a tool that fails is `tool_failed`, and a segment with more words than whisper.cpp's parser holds is `too_many_words`.
  A film is long and the work CPU-heavy, so it runs as one media job at a time, after the media's other analyses.

### Reading and retrying analyses

A person reads a media's analyses and retries a failed one over the Production API's authority, as for media; agents are refused (#422, `src/lib/video/library/api.ts`).

| Route | Answers |
|---|---|
| `GET /api/video/library/media/:mediaId` | `{ mediaId, analyses }`: for each analyser version that applies, its state, attempts, failure class, code and message, and, once it succeeded, the counts it recorded (words, sentences, shots, and why none were found: no text subtitles, no words, text subtitles that speech recognition leaves to the subtitles, or no sound). Media with nothing to analyse has none. |
| `POST /api/video/library/media/:mediaId/retry` | `{ analyser }`, named as the list names it, queues a failed analysis again with its attempts reset (202). An analysis that has not failed is `job_not_failed` (409); an analyser that does not apply to the media, or does not exist, is `analysis_not_found` (404); one not named as `<id>@<version>` is `invalid_analyser` (400). |

### Searching what is said

`GET /api/video/library/collections/:id/search?q=` (#498, `src/lib/video/library/search-api.ts`) finds where the collection's transcripts say a phrase, for a person (agents are refused), through the library's own `searchText`: at most 50 moments, each with the media, the matched words' times, the sentence and one either side, and its scene with its summary.
A query must be 1 to 200 characters (`invalid_field`, 400 otherwise); an unknown collection is `collection_not_found` (404).
It reads what a person can already read in the Studio and returns no path.

On both media routes a media id that is not a SHA-256 digest in lowercase hex is `invalid_id` (400), and one that is not registered is `media_not_found` (404).

Neither route returns an analysis's content, a path or an owner.

## Finding moments

A person describes what happens, what is shown or what it should mean, or pastes a line of narration, and gets the moments of a collection's watched videos that answer it, with a reason for each (#535).
`MomentFinder` (`src/lib/video/library/understanding/find.ts`) is the one way to do this, for a page or for the server itself:

1. **Rephrase.** A request and a librarian's note rarely share words, so a model first writes three notes and some words such a moment's note would hold, with a note for each side of a request that has several.
   It also says whether the request asks for printed words: a title, a caption, credits or a logo.
2. **Propose.** A keyword index in memory (BM25, `moment-index.ts`) over every moment and over the parts of the [stories](#understanding-moments-and-stories) gives the 120 nearest.
   A part of a story among them brings the moments it rests on, at most 40 more in all.
3. **Choose.** A model reads those, with their times, and names the ones that truly answer, best first, at most 20, with why, and for a moment the one picture that answers best, when there is one.
   It names them by number, so only stored moments and pictures that were offered are ever returned.
   An answer that names nothing it was offered is refused rather than kept as finding nothing, and so is a rephrasing without any text.

- **What a moment is found by** is its video and place, what is seen, the reading, the feeling, its kinds, how it is told, the words printed over it, and what its pictures show, are good for and could mean.
  What is seen may only describe someone whom the moment's people name, so the names of its people and of its speakers are always there too, for the index and for the model that chooses.
  Someone who may not be the speaker is said to be that, and so is a statement whose speaker is in doubt.
- **Its weight in the story** (`worth`) leaves nothing out: a moment that carries nothing may have the very picture that is asked for.
- **Titles and logos**, and pictures with words printed over them, are offered only when the request asks for printed words.
  A scene under its opening credits is offered, without those pictures.
- **How it is told** goes with every result: a memory, a dream, a recap or something imagined is never shown as if it happened.
- **Parts of a story** are its links, relationships, themes and statements.
  They are searched as moments are, from the stored story, and are shown with every moment they rest on.
  Its storylines are not among them: each is dozens of moments, which are found by themselves.
- **Across videos**, a request that asks how something changes or comes back, such as when two people trusted each other and when they no longer did, is answered from every video of the collection at once.
  Its results are given in the order of the story (`inOrder`): by season and episode, or by name without them, then by time.
  It is bound by the same 120 nearest entries and 20 results, so over a long series it gives the strongest instances and not every one.

Both calls are `claude-sonnet-5-6` at low effort, through the same launcher as the understanding's (`caller.ts`): on the person's Claude subscription or not at all.
Together they took 13 to 16 seconds and what would cost US$0.13 to 0.15 at list prices, in twelve requests over fifteen episodes on 2026-12-25; they read at most 160 entries, about 130,000 characters.
An answer is kept in `data/video-media/moment-search/`, and the same request over the same notes is answered from there.
An identical request made meanwhile joins the search under way.
A search belongs to the server: it goes on to its end and its answer is kept when the page that asked is closed or reloaded.
The cost kept and logged with an answer includes the calls for that request that failed before it; a call that reported no cost adds none.
These costs are not in the library's spending ledgers.
A video that is watched, or understood again, changes what can be found, so the next search is a new one, without a restart.
A video read since the server started is still searched while its drive is away.
The request and what is found are never logged.

Automatic production uses the same index, with its own choices: to pick the footage under each line of narration ([video-autopilot.md](video-autopilot.md#footage-under-narration), #536) and to find what to research in a collection too long to read whole ([video-autopilot.md](video-autopilot.md#finding-what-to-research), #537).

`POST /api/video/library/collections/[id]/find` with `{ request }` (1 to 600 characters, not blank) answers `{ found, inOrder, watched, videos }`: each result's moments with their times, place, how they are told, kinds, what is seen, its reading and who is there, why it answers, its `picture` with its place, time and what it shows or null, and for a part of a story its `part`, with what the story says.
When no video was watched yet, or none that was can be read because its drive is away, it is 409 `nothing_watched`; Claude not answering is 503 `claude_unavailable` with why (no Claude subscription signed in, its limit reached, the CLI not found), an answer that cannot be used 502 `unusable_answer`, and more than three searches at once 429 `busy`, which counts neither one that joins another nor one already answered.
A person only; agents are refused.

**Why no embeddings.**
The three ways to propose candidates were compared on 310 moments of three episodes with 24 requests, against a list of every good answer that a stronger model made by reading all of them.
The moments were those of the first viewing method, without speakers, several pictures or the parts of a story other than links.

| Candidates from | Good answers among the first 100 | After the model's choice: ranking (nDCG@10) | Results usable |
|---|---|---|---|
| The request's own words | 62% | not measured | not measured |
| Rephrased, keywords | 82% | 0.78 | 98% |
| Rephrased, keywords and local embeddings | 87% | 0.78 | 98% |

The embeddings row and both columns after the model's choice were measured with an earlier rule for word endings, with which the first two rows had 59% and 81%.

An embedding service would be one more thing to install, run and re-index, and changed nothing a person sees.
The comparison is to be repeated once a collection of many episodes has been watched, where candidates compete with many more moments.

## Collections

A person creates a collection and puts media in it (#420; `src/lib/video/media/collections.ts` and `src/lib/video/library/collections-api.ts`); nothing else does, and no job decides a basis.
The store lives with the [media registry](video-media-registry.md#collections), which the render pipeline is wired with, so whatever holds the registry reads collections without other wiring.

```text
data/video-media/collections/<id>.json    { id, title, rights, createdAt }
```

- **Creating.** The person states the id, the title and the rights: `basis`, `licence`, `credits`, `use` and `note`.
  The server sets `decidedBy: "person"` and the times: a request that names a decider or a time is refused, not ignored.
  The file is created exclusively and never rewritten, so an id that exists is refused as `collection_exists` whatever its file holds.
- **Rights are fixed at creation.** No route changes them, and a correction is a new collection.
  Media are put in a collection afterwards, one at a time, by the id of a media already imported (`POST /api/video/media`); importing stays there.
- **Filling.** Putting a media in a collection rewrites the media's record once, naming the collection and recording the collection's basis and licence as the media's rights ([the registry's rules](video-media-registry.md#collections)).
  The collection's media are derived from the records, so the list can never disagree with them.
- **Validation.** Everything a person states is untrusted and refused when it is wrong, never rewritten, and credits are published text, so they are kept exactly as written: not trimmed, normalised or reordered.
  - The id is lowercase letters, digits and single hyphens, at most 64 characters.
  - The title is 1 to 200 characters, and the licence is null or 1 to 200 characters; an open licence must name its licence.
  - The credits are 1 to 50 lines of 1 to 500 characters, and the note is null or at most 2,000 characters and may hold newlines.
  - No text may be blank.
    The title, the licence, each credit and the note refuse exactly these characters, which hide or reorder what a person reads or change where a line ends: the control characters U+0000 to U+001F and U+007F to U+009F (a note may still hold a line feed, U+000A, and no other), U+061C (the Arabic letter mark), U+180E (the Mongolian vowel separator), U+200B (the zero-width space), U+200E and U+200F (the left-to-right and right-to-left marks), U+2028 and U+2029 (the line and paragraph separators), U+202A to U+202E (the bidirectional embeddings and overrides), U+2060 to U+2064 (the word joiner and the invisible operators), U+2066 to U+206F (the bidirectional isolates and the deprecated format characters), U+FEFF (the byte order mark), U+FFF9 to U+FFFB (the interlinear annotation characters) and unpaired surrogates.
    Outside the tag block this is the set a pronunciation's word is held to (`PRONUNCIATION_REFUSED` in `src/lib/video/production/shape-narration.ts`), and `tests/collection-store.test.ts` holds the two to the same answer for every code point outside it.
  - The tag block, U+E0000 to U+E007F, is refused except inside one of three subdivision flags (#438).
    Tag characters are invisible and can spell hidden text, so a stray one in a credit would be published unseen.
    The three flags are the ones UTS #51 recommends for general interchange (RGI) and that are drawn as flags: England, the black flag U+1F3F4, then the lowercase tag letters g, b, e, n, g (U+E0067, U+E0062, U+E0065, U+E006E, U+E0067), then the cancel tag U+E007F; Scotland, the black flag, then the tag letters g, b, s, c, t, then the cancel tag; and Wales, the black flag, then the tag letters g, b, w, l, s, then the cancel tag.
    Every other tag character is refused, including the tags of a well-formed subdivision id that is not one of these three (a made-up id such as "zzzzzz", or an assigned one such as "ustx" for Texas), a bare region such as "001", tag capitals, a flag missing its cancel tag, a cancel tag alone and U+E0001 (the language tag).
    A note is checked one line at a time, so a line feed never joins the pieces of a broken sequence into a flag.
  - Every other character is allowed, whether or not it is invisible, so multilingual credits are kept as their authors wrote them.
    The zero-width non-joiner (U+200C), the zero-width joiner (U+200D) and the soft hyphen (U+00AD) are allowed because Persian, the Indic scripts and emoji sequences are spelled with them.
    The other format characters the list does not name are allowed too, for example U+0600 to U+0605 (the Arabic number marks), U+1D173 to U+1D17A (the musical format characters) and U+FE0F (a variation selector).
  - A file in the folder that is not a valid collection is ignored, as the registry ignores a malformed record.

A person reads and creates collections and puts media in them over the Production API's authority, as for media; agents are refused, and a caller with neither a credential nor the headers of a [Studio page request](video-production-api.md#studio-page-requests) is refused with 401.

| Route | Answers |
|---|---|
| `GET /api/video/library/collections` | `{ collections }`: each with its id, title, rights, creation time and media ids, oldest first. |
| `POST /api/video/library/collections` | `{ id, title, rights: { basis, licence?, credits, use, note? } }` creates one (201, `{ collection }`). `invalid_id`, `invalid_title`, `invalid_rights`, `invalid_basis`, `invalid_licence`, `invalid_credits`, `invalid_use` and `invalid_note` are 400; a missing, unknown or server-owned field is 400 as for every Production API request; an id that exists is `collection_exists` (409). |
| `GET /api/video/library/collections/:id` | `{ collection }` with its media ids; an id that could never exist is `invalid_id` (400), and one that does not exist is `collection_not_found` (404). |
| `POST /api/video/library/collections/:id/media` | `{ mediaId }` puts an imported media in the collection (200, `{ status, mediaId, collection: { id, at } }`, with `status` `added`, or `existing` when it was in this collection already). `invalid_id` (a malformed collection id in the path) and `invalid_media_id` are 400; `collection_not_found` and `media_not_found` are 404; a media another collection holds is `media_in_other_collection` (409, naming that collection's `collectionId`), and one an assignment not yet completed reserved for another collection is `media_reserved` (409, naming it); a media a generator made is `not_importable_media` (422). |

No response holds a path.
The log events are `[video library] collection_created` and `media_collected`, with the collection's id and the media's id, and never a title, credit or note.

## Indexing a folder in place

A person names a folder and a collection, in the Studio's [Media Library](video-studio-page.md#sections), and every supported video in the folder and its subfolders becomes media of that collection, without being copied (#505; `src/lib/video/library/folder-index.ts`).
It adds nothing to what a video goes through: each is [referenced](video-media-registry.md#referencing-a-video-in-place), put in the collection and processed by the same jobs as an import.

- **What is found.** Files named mp4, m4v, mov, mkv, avi, webm, ts, m2ts, mts, mpg, mpeg, wmv, flv or ogv, in name order with numbers read as numbers, so season 2 comes before season 10.
  Hidden files, links and CreatorBrio's own working folders are passed over.
  A folder with more than 2,000 videos is refused.
- **The working folder** holds the previews, transcripts and analyses.
  It is `<folder name> - CreatorBrio index` beside the folder, or `CreatorBrio index` inside it when the folder is a whole drive, so it is always on the same drive.
  A drive this computer can only read, as an NTFS drive on a Mac, is refused as `folder_not_writable`.
- **One video at a time.** All of a video's jobs finish before the next video is read, so each can be used as soon as it is ready.
- **Nothing is done twice.** `data/video-media/folders/<id>.json` keeps each video's size, time and state.
  A ready video whose size and time are unchanged is neither read nor processed again, and bytes already in the library, a second copy or an earlier import, keep the media they have.
- **Stopping.** Pause takes effect after the video in hand.
  A server that stops leaves the folder running, and it goes on once the server is started and the Studio is opened, or any other video request is made.
- **Failures.** A video with a fault of its own is marked failed with the reason, and the next one follows.
  A folder that cannot be reached, or something that needs setting up, pauses the folder with the reason, and so do three videos in a row that the disk stopped.
  Resume looks for new videos, tries the failed ones once more and goes on.
- **Scene summaries** follow by themselves once a video is ready ([above](#scene-summaries)); the next video never waits for them, and Pause holds them too.

| Route | Answers |
|---|---|
| `GET /api/video/library/folders` | `{ folders }`: each with its path (`path`), its working folder's path (`indexPath`), its state (`running`, `paused` with a `message` when it paused by itself, `finished`), how many videos it has and how many are ready, the failed ones by name with the reason, the names of those not in the library yet (`waiting`), how many of its ready videos are summarised, still will be, and need attention (`scenes`), and the video in hand with its step. |
| `POST /api/video/library/folders` | `{ collectionId, path }` starts indexing (202, `{ folder }`), or goes on with a folder already added. `invalid_id`, `invalid_path`, `not_a_folder`, `inside_data_directory`, `folder_too_large` and `no_videos` are 400; `folder_unreadable` is 403; `not_found` and `collection_not_found` are 404; `folder_not_writable` is 409. |
| `POST /api/video/library/folders/:id` | `{ action: "pause" }` or `{ action: "resume" }` (200, `{ folder }`); `folder_not_indexed` is 404. |
| `GET /api/video/library/browse?path=` | `{ path, parent, folders, videos }`: the names and paths of the folders inside one and of the supported videos directly in it, or, without a path, the connected drives and the home folder with `videos` empty. |

A person only; agents are refused.
These are the only video routes that answer with paths, because choosing a folder is what they are for; the log events (`folder_index_started`, `folder_video_registered`, `folder_video_failed`, `folder_index_paused`, `folder_index_finished`) hold ids, counts and codes only.

## Importing a film (runbook)

An operator imports a film into the source library with the running app and its Production API, as the qualification films were imported for #431.
Nothing here enters the repository: the films stay outside it, and the steps never print the human key.

Before starting, the app is running on 127.0.0.1 (the built server or the development server; the API answers only on a loopback host), FFmpeg and ffprobe are installed where the server finds them, and `<data>` below is the `data/` folder of the checkout the server was started from.

1. **Rights first.** Decide the collection's `basis` and `use` before downloading anything, because they are fixed once the collection exists.
   For `open-licence`, read the film's official licence or sharing page and write its licence and credits exactly as it asks to be credited; they are published as written in every export's `credits.txt`.
   For `third-party-exception`, the terms come from the founder's recorded decision (as #450's will), and any licence information is recorded beside the basis as information only, never as what authorizes the use.
   Material whose terms do not allow publishing what is made from it is `internal-only`.
   Once a media is put in a collection it cannot be moved or removed until #433, and importing the same file again gives the same media id, so a collection made with the wrong rights cannot be corrected for a film already in it.
2. **Download from the official source** and check the file a published checksum names against it (`md5 -q <file>`, compared with the `.md5` file beside the download); record when none is published.
   A checksum may name the file inside an archive rather than the archive (Sintel's `.md5` beside `Sintel.2010.1080p.mkv.zip` names `Sintel.2010.1080p.mkv`), so unpack the archive (`unzip`) first in that case and check what it names.
3. **Subtitles in the container.** The transcript is read from an English (or unlabelled) text subtitle stream inside the file ([Text subtitles](#text-subtitles)).
   When the film ships its subtitles as a separate SubRip file, add it as the first subtitle stream, labelled English, copying the video and sound without re-encoding them:
   `ffmpeg -nostdin -i <film> -i <film>-en.srt -map '0:v' -map '0:a?' -map '1:s' -map '0:s?' -c copy -metadata:s:s:0 language=eng <film>-en.mkv`.
   Only the video, sound and subtitle streams are kept, so a QuickTime timecode track, which Matroska cannot hold, does not stop it, and the film's own subtitle streams, text or pictures, are copied after the added one; the quotes keep a shell from reading `?` as a pattern.
   An MP4 or QuickTime film's own subtitles are usually `mov_text`, which Matroska cannot hold, so for such a film that has subtitles add `-c:s srt` after `-c copy`: every subtitle stream is then written as SubRip, and the video and sound are still copied.
   Then list the subtitle streams and check that the first is the added one and the only one labelled English: `ffprobe -v error -select_streams s -show_entries stream=index:stream_tags=language -of csv=p=0 <film>-en.mkv`.
   Check the subtitles against the sound at the film's first and last lines (with whisper.cpp, or by listening); a SubRip file made for another cut drifts.
4. **The human key.** The key file `<data>/video-studio.key` is created by the first request that carries the `x-creatorbrio-human-key` header with any value, which is refused: `curl -s -o /dev/null -H 'x-creatorbrio-human-key: bootstrap' http://127.0.0.1:<port>/api/video/media`.
   Every later request reads it from the file without printing it or putting it in curl's arguments, where another account could see it in the process list: `-H @<(printf 'x-creatorbrio-human-key: %s\n' "$(cat <data>/video-studio.key)")` in bash or zsh.
   Every request with a body also sends `-H 'content-type: application/json'`; without it the server answers 415.
5. **Create the collection** as a person: `POST /api/video/library/collections` with `{ id, title, rights: { basis, licence, credits, use, note } }`.
6. **Import the file** by its absolute path with `POST /api/video/media` `{ "path": "<absolute path>" }`; the original is copied into the registry, content-addressed and read-only, and the answer `{ status, media }` names it as `media.mediaId`.
7. **Put it in the collection** with `POST /api/video/library/collections/<id>/media` `{ "mediaId": "<mediaId>" }`.
8. **Wait for the analyses.** `GET /api/video/library/media/<mediaId>` lists each analysis as `<id>@<version>` (`creatorbrio.subtitles@1`, `creatorbrio.shots@1`, `creatorbrio.speech@1`) with its state and, once it succeeded, its counts; for the 12 to 15 minute qualification films the subtitles and shots reached `succeeded` within minutes, and speech recognition, which came later (#418), finds their English subtitles and succeeds at once without transcribing (`none: "has-text-subtitles"`).
   A failed one is retried with `POST /api/video/library/media/<mediaId>/retry` `{ "analyser": "creatorbrio.shots@1" }`, naming it as the list does.
   A film with no usable text subtitles is heard by [speech recognition](#speech-recognition) once whisper.cpp and its model are set up, which takes minutes more.
9. **Read it back.** `GET /api/video/library/collections/<id>` lists the collection's media, and step 8's counts are the words, sentences and shots the source library reads with `createSourceLibrary(await readStoredLibrarySnapshot(new MediaRegistry({ dataDir })))`.
   No route serves that read yet, and research reads a library only once the app gives it one (later in #398), so the qualification films were read back with a small script outside the repository that imports those modules.

A render of a production that uses the film then carries the collection's credits, and the internal-use notice when it is `internal-only` ([Credits and internal use](video-rendering.md#credits-and-internal-use)).

The qualification library was imported this way on 2026-12-17:

| Collection | Source | Rights | Subtitles |
|---|---|---|---|
| `sintel` "Sintel" | `Sintel.2010.1080p.mkv`, unpacked from `Sintel.2010.1080p.mkv.zip` on download.blender.org (`durian/movies`) and checked against the published MD5 that names it | `open-licence`, CC BY 3.0, `publishable`; credit "© copyright Blender Foundation \| durian.blender.org", the form durian.blender.org/sharing gives | English SubRip stream already in the file |
| `tears-of-steel` "Tears of Steel" | `tears_of_steel_1080p.mov`, unpacked from `tears_of_steel_1080p.mov.zip` on download.blender.org (`demo/movies/ToS`); no checksum is published | `open-licence`, CC BY 3.0, `internal-only`, because its original soundtrack is CC BY-ND 3.0 (`copyright.txt`); credits "(CC) Blender Foundation \| mango.blender.org" and "Original soundtrack (C) Joram Letwory - www.tearsofsteel.org, CC BY-ND 3.0" | `subtitles/TOS-en.srt` added by stream copy, checked at the first and last lines |

A render of both films' clips, recorded on #431, published `credits.txt` with the internal-use notice first and both collections' credits in order of first use, and a render of Sintel alone published its credit without the notice.

## The fixture library

`tests/helpers/source-library-fixture.ts` is an authored analysis of a short synthetic clip: six hard-cut colour shots of 4 s under a tone, two invented characters, seven sentences, three scenes, and a second, internal-only collection.
`fixtureSnapshot()` needs nothing installed; `buildFixtureClip(dir)` renders the clip with FFmpeg and keys the analysis to its real hash.
`tests/source-library-fixture.test.ts` checks that it keeps the contract's guarantees, and `tests/source-library.test.ts` holds the in-memory library's tests over it.

## Not built yet

- Importing the source approved under F4 ([#450](https://github.com/mk-global/creatorbrio/issues/450)).
- Taking a media out of a collection or moving it to another ([#433](https://github.com/mk-global/creatorbrio/issues/433)): a media stays in the collection it was put in, so a collection created with the wrong rights is corrected by a new collection for media not yet put in it.
- Full-series indexing, an external volume and thumbnails (deferred on #398).
