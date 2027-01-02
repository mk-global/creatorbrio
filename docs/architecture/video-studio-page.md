# Video Studio page

The Studio page at `/studio` is where a person makes a video and edits it ([#150](https://github.com/mk-global/creatorbrio/issues/150), [#498](https://github.com/mk-global/creatorbrio/issues/498)).
It opens without pairing or a key on this computer (#493).
It is a workspace of five sections with its own navigation, **Overview**, **My Videos**, **Media Library**, **Creative Library** and **Thumbnails** ([Sections](#sections), #507, #528, #609, #614), so managing footage, making a video and working on an existing one do not depend on each other.
A video is made from footage in the source library or from a topic, with a creative direction, and followed while Claude makes it; or started as a blank timeline.
In the editor a person imports media by path, previews the production with its sound, captions and graphics, edits the timeline and the graphics, undoes and redoes, and exports a verified MP4.
It is a client of the [Production API](video-production-api.md) and nothing else: it owns no production state, writes nothing itself, and holds no key.

## What a person does

1. **Make a video, or open one** ([Making a video](#making-a-video)).
   Overview offers **From my library**, **From a topic** and **Blank timeline**, and the recent productions as cards: a frame from the video's first footage (its poster, or a plain card, without one), its length, name, state (what Claude is doing or waits for, `directedStatus` in `src/lib/video/studio/director.ts`, or "Draft"), the collection it was made from and when it was last edited.
   Overview shows the eight most recent, with **View all** leading to My Videos, which has every one, 24 at a time.
   A blank timeline is an empty YouTube video (1920 × 1080) or Instagram Reel (1080 × 1920) at 30 frames per second, with footage, image, music, title and caption tracks.
   The open production is in the address (`/studio?production=<id>`, with `&view=progress` or `&view=edit`), so a reload or a restart reopens it; without a view, a video Claude makes opens on its progress and any other in the editor.
   The header names it and its revision; in a narrow window a long name is cut short, its whole text in a tooltip, and the revision never wraps (#368).
   The editor has the story on the left, the player on the right and the timeline across the bottom ([The editor's panels](#the-editors-panels), #499).
2. **Import media by path** in the **Media** tab.
   CreatorBrio copies the file into its library and prepares a preview copy; the original is never changed.
   **Add to timeline** places a library item on the track for its kind, after what is already there; a sound too short to be music goes on a Sounds track of its own (#559).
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
   A preset is a sentence of direction written into the instruction after the person's own words, saying that their direction wins where the two differ, so Claude reads one direction, in which the person's words win.
   The person writes a working title (the production's name; without one the page names it from the person's own direction, never the preset's sentence, by the server's rule, `nameFromText()`), the creative direction and optional additional instructions, up to 10,000 characters in all with line breaks kept, counted as the server stores them.
   The panel beside it shows what the video is made from and only what changes the video: platform, length, brand, narration on or off with the voice it would use, the balance of narration and footage (from footage), and how captions are made.
   **Length** is a quick choice (about 1, 3, 5, 10, 15, 20 or 30 minutes, or 30, 60 or 90 seconds for a Reel) or **Custom**, any length in minutes and seconds the format can have: 15 to 90 seconds for a Reel, 30 seconds to 30 minutes for YouTube (`video-length.ts`, `LengthRow.tsx`, #558).
   Under it the panel says how far the story may run either side, the brief's own target (15%, inside the format's range), and **Set my own range** opens **At least** and **At most** on those values, which then are the target.
   The middle of a range, not the length it was set around, is what is aimed at, so the panel says that middle, and the narration estimate, the allowance and the balance follow it.
   A length or a range that cannot be used stays as it was typed, with the reason and the format's range in words, and Generate is refused with the same words; it is never replaced by another length.
   So is one the other platform had and this one cannot: changing the platform keeps every length both have, as **Custom** when it is no quick choice there.
   It also shows the brand's [Video Playbook](video-playbook.md), readable in place, with a switch that leaves it out of this video (#512); a brand's own balance is where the **Balance** starts, as **Playbook**, with its seconds for the chosen length and its picture shares when it sets numbers; a simple alternative or typed numbers change this video only ([video-playbook.md](video-playbook.md#the-balance-of-one-video), #514).
   Nothing has to be confirmed, and a brand without a playbook is offered a link to set one up.
   The brand starts on the last video's, or on one chosen for new work since that video (#515); with neither known, on the one chosen for new work when its own voice can narrate here, else the first whose own voice can, else, when this computer offers local voices, the one chosen for new work when it has no voice of its own, else the first brand with none, before any brand whose voice needs an engine not set up here (#502).
   The voice is the brand's own when it can narrate here, as the server resolves it (`narration-choice.ts`).
   When it cannot (the brand has none, or its engine is not set up) and the local speech server lists its voices, the panel offers a **Voice** from that list, the one chosen last time while it is offered, with a note that it costs nothing; the start sends it as the video's own voice (`voice`), and the brand's stored voice is unchanged (#502).
   With no list, a brand without a working voice cannot narrate, and the panel says to set one on the Brands screen.
   Narration is on by default; it needs no character budget, since the server derives the allowance from the length (`defaultNarrationCharacters`), and it is off, with the reason, when no voice can narrate here.
   **Advanced settings** holds the model spending limit, $30 for up to ten minutes and more for a longer one unless changed (Claude stops there and asks), and the narration allowance; for ElevenLabs the visible note says how many characters one narration of that length is billed and the most the video may bill, revisions included (the allowance, three narrations of the length unless changed).
   **Length** can be left to Claude (**Let Claude decide**, #622), and **Rules for this video** holds what this video must, should or might do, beside the brand's own ([Rules](video-director.md#rules)).
   **Make this video** sends exactly what `buildStartRequest()` builds (`video-start.ts`) with those rules to `POST /api/video/director`, and opens the video's page; beside it the panel says what Claude may use and what is sent to it.
   A refusal is said in the creator's terms (`startErrorMessage`), and brands that cannot be read leave the panel saying so with **Try again**, never a placeholder.
   A video from footage is never sent without its collection, which would research the web instead: while the footage is read the panel says so, and when it cannot be found (a tab opened on this step, or a collection gone) it says no footage is chosen and offers **Choose footage**, with Generate held.
3. **Claude at work** (#622).
   The video's page (`DirectedView`) has the conversation on the left: what Claude does as it does it, what it says, and what the person says at any time.
   On the right is the newest whole version Claude rendered, and under it what was measured and how Claude answered, its notes, what its facts rest on and what was used.
   Stop and Continue are in the header; what holds it up, and what would help, is said in a sentence above the conversation.
   How it works is in [video-director.md](video-director.md).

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
- **The library keeps up with the timeline.** When the production on screen uses media the page has not seen, because Claude, another window or an undo brought it in, the page reads the media library again, so what was added is heard and seen without a reload ([#392](https://github.com/mk-global/creatorbrio/issues/392)).
  A read that fails is tried again; one that succeeds is made once for each state of the production, so media the library really lacks is not asked for without end.
- **The overlay** is the export's own document, re-seeked to the playhead (`previewOverlayAt()`) in two `sandbox=""` iframes that swap when the next frame has loaded, about 12 times a second while playing and exactly on pause or seek.
  Between graphics it holds the next one's first frame, loaded but not seen (#499).
  It runs no script, as in the export.
- **Fonts.** The overlay document embeds its fonts as `data:` URLs.
  The app's Content-Security-Policy allows `data:` fonts on every page, since slide previews carry their fonts the same way ([#249](https://github.com/mk-global/creatorbrio/issues/249)); `/studio` still has its own rule, which now sends the same policy (`next.config.ts`, tested in `tests/app-csp.test.ts`).
- **Gain above 1** cannot be played by a media element and is played at 1; no Studio edit produces one today.
- **Narration not heard.** A narration take the compiler leaves out of the mix (its scene's lines say other words now, or it has no word timings or no scene) is named under the picture with why, and a button selects its clip (`PreviewNotices.tsx`, from the preview answer's `notices`, #348).

### The editor's panels

The left panel holds four tabs, one shown at a time (`WorkspacePanels.tsx`, #499), and the player has the rest of the row.
All stay mounted, so an unsaved draft and a scroll position are kept; the ones not shown are invisible, and so out of reach of the keyboard and assistive technology.

- **Story** (`StoryPanel.tsx`) is the script as the [Outline](#the-outline) edits it, placed on the timeline: its chapters, when each scene plays, and who says each line.
  A scene's time is a button that moves the player to its start, and choosing a title or a line moves the player to its scene unless it is there already; the scene playing is marked.
  A line is marked **Narration**, **On camera**, **Character** (in a script a person or an agent wrote), or **Original dialogue** with the film's episode code (its title when its file name has none) and the time in the film the scene's footage of it begins.
  That time is read from the clip on the timeline (`lineVoice` in `src/lib/video/studio/story.ts`): the production does not hold the film's transcript, so it is where the passage begins, never where one word is.
  The mark also describes the line's field, so it is heard on it.
- **Media** is the media bin: the person's own files first, then the narration takes and backgrounds CreatorBrio made, named for what they are.
  A video there also has **Use a frame** ([Held frames](#held-frames)).
- **Properties** is the Inspector: the selected clip's properties, or what can be added.
- **Claude** is the conversation with the Claude that makes the video, or helps with one made by hand (#622, [video-director.md](video-director.md)).

A video with a script opens on Story, any other on Media.
Selecting a clip opens Properties, except when placing media selects it, so several files can be placed one after another, and while the conversation with Claude is open, where the selected clip goes along with what is asked.

### Timeline

`@xzdarcy/react-timeline-editor` draws the lanes and handles pointer gestures only; positions are rounded to whole frames before anything is sent.
A gesture commits once, when it ends.
A drag stops flush against a neighbour, trims stop at one frame and at the ends of the source, and snapping is to the same lane's clip edges and the playhead.
Every clip is focusable and can be selected, moved and trimmed by one frame or one second, split, frozen, swapped and deleted from the keyboard; Space and anything with Cmd or Ctrl are left to the workspace.
Trimming or splitting a caption clip moves its cues in the same change set, because cues are relative to their clip.
Trimming or splitting footage keeps the level it had at the cut in the same change set (`keepGain` in `edits.ts`, #513): the engine drops the keyframes before a cut, and without it the second half of a muted clip would be heard.
A captions clip is labelled with its first words.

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
  Over a scene's picture it ends no later than that scene does, so later scenes do not move.
- **Return to motion** joins the two parts of the clip the hold came from and puts the timeline back as it was, moving later clips back when the hold had moved them.
  Where the clip does not carry on around the hold, it plays the source from the held moment instead, without its sound.
  Only footage of the hold's own scene counts as the motion around it, here and for **Length**.

These edits, and deleting any clip, work on what Claude made as on anything else.
A part of the video a person changed is theirs, and Claude changes it clip by clip and never lays it again ([video-director.md](video-director.md)).

### Inspector

Forms take their limits and defaults from the capability modules, so the Studio never keeps a second copy of a rule.
The server judges every value: a refused save keeps the draft and shows each issue at its field.
A draft is kept per clip until it is saved or reverted; the preview shows only what is saved.

A shot's transitions and effects are listed with why each was chosen, to play, adjust, replace or remove (`PictureTreatments.tsx`, #615, [Creative direction](video-creative-direction.md#by-hand)).
The preview draws them on a canvas over the track's own elements, with the export's engine (`PreviewPictures.tsx`).

A motion graphic's form is made from the graphic's own inputs, with its look, length, pace, place and size (`InspectorMotion.tsx`).
Its draft is drawn beside the form while it is edited, by the same renderer.
Opening the editor at `&clip=<id>` selects that clip and shows a graphic at its fullest.

### The Outline

The Story tab's **Outline** (`OutlinePanel.tsx`) lists the scenes: each one's title and the lines it says, edited in place with `editScene` and `editScriptLine` through the session like any other edit.
A field sends its edit when it loses focus or Enter is pressed, and only when it changed.
It keeps the keyboard focus while its edit saves, and every field is read-only until it has, so Enter sends an edit once.
A refused edit goes back to the stored text, so it never looks saved.
Each field wraps and grows with its words, so a long line reads whole in a narrow window; browsers without `field-sizing: content` get the same height from the field's own measurement.
A locked scene's title and lines cannot change, as the engine refuses it, so their fields are read-only and described by a note saying so, the same for a line a locked scene shows in another scene's row (#372).
Changing a line's words does not speak it again: the take that says the old words is left out of the mix and named under the picture, and Claude can be asked to record the line.
Under the Outline, **Keep a lesson** stores a lesson for the brand's next videos (`KeepLesson.tsx`, #512).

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
- `tests/studio-session-load-order.test.ts`: overlapping loads keep the newest revision.
- `tests/app-director.test.ts`, `tests/director-page.test.ts`: starting a video Claude makes, following it, talking to it, and the states the page shows, in a browser against the production build and as the server renders them, with a stand-in for Claude.
- `tests/studio-creation.test.ts`: the creation workflow's rules (#498): the lengths each platform offers, a typed length and range and what is said of one that cannot be used (#558), exactly what the start sends, that a new video asks for no kind of video nobody chose (#642), the presets composed into the instruction and counted as the server counts it, the voice and brand a video starts with (a local voice in place of a brand's that cannot narrate here, #502), a production's card and its state, a film's label, frame and readiness, what is remembered, and the production panel rendered.
- `tests/studio-media-library.test.ts`: the sections and their links, seasons, what a new collection must state and the request it becomes, what the page says of scene summaries and when it reads them again (#519), a collection card's state, and that the footage step never adds footage (#507).
- `tests/studio-media-library-e2e.test.ts`: from an empty library, a person creates a collection, indexes a folder of synthetic episodes, leaves and comes back to it indexed and summarised by a stand-in for Claude without asking, searches, plays, rescans and takes the footage to a new video in a browser against the production build, with the originals unchanged, the index beside them and no request beyond those asked for (#507); skipped like the next.
- `tests/studio-outline.test.ts`: the Outline's fields, rendered as the server renders them with a stand-in workspace, and that a locked scene's are read-only and say why.
- `tests/studio-story.test.ts`: when each scene plays, the scene at a frame, where chapters begin, who says a line and where a quoted passage is from, the player moved to a chosen scene, and the left panel's tabs (#499).
- `tests/studio-length-e2e.test.ts`: a typed length and range to the brief's target, the length remembered, and one the other platform cannot have said and held, in a browser against the production build (#558).
- `tests/usage-report.test.ts`, `tests/usage-api.test.ts`, `tests/usage-panel.test.ts`: what a video is made of (#514): the arithmetic on timings whose answer is known, the route, and the panel rendered.
- `tests/motion-reference.test.ts`, `tests/motion-learn-page.test.ts`, `tests/motion-learn-e2e.test.ts`: learning from a video (#529), with a stand-in for Claude that has to read the pictures.
- `tests/motion-web.test.ts`, `tests/motion-research.test.ts`, `tests/motion-research-e2e.test.ts`: public videos and researching a subject (#530), with stand-ins for Claude, YouTube and Gemini: addresses, refusals, waiting, going on after a restart, duplicates, what is sent, and keeping or discarding.
- `tests/motion-design.test.ts`, `tests/motion-library.test.ts`, `tests/motion-in-video.test.ts`: motion graphics (#528): the format against hostile and careless input, layout and time, the library, its requests with a stand-in designer, placement, usage, and preview and export drawing the same pixels.
- `tests/motion-graphics-e2e.test.ts`: a graphic made from words, changed, reused in a video with other words and exported, in a browser against the production build with a stand-in Claude CLI.
- `tests/studio-e2e.test.ts`: the whole flow in a browser against the production build, with no Claude CLI on the server's PATH, and a graphic further on never seen before its first frame (#499); skipped without FFmpeg, Chromium or an up-to-date build.

## Not built yet

- A voice preview, and captions that can be turned off: captions are always made.
- Choosing which lines of original dialogue are heard: the balance says how much, and Claude chooses them.
- A rights basis for footage a person made themselves: a collection is used under an open licence or a copyright exception.
- Changing a collection's name, rights or credits, deleting one, or taking a video out of one: the source library has no such routes (#420).
- Browser upload of media ([#141](https://github.com/mk-global/creatorbrio/issues/141)); import is by path.
- Muting a clip's own sound ([#146](https://github.com/mk-global/creatorbrio/issues/146)) and deleting renders ([#147](https://github.com/mk-global/creatorbrio/issues/147)).
- Transcript editing, a storyboard view beyond the Outline's titles and captions, a canvas inspector for transforms, ripple editing other than around a held frame, and keyframes other than a still's named motions.
