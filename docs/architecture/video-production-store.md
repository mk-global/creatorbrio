# Video Studio production store

[← Architecture](README.md)

The production store (`src/lib/video/production/store/`, WS1 #118) keeps Video Studio productions on disk.
Each production's document, its bounded undo and redo history, its named versions and any open agent run survive a restart.
The Production API ([video-production-api.md](video-production-api.md)) is its only caller; the [Studio page](video-studio-page.md) reaches it only through that API.

## Layout

```text
data/video/<productionId>/
  journal/<generation>.json   immutable state records; the highest generation is current
  snapshots/<sha256>.json     immutable production documents, named by content hash
  tmp/                        files being written; never read
  quarantine/                 copies of damaged files, kept by explicit recovery
  autopilot/                  automatic production's run record and step ledger (#283); never collected
  sources/<sha256>.txt        research source text, named by the hash its source records (#343); never collected
  transcripts/<mediaId>.json  word timings of each narration take automatic production bought (#348); never collected
```

Automatic production's folder holds its run record, step records, model attempts and reports, and its lease under `autopilot/lease/`.
The lease is a sequence of numbered records, each created whole and exclusively, and the highest is current: a process takes a free lease, or one whose owner process is gone, by creating the next number, and releases it by recording the release as the next number, so nothing is deleted to take it and two processes never both hold it.
A lease owned under another host name is never taken, and neither is one whose owner was recorded without a process start time while its process id is in use again.
If either keeps a production's automatic run from starting, stop the server, delete that production's `autopilot/lease/` folder and start it again.

A journal record is the complete persisted state of one production: the current document, the undo and redo steps, the named versions and the open run.
It refers to every document by hash, so a record is small, and a document shared by many records is stored once.
Records carry `format` and `formatVersion` (2); documents carry the Production `schemaVersion` (16 since #587, which added the episode labels to a video's direction; 15 since #531, which added the motion graphics chosen for a video and how a brand likes them; 14 since #559, which added the video's music and the brand's in the playbook; 13 since #556, which added the narrator's level to a scene's cut; 12 since #554, which added a storyboard's direction, a scene's cut and how a realization laid its take; 11 since #537, which added research sources made from notes of what is seen; 10 since #514, which added the picture shares of the playbook's mix; 9 since #513, which added a still's source moment and a scene's chosen pictures; 8 since #515, which added the storyboard's story plan; 7 since #512, which added the brief's copy of the brand's Video Playbook; 6 since #510, which added a narration direction's tone; 5 since #380, which added a script line's authorship stamp; 4 since #342, which added claim evidence and verdicts, script chapters and the voice's engine; 3 since #281, which added automatic-advance records; documents of versions 2 to 15 are migrated unchanged in memory when read).
Format version 2 (#280) stores an open run's scope as typed targets and adds the `unlabel` event.
Version 1 records are still read, their run scope (scene ids) as scene targets; a build that knows only version 1 reports a version 2 record as `unsupported_version`, never as damage.
Media bytes are never stored here: documents refer to media by hash only.

## One mutation path

The store adds no editing logic.
Every change is decided by the change-set engine from #115 (`applyToHistory`, `undo`, `redo`, `labelRevision`, `restoreLabel`, `beginRun`, `endRun`), which admits each new document through `admitProduction()`.
When the store is given a `ledger` (the [media registry](video-media-registry.md), as `apiContext()` does), every state it creates, changes, undoes, redoes, restores from a label or decides for an agent run is admitted against it.
When it is also given a capability catalog (`capabilities`, as `apiContext()` does), the parameters of every graphics clip whose capability the catalog knows must pass that capability's own check; unknown capabilities stay admissible and are refused only at [export](video-rendering.md#capabilities).
States already stored are read without this check; every state committed after them must pass it, so a stored state with invalid parameters can only be followed by a change that makes them valid or removes the clip.
Stored states are read without it, and explicit recovery recommits an earlier stored state as it was.
The store only loads the current state and persists what the engine returns.
Every document is admitted again when it is read, and its content must match its hash.

## Commit protocol

To move from generation G to G+1:

1. load record G and its documents;
2. run the engine; a conflict or rejection ends here and writes nothing;
3. write each new document to `tmp/`, fsync it, and hard-link it to `snapshots/<hash>.json`, then fsync that directory;
4. write record G+1 to `tmp/`, fsync it, and hard-link it to `journal/<G+1>.json`;
5. fsync the journal directory.

Step 4 is the commit point.
`link()` fails with `EEXIST` if the target exists, atomically and in every process, so exactly one writer can create generation G+1.
A writer that loses reloads the new state and runs the engine again, so a change set's `baseRevision` is always checked against the state it is committed on top of.
A stale change set comes back as the engine's `stale_revision` conflict; a change that is still valid, for example after another writer only added a label, is committed on top.
After eight lost attempts in a row the store answers `contended`.

## Concurrency guarantee

- **Several processes:** two writers, in one process or in several, can never both commit the same generation, and so can never overwrite each other.
  This holds without any lock, so there is no stale lock to detect or break: a process that dies mid-write leaves at most an unreferenced temporary file or document.
  `tests/production-store-processes.test.ts` checks this with real OS processes. In those tests, six processes race, and every applied change is a distinct revision with no lost update. Five processes submit against one revision, and exactly one succeeds. Processes killed with SIGKILL mid-edit always leave a readable production.
- **One process:** a mutex per production and store instance serialises that instance's writers, which only saves retries.
  The mutex in `src/lib/data.ts` is not used and is not relied on for anything across processes.
- **Readers** see only whole records, because a record appears under its final name only after it has been written and fsynced.

## Crash behaviour

`tests/production-store.test.ts` simulates a crash at every file-system call of create, edit, undo, label, begin-run and discard-run, with and without a torn temporary write.
From the failing call onwards every call fails, as if the process had stopped.
There are 72 crash points in all (144 trials with the torn-write variant), and each reopens to exactly the previous state or the new one, after which the store keeps working.

Durability across power loss depends on the file system and the disk honouring `fsync`, which has not been measured.
The store claims crash consistency for process crashes, which the tests verify. It does not claim power-loss durability.

## Damage and unsupported versions

- An unreadable, structurally invalid or misplaced record, a missing document, or a document that fails admission or does not match its hash is reported as `corrupt`.
- A record or document from a newer CreatorBrio is reported as `unsupported_version`.
- File-system failures are reported as `io_error` with the operation and error code.
- None of these is replaced by a default or an older state.
  Writes are refused while the current state cannot be read, and listing reports a damaged production without failing the others.
- `recover(id, { fromGeneration })` is an explicit decision to continue from an earlier, intact generation.
  It commits that state as a new generation, copies the damaged record and documents to `quarantine/`, and leaves the damaged record in the journal.
  It is refused while the current state is readable, and for an `unsupported_version` record, so data written by a newer version is never hidden.

## Schema upgrades and rollback

A schema upgrade is one-way.
Reading changes nothing on disk: a document of an older schema is migrated in memory each time it is read.
The first write after an upgrade (a change, a history command, a label, a run's start or decision, or a recovery) stores every document its new record names, which are the current one, every undo and redo step, every named version and an open run's base, as new snapshots in the new schema.
From then on an older CreatorBrio reports the production as `unsupported_version` and refuses to change or recover it.
Automatic production's records in `autopilot/` follow the rules of the code that wrote them too: for example, a history hold saved by the schema 4 code digests the document without its schema version, which the schema 3 code does not recognise, so after a rollback of the code alone it could release a paused run over the person's undo.
A render still queued or running from before an upgrade is joined by a request for the same revision after it ([render jobs](video-rendering.md#render-jobs)).

A rollback therefore needs a copy of `data/video/` and `data/video-renders/` taken before the upgrade, with the server stopped.
To roll back, stop the server, return to the older CreatorBrio and put both folders back whole from that copy, every production's `autopilot/` folder included.
Work done after the upgrade is lost, so download any render you want to keep first.
`data/video-renders/` belongs in the copy because each render's `request.json` holds its production document in the schema it was requested in, and code from before #374 does not check that version: it would list such renders and, when it retries one or queues again a render left queued or running, compile a document of a schema it does not know (later code fails such a render as `snapshot_invalid` instead).
`data/video-media/` can stay as it is: its records hold no production document and carry their own version, which schemas 4 and 5 did not change, and media registered after the upgrade are simply not named by the restored productions.

Schema 5 (#380) adds only the optional authorship stamp of a script line ([Script line authorship](video-production-api.md#script-line-authorship)), and its migration changes only the version: no line is given a stamp it did not have, so nothing that digests a document or its lines changes when one is read.
The rollback above applies to it unchanged.

## Agent runs across a restart

An open run records its owner: the store instance that began it, with the process id and host.
Another store instance, for example after a restart, reports `recoveryRequired`, including whether the owning process is still alive on this host.
It refuses every change with `recovery_required` until a person calls `resolveInterruptedRun` with `keep`, `discard` or `resume`.
A run is therefore never kept, discarded or continued automatically, and its edits stay marked as part of an unfinished run.
The one exception is production-service's own runs (ids `svc-…`, #283): when the person resumes automatic production, the service keeps a run of its own that a stopped process left open, because each change set in it was a complete step; it is refused while that process still lives.
An agent's interrupted run is always the person's decision.
If the original owner tries to continue after someone else ended its run, the engine answers `no_open_run`.

## History for automatic production

`historySince(productionId, afterGeneration)` is a read-only query for automatic production (#283): it returns the newest history command (undo, redo, label restore, recovery) after a generation with the document it left, and whether the journal still reaches back that far, since only the newest records are retained.
It changes nothing and takes no lock, so a commit may delete an old record while it reads: it then lists the journal again, a bounded number of times.
A production folder whose journal holds no record is reported as not found.

## Reading the journal

`journal(productionId, { through })` is a read-only query for who made what (#372): the records from generation `through` (the current one by default) back, newest first, each with its event, the run open after it and its document.
The production view asks it who wrote an automatic caption's stored words ([video-autopilot.md](video-autopilot.md#script)).
It changes nothing, takes no lock and adds no write path.
It reads only consecutive generations, and stops, answering with the records it has, at a gap, at the first record or document it cannot read (collected while it reads, damaged, or from a newer CreatorBrio), after 80 records (`JOURNAL_READ_BOUND.records`: the 64 collection keeps and the 16 written before it next runs) or after two seconds (`JOURNAL_READ_BOUND.ms`).
Only the newest 64 generations are always there, so an answer is guaranteed only for what happened within them.
Only a first record that cannot be read is reported as a failure.
A caller that finds no answer in the records it got says it cannot tell, never guesses: what was collected, quarantined or recovered over is history it does not have.
Documents are read through the store's cache by content hash, so a repeated read costs the records only.

## Disk use

Every 16 generations the store deletes journal records outside the newest 64.
It also deletes documents and temporary files that no retained record names and that are older than ten minutes.
Writing a document that already exists refreshes its modification time, so collection does not remove a document a slow writer is about to reference.
If any retained record cannot be read, collection leaves documents alone.

## Named versions

A production keeps at most 1,000 named versions (`MAX_LABELS`).
The limit is enforced when a label is written: a new name beyond it is refused with `limit_exceeded`, while relabelling an existing name still works (#280).
Before #280 the limit was checked only when a record was read, so a 1,001st label was accepted and every later load reported the production as damaged.

Labels named `auto-…` belong to automatic production (#278).
The person's label route refuses that prefix, and `removeLabels` removes only such names.
Labels named `auto-…` that a person made before #280, when the route still accepted them, are protected by the caller: production-service prunes only names its own run record shows it created ([#283](https://github.com/mk-global/creatorbrio/issues/283)).
`removeLabels` is journalled as an `unlabel` event and is not reachable over HTTP; only production-service calls it, through its own in-process object.

## Limits

- Hard links are required. File systems without them, such as FAT or exFAT volumes, answer `io_error`, and nothing is written.
- Ownership of a run is decided by process id on one host; on another host the owner's state is reported as unknown.
- Collection's ten-minute grace period assumes no writer pauses longer than that between writing a document and committing its record.
