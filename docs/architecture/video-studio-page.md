# Video Studio page

The Studio page at `/studio` is where a person makes a video and edits it ([#150](https://github.com/mk-global/creatorbrio/issues/150), [#498](https://github.com/mk-global/creatorbrio/issues/498)).
It opens without pairing or a key on this computer (#493).
It is a workspace of five sections with its own navigation, **Overview**, **My Videos**, **Media Library**, **Creative Library** and **Thumbnails** ([Sections](#sections), #507, #528, #609, #614), so managing footage, making a video and working on an existing one do not depend on each other.
A video is made from footage in the source library or from a topic, with a creative direction, and followed while it is generated; or started as a blank timeline.
In the editor a person imports media by path, previews the production with its sound, captions and graphics, edits the timeline and the graphics, undoes and redoes, and exports a verified MP4.
It is a client of the [Production API](video-production-api.md) and nothing else: it owns no production state, writes nothing itself, and holds no key.

## What a person does

1. **Make a video, or open one** ([Making a video](#making-a-video)).
   Overview offers **From my library**, **From a topic** and **Blank timeline**, and the recent productions as cards: a frame from the video's first footage (its poster, or a plain card, without one), its length, name, state (for a video Claude makes, what Claude is doing or waits for, `src/lib/video/studio/director.ts`; for an older one "Generating", "Needs your decision", "Ready to review" or "Draft"), the collection it was made from and when it was last edited.
   Overview shows the eight most recent, with **View all** leading to My Videos, which has every one, 24 at a time.
   A blank timeline is an empty YouTube video (1920 × 1080) or Instagram Reel (1080 × 1920) at 30 frames per second, with footage, image, music, title and caption tracks.
   The open production is in the address (`/studio?production=<id>`, with `&view=progress` or `&view=edit`), so a reload or a restart reopens it; without a view, a video Claude makes opens on its progress, and so does one whose automatic run is generating or has no rendered draft; any other opens in the editor.
   The header names it and its revision; in a narrow window a long name is cut short, its whole text in a tooltip, and the revision never wraps (#368).
   The editor has the story on the left, the player on the right and the timeline across the bottom ([The editor's panels](#the-editors-panels), #499).
2. **Import media by path** in the **Media** tab.
   CreatorBrio copies the file into its library and prepares a preview copy; the original is never changed.
   **Add to timeline** places a library item on the track for its kind, after what is already there; a sound too short to be music goes on a Sounds track of its own (#559).
   **Use as music** lays a song of the creator's under the whole narrated video, where automatic production keeps it fitting ([Music](video-autopilot.md#music)).
3. **Edit.**
   On the timeline, drag to move or trim, or use the keyboard (the **Keyboard** button lists the keys); split at the playhead, swap neighbours and delete from the toolbar.
   In the **Properties** tab (the Inspector), add a title card, a lower third or captions at the playhead, and edit their text, position, colour and caption cues.
   Every edit is one step in the history: **Undo** and **Redo** in the header, or Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z.
4. **Preview** with Space or the transport: the picture, its sound and the music play together, with the captions and graphics the export draws.
   The left panel is 27rem wide, or 40% of a row under about 1,080 pixels, less where the preview needs the width to keep its transport whole, and the transport puts its timecode on a row of its own under the buttons (#368).
5. **Export** from the header: the render is verified against the checks of the profile its canvas takes (Instagram Reel, or YouTube video for a 16:9 production) before the MP4, the SRT and WebVTT captions and the manifest can be downloaded.
   A **Credits** download (`credits.txt`) is offered only when the render's files include it, which is when its media belong to a source library collection (#430).

## Sections

A bar across the top of the Studio links the sections and holds **Create video**, a menu of the same three ways to make one (`src/components/studio/StudioNav.tsx`).
CreatorBrio's own sidebar has one entry for the Studio.
A section is in the address: `/studio` is Overview, `?section=videos` My Videos, `?section=library` Media Library, and `?section=library&collection=<id>` one collection; an unknown section is Overview.
Another section is one more entry in `SECTIONS` and its screen in `StudioApp`.
The screens for making a video and the editor keep their own headers and do not show the bar.

**Media Library** (`src/components/studio/library/`) is where footage is managed, whether or not a video is being made; it uses the source library's own [routes](video-source-library.md) and holds no state of its own.

- **New collection** asks for a name, why the footage may be used, whether videos made from it may be published, and the credits.
  None of the rights is chosen beforehand, because a collection's name, rights and credits can never be changed (#420); a note says so, and credits left empty become the collection's name.
- **Add footage** takes a whole folder or one video, into a collection chosen there or a new one made in the same step.
  A folder is chosen from the drives and folders the server lists, because a browser never tells a page where a folder is, or by its path; each folder says how many videos are directly in it, and its videos are [indexed in place](video-source-library.md#indexing-a-folder-in-place).
  One video is imported by its path, which copies it into CreatorBrio's own library, and the dialog says so.
  A long copy goes on when the dialog is closed, as long as the Studio stays open; a refusal is then told on whatever Studio screen is open.
  When a new collection was made and its footage was then refused, the collection stays and a second try uses it.
- **A collection's card** says whether it is ready, being prepared or indexed, paused, or needs attention, and how many videos could not be indexed.
- **A collection** shows its videos by season, from the episode codes in their file names (`seasons.ts`): a frame, the running time, and what each is ready for or why it is not.
  A video its folder has not brought in yet is listed by name under its season.
  A video plays from its preview copy, a failed analysis can be tried again, and **Find a moment** searches what happens, what is shown and what is said.
- **Indexing** goes on in the server when the page is left.
  Each folder shows how many videos are ready, the one in hand and its step, why it paused, those that failed and why, where the originals are and where their index is, with **Pause**, **Resume**, or **Rescan** once it is done, which finds new videos and tries the failed ones again without repeating any that are ready.
- **Scene summaries** are part of indexing: they are written by themselves once a video is ready, and the page asks for no budget and has no button to start them (#519).
  The panel says how many ready videos are summarised, the one in hand, why any are waiting and when they go on, the videos that need attention with **Try now**, and what they have cost (`scene-summaries.ts`).
  A collection is ready while its scenes are still being summarised, and its card and folders say how far they are; the [worker](video-source-library.md#scene-summaries) decides everything else.
  A second panel does the same for the videos [watched](video-source-library.md#understanding-moments-and-stories) (#534), and can pause it (`UnderstandingPanel.tsx`, `understanding-view.ts`).
  A watched video's player lists its moments under it, with its best picture, what is seen, the reading of it and how it is told when it is a recap, a memory, a dream or the like; choosing one plays it, and they can be narrowed to the key moments or to one kind (`MomentList.tsx`, `MomentRow.tsx`).
  Who says what, only where that is sure, and the pictures to use elsewhere, each with what it shows and is good for, are folded under each moment; the people with their faces, storylines, connections and statements that matter later are folded under the synopsis (`StoryDetails.tsx`).
- **Make a video from it** opens the footage step with that collection.

**Creative Library** (`src/components/studio/motion/`) is the library of motion graphics made by describing them, and of the transitions, effects and editing techniques learned from videos (#528, #608); `?section=motion&graphic=<id>` is one of them, and `?section=motion&learn=new` or `learn=<id>` learns from a video (#529, #530), and `research=new` or `research=<id>` researches a subject (#530) ([video-motion-graphics.md](video-motion-graphics.md)).
**Thumbnails** (`src/components/studio/thumbnails/`) opens on making thumbnails (#614); `project=<id>` is one video's, and `with=<pattern id>` begins with a pattern ([video-thumbnail-making.md](video-thumbnail-making.md)).
Its other side is the Thumbnail Library (#609): `view=patterns`, `references`, `lessons` or `collections` is one of its views, and `pattern=<id>`, `reference=<id>` or `compare=<id>,<id>` one thing in it ([video-thumbnail-library.md](video-thumbnail-library.md)).

## Making a video

Each screen is in the address (`?create=library`, then `&step=direction`; `?create=topic`; `?create=blank`), so Back and Forward move between them, and what the person entered is kept for the browser tab (`creation-prefs.ts`) until the video starts, so going back loses nothing.
Choices that are a preference (platform, length, brand, narration, balance) are remembered on this computer for the next video, but never over what the brand says now ([video-playbook.md](video-playbook.md#what-comes-first)) (#512).
A typed length is remembered like a quick choice; a range is only that video's, as typed balance numbers are (#558).

1. **Footage** (from the library only).
   The source library's collections are listed newest first, each with a frame, its number of videos and whether its rights keep it internal.
   The chosen collection shows whether its rights keep it internal and its videos by season: a frame a fifth of the way in (the stored poster is the first frame, often black), the episode code and title read from the imported file's name (`media-labels.ts`), its running time and what it is ready for (transcript words, shots, scenes), from its analyses.
   A video is choosable once its transcript has words and its shots are found; one still being prepared, failed or without speech says so.
   A collection opens with all its ready videos chosen, and the person may choose others; only the chosen ones are used (`mediaIds`, always sent, so a collection that grows afterwards does not change the video).
   A selection the person made, cleared or comes back to is never replaced; choosing another collection starts from its own default (#502).
   There is no limit to how many are chosen (#622): Claude looks up what it needs, and the screen only says how many it can search by meaning because they were watched.
   **Find a moment**, above the videos, takes a description of what happens, what is shown or what it should mean and gives the moments that [answer it](video-source-library.md#finding-moments), each with its picture, its times, who is there and why, and with how it is told when it is a dream, a memory or a recap (#535).
   A result opens at the picture that answers best, when there is one, and a request that asks how something changes is answered in the order of the episodes.
   As **Exact line**, it searches what is said in the collection's transcripts and plays the moment from just before the line, with the episode, time and scene summary.
   This step only chooses footage: it says how far a folder still being indexed is, and **Manage library** opens the collection in Media Library, where footage is added (#507).
   A video becomes choosable when it is ready, while the others are still being processed.
2. **Creative direction.**
   The kind of video is a preset, and none asks for anything until the person chooses one (the screen opens on Custom, #642): Episode recap, Character analysis, Scene breakdown, Video essay, Compilation with commentary or Custom from footage; Explainer, Documentary, Educational, Storytelling or Custom from a topic (`creative-presets.ts`).
   A preset is a sentence of direction written into the instruction after the person's own words, saying that their direction wins where the two differ, so the engine, its prompts and its fingerprints are unchanged, and topic research, which searches the web from the instruction's opening words, searches for what the person asked about.
   The person writes a working title (the production's name; without one the page names it from the person's own direction, never the preset's sentence, by the server's rule, `nameFromText()`), the creative direction and optional additional instructions, up to 10,000 characters in all with line breaks kept, counted as the server stores them.
   The panel beside it shows what the video is made from and only what changes the video: platform, length, brand, narration on or off with the voice it would use, the balance of narration and footage (from footage), and how captions are made.
   **Length** is a quick choice (about 1, 3, 5, 10, 15, 20 or 30 minutes, or 30, 60 or 90 seconds for a Reel) or **Custom**, any length in minutes and seconds the format can have: 15 to 90 seconds for a Reel, 30 seconds to 30 minutes for YouTube (`video-length.ts`, `LengthRow.tsx`, #558).
   Under it the panel says how far the story may run either side, the brief's own target (15%, inside the format's range), and **Set my own range** opens **At least** and **At most** on those values, which then are the target.
   The script is written to the middle of a range, not to the length it was set around, so the panel says that middle, and the narration estimate, the allowance and the balance follow it.
   A length or a range that cannot be used stays as it was typed, with the reason and the format's range in words, and Generate is refused with the same words; it is never replaced by another length.
   So is one the other platform had and this one cannot: changing the platform keeps every length both have, as **Custom** when it is no quick choice there.
   It also shows the brand's [Video Playbook](video-playbook.md), readable in place, with a switch that leaves it out of this video (#512); a brand's own balance is where the **Balance** starts, as **Playbook**, with its seconds for the chosen length and its picture shares when it sets numbers; a simple alternative or typed numbers change this video only ([video-playbook.md](video-playbook.md#the-balance-of-one-video), #514).
   Nothing has to be confirmed, and a brand without a playbook is offered a link to set one up.
   The brand starts on the last video's, or on one chosen for new work since that video (#515); with neither known, on the one chosen for new work when its own voice can narrate here, else the first whose own voice can, else, when this computer offers local voices, the one chosen for new work when it has no voice of its own, else the first brand with none, before any brand whose voice needs an engine not set up here (#502).
   The voice is the brand's own when it can narrate here, as the server resolves it (`narration-choice.ts`).
   When it cannot (the brand has none, or its engine is not set up) and the local speech server lists its voices, the panel offers a **Voice** from that list, the one chosen last time while it is offered, with a note that it costs nothing; the start sends it as the video's own voice (`voice`), and the brand's stored voice is unchanged (#502).
   With no list, a brand without a working voice cannot narrate, and the panel says to set one on the Brands screen.
   Narration is on by default; it needs no character budget, since the server derives the allowance from the length (`defaultNarrationCharacters`), and it is off, with the reason, when no voice can narrate here.
   **Advanced settings** holds the model spending limit, $30 for up to ten minutes and more for a longer one unless changed (a ceiling the run stops before; the API's default of $8 leaves a video from footage too little room for the calls it reserves), and the narration allowance; for ElevenLabs the visible note says how many characters one narration of that length is billed and the most the video may bill, revisions included (the allowance, three narrations of the length unless changed).
   **Length** can be left to Claude (**Let Claude decide**, #622), and **Rules for this video** holds what this video must, should or might do, beside the brand's own ([Rules](video-director.md#rules)).
   **Make this video** sends exactly what `buildStartRequest()` builds (`video-start.ts`) with those rules to `POST /api/video/director`, and opens the video's page; beside it the panel says what Claude may use and what is sent to it.
   A refusal is said in the creator's terms (`startErrorMessage`), and brands that cannot be read leave the panel saying so with **Try again**, never a placeholder.
   A video from footage is never sent without its collection, which would research the web instead: while the footage is read the panel says so, and when it cannot be found (a tab opened on this step, or a collection gone) it says no footage is chosen and offers **Choose footage**, with Generate held.
3. **Claude at work** (#622).
   The video's page (`DirectedView`) has the conversation on the left: what Claude does as it does it, what it says, and what the person says at any time.
   On the right is the newest whole version Claude rendered, and under it what was measured and how Claude answered, its notes, what its facts rest on and what was used.
   Stop and Continue are in the header; what holds it up, and what would help, is said in a sentence above the conversation.
   How it works is in [video-director.md](video-director.md).
4. **Generating, for a video of automatic production.**
   The progress view (`GenerationView`) shows the run's stages from its real steps: while a pass runs, from the steps it has done so far and the phase it is in (the run view's `progress`), otherwise from its latest report, with counts such as points checked and scenes narrated; no percentage is invented.
   Stop, Resume and Continue are the run panel's own; the person can leave and come back, and the view shows the run as it is.
   When the editorial review holds the script, the view names what it could not fix and offers **Accept the script as it is**, which, after a confirmation, approves the script (`setScriptStatus`, the person's own change): narration and the render go on, the review's points stay as notes, automatic production does not rewrite the script's lines again, and lines held because a fact was not confirmed stay held until edited.
   A finding about a title on screen (the report's `title`) is never settled by approving: it stays a decision, named apart, and the person retitles its scene in the editor; when it is the only hold, no approval is offered.
   On the cards and in this view, a run whose only decisions are notes on a script the person approved reads "Ready to review", and no Resume is offered for it.
   Nor is one offered here once the draft is ready but its pictures were not chosen for the narration (#536): the editor's run panel says so and offers it.
   Once the draft is rendered it plays here, with **Review and edit**.

## How it is built

```mermaid
flowchart LR
    P[Studio page] -->|same-origin + X-CreatorBrio-Request| API[Production API]
    API --> ST[(Production store)]
    API --> MR[(Media registry)]
    API --> RJ[(Render jobs)]
    API -->|GET preview: compiled plan + overlay| P
    P -->|media elements, Sec-Fetch-Dest| D[Derived preview files]
```

| Part | Responsibility | Where |
|---|---|---|
| API client | Every request same-origin with the Studio header; refusals become a typed error with the server's stable code and details | `src/lib/video/studio/api.ts` |
| Production session | The page's only view of a production and its only way to change it | `src/lib/video/studio/production-session.ts` |
| Playhead | The preview's one clock | `src/lib/video/studio/playhead.ts` |
| Preview | Media elements and the overlay, slaved to the playhead | `src/components/studio/Preview*.tsx`, `src/lib/video/studio/preview-*.ts` |
| Timeline | Lanes, gestures and keyboard edits, each one change set | `src/components/studio/Timeline*.tsx`, `src/lib/video/studio/edits.ts`, `timeline-keys.ts`, `timeline-view.ts` |
| Inspector | Graphic and caption forms, built from the capability modules' limits | `src/components/studio/Inspector*.tsx`, `src/lib/video/studio/capability-forms.ts`, `caption-cues.ts`, `clip-placement.ts` |
| Export panel | Render requests, progress, verification result and downloads | `src/components/studio/Export*.tsx`, `src/lib/video/studio/render-status.ts` |
| Workspace | Wires the above for one open production | `src/components/studio/workspace.tsx`, `StudioWorkspace.tsx` |

### The page never owns timeline state

Every edit, whether a drag, a key, a toolbar button or an Inspector save, is one change set against the revision the page last read.
After every outcome the session reads the stored production and its preview again, so the page always shows what the store holds.
A refused edit leaves the store unchanged; the banner says why, by the server's stable error code, and the timeline returns to the stored state.
A conflict (another window, an agent run, contention) is explained in plain words; the engine's own refusals list their issues.
One command runs at a time: a second one while the first is in flight is declined rather than queued, because it would be computed on a state about to change.
Undo and redo send `expectedGeneration`, so they never undo something the person has not seen.
Reordering is one change set of several `moveClip` operations, because overlap is checked on the final state.
When two takes of different scenes swap places, each scene's automatic captions clip swaps along with them, when each scene has exactly one and the two are neighbours, so the captions stay with the words they show (`planReorder`, #366); a caption the person wrote, and every other clip, stays where it is.

The session is framework-free and read through `useSyncExternalStore`.
It is never disposed: React's development mode mounts, unmounts and mounts again with the same instance.

### Preview

The server compiles the stored revision with the same compiler the export uses (`GET /api/video/productions/:id/preview`): the render plan, and the overlay document of captions and graphics with the frame ranges where it draws anything.
The page draws that plan, not its own interpretation of the timeline.

- **One clock.** The playhead computes its frame from elapsed time, never by counting animation frames, so slow frames do not accumulate drift.
- **Media follow it.** Each video, image and sound is a media element showing its preview copy, placed with the export's `layerBox()` geometry.
  While playing, an element further than three quarters of a frame from where the playhead says it should be is nudged by 5% of speed until it is within a quarter frame; more than 0.25 s away, it is seeked.
  The dead band is wide on purpose: every change of an element's playback rate briefly stalls its clock while the browser restarts time-stretching, by about a frame, so correcting a small offset costs more than the offset.
  A clip that starts soon is already in the page, waiting at its first frame, and starts a learned "start lead" early, because a media element's clock stands still for a moment after `play()`.
- **The library keeps up with the timeline.** When the production on screen uses media the page has not seen, because an automatic run, another window or an undo brought it in, the page reads the media library again, so a finished run is heard and seen without a reload ([#392](https://github.com/mk-global/creatorbrio/issues/392)).
  A read that fails is tried again; one that succeeds is made once for each state of the production, so media the library really lacks is not asked for without end.
- **The overlay** is the export's own document, re-seeked to the playhead (`previewOverlayAt()`) in two `sandbox=""` iframes that swap when the next frame has loaded, about 12 times a second while playing and exactly on pause or seek.
  Between graphics it holds the next one's first frame, loaded but not seen (#499).
  It runs no script, as in the export.
- **Fonts.** The overlay document embeds its fonts as `data:` URLs.
  The app's Content-Security-Policy allows `data:` fonts on every page, since slide previews carry their fonts the same way ([#249](https://github.com/mk-global/creatorbrio/issues/249)); `/studio` still has its own rule, which now sends the same policy (`next.config.ts`, tested in `tests/app-csp.test.ts`).
- **Gain above 1** cannot be played by a media element and is played at 1; no Studio edit produces one today.
- **Narration not heard.** A narration take the compiler leaves out of the mix (its scene's lines say other words now, or it has no word timings or no scene) is named under the picture with why, and a button selects its clip (`PreviewNotices.tsx`, from the preview answer's `notices`, #348).
- **Graphic not shown.** A motion graphic from the plan whose lines, or the claims behind them, no longer bear it out is named in the same place (#531). In the timeline such a graphic stays inside its scene and cannot be split.

### The editor's panels

The left panel holds four tabs, one shown at a time (`WorkspacePanels.tsx`, #499), and the player has the rest of the row.
All stay mounted, so an unsaved draft and a scroll position are kept; the ones not shown are invisible, and so out of reach of the keyboard and assistive technology.

- **Story** (`StoryPanel.tsx`) is the script as the [Outline](#automatic-production) edits it, placed on the timeline: its chapters, when each scene plays, and who says each line.
  Under it, **Why these pictures** lists the pictures automatic production chose for each narrated line and what they add, and says which are held still and which are a dream, a memory or a recap (`ChosenFootage.tsx`, #536).
  A scene's time is a button that moves the player to its start, and choosing a title or a line moves the player to its scene unless it is there already; the scene playing is marked.
  Above a video made from footage it says the story in a few lines (#515): the question, the point of view, why it opens as it does, its beats and ending, any picture that would help, and what the review of the whole story suggests, none of which asks for a decision.
  A line is marked **Narration**, **On camera**, **Character** (in a script a person or an agent wrote), or **Original dialogue** with the film's episode code (its title when its file name has none) and the time in the film the scene's footage of it begins.
  That time is read from the clip on the timeline (`lineVoice` in `src/lib/video/studio/story.ts`): the production does not hold the film's transcript, so it is where the passage begins, never where one word is.
  The mark also describes the line's field, so it is heard on it.
- **Media** is the media bin: the person's own files first, then the narration takes and backgrounds CreatorBrio made, named for what they are.
  A video there also has **Use a frame** ([Held frames](#held-frames)).
- **Properties** is the Inspector: the selected clip's properties, or what can be added.
- **Claude** is the conversation with the Claude that makes the video, or helps with one made by hand (#622, [video-director.md](video-director.md)).
  In a video of automatic production the tab is the **Assistant** (#556, [video-assistant.md](video-assistant.md)).

A video with a script or an automatic run opens on Story, any other on Media.
Selecting a clip opens Properties, except when placing media selects it, so several files can be placed one after another, and while the Assistant is open, where the selected clip goes along with what is asked.

### Timeline

`@xzdarcy/react-timeline-editor` draws the lanes and handles pointer gestures only; positions are rounded to whole frames before anything is sent.
A gesture commits once, when it ends.
A drag stops flush against a neighbour, trims stop at one frame and at the ends of the source, and snapping is to the same lane's clip edges and the playhead.
Every clip is focusable and can be selected, moved and trimmed by one frame or one second, split, frozen, swapped and deleted from the keyboard; Space and anything with Cmd or Ctrl are left to the workspace.
Trimming or splitting a caption clip moves its cues in the same change set, because cues are relative to their clip.
Trimming or splitting footage keeps the level it had at the cut in the same change set (`keepGain` in `edits.ts`, #513): the engine drops the keyframes before a cut, and without it the second half of a muted clip would be heard.
A captions clip is labelled with the first words the preview shows of it while the preview is of the current revision, which in a narrated scene are what its take says, and with its stored first cue otherwise (`captionLabels` in `timeline-view.ts`, #348).

### Held frames

A held frame is a still clip that shows one frame of a video (`frameUs`), silent, for as long as it lasts (#513).
The timeline and the Inspector call it **Held frame**, with its source and the moment, and never an image.
Every action below is one change set and one undo, planned in `src/lib/video/studio/hold-edits.ts`; the page only draws the choice and says beforehand what will move.

- **Freeze frame** is in the timeline's toolbar, in the Inspector of a moving clip and on the F key; with nothing selected, the first and last act on the clip on screen.
  On a silent clip (at or below -60 dB throughout, or a video without sound) it holds the frame in place for 3 seconds and motion carries on from that same frame, its end cut shorter, so the narration, captions and every other clip stay where they are.
  Where less than half a second of motion would be left, the hold runs to the clip's end.
  On a clip that is heard it adds the hold and moves everything that starts at or after the playhead later by its length, on every track, so no speech is lost.
  A clip on another track that spans the playhead stays where it is; a caption that spans it is made longer, and its later cues move with the speech they belong to.
  It is refused, with the reason, while narration or another clip's speech plays across the playhead, because that would fall out of step.
- **Length** trades frames with the silent footage that carries on after the hold, whose end stays put.
  In heard footage everything after the hold moves with its end, and any other still is bounded by the free space after it.
- **Motion** is a named move, how close it gets and one of nine points to look at, and is offered on images too.
  The document holds only the crops (`framing`), so the page reads the choice back from them (`motionOf` in `src/lib/video/still-motion.ts`); crops no named motion makes are shown as **Custom** and kept until the person picks another.
- **The moment** steps by the video's own frames, not the timeline's, and **Choose another moment** opens the frame picker (`FramePicker.tsx`) on the video's preview copy; the hold keeps its place, length, motion and scene.
- **Use a frame**, on a video in Media, opens the same picker and holds the chosen frame for 4 seconds at the playhead on the images track, over only what is under it there; a clip that spans it carries on afterwards as if it had kept running.
  Over a scene's picture it ends no later than that scene does, so later scenes do not move when automatic production next lays them out.
- **Return to motion** joins the two parts of the clip the hold came from and puts the timeline back as it was, moving later clips back when the hold had moved them.
  Where the clip does not carry on around the hold, it plays the source from the held moment instead, without its sound.
  Only footage of the hold's own scene counts as the motion around it, here and for **Length**.

These edits, and deleting any clip, work on what automatic production made as on anything else: the engine takes a clip a person removes off its scene's list (`unlistRemovedClips` in `src/lib/video/production/changes/engine.ts`).
The scene then counts as edited by hand, and automatic production leaves it alone.

### Inspector

Forms take their limits and defaults from the capability modules, so the Studio never keeps a second copy of a rule.
The server judges every value: a refused save keeps the draft and shows each issue at its field.
A draft is kept per clip until it is saved or reverted; the preview shows only what is saved.

An automatic caption whose stored words are not what the preview of the current revision shows of it may hold words a person typed before automatic production stopped taking clips over ([video-autopilot.md](video-autopilot.md#script), #357).
Its form, while it has no draft, quotes those words under the automatic note, says what the preview shows in their place (other words, quoted, or no words), and offers **Use these words** (`CaptionWordsOffer.tsx`, `keepableWords` in `src/lib/video/studio/caption-words.ts`), whose button is described by the quote and by what using them does.
That commits one change set of `keepCaptionWords`: the captions become the person's and show the words quoted, and Undo takes it back.
While a line of the scene is held from narration, the offer says what they show meanwhile, by the compiler's rule for a person's caption: the scene's other lines, or nothing.
The offer is not made in a scene still as its realization made it, nor for words that are a run of the scene's lines, a held line's included.
In a scene a person edited by hand (a trimmed caption, for example), a caption automatic production wrote may still hold a line's earlier words after the line is rewritten, so whose words they are is not in the document.
The production view says who wrote each such caption's stored words, from the production's journal (`captionAuthors`, [video-autopilot.md](video-autopilot.md#script), #372).
Words a person or an agent wrote are offered, and the offer says who wrote them; words automatic production wrote are never offered.
Automatic production's own words are known after the journal is collected too, from what it kept when it realized them.
When the server cannot say (the journal collected and the words not ones automatic production kept, or words that came with the production when it was made), the offer says so, says "if you typed these words", quotes what the preview shows instead, and Undo takes it back.
Nothing is offered in a locked scene, on a hidden track, with captions hidden, or while the preview is of another revision.

A shot's transitions and effects are listed with why each was chosen, to play, adjust, replace or remove (`PictureTreatments.tsx`, #615, [Creative direction](video-creative-direction.md#by-hand)).
The preview draws them on a canvas over the track's own elements, with the export's engine (`PreviewPictures.tsx`).

A motion graphic's form is made from the graphic's own inputs, with its look, length, pace, place and size (`InspectorMotion.tsx`).
Its draft is drawn beside the form while it is edited, by the same renderer.
Opening the editor at `&clip=<id>` selects that clip and shows a graphic at its fullest.

### Automatic production

A production made from footage or a topic ([Making a video](#making-a-video)) shows the **Automatic production** panel under the header, and **Progress** in the header, shown only for a production with an automatic run, returns to its progress view; the progress address of a production with none is replaced by the editor's, so Back leaves it.
Its summary line says what the run is doing, the stage the production reached ("Ready for your review" only while the run is up to date, since a stage never moves back) and the estimated spend against the budget (an estimate from Claude Code, never a bill), with the one control that fits: **Stop** while a pass works, **Resume** after a stop, failure, restart or reached budget, while the run waits, and after a pass that left a material finding (which may ask for a change outside the production, such as a narration voice or a key, that no edit reports) or could not choose the pictures under the narration and can try again ([Footage under narration](video-autopilot.md#footage-under-narration), #536), and **Continue** after the person undid, redid, restored a version or recovered the production.
It never calls the video current when it is not: **Waiting** while an agent run is open or the production kept changing, and **Needs your decision** when the latest pass left a material finding, such as a scene whose hand-edited clips it will not overwrite (`src/lib/video/studio/autopilot-status.ts`).
That state is shown in the brand's Warning tone, since nothing failed, and a failure, a reached budget or a run that cannot be read in its Alert tone (#335).
The latest pass's headline counts the same findings, a material narration finding among them, so it never says nothing needed doing beside **Needs your decision** (#348).
The summary row wraps onto a second line in a narrow window.
Its summary line also says how many narration characters the run has used of its narration budget, or that it has none (#348).
Characters of takes whose outcome is unknown, which the provider may have billed, are said beside them as "N possibly charged", never folded into the characters charged; they count against the narration budget all the same, so the narration budget field refuses a cap below the two together (#366).
It opens by itself once the run needs the person (**Needs your decision**, a failure, a reached budget, or a run that cannot be read) and then stays open until they close it, since settling one decision starts a pass while others are still being read; a run that never needs them, or whose only findings are notes on a script they approved, leaves the player the height, reads **Up to date** with no Resume, unless its pictures can still be chosen (#536), and lists those findings as notes (`withAcceptedNotes` in `src/lib/video/studio/production-cards.ts`, #499).
Opened, it lists the latest pass (`AutopilotReport.tsx`): first the findings that need the person's decision, whole and in the Warning tone of notices (`NOTICE_TONES` in `src/components/ui/notice.tsx`), so one is in view at 1440x900 without scrolling however many steps the pass reports (#335), then each step made, reused, skipped or failed, and why, then the pass's notes.
A made step says what it did, "made for the first time", "made again" with what changed, or what it made (a new video, the video checked as it is now, the scene checked as it is now, a line brought up to date with a changed claim, a repair round), where the step ledger records the state that made it run ("not realized yet", "changed: title"); only the words shown change, never the ledger's reasons (`stepOutcome`, #368).
A note that only repeats a decision about the same scene, that its clips were edited by hand beside the decision that automatic production keeps that edit, is left out of the notes (`reportFindings`, #368).
A finding for a take the narration engine charged for and did not deliver carries a "Try once more and resume" button, shown only while the run offers it, and described by the characters that scene is charged again and that the resumed run may also narrate other scenes waiting, within the narration budget; pressing it is the only way that request is sent again unchanged (`retry-narration`, #366).
That finding, like the one that no narration voice is chosen, which links to the brand's Narration voice section, is material, so it is among the decisions at the top: the person chooses between paying for the take again and changing what it asks for.
It cannot be pressed while a pass runs, because the findings shown then are those of the pass before, nor while the report shown is otherwise not the latest pass's (an interrupted pass or one that left no report, below), because the request it names and the characters it states may no longer be the scene's.
Then it says to press Resume first instead of stating the characters, and Resume reports the finding again with the scene's current request.
When the run reads **Interrupted**, the report shown is the last finished pass's: its headline says so ("Pass 1, the last to finish: no steps run") and a note says the next pass did not finish, or never started, and that nothing it did is listed, because the run's route reads only finished passes' reports.
An interrupted run is one the server stopped in the middle of a pass, or one a Resume marked as running whose pass never began, because the server stopped first or another process held the run's lease.
A pass whose report was never written is named the same way, its predecessor's headline reading "the last reported", and with no report at all the panel says there is no pass report to show yet rather than that no pass has finished.
Beside the report are a budget field and a narration budget field in characters (`NarrationBudgetForm.tsx`; setting one on a silent run narrates it, one set while a pass works is acted on by one more pass after it, and a failed or budget-stopped run goes on only when the person presses Resume), and the script is in the Story tab, as the **Outline**: each scene's title and caption (for a narrated script, each of the scene's spoken lines, up to 300 characters), edited in place with `editScene` and `editScriptLine` through the session like any other edit.
Under the budgets the panel says which voice the video is narrated in, and when its brand's voice has changed since and can narrate on this computer, offers to use it (`VideoVoice.tsx`, #512).
A video never follows its brand by itself, so this is also how a voice or model the provider refused is replaced: choose another in the brand, then press the button.
It is one `setVoice` edit; the video is then narrated again within the narration budget, except scenes the person edited or locked, which keep the narration they have, and undo brings back the earlier voice and the takes already paid for.
While more of the opened panel lies below what it shows, a fade at its foot says so until the end is reached, since macOS hides the scroll bar (`useMoreBelow.ts`, #335); the fade is decorative and hidden from assistive technology, takes no space, and appears without animation when the person prefers reduced motion.
A spoken line that cites research claims is released by rewriting it there: the edit also sends `claimIds: []`, so the line becomes the person's own words, no longer held from narration or revised when a claim changes (the Studio cannot edit claims), and a note beside the lines says so (`tests/studio-outline.test.ts`).
The Outline marks each spoken line held from narration, beside its field and in the field's border, in the Warning tone (it needs attention; nothing failed), and the field is described by the mark.
Beside the mark, **Make this line mine** releases a line that is right as it is: the same `editScriptLine`, with the line's words unchanged and `claimIds: []`, described by the mark (#357).
A locked scene's title and lines cannot change, as the engine refuses it, so their fields are read-only and described by a note saying so, the same for a line a locked scene shows in another scene's row (#372).
A held line in a locked scene stays held: its mark says it cannot be rewritten or made the person's, and no **Make this line mine** is offered.
The held lines come from the production document, not from a pass's findings: `GET /api/video/productions/:id` answers them as `heldLineIds`, decided by `heldLineIds` in `src/lib/video/production/claims.ts` with the compiler's rule (`lineNarratable`), so the marks are exactly the lines the preview leaves out whether the run is idle, working, stopped, failed or interrupted, and a line the person has rewritten is no longer marked (#356).
A spoken line that a material editorial finding of the latest pass names (an `editorial_open` or `editorial_on_your_line` finding's `lineIds`) has a mark of its own, after any held mark, with the finding's whole message, and the field is described by it too (`editorialLineMarks` in `src/lib/video/studio/autopilot-status.ts`, #356).
An open finding, which holds the video from review, is shown in the Warning tone and says that rewriting the line there settles it; one on a line that is the person's, which automatic production never rewrites, is shown in a neutral tone.
These marks come from the latest pass's report, unlike the held marks, because the editorial review is a pass's judgement of the lines and not a rule of the document.
Each such finding records what the line said when it was reviewed, its text and claim links (`lineContents`).
Once the line differs from that, edited by the person in a stopped, failed or budget-stopped run as in any other, or gone, its mark says the finding is from before the line changed, in the neutral tone, and that the next pass reviews the line as it is now and leaves out a line the person rewrote; it no longer says that rewriting the line settles it.
A report from before #356 recorded no line's words, so its marks read as current, and so do those of a damaged report whose record of a line lacks its text or claim links, which never stops the panel from drawing (#368).
The headline counts such a line, changed since the review judged it, as "N lines changed since they were reviewed" rather than as needing the person's decision, since the person has already acted on it; a line another material finding names still needs their decision (#368).
A line shown in several scenes has its marks in each scene's row, and each row's field is described by that row's marks: a mark's id names its scene and its line.
`tests/studio-outline.test.ts` covers the marks, the fields they describe, their tokens, the Story tab handing the latest pass's editorial findings to the Outline, and the held mark's wording for a scene whose captions are automatic, edited by hand, written by a person or an agent, mixed, absent, or not captions at all.
The mark says what rewriting the line does to the scene's caption, by the compiler's own rule (`sceneCaptionSource` in `src/lib/video/production/caption-source.ts`, [video-autopilot.md](video-autopilot.md#script)), in words and not by colour.
When automatic production made every captions clip of the scene, the caption follows the script, and it stays automatic through a trim, a nudge, a split or a re-timing, which write no words.
The mark then says the caption shows the rewritten words while the scene is as the pass made it, and, once the scene was edited by hand (any clip of it trimmed, split, nudged, re-timed or changed), that the caption may not show them until the person undoes that edit or edits the caption in the Inspector.
When a person or an agent wrote or edited the words of one in the Inspector, rewriting releases the line but does not change that caption, which shows its own words again once no line of the scene is held, and the Inspector is where to edit it.
In a scene with one automatic and one such caption, the mark speaks of the one that is not automatic.
A scene with no captions clip gets no promise about a caption.
An automatic caption's form in the Inspector carries a note that the preview and the render show what the narration says, or the script's lines in a scene without narration, which can differ from the cue text shown, that a re-timing of cues holding those words is kept, and that writing or editing words there makes the caption the person's (`tests/studio-inspector-note.test.ts`, #348).
The latest pass's headline names the steps a material finding held back, a scene the finding names or the render while the revision cannot be exported, instead of saying nothing needed doing.
A step that is the person's is skipped on every pass and named only when the pass left a finding about it, which asks the person to decide: a scene whose inputs changed since it was realized, or one automatic production never realized.
A script line a material finding names (held from narration, or a claim changed under a line that is theirs) is counted too, as "N lines need your decision".
So is a material editorial finding that names no line, about a chapter as a whole or a title on screen, as "N findings need your decision"; both together read "N lines and M other findings need your decision".
Each Outline field wraps and grows with its words, so a long line reads whole in a narrow window; Enter still sends the edit rather than starting a new line, and what is stored is never changed by how it is shown (#368).
Browsers without `field-sizing: content` get the same height from the field's own measurement as its words change, though not when only the window's width changes.
A field keeps keyboard focus while its edit saves, and every field is read-only until it has, so Enter sends an edit once and leaving the field sends nothing more.
A field left as it was sends nothing, and a refused edit goes back to the stored text, so it never looks saved.
The panel reads the run every 1.5 seconds while a pass works or is due and every 5 seconds otherwise, and reloads the session when a pass committed changes, including one that ended before the panel's first read, and when passes went by unseen, before the first read or between two reads, since one of them may have committed; it owns no run state.
When it reloads, the new report is shown in the same render as the reloaded production (`session.load` hands its update to `useAutopilotRun`, which applies both in one `flushSync`), because either one alone would mark a line the pass rewrote as changed since its review for a moment (#368).
A load started after that reload which answers first, such as a command's own, is shown with the report instead, since it read a revision at least as new.
A reload that fails, or has not answered within ten seconds, lets the report be shown on its own so the panel and its controls go on, and the next read of the run reloads again; a late answer then shows only its production.
The run's answers and failed reads are applied one at a time, in the order they came, so an earlier answer never clears a later failure.
A read that fails after a good one shows **Not reachable** with the reason and the run's last known state, never that state as current, and offers no control until a read succeeds again.
When loads overlap, the session shows an answer only if its load started after the last answer shown, so a reload that answers late never puts an older revision back on screen and a newer answer is never held back.
The panel's decisions are pure functions in `autopilot-status.ts`.
A production made by hand answers `{ run: null }` once and is not asked again, and shows no automatic production panel; its Story tab shows its script, or says it has none.
When a line some scene shows is held from narration, the tab says so above the script (**Held lines**, `HeldLinesPanel.tsx`, #357): how many lines are held, in the Warning tone, why previews and renders leave them out, that only automatic production assesses claims and this production has no run, so rewriting a held line or making it the person's as it is releases it, with the lines labelled as spoken lines.
Only the Outline scrolls, so the explanation above it stays in view, and when the notice appears the Outline scrolls to the first held line and its release (#372).
When a held line is in a locked scene, the explanation adds that it cannot change and stays held.
It stays while the production is open, so the field being edited is not taken away when the last held line is released, and then says none is held now.
An Outline edit that is not applied (a pass committed first, say) returns its field to the stored text.

### Export and downloads

**Export Instagram Reel** (**Export YouTube video** for a 16:9 production) queues a render job for the current revision ([video-rendering.md](video-rendering.md)); the header shows its progress while it runs.
The panel also shows [what the video is made of](video-usage-report.md): how its sound and picture are shared, beside what its playbook aims for, with places worth a look (#514).
It is read when the panel opens and again after an edit, and never holds an export back.
A link cannot send the Studio header, so downloads read the file through the API client and save it from memory, which a reel of at most 90 seconds allows.
The browser rules are unchanged: a download navigation without the header has no authority and is refused.

## Measured

On the development Mac (Apple Silicon, 18 cores, with other workloads running), in the production build, with a 60-second production on six tracks (ten footage clips cut out of order, three stills, music, a second sound track, two title cards and 19 kinetic caption cues):

- **Per-edit cost**: the change set and the reload of production and preview take 22 ms at the median (25 ms at the 95th percentile); a key press to the redrawn clip on the timeline takes 40 ms (46 ms).
  Each edit reloads a preview of about 290 KB, almost all of it the overlay document.
- **Preview clock**: over a full 60-second play, every element stays well within one frame once it has started.
  The exceptions are brief: the first few frames after pressing Play (the start lead), and an occasional stall of about one and a half frames when a clip enters, closed within about a second.
  The one-frame acceptance check on the founder's Mac, and whether sound stays in sync to the ear, are still to be done by a person.
- **Preview against export**: a paused preview frame and the same frame of the exported MP4 differ by 1.7 of 255 on average after downscaling, against 100 for a different frame (`tests/studio-e2e.test.ts`).

## Dependencies

| Package | Version | Licence | Why |
|---|---|---|---|
| `@xzdarcy/react-timeline-editor` | 1.0.0, pinned exactly | MIT | Timeline lanes and pointer gestures |
| `@xzdarcy/timeline-engine` | 1.0.0 | ISC | Its timing engine |
| `interactjs`, `react-virtualized` | 1.10.28, 9.22.6 | MIT | Its drag and virtualised lanes |

## Tests

- `tests/studio-production-session.test.ts`: the session against the real routes, including refusals, conflicts, undo and redo, and React's development remount.
- `tests/studio-playhead.test.ts`, `tests/studio-preview-plan.test.ts`, `tests/studio-preview-layout.test.ts`, `tests/studio-preview-route.test.ts`: the clock, the sync decisions and the preview endpoint.
- `tests/studio-edits*.test.ts`, `tests/studio-timeline-*.test.ts`: every edit builder accepted by the real store, undo restoring the timeline, and the key map.
- `tests/studio-hold-edits.test.ts`, `tests/studio-hold-controls.test.ts`: every held frame edit applied by the engine, admitted, compiled and undone in one step, freezing and returning to motion restoring the timeline exactly, and the controls with their reasons as the server renders them (#513).
- `tests/studio-inspector-routes.test.ts`, `tests/studio-capability-forms.test.ts`, `tests/studio-render-*.test.ts`: forms, issue mapping, render status and downloads, including that a download without the Studio header is still refused.
- `tests/autopilot-api.test.ts`: the automatic-production routes, their authority and validation, and that an edit through `changes` makes the run reconcile once, while recovering a damaged production tells the run as a history change.
- `tests/studio-autopilot-status.test.ts`, `tests/studio-session-load-order.test.ts`: the panel's wording rules, the report rendered with its decisions before its steps, made steps worded as what they did, no note repeating a decision, a changed line's finding not counted as a decision and a damaged record of a line read as none (#368), the voice link and Try once more among them, an earlier pass's report named as such and its Try once more not pressable, and that overlapping loads keep the newest revision.
- `tests/studio-run-hook.test.ts`: `useAutopilotRun` and an Outline field run against a small stand-in for React's hooks that records every render: the report drawn with the production its pass committed, or with a later load that answers first, on its own when the reload fails or never answers with the next read reloading again, answers applied in the order they came, and a pasted multi-line draft saved as one line (#368).
- `tests/studio-creation.test.ts`: the creation workflow's rules (#498): the lengths each platform offers, a typed length and range and what is said of one that cannot be used (#558), exactly what the start sends, that a new video asks for no kind of video nobody chose (#642), the presets composed into the instruction and counted as the server counts it, the voice and brand a video starts with (a local voice in place of a brand's that cannot narrate here, #502), the stages drawn from a run's steps, a production's card and its state, a film's label, frame and readiness, what is remembered, the production panel rendered, and the editorial decision offered and settled.
  `tests/studio-autopilot-client.test.ts` checks the client lists collections and sends the id.
- `tests/studio-media-library.test.ts`: the sections and their links, seasons, what a new collection must state and the request it becomes, what the page says of scene summaries and when it reads them again (#519), a collection card's state, and that the footage step never adds footage (#507).
- `tests/studio-media-library-e2e.test.ts`: from an empty library, a person creates a collection, indexes a folder of synthetic episodes, leaves and comes back to it indexed and summarised by a stand-in for Claude without asking, searches, plays, rescans and takes the footage to a new video in a browser against the production build, with the originals unchanged, the index beside them and no request beyond those asked for (#507); skipped like the next.
- `tests/studio-outline.test.ts`: the Outline's line edits and its note, rendered as the server renders it with a stand-in workspace, and the held lines panel of a production with no run, whose rewrite, applied by the engine, releases the line.
- `tests/studio-story.test.ts`: when each scene plays, the scene at a frame, where chapters begin, who says a line and where a quoted passage is from, the player moved to a chosen scene, and the left panel's tabs (#499).
- `tests/studio-inspector-note.test.ts`: the automatic captions note, and the offer to keep a caption's words, whose change set, applied by the engine, makes the compiler show them.
- `tests/studio-autopilot-e2e.test.ts`: a topic video made by automatic production, begun over its API since the screen gives new videos to Claude (#622; that path is `tests/app-director.test.ts`), to a verified Reel through the progress view and into the editor in a browser against the production build with a stand-in Claude CLI (offline, research reads nothing and says so; the test adds the source and claims a person could, then resumes), then an Outline title edit that re-runs only that scene's work, and the Outline field itself: a field left as it was sends nothing, Enter sends once while every field is read-only, the same field takes a second edit, and a refused edit resets, then a scene edited by hand whose title changes, its finding whole and in the panel's view at 1440x900 without scrolling, with the fade shown while more lies below and gone at the end, that a pass's report is never drawn over the revision before it, and at 768x900 the whole timecode, the revision on one line, the production's name with its tooltip and a long Outline line read whole (#368); the editor's story beside the larger player, a scene and a line moving the player, and a selected clip opening its properties (#499); the footage path (#498); and, on brands shaped like a real installation's, the open collection clicked again keeping its films, and a brand without a working voice opening narrated with a local voice that the start sends (#502); skipped like the next.
- `tests/studio-length-e2e.test.ts`: a typed length and range to the brief's target, the length remembered, and one the other platform cannot have said and held, in a browser against the production build (#558).
- `tests/usage-report.test.ts`, `tests/usage-api.test.ts`, `tests/usage-panel.test.ts`: what a video is made of (#514): the arithmetic on timings whose answer is known, the route, and the panel rendered.
- `tests/motion-reference.test.ts`, `tests/motion-learn-page.test.ts`, `tests/motion-learn-e2e.test.ts`: learning from a video (#529), with a stand-in for Claude that has to read the pictures.
- `tests/motion-web.test.ts`, `tests/motion-research.test.ts`, `tests/motion-research-e2e.test.ts`: public videos and researching a subject (#530), with stand-ins for Claude, YouTube and Gemini: addresses, refusals, waiting, going on after a restart, duplicates, what is sent, and keeping or discarding.
- `tests/motion-design.test.ts`, `tests/motion-library.test.ts`, `tests/motion-in-video.test.ts`: motion graphics (#528): the format against hostile and careless input, layout and time, the library, its requests with a stand-in designer, placement, usage, and preview and export drawing the same pixels.
- `tests/motion-graphics-e2e.test.ts`: a graphic made from words, changed, reused in a video with other words and exported, in a browser against the production build with a stand-in Claude CLI.
- `tests/studio-e2e.test.ts`: the whole flow in a browser against the production build, with no Claude CLI on the server's PATH, and a graphic further on never seen before its first frame (#499); skipped without FFmpeg, Chromium or an up-to-date build.

## Not built yet

- A voice preview, and captions that can be turned off: captions are always made.
- Choosing which lines of original dialogue are heard: the balance says how much, and the writer chooses them.

- A rights basis for footage a person made themselves: a collection is used under an open licence or a copyright exception.
- Changing a collection's name, rights or credits, deleting one, or taking a video out of one: the source library has no such routes (#420).
- Browser upload of media ([#141](https://github.com/mk-global/creatorbrio/issues/141)); import is by path.
- Muting a clip's own sound ([#146](https://github.com/mk-global/creatorbrio/issues/146)) and deleting renders ([#147](https://github.com/mk-global/creatorbrio/issues/147)).
- Transcript editing, a storyboard view beyond the Outline's titles and captions, a canvas inspector for transforms, ripple editing other than around a held frame, and keyframes other than a still's named motions.
