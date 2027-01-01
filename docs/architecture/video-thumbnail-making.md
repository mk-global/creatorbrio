# Making thumbnails

The Video Studio section **Thumbnails** (`/studio?section=thumbnails`, #614) makes thumbnails and titles for a video, and is where they are changed, compared and downloaded.
It needs no production.
What it knows of other people's thumbnails comes from the [Thumbnail Library](video-thumbnail-library.md), its other side.

Code: `src/lib/video/thumbnails/make/`, `src/components/studio/thumbnails/make/`, `src/lib/video/studio/making.ts`, `src/lib/vision/` and the routes under `/api/video/thumbnails/make`.

## What a person does

They say what the video is about, or give a title, a script, pictures, a video file, a production, a collection of footage, a pattern, a template or a thumbnail to make better, in any combination.
They get three concepts, each another reason to click, with titles that go with it and a sentence on why.
Then they say what should be different, or change it by hand, and download it.
There is no score and no approval.

## The records

`src/lib/video/thumbnails/make/project.ts` holds the types.

| Record | What it is |
| --- | --- |
| Project | One video's thumbnails: the brief, what was understood of the story, its pictures, its concepts and the conversation. |
| Concept | One idea with its titles and every version of its design. |
| Version | A whole design, who made it (`made`, `asked`, `hand`) and the version it came from. Undo goes to the parent, redo to its newest child, so going back and beginning another way loses nothing. |
| Design | A ground and up to 40 layers: pictures, words, shapes, light and drawings, in percent of the picture. Data, never markup. |
| Asset | A picture of the project, stored once by its content: given, a moment of film, made, cut out, or a logo. |
| Template | A design a person kept, with its pictures, to begin others from. |

A design is never flattened.
A downloaded file is a picture of it, and the project stays the master.

## One way to draw

`draw.ts` turns a design into markup, and it is the only place that does.
The page shows that markup in a shadow root (`DesignView.tsx`); the painter puts the same markup into a Chromium of its own without scripts or network and takes the picture (`paint.ts`).
`measure.ts` decides the size of words, in the page and in the painter alike.
Both load fonts through `getInlinedFontCSS()`.
So the download is what was seen, and anything new a design can hold goes into `design.ts`, `draw.ts` and the `FORMAT` text of `compose.ts` together.

`readDesign()` and `readLayer()` read everything from outside, a model's answer or the page's: numbers are bounded, colours are `#rrggbb` or `#rrggbbaa`, fonts are plain family names, paths hold only path commands, and a picture must be the project's.

## How concepts are made

`Maker` (`maker.ts`) runs in the background, one thing at a time for a project and two projects at once; `Making` (`making.ts`) does the steps, each stored as soon as it is done.

1. **Read.** What is known already is used first: a production's script and its newest finished render, with the frames taken from the film without its captions; a collection's watched moments; a script. Only a video file with nothing known about it is listened to, with local speech recognition. Up to 40 distinct moments are chosen on this computer and shown to Claude on sheets.
2. **Think.** One call reads the story and gives the concepts, their titles and the pictures each wants.
3. **Get the pictures.** A moment is taken at full size, a subject is cut out, a moment is looked for in the collection, or a new picture is made by the local image service when it runs. What cannot be had is noted and the concept goes on without it.
4. **Design.** One call for each concept, at the same time. Where no picture serves, the designer draws.
5. **Look.** One call sees all of them large and as a phone shows them, with what was measured (words over the edge, under the length, over a face, too small), and improves what is weak. A concept the person has changed by then is left alone.

Going on after a stop, a failure or a restart does only what is missing.
Ideas that were asked for and never stored are asked for then, and stored ones are not thought of again.
A video that was moved, whose drive is away, or whose production or collection cannot be read costs its moments only: a note says so, and the work goes on with what there is.

## Changing one in words

`change.ts` asks one call for a change to the layers that are there: which settings of which parts, what is added or removed, other titles, variations, wholly new concepts, or a layer copied from another concept.
The server applies it (`applyChange()`); everything the answer does not name stays exactly as it was, and a locked layer is refused and named.
When it begins from another thumbnail's design, the locked layers of this one go with it, in their places and on top, in variations too.
What the person changed by hand while it worked is kept (`merged()`).
When the change itself brings about something measurable, such as words over a face, it is put right once.

When the words say something about every thumbnail of the channel, the reply offers to keep it.
Only the person's press stores it, in the brand's `thumbnails.kept`.
The order of what counts: this request, the brief, the brand, the library.

## Real people

A picture of a real person is used as it is: moved, cropped, cut out, lit and coloured with everything else.
Nothing redraws a face, a body or an expression, and the image service is never asked for a real person, a film's character, a logo or a brand's product.
`Never` in the prompts of `think.ts` and `change.ts` says so to the model, and the format offers no way to do it.

## Pictures

- **Moments and cut-outs** are found by macOS' own Vision through a small helper compiled on first use (`src/lib/vision/`). Without it, or on another system, nothing is cut out and the rest works.
- **New pictures** come from the local image service ([README](../../README.md#requirements)), only while it runs. No online image service is used, and none is needed: a concept without one is made of film, photographs and drawings.
- Pictures that no project and no template holds are removed once they were not wanted for an hour.
  It is looked for when a project or a template is removed, again a little over an hour later, and when the server first lists the projects.
  While a project or the templates cannot be read, none is removed.

## Finished videos

A finished video offers **Thumbnail and title** on its progress page and beside its exports.
It opens the project of that production, or begins one from its script and its film.
A brand can ask for it by itself (`thumbnails.automatic`, off unless switched on): then the first finished export of a production prepares three concepts, once for each production (`prepareFor()` in `begin.ts`).
That it was begun is noted apart from the project (`kept/prepared.json`), so removing the project does not make it happen again; a production that has a project already is left alone.
A draft never does.
Nothing here changes a production, its narration or its renders.

## Downloads

| | |
| --- | --- |
| For YouTube | 3840 by 2160, JPEG |
| Small | 1280 by 720, JPEG |
| For further work | 1920 by 1080, PNG |
| Largest | 3840 by 2160, PNG |

[YouTube recommends](https://support.google.com/youtube/answer/72431) 3840 by 2160 at 16:9, at least 640 wide, as JPG, GIF or PNG, up to 50 MB on a computer.

**As viewers see it** shows the thumbnail at the sizes YouTube uses on a phone, on a computer and beside a video, between published ones of the library or beside the project's other concepts.

## Claude

Every call runs on the person's Claude subscription or not at all, with no tools, through the library's caller (`../claude.ts`).
It is sent:

- what the person wrote and asks, the title, the script or what is said in the video as text (a production's name, what it was made to do and its lines), and what was understood of the story;
- sheets of the video's moments, the pictures of the project and the drawn designs with their layers;
- the names of those pictures and of the video, which for a file are its file names and often say who or what is shown;
- of the brand, its name, audience, style words, colours, fonts and thumbnail preferences, and its logo as a small picture;
- of the library, its techniques and lessons in words, never another person's picture;
- with a collection of footage, its title, and the notes of the moments that may answer a moment looked for.

Never sent: the folder a file is in, the video itself, its sound, or another person's thumbnail.
Every call has a time and a cost limit.

## Storage

`data/thumbnail-projects/`: a JSON file for each project, `kept/templates.json`, `kept/prepared.json` (the productions prepared by themselves), and `pictures/`.
Everything is written through `src/lib/data.ts`.
Removing the folder removes all of it and nothing else.

## API

A person only; agents are refused.
The table of routes stands at the top of `src/lib/video/thumbnails/make/api.ts`.
A video's place is sent once and never sent back.
A design is saved with the version it was made from; an older one answers `changed_meanwhile`.

## Tests

- `tests/thumbnail-design.test.ts`: the format, changes, versions and what is done by hand.
- `tests/thumbnail-making.test.ts`: the routes and the runner, with stand-ins for Claude, the video and the painter.
- `tests/app-thumbnail-making.test.ts`: the page in the built app, and that the download is what the page showed.
- `tests/vision.test.ts`: the helper, on a Mac.
