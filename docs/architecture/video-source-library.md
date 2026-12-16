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
  `use` is `publishable` or `internal-only`, with a note saying why, for material whose terms forbid publishing what is made from it (a soundtrack under a no-derivatives licence, for example).
  The basis is always the person's decision, and covers every clip from the collection: there is no per-clip approval.
  The export package carries the credits.
- **An analysis per media**:
  - a transcript, the production's own `Transcript` type unchanged, from the media's text subtitles or from speech recognition;
  - shots, which tile the media from start to end without gaps;
  - scene summaries, each a run of whole shots naming the characters present as written and what happens.
    A character is a name, not an identity: there is no character registry and no face recognition.
- **The library version**: a SHA-256 of every collection record and every analysis it reads, and a version per collection.
  A fingerprint that names it reruns only the work whose library changed.

Times are integer microseconds into the media, as transcript words and a clip's `SourceRange` count them, so a resolved range is a clip's source as it stands.

## The transcript's guarantees

Beyond the `Transcript` type itself, the library guarantees the following, and refuses a snapshot that breaks them with a `SourceLibraryError` naming what broke:
- words are in time order, inside the media, non-empty and without white space, with ids unique within the media, so a `spoken` anchor names them;
- each utterance is one sentence of consecutive words, so an utterance's last word is a sentence end;
- a word is in at most one sentence;
- a correction names a known word at most once, and its text is words separated by single spaces;
- shots tile the media, and a scene starts at its first shot's start and ends at its last shot's end.

## Readable words

Every read gives the transcript's readable words: each word as its correction says, `filler` words kept as they are heard, and `breath` words left out.
Span and document text, search and quote resolution all read these same words, so the claim quote check and quote resolution never see different text.
A word outside every utterance reads as a sentence of its own.
An anchor that starts or ends at a breath word reads from or to the nearest readable word inside it; one naming only breath words reads nothing.

## Reading it

The read interface is `SourceLibrary`: pure and synchronous, over one snapshot of collections and analyses.
`createSourceLibrary(snapshot)` in `src/lib/video/library/source-library.ts` answers it in memory, without side effects (#406).

| Call | What it answers |
|---|---|
| `collections()`, `collection(id)`, `collectionOf(mediaId)`, `analysis(mediaId)` | The records as stored |
| `searchText(query, { collectionId?, limit? })` | Spans whose words are the query's words, consecutive, compared by letters and digits as the narration check compares words, with their media, range and scene |
| `searchCharacter(name, options)` | Scenes naming a character, compared without regard to case or accents |
| `resolveQuote(mediaId, quote)` | The words that say a quote, found as the claim quote check finds it, as a `spoken` anchor and a source range |
| `researchDocuments(collectionId)` | The collection's transcripts as research documents |
| `resolveChunkQuote(chunkId, quote)` | The words of one research document that say a quote |
| `spanOf(anchor)` | The words a `spoken` anchor names |
| `contextOf(anchor, { sentences? })` | The transcript around a moment: its scene, every sentence with a word in that scene, the sentences holding the moment, and up to `sentences` (3 by default, at most 20) before and after it across scene boundaries |
| `version`, `collectionVersion(id)` | The fingerprints above |

### Quotes agree with the quote check by construction

A research document (`TranscriptChunk`) is a stretch of one media's transcript: its words joined by single spaces, with each word's character range in that text and the text's SHA-256 as the source's `blob`.
The claim quote check reads exactly that text, and quote resolution finds a quote with the same function the check uses (`locateQuote`, after `normalizeForQuote`), then maps the character range it found back to the words it touches.
So any quote the check accepts in a document resolves to words and times, and a quote that starts or ends inside a word is widened to the whole word.

A document holds at most 6,000 characters (`CHUNK_CHARS`), half of what research reads of a page.
Its id is `<mediaId>:<first word id>`, stable for a given analysis, and it names the scenes its sentences belong to (`sceneIds`).

### Dialogue is read in its context

Research reads a line of dialogue with its scene and the exchanges around it before interpreting it (founder decision of 2026-12-15 on #398), so no document boundary may cut off the context a line relies on:
- With scene summaries, a document holds whole scenes, as many as fit; a sentence belongs to the scene its first word starts in.
- A scene longer than a document is cut at sentence ends, and each of its documents after the first repeats the last 3 sentences of the one before (fewer only when the next sentence would not fit beside them).
  A quote in the repeated sentences resolves to the same words from either document.
- Without summaries, the whole transcript is cut the same way.
- Only a single sentence longer than a document is cut between words.

`contextOf` gives the verifier and the researcher a cited passage with its surrounding lines; its `at` always holds the anchored words.

## Composition helpers

The contract also declares the helpers realisation calls (implemented by B3):
- `SnapRange`: moves a range's edges to sentence ends and, where a cut lies within the handles, onto the cut, never shortening the words it holds or leaving the media;
- `FootageCandidates`: footage near a piece of evidence, made of whole shots where it can be, nearest first, for narration about that evidence;
- `VerifyDialogue`: transcribes a placed dialogue clip's range again and compares it with its anchored words by the narration check's word difference.
  A check this environment cannot run is `not-run` with its reason, never `passed`.

## Storage

The library is to be plain files keyed by media hash and analyser version, beside the media registry, built by durable background jobs as the registry's preview files are: no database, vector store or knowledge graph.
An analyser upgrade writes new files beside the old ones, and the library version changes with them.
Ingestion and the files' layout are B2's.

## The fixture library

`tests/helpers/source-library-fixture.ts` is an authored analysis of a short synthetic clip: six hard-cut colour shots of 4 s under a tone, two invented characters, seven sentences, three scenes, and a second, internal-only collection.
`fixtureSnapshot()` needs nothing installed; `buildFixtureClip(dir)` renders the clip with FFmpeg and keys the analysis to its real hash.
`tests/source-library-fixture.test.ts` checks that it keeps the contract's guarantees, and `tests/source-library.test.ts` holds the in-memory library's tests over it.

## Not built yet

- Ingestion: subtitle import, whisper.cpp transcription, shot detection, scene summaries, the files the library is read from, and the per-collection basis recorded in the media registry (B2).
- The composition helpers' implementations (B3).
- Full-series indexing, an external volume and thumbnails (deferred on #398).
