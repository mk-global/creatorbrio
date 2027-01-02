# Video Studio Rendering and Export

[← Architecture](README.md) · API: [video-production-api.md](video-production-api.md) · Store: [video-production-store.md](video-production-store.md) · Media: [video-media-registry.md](video-media-registry.md) · ADR: [decision 3](adr-creatorbrio-video-studio.md)

Rendering turns one admitted production revision into a verified MP4 (Instagram, or YouTube for a 16:9 canvas) with SRT and WebVTT captions and a manifest (#144, WS4 #81 and WS17 #94, with parts of WS3 #80 and WS5 #82), and, when it uses media from the source library's collections, their credits (#430).
It lives in `src/lib/video/render/` and `src/lib/video/capabilities/`, and owns `data/video-renders/`.
It is the single renderer of ADR decision 3: the Studio preview follows the same compiled plan and the same overlay document, so nothing here depends on where it is played.

## From production to file

1. A person requests a render of a production's current revision (`POST /api/video/productions/:id/renders`).
2. The revision is compiled against the media registry and the export profile.
   If it cannot be exported, the request is refused with every reason at once and nothing is queued.
3. The exact document that compiled is written to the render's `request.json` as its snapshot, and the render is queued.
   Later edits to the production never change what a queued render produces.
4. A worker compiles the snapshot again, builds the overlay document, captures its frames in hardened Chromium, cuts, composites and mixes the originals in FFmpeg, and masters the loudness.
   Before compiling, it admits the snapshot with `admitProduction()`, as the store reads a stored document, so a snapshot taken before a [schema upgrade](video-production-store.md#schema-upgrades-and-rollback) is compiled migrated to the current schema (#374).
   A snapshot that cannot be admitted, for example one written by a newer CreatorBrio, fails the render as `snapshot_invalid` and is never compiled.
5. The file is verified against the profile with ffprobe and a loudness measurement.
6. The video, captions, credits when there are any, manifest and verification report are published together, and only then is the render `succeeded` and its files served.

## The render plan

`compile()` (`compile.ts`) is a pure function from a production, the registered media and a profile to a `RenderPlan` (`plan.ts`) or a list of issues.
The plan is the one description of picture, sound and graphics that export and preview both follow.
An input whose sound is not its file's first track names the track (`audioTrack`, [which sound track is used](video-media-registry.md#which-sound-track-is-used), #544), so automatic production makes an export again that was mixed from another track.
Timeline positions are integer frames at the canvas frame rate, source positions integer microseconds, and sizes integer pixels.

**Issues.** Each issue has a code, a JSON pointer into the stored document such as `/timeline/tracks/2/clips/0/capability/params/cues/1/text`, a message and, where it applies, the clip id.

| Code | When |
|---|---|
| `empty_timeline` | Nothing to render |
| `profile_mismatch` | The canvas (`/format`) or frame rate (`/format/fps`) is not one the profile accepts |
| `duration_exceeds_profile` | The output is longer than `format.maxDurationMs`; exactly at the limit is accepted |
| `unsupported_feature` | A feature this renderer does not draw yet, or a still's framing it cannot draw (below) |
| `capability_unavailable` | A graphics clip names a capability or version this server does not have, or a captions capability without cues |
| `invalid_capability_params` | The capability refused the clip's parameters; the pointer continues into `params` |
| `media_not_registered` | A clip names media the registry does not have |
| `media_kind_mismatch` | A video clip on media without a picture, a still on media that is not an image, a held frame on media that is not a video, or picture facts missing |
| `no_audio_stream` | An audio clip on media without sound |

**Transitions and effects (#615)** are not on clips but in `timeline.picture`, compiled into the plan's `picture` and drawn as [Creative direction](video-creative-direction.md) says; one that lies on nothing is a notice (`picture_edit_idle`) and never stops a render.

**Not drawn yet, and refused rather than ignored:** a clip's own `transitionIn`, clips on overlay tracks, non-empty `framing` of a moving clip, `speed` other than 1, `behind-subject` graphics, non-empty `effects` and audio `processing`.
An empty `framing` or `effects`, `speed: 1` and `processing: {}` are accepted.
A still's `framing` is drawn ([Held frames and still motion](#held-frames-and-still-motion)), and refused with the same code when a crop leaves the picture by more than half a source pixel or is closer than 8 times (`MAX_FRAMING_ZOOM`).
`renderCacheKey`, `markers` and `Timeline.captions.presetId` do not affect the output, and `sceneId`, for a captions clip `provenance`, and for an audio clip whether its media is a narration take, do only as the next paragraph says.

**Narration (#345, #348).**
`src/lib/video/production/narration.ts` holds the rule, built on `lineNarratable` in `src/lib/video/production/claims.ts`: a line may be narrated when every claim it cites has a current verdict of `supported`, or is the person's own assertion.
A captions clip that automatic production made (it belongs to a scene, is stamped `system`, and the production has a script; `isAutomaticCaption` in `src/lib/video/production/caption-source.ts`) is automatic.

*A narrated scene (#348).*
An audio clip whose media the registry records as made by automatic production's narration (`creatorbrio.narration`) is a take, and the compiler is given its word timings, kept beside the production (`transcripts/<mediaId>.json`, read by `takeWordsOf` in `src/lib/video/narration/transcripts.ts` for every compile).
A take is heard only when it is in a scene and says nothing but whole lines of that scene that may be narrated now, in order (`takeSaysOnly`); otherwise it is left out of the mix, so a held, deleted or rewritten line is never heard, in any run state.
Each take left out is named, with why, in the compile result's `notices` (`narration_not_heard`, with its clip), never a compile issue, and the Studio shows them under the picture.
In a scene with a take heard, its automatic captions clips show the words the takes play, at the frames they are said (`remadeFrom`).
A clip whose words are a run of those words is compiled as stored when its cues are not what realization writes for its window (a person re-timed it, or trimmed or split it inside a cue), or while no take of the scene was moved by a person (said from elsewhere than the scene's other clips begin; a fade, trim or split is no move, and a removal with ripple that shifts a take is one, since the engine stamps each clip a ripple moves as a move does, #366), so a caption clip moved alone carries its words.
In a scene cut the new way (#554, `directsCut`), captions end with what says them, and the scene's realization records where each piece of its take was laid (`realization.take`): a piece is moved when it is said from elsewhere than it was laid, and what realization writes is worked out from those whole pieces, however their clips are trimmed or split since.
An automatic caption of a scene made into a moment of film shows nothing until that scene plays its moment and holds no narration.
Otherwise it is made again by `wordCues` from its own words where the takes say them now, never dropping a word heard while it covers its scene nor showing one the person removed: one said outside its window is shown from its first frame or to its last.
A clip a person split, or trimmed from the left, exactly where a cue began holds what realization writes for its window with the take laid so that its first word is said at its start, so it follows a moved take and the word at the cut stays shown (#366).
When the take says that clip's words more than once, each place they are said is tried, and the words shown are where the take now plays the place its cues were made from, however far the take moved (#366).
Only when that place is no longer played whole are they the words said nearest the clip's start.
A clip whose words are not such a run is made again from the words said inside its window.
Every word is shown whole and exactly as said, so a clip whose words cannot all be shown within the captions limits shows nothing; realization makes the same cues with the same function, and captions clips a person or an agent wrote keep the rule below.

*A scene with no take heard* (the silent version, a scene automatic production does not narrate, or one whose take is left out) keeps #345's script rule: an automatic caption shows what its scene's script lines that may be narrated say now, and nothing when none may be.
The stamp survives any change that writes no words: a move, a trim, a split or a re-timing leaves it, and a change to a word does not (`keepAutomaticCaptions` in `src/lib/video/production/changes/caption-ownership.ts`).
The compiler decides from the clip's words, one clip at a time:
- Cues that already say the script's words, in any timing, are compiled as stored, so a person's re-timing stays and the plan, the overlay and the sidecars of a production nothing changed are exactly what they were.
- In a scene exactly as its realization made it, any other clip is made again from the script as automatic production does when it realizes a scene (`cuesOfText`), keeping the clip's preset, position and accent and taking its timing from the clip's own length, so the picture, the overlay, `captions.srt` and `captions.vtt` agree, and a line rewritten, deleted, held or released is shown as the script says without a pass.
- In a scene edited by hand (a clip of it trimmed, split, nudged, re-timed or changed since the pass made them, or one never realized), an automatic caption keeps its words while they are still a run of consecutive words of the script's, so no held, deleted or rewritten word is shown by it, except in a quotation laid by the rules of #600, whose film still says a line taken out since ([video-autopilot.md](video-autopilot.md)).
  When they are not, because a line it shows changed or is held, or because a line released or added between two lines it shows breaks the run, it is made again from the scene's current lines if it is the scene's only captions clip (which can bring back words a trim cut away), and shows nothing if the scene has several captions clips.
  So a released or added line that falls between lines the caption shows appears at once in a scene with one captions clip, while one before or after them (still a run) appears only after the person undoes the edit or edits the caption in the Inspector, since automatic production never realizes a hand-edited scene again.
- Cues that cannot be written again show nothing, never the stored words, and made-again cues equal to the stored ones leave the clip as stored.

Any other captions clip (words a person or an agent wrote or edited) shows what it holds, except that while its scene has a held line it shows what the scene's lines that may be narrated say, as above, when it is the scene's only captions clip, and nothing when the scene has several; it shows its own words again once no line of the scene is held.
A scene realized with every line held has no captions clip, so a line released there appears once the scene is realized again, unless the person decided or edited the scene, which automatic production never realizes again; nothing leaks in the meantime, there is only no caption.
In a decided or hand-edited scene a released line has no caption until the person reopens the scene or adds one.
The production is not changed.
The snapshot a render queued is compiled again when the render runs, with the same rule.
Because this changed the plan compiled from some productions, `COMPILER_VERSION` became 2; it is 3 since stills can hold a video's frame and move (#513), 4 since graphics from the plan can be withheld (#531), 5 since a caption is hidden while a graphic says its words (#595), 6 since a video has transitions and effects (#615), and 7 since a transition ends where the next shot of its track begins (#627).
It is only recorded in the manifest: a new version makes no finished video again.

**Graphics from the plan (#531).**
A motion graphic automatic production chose has an entry in the plan (`storyboard.structure.graphics`) and a clip marked `plannedAt`.
Its words were checked against the lines it is about and the claims they cite, and the entry keeps a digest of those (`graphicBasis` in `src/lib/video/production/planned-graphics.ts`).
Preview, render and export draw it only while `graphicShown` allows it: its lines are still a run of one scene, each may be narrated now, and either the digest still matches or a person gave the graphic other words.
A change of its look, pace or place alone is not other words, nor is taking the library's newer version of its design (`sameWords`).
A graphic left out is named, with why, in the compile result's `notices` (`graphic_withheld`, with its clip), and never stops the export.

**Visibility.**
- The output lasts until the end of the last clip on any track, hidden and muted tracks included.
- A hidden video track draws nothing, but its clips' sound still plays and still ducks music.
- A hidden graphics track, a muted audio track and, when `Timeline.captions.hidden` is true, every captions clip are skipped without being checked.

**Picture.** Video tracks draw bottom to top; where nothing covers a frame the output is black.
Each layer is placed cover-fit in upright pixels: the source is turned upright, scaled to cover the canvas, and the canvas-sized window at the placement's offset is shown; when the crop is odd by one pixel, the extra pixel is cut from the right or bottom.
The export expresses the placement as scale and crop in FFmpeg, and the preview sizes and offsets the proxy element by the same numbers (`layerBox()`).
`tests/render-preview-parity.test.ts` checks that both put the same source features on the same canvas pixels.

### Held frames and still motion

A still clip shows an image, or, with `frameUs`, one frame of a video held for the whole clip (#513).
- **A held frame is the video itself.** The clip names the source video and the moment in source microseconds, and no picture is extracted or registered.
  Its rights, credits, internal-only marking, collection and offline handling are therefore the video's own, and `credits.txt` and the manifest treat it as any other use of that video.
- **It is silent.** A still has no sound, so what plays under it is whatever else is on the timeline.
- **It shows the frame on screen at that moment,** by the rule a moving clip's first frame follows, so the picture does not jump when a clip stops on a frame, holds it and plays on.
  The export opens the source from the keyframe before, so a frame that has been on screen for a long time, as in a screen recording, is found; a moment after the picture's last frame, where only the sound goes on, shows that last frame.
- **In the preview** it is the video's preview file, paused at that moment and never played (`held` in `preview-plan.ts`).

A still, image or held frame, may move: its `framing` is a list of crops in upright source pixels at frames of the clip.
The compiler turns each crop into a window on the scaled picture (`framing` on the plan's layer, `framingWindows()` in `placement.ts`): the largest part of the crop with the canvas's shape, centred in it.
Between two windows each number travels by the later one's `ease`, and before the first and after the last the window is constant.
`windowAt()` is that rule for the preview, which applies it as a CSS transform, and the export writes the same rule as FFmpeg expressions for `perspective`, which samples between pixels so that a slow push does not step.
The export keeps the picture at up to twice the canvas's scale when the source has the detail; a picture smaller than that is enlarged, not sharpened.
`src/lib/video/still-motion.ts` names the simple motions (a push-in, a pull-out, a pan either way and a steady detail) and makes their crops, and reads the name back from a clip's framing.
`tests/render-still-parity.test.ts` checks that preview and export show the same source frame through the same window on both sides of a cut into and out of a hold.

**Sound.** Every sound is an `AudioSource` with its whole gain automation as a piecewise-linear envelope in timeline time, so the mix is plan data rather than a filter's hidden behaviour.
- An a-roll video clip's own sound and unmuted voice tracks are `voice`; a b-roll clip's sound is `b-roll` and is never ducked.
- Gain is the keyframes (in dB) times the fades times ducking.
  A keyframe's `ease` shapes the segment arriving at it from the previous keyframe; before the first keyframe and after the last the gain is constant.
- Ducking lowers music, sfx and ambience under merged voice intervals by `Timeline.audio.ducking`: a linear ramp in dB over the attack, and a release from whatever depth was reached.
  Where a release overlaps the next attack, the deeper reduction applies.
  An ambience clip that goes on from a voice clip, or up to one, in the same file and without a gap (#600) is the same sound and is not lowered by it, so nothing is heard to change at the cut; a room under film that is silent is not lowered by that film either.
- The envelope is within 0.1 dB of the exact curve wherever the gain is at least -60 dB.
- A video clip's own sound can only be silenced today by gain keyframes at -96 dB; a proper mute is tracked in [#146](https://github.com/mk-global/creatorbrio/issues/146).

**Captions.** Caption cues are clipped to their clip, sorted, and written as `captions.srt` and `captions.vtt` (`sidecars.ts`) as well as drawn.
In the picture, an automatic caption is hidden while a graphic over the whole picture stands that writes the same words, so they are not on screen twice (#595, `captionsGiveWay`).
What counts is what the graphic says in its largest letters, unless that is only a figure, and words said over two captions hide both.
Before and after the graphic the caption is there, unless it would stand for less than 0.6 seconds.
The plan names the frames (`hidden` on the graphic's placement) and the overlay document hides them, so the caption's words keep their times, and preview and export show the same.
The subtitle files keep every cue whole.
A caption a person or an agent wrote stays, as does one beside a graphic over a part of the picture, such as a name, and one under a graphic that hides the film, which hides the caption too.
WebVTT escapes `&`, `<` and `>`; SRT has no escapes, so a run of dashes before `>` is shortened so it cannot read as a timing line.

## Capabilities

Captions and graphics are capabilities: first-party code named by a graphics clip's `CapabilityCall`, never user markup.
A capability validates its parameters strictly and emits the CSS and markup of one clip of the overlay document.

| Capability | Parameters | Drawing |
|---|---|---|
| `captions.timed@1.0.0` | `preset` (`kinetic` or `sentence`), `position` (`lower`, `center`, or `raised`, #602: a whole caption above `lower`, where the film's own printed words would be under it), `accent?` (`#rrggbb`), `wrap?` (`balanced`: its lines come out about equally long, so no word is left alone on one), `voice?` (`narrator` or `film`, #602: a `film` sentence is in the accent colour, and either says that its phrases follow speech), `cues`: up to 500, each `{ start, end, text }` in whole clip frames, sorted, not overlapping, text 1 to 120 characters, at most 1,500 words per clip | Kinetic pops each word in over about 0.2 s, or until the next word if that is sooner, growing from its left edge so it never covers the word before it, and highlights the newest; sentence fades each cue in. Text is sized per clip so the longest cue fits three lines |
| `graphics.lower-third@1.0.0` | `title` (1 to 60), `subtitle?` (up to 80), `accent?` | Slides in over 10 frames and out over the last 8, bottom left, above the caption band |
| `graphics.title-card@1.0.0` | `title` (1 to 80), `subtitle?` (up to 120), `align` (`center` or `top`), `scrim`, `look?` (#602) | Fades and scales in over 12 frames and out over the last 8; the scrim is a dark card inside the safe zone; with a look it is in the brand's typefaces over a short bar of the accent |
| `graphics.episode-label@1.0.0` | `text` (1 to 60 characters), `title?` (1 to 48) and `look?` (#602: `ground`, `text`, `accent` as `#rrggbb`, `heading`, `body` as ids of the bundled typefaces) | The season and episode the picture is from, small at the top left of the safe zone (#587); it fades in and out. With a look it stands on the brand's dark beside a bar of its accent, under the episode's title when it has one |
| `graphics.fade@1.0.0` | `to` (`black`) | The whole canvas goes to black over the clip, above everything else (#554); the film's own sound goes with it, by its clip's fade |
| `graphics.motion@1.0.0` | `design`, `values?`, `style?`, `speed?`, `place?`, `from?`: a whole motion graphic, read by `src/lib/video/motion/design.ts` | A graphic a person made by describing it, laid out for the canvas and stretched to the clip ([video-motion-graphics.md](video-motion-graphics.md)) |

- Text is counted and drawn in code points after trimming its ends; the stored parameters keep what was sent. Control characters and line and paragraph separators are refused.
- Captions, lower thirds and title cards are drawn inside the safe zone: on 9:16, 60 px from the left, 14% from the top, 120 px from the right and 35% from the bottom, scaled to the canvas; on other canvases 60 px at the sides and top and 120 px at the bottom, scaled by the shorter side.
  This is a creator convention, not a Meta specification.
  A motion graphic may fill the frame.
- Capability parameters are admitted when a change is committed, through the store's catalog (`StoreOptions.capabilities`).
  A capability the catalog does not know stays admissible so that drafts and future capabilities can be stored; the compiler refuses it at export.

## The overlay document

`buildOverlay()` (`overlay.ts`) compiles the plan's graphics into one HTML document with one `<style>` and no script.
Every animation is delayed by `calc(<seconds>s - var(--t, 0s))`, so the export seeks it with `document.getAnimations()` and the preview with the `--t` variable alone.
A graphic is shown on exactly its frames `[start, start + duration)`, sampled at frame centres, `(f + 0.5) / fps`.
`tests/overlay-preview-parity.test.ts` checks that the preview document in an `<iframe sandbox="">` and the export capture agree at 20 frames across every capability, apart from anti-aliasing at glyph edges.

**Security boundary.** The compiler and the capabilities are what stands between production text and a browser, so the document is checked after it is built, not only trusted:
- every user string is HTML-escaped, and CSS carries only values validated against strict patterns;
- each capability's CSS may hold only single-class selectors and keyframes named by that clip's prefix, with no `url(`, `@import`, `@font-face`, `<`, `>`, backslash, `!important`, quotes other than the font name, or `animation-play-state`;
- each capability's markup may hold only balanced `div` and `span` elements whose only attribute is such a class;
- a motion graphic's markup may also hold `svg` paths and `img` elements that name only a picture the plan lists;
- output that breaks any rule fails the render as `internal_error`, and so do unknown capabilities, refused parameters and fonts that are not the bundled faces.

**Fonts.** Text uses Inter from `@fontsource/inter` 5.3.0 (OFL 1.1), family `CreatorBrio Inter`, weights 400, 700 and 800 for latin and latin-ext, with `font-display: block` and no fallback family.
The faces are read from `node_modules/@fontsource/inter` at run time and checked against the pinned version and unicode ranges; a missing or different package fails as `font_bundle_missing` or `font_bundle_mismatch`.
Characters outside latin and latin-ext, such as emoji, fall back to system fonts and can differ between computers.
Seven more OFL families, pinned the same way at 5.3.1, are for motion graphics only and are added to a document only when one of its graphics uses them (`src/lib/video/motion/fonts.ts`).

**Pictures.** A motion graphic can show a still or a frame of a video (`pictures.ts`).
The plan lists them as inputs, so their credits and rights are carried like a clip's.
The export serves each from memory at `/pictures/<sha256>` under a policy that allows images from that folder only; the preview embeds them as `data:` URLs.
A document with no picture has no image source in its policy at all.

The export document loads the fonts from its own origin; the preview document embeds them as `data:` URLs under a meta CSP.

## The executor

`executeRender()` (`execute.ts`) produces the MP4 from a plan and its overlay document in a scratch folder.

**Overlay capture.** Up to `workers` (1 to 16, default 4) Chromium browsers capture the overlay's frames as transparent PNGs.
Each browser:
- starts with its sandbox on, and is refused as `browser_sandbox_disabled` if anything disabled it;
- is driven over a pipe rather than a WebSocket, so it exits when the server process dies, even by SIGKILL;
- runs with page JavaScript off and the pinned G1 software-raster flags plus background networking, component updates, domain reliability and extensions disabled (`chrome.ts`); `chromeArgsSha256` in the manifest records them;
- loads the document at the synthetic origin `https://overlay.creatorbrio.invalid` under `default-src 'none'; style-src 'unsafe-inline'; font-src 'self'`;
- intercepts every request at the browser target and answers only the document, the bundled font files it uses and, for a document with motion graphics, the pictures it was given (**Pictures** above), all from memory: any other request fails the render as `overlay_request_blocked`, and any navigation, frame or new page as `overlay_navigation`;
- has a 30 s deadline to start and load and a 10 s deadline per frame, after which it is killed and the render fails as `timeout`; each DevTools call has a protocol timeout 5 s beyond the longer of the two, a backstop that never fires first where one of these deadlines governs, and a call that reaches it fails as `timeout` too (#472: derived from the frame deadline alone, it failed a slow start at 15 s as a permanent `tool_failed`);
- is killed as a whole process group, as the export browser is, and the render waits until no process of the group is left: on Linux a child of Chrome, such as its network service, does not exit with the browser (#142).

Frames outside the plan's active graphics ranges are known to be transparent and are not captured.
A frame on which no animation of the document has moved since the frame before it is that frame again, and is written without being drawn (#603): a caption is active for as long as it is shown and moves for only a moment of it.
The output is the same to the byte, which `tests/overlay-frames-kept.test.ts` holds for the first-party capabilities.
Chromium does not draw a motion graphic the same twice, so while one is shown an export draws every frame, as it always did (`overlayDrawAlways`).
Frames are captured in chunks of 15, each on a freshly loaded document with the page's animation timeline paused, and written in order; the captured overlay frames are byte-identical at any worker count and across runs, but for those of a motion graphic, as above.
The pause was needed because Chromium otherwise advanced animations while a document sat loaded, and it is measured behaviour rather than a documented Chromium guarantee, so it must be checked again whenever Chromium is upgraded.

**Transitions and effects** (#615, `treated.ts`, [video-creative-direction.md](video-creative-direction.md)).
Only the frames they change are drawn, before the picture is put together, by a second Chromium, sandboxed like the overlay's, into files the FFmpeg graph reads in their place.
This browser may use the graphics chip, which the overlay's never does: measured at 1080p, drawing in software took about five times as long.
Its frames repeat on one machine and may differ slightly between graphics chips (about 50 dB PSNR between a chip and software).
`pictureChromeArgsSha256` in the manifest records its flags, only for a render that has such frames.

**Picture and sound.** One FFmpeg graph cuts, rotates, scales and crops the originals, holds and moves over stills, converts HLG and PQ to BT.709, composites at 4:4:4 with the overlay converted explicitly to BT.709, and subsamples once to 4:2:0.
A clip, or the rest of one after a transition, that begins where its film has only sound left shows the film's last picture (#627).
The executor reads from each film when the last picture its clips may reach begins, and opens only a clip that begins after that at that picture's own keyframe; every other clip is opened as it always was.
It encodes with libx264 at the profile's settings, bitexact flags and fixed threads.
The delivery file of the same plan is the same from run to run only while the film stays under the profile's bitrate cap (`-maxrate`, `-bufsize`): once the cap is reached, x264 on several threads does not repeat itself, although the frames it is given do.
A track made of several clips, or with gaps, is put back on the frame grid after its pieces are joined, because joining them leaves microsecond timestamps that made the track end a frame early.
The final pass must deliver exactly the plan's frame count.

**Mix.** Each sound follows its stream's timestamps, as its picture does: a stream that starts after its file does is preceded by silence, measured from the seek point, and a gap of 10 ms or more inside it becomes silence (an overlap that large is dropped).
It is then trimmed and padded to its clip in samples, multiplied by its gain envelope, and delayed into place.
The envelope is written as a gain signal: one 32-bit float gain per sample of the clip, equal to the envelope at that sample's time in the render, which FFmpeg multiplies into the sound.
An envelope's complexity therefore never changes the graph or the cost per sample; an earlier design that wrote the envelope as one FFmpeg expression failed to parse at a few hundred points, which a fade over a ducked music bed reaches.

A plan with up to 16 sounds is mixed in one FFmpeg run.
With more, the sounds are mixed in batches of 16 in order of their start, each batch over its own span only, and the batches are summed the same way, in further levels when there are many (#410).
Each gain signal is written just before the run that reads it, and the gain signals and batch mixes a run has read are deleted once it finishes.
The mix's scratch and open inputs are therefore bounded by the sound heard at a time, not by clips times the video's length.
The earlier single run gave every sound a gain signal and padding of the render's whole length: a 12-minute production with 141 shaped sounds needed 18 GB of gain signals and one FFmpeg process with 282 inputs (#404).
Summing in levels changes only the order of float additions, and a batched mix is tested sample for sample against the exact sum of its sounds.

**Loudness.** The mix is normalised with two-pass `loudnorm` to `Timeline.audio.masterLufs`, aiming its true peak 0.5 dB under the profile's limit, then encoded with the profile's AAC settings and measured again.
If the encoded result is more than 0.2 LU from the target, or its true peak is less than 0.1 dB under the profile's limit, a static gain and an oversampled limiter correct it, in at most four passes.
Verification then checks the profile's limit itself.
A mix below the profile's silence floor is left as it is (`skipped-silence`), and a plan without sound gets a silent track (`no-audio`).

**Deadlines.** The video pass may take the larger of 300 s and 30 s per output second, each mix run the larger of 120 s and 10 s per second it covers, and each loudness run the larger of 60 s and 5 s per second.
Cancelling kills every browser and FFmpeg process of the render.

## Verification and the manifest

`verifyExport()` (`verify.ts`) reads the file with ffprobe and checks, in order:
- the container;
- one video stream: H.264 High, yuv420p, the canvas size, frame rate (`r_frame_rate` and `avg_frame_rate`), frame count, BT.709 primaries, transfer and matrix, limited range, and duration;
- one audio stream: AAC-LC, 48 kHz stereo, and duration;
- all three durations within one frame of the plan, the production's `format.maxDurationMs` and faststart;
- integrated loudness within the profile's tolerance of the target and the true peak under the ceiling, measured from the file, unless the mix was silent or absent.

Each check records what was expected and what was found.
A file that fails any check fails the render permanently as `verification_failed`; its files and `verification.json` stay for inspection but are never served.

`manifest.json` (`manifest.ts`, schema version 2) records the render and production ids, revision, profile and its version, plan and compiler versions, canvas, frame count, the input media hashes, fonts with their hashes, the overlay document's hash and captured-frame digest, the tool versions, the Chromium flags hash (and that of the browser that drew transitions and effects, when there were any), worker count, loudness measurements, the verification outcome, the collections it credits and whether it is internal-only, and the size and SHA-256 of the video, both caption files and `credits.txt` when there is one.
It never holds a path, a media file name or any text from the production.
The one published text it carries is the collections' credits (below), exactly as the person stated them.
Schema 2 added `collections` and `internalOnly` (#430); a schema 1 manifest, which every earlier render wrote, stays valid and is never rewritten, and says nothing about credits.

## Credits and internal use

A render whose media belong to [source library collections](video-source-library.md#collections) carries their credits in its package (#430, F2 on #398).
`credits.ts` reads them right after compiling, before any work, through the collection store the media registry holds.

- **Which and in what order.** A collection is credited when any media the plan reads belongs to it, in order of first use: the earliest frame at which one of its media is seen or heard, picture and sound alike, then by collection id.
  A media read without being placed is credited after every placed one; media in no collection are not credited.
- **In the manifest.** `collections` lists each credited collection as `{ id, title, basis, licence, use, credits }`, and `internalOnly` is true when any of them is `internal-only`.
  A render of no collection's media has `collections: []` and `internalOnly: false`, which says nothing about whether it may be published.
- **`credits.txt`.** Written only when the render credits a collection, as UTF-8 lines ending in `\n`: the internal notice first when the render is internal-only ("INTERNAL USE ONLY: this video uses material whose terms do not allow publishing what is made from it. Do not publish it."), then `Credits`, then one block per collection, separated by blank lines.
  A block is the title, the basis, `Internal use only` for an internal-only collection, then the credit lines in order.
  The basis is `Licence: <licence>` under `open-licence`, and `Used under a copyright exception` under `third-party-exception`.
  A licence recorded beside a copyright exception is information only ([#438](https://github.com/mk-global/creatorbrio/issues/438)): the manifest keeps it under `licence`, apart from `basis`, and `credits.txt` leaves it out, so no published line reads as if the licence granted the use.
- **Exactly as stated.** Titles, licences and credit lines are printed as the person wrote them; the collection store has already refused any character that would hide or reorder them or end a line.
- **Fails closed.** A media whose record names a collection that cannot be read fails the render permanently as `collection_unreadable` before any work, so a package is never published without the credits or the internal marking it owes.
  Render jobs publish `credits.txt` exactly when the manifest credits a collection, and fail the attempt as `internal_error` otherwise.
- **When it is read.** Credits are read by each attempt, so a render queued or retried after its media were put in a collection carries them; a new request joins only a render still queued or running, never a finished one.

## Render jobs

**Drafts.** Automatic production asks for a draft where a video is only going to be looked at ([Watching the draft](video-autopilot.md#watching-the-draft), #603).
It is a render job like any other, with `draft: true` in its request and its record, so it is durable, cancelled and recovered in the same way.
`draft.ts` draws the same plan a third as wide and as high and encodes it quickly; its cut, its timing, its captions and its sound are the video's.
The overlay is laid out at the export's size and captured smaller, so its lines break where the video's do.
Its document is loaded afresh every 150 captured frames in place of every 15, because no draft is compared with another.
Measured on an eight minute video on a busy computer, a draft took 4.5 minutes and the video 13.3, with about two and four minutes of them for the sound, which is made the same way in both.
A draft is never an export: it is not listed, a person cannot read, cancel, retry or download it (404 `render_not_found`), and a request for the video never joins one.
One exception is the newest draft of a whole video that [Claude makes](video-director.md) (#622): its file is served to the person, because Claude shows it to them.
A draft may also be up to what its stretch makes it in loudness, since a part of a video is not as loud as all of it.

```text
data/video-renders/
  .staging/<uuid>/          a render folder being created
  <productionId>/<renderId>/
    request.json            the snapshot: the admitted document and the profile, written once
    job.json                the job record, replaced by atomic rename
    job.lock                present only while a process runs the render
    work/                   the running attempt's scratch folder
    video.mp4, captions.srt, captions.vtt, manifest.json, verification.json
    credits.txt             only when the render credits a source library collection
```

```text
queued ──▶ running ──▶ succeeded
  │           │  ▲
  │           │  └── transient failure, attempt < 3 (after 2 s, then 4 s)
  │           ├────▶ failed: transient after the last attempt, permanent, or configuration
  └───────────┴────▶ cancelled (a person)
failed, cancelled ──retry──▶ queued
```

- A render folder appears whole: its snapshot and job record are written under `.staging/` and renamed into place together.
- One render runs at a time in a process, in its own lane, so preview jobs keep flowing during an export.
  `job.lock` keeps two processes from running the same render: it is written whole to a temporary file and hard-linked into place, so it is never seen half written, and it stays held through the pauses between attempts.
  A lock that cannot be read counts as held for 30 s after it was last changed.
  A lock whose owner has stopped is taken over by moving it aside and checking it is the one that was read; a process otherwise removes only its own lock.
- An owner is recorded as its process id, host and start time (read with `ps`), so a process id reused after a reboot is not mistaken for the owner; without `ps` only the id is compared.
- An attempt builds into `work/`, which the next attempt clears.
  The outputs are renamed into the render folder only when all of them exist, and `job.json` saying `succeeded` is the commit point for serving them.
- When the API starts, renders still queued are run, and renders left `running` by an owner confirmed stopped are `interrupted`: the attempt counts, and the render is queued again, or fails as transient `interrupted` if that was its third attempt.
- Stopping the render runner also ends this startup recovery: it changes and queues nothing more, and waiting for the runner to be idle includes it.
- If a render's record cannot be written after it started, it is failed as transient `io_error` on a best-effort basis and not retried automatically; a person retries it.
- Requesting a render while one is queued or running for the same document (the snapshot's SHA-256, not the revision number, which recovery can reuse) and profile returns that render (200, `existing`).
  A render requested before a [schema upgrade](video-production-store.md#schema-upgrades-and-rollback) recorded the SHA-256 of its snapshot in the older schema, so its snapshot is compared as the current schema reads it: a request for the same revision after the upgrade joins it, and any other difference still keeps them apart.
  A render whose cancel is still winding down in this process is not returned, since it will end cancelled: the request queues a new render behind it.
  While the server is stopping, a request still joins the render it aborted, which stays running on disk and is queued again on the next start.
- Cancelling a queued render, or one waiting between attempts, cancels it at once.
  Cancelling a running render stops its processes, and it ends `cancelled`, never `failed`.
  A render that another live process is running, or waiting to retry, cannot be cancelled from this one (409 `not_cancellable`).
  A render whose owner is neither this process nor confirmed alive, for example one recorded under another host name, can be cancelled by a person, which also removes that owner's lock, and then retried.
- Progress is `{ stage, done, total }` for the stages `overlay`, `video`, `audio` and `mux`, written whenever the stage changes and otherwise at most once a second.
  The audio stage counts its FFmpeg runs: each mix run, then the loudness measurement and normalisation.
  While the file is verified, the last mux progress is still shown.

| Failure class | Codes | What happens |
|---|---|---|
| Transient | `timeout`, `interrupted`, `io_error` (disk full or busy) | Retried up to three attempts in all, then `failed`; an `io_error` writing the job record fails at once |
| Permanent | `tool_failed`, `overlay_navigation`, `overlay_request_blocked`, `overlay_font_failed`, `verification_failed`, `snapshot_invalid` (the snapshot is missing or damaged, cannot be admitted in the current schema, its media is no longer registered, or it no longer compiles), `collection_unreadable` (a collection the render's media belong to cannot be read, so its credits cannot be published), `internal_error` | `failed` at once |
| Configuration | `tool_missing`, `ffmpeg_too_old`, `encoder_missing`, `browser_missing`, `browser_sandbox_disabled`, `hdr_conversion_unavailable`, `font_bundle_missing`, `font_bundle_mismatch`, `source_unavailable` (an original on a drive that is away, checked before anything is made, #505) | `failed` at once; fix the installation, or connect the drive, then retry |

Failure messages never contain paths, tool output or production text.

**Recovery.** A person retries a failed or cancelled render with `POST …/renders/:renderId/retry`, which queues it again from its snapshot with its attempts reset.
`job.json` keeps the last 20 events for investigation.
Log events are `[video render] render_requested`, `render_refused`, `render_started`, `render_retrying`, `render_failed`, `render_succeeded`, `render_cancelled`, `render_interrupted`, `render_retried`, `render_unreadable` and `render_error`, with ids, attempt and codes, and no path or production text.
`render_retrying` and `render_failed` also carry the failure's message, so a failed render names its tool and reason in the server's log (#472); a failure message holds no path, tool output or production text, and a browser failure names only the error's class, such as `ProtocolError`.

## HTTP

The render endpoints, who may call them and their errors are in [video-production-api.md](video-production-api.md#renders).
Only a person can request, cancel, retry or download renders; agents cannot.
Files are downloads (`Content-Disposition: attachment`) with `no-store`, `nosniff` and a sandbox CSP; only `video.mp4` supports Range requests and may be loaded by a media element on the Studio page.

## Tools

Rendering needs FFmpeg 6.0 or newer with libx264 and the native AAC encoder (tested with 9.0.2 on macOS and Ubuntu's 8.0.1 in CI), found as described in [the media registry](video-media-registry.md#ffmpeg), and the Chromium that Puppeteer installs, or `PUPPETEER_EXECUTABLE_PATH` when it is an absolute path to an existing file.
The render tests that need them skip, saying why, where they are missing.
CI installs Ubuntu's FFmpeg and names the runner's Chrome, so they run there, and `tests/ci-prerequisites.test.ts` fails CI if either goes missing ([#142](https://github.com/mk-global/creatorbrio/issues/142)); only the VideoToolbox HDR cases skip on Linux.

## Export profiles

`render/profile.ts` holds the profiles: `instagram` (1080x1920, 1080x1350 and 1080x1080) and, since #282, `youtube` (1920x1080).
YouTube uses Instagram's encoding settings (H.264 High, BT.709 limited range, AAC-LC 48 kHz, faststart), which are within what YouTube recommends for 1080p, under its own id and version so a change to one platform's settings never changes the other's deliverables.
`profileFor(format)` picks the profile whose canvases include the production's, else Instagram, whose compiler check then reports `profile_mismatch`.
The preview compiles with it, and a render request without a `profile` uses it; a request that names a profile is compiled against that one.

## Not built yet

- Deleting renders, a bound on their disk use, and sweeping `.staging/` after a crash: [#147](https://github.com/mk-global/creatorbrio/issues/147).
- Reframing of moving clips, speed changes, overlay tracks and behind-subject graphics.
- Export profiles other than Instagram and YouTube 16:9.
- FFmpeg 6.x paths are written but tested only on 9.0.2.
