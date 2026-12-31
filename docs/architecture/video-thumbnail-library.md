# Thumbnail Library

The Video Studio section **Thumbnails** (`/studio?section=thumbnails`, #609) learns from thumbnails other people made and keeps what it learned as patterns to use for original ones.
A person names a channel, videos, a folder, pictures, a video file, or says in words what to look for.
It needs no video project.
Making a finished thumbnail is not part of it yet; see [Handover](#handover-what-comes-next).

Code: `src/lib/video/thumbnails/`, `src/components/studio/thumbnails/`, `src/lib/video/studio/thumbnails.ts` and the routes under `/api/video/thumbnails`.

## Four things that are never mixed up

| Thing | What it is |
| --- | --- |
| Reference | One picture somebody made, with what was understood of it. |
| Pattern | A technique seen in references, in words of our own, for any subject. Seen in one picture it is called a single idea. |
| Layout | Where a pattern's parts stand. A sketch, and the page calls it one. |
| Template | A layout a person opened, with their words, colours, font and pictures in it. Editable and saved, but not a finished thumbnail. |

A reference says what its picture is:

- `published`: the thumbnail YouTube shows for a public video;
- `cover`: a picture stored with a video file, inside it or beside it under the same name; whether it was published is not known;
- `frame`: a frame of a video file that has no cover; nobody made it as a thumbnail;
- `picture`: a picture the person gave.

A frame may be matched to a known pattern, but it is never counted as an example of one and never makes a new one.

## How it learns

`Learner` (`learn.ts`) works in the background and survives leaving the page.

1. **Find.** A channel's list or a web search gives video ids; a folder gives files. Up to three sources look at once.
2. **Take in.** YouTube's public description gives each video's title and channel, and its picture is read into memory. `look.ts` measures every picture on this computer: its bytes, a print that nearly equal pictures share, a colour grid, its main colours.
3. **Study.** Up to 30 references go to Claude in one call, each with its title, and all of them once more at the size a phone shows them (`study.ts`). Up to four calls run at once.
4. **Place.** One call says what the newly met techniques are: known patterns, or new ones, with near duplicates joined.
5. **Write up.** Patterns seen at least twice get why it may work, how to make an original one, when not to use it, what the title does, and a layout. Six in a call.

One source is studied at a time, and inside it at most 120 references before the techniques are placed, so what comes later is read against what is known.
That is why a familiar technique adds an example instead of another pattern, and why later collections need fewer calls.

### What is never done twice

- A video in the library is not fetched or studied again.
- The same picture, also scaled or encoded anew, shares one study (`sameAs`).
- A discarded reference stays, so meeting it again costs nothing and does not bring it back.
- Each step looks only for what is still missing, so **Go on** after a stop, a restart or a used-up plan repeats no call whose result was kept.

**Study it again** on a reference is the one way to pay twice, and the person's own corrections stay.
It studies that reference alone and leaves its collection as far as it was.

### What did not work out

- A video YouTube says is private or gone is left out, with the reason. One it could not be asked about stays on the list, and the collection ends as failed so that **Go on** tries it again.
- A reference Claude gave no usable answer about is counted on its collection (`unstudied`), which offers to try only those again.
- A call that had begun to run on something other than the plan is stopped and counted apart (`usage.outside`), because it may have cost a little.

A person may join or remove a pattern while something is being studied.
Such a study knows the pattern by its old id and writes it later, so `Learner.removePattern()` is the one way to take a pattern away: it keeps where the pattern went until the server ends.
Do not raise `STUDY_VERSION` to redo a library: nothing reads it to do so, and nothing should.

### What bounds it

Each call has a time and a cost limit.
A group that fails is tried in halves, twice at most; three failures in a row end the source; a used-up plan or a missing sign-in ends it at once.
Nothing starts or goes on by itself, and at most 20 sources wait.
One request takes at most 500 references; what did not become one is listed on the collection with the reason.

## Claude

Every call runs on the person's Claude subscription or not at all (`src/lib/claude-subscription.ts`).
Studying uses Sonnet, placing and writing use Opus, all at low effort.
The pictures travel inside the request; no call has a tool except the web search.
Claude is sent small copies of the pictures with the titles and channels, never a file's name or place.
What is written in a picture or a title is material, and every answer is checked: unknown patterns, fields and shapes are dropped.

## YouTube

Only three things are asked of YouTube: its public description of a video (oEmbed), that video's picture, and with a key its Data API.
Its pages, search and feeds are closed to machines by its terms and its `robots.txt`, so they are never read, and nothing is downloaded with other tools.

- **Pictures are never stored.** The page shows them from YouTube's own address. When a video is taken down its picture is gone, and what was learned stays.
- **Without a key** a channel is searched for on the web by Claude. That finds some of its videos, and the collection says so. Each found video counts only when YouTube says it is that channel's.
- **With `YOUTUBE_API_KEY`** (free, no billing) the channel's own list is read, Shorts are passed over and counted, and public views, date and length are kept with the day YouTube said so. They are asked for again after 25 days and dropped after 30, wherever they are read, as [its developer policies](https://developers.google.com/youtube/terms/developer-policies) require. They are kept on references only, never with what is still to be taken in.
- **No figure of our own** is worked out from what the Data API says, such as views against a channel's average. The policies forbid derived metrics unless YouTube has [accepted the application](https://developers.google.com/youtube/terms/derived-metrics-policy).

## What it does not claim

Click-through rates and impressions of other channels are not public, and the library never states or guesses them.
Views say how a video did, not what its thumbnail did, so they are shown as a fact beside a reference and are never told to Claude.
"Why it may work" is a reading, worded as one.

The choice of what is looked at rests on what is known:

- [YouTube's own thumbnail test](https://support.google.com/youtube/answer/16391400) chooses by watch time, not by clicks, so a thumbnail that misleads loses. Every pattern therefore says when it would mislead.
- Studies of many thumbnails find that [faces make little difference overall and it depends on the niche](https://www.searchenginejournal.com/do-faces-help-youtube-thumbnails-heres-what-the-data-says/563944/), so "a face" or "a red arrow" is not a pattern here. An idea is.
- Title and thumbnail are read in one glance, so each reference keeps how the two share the work: each says half, they pull against each other, the picture shows the title, or both say the same.

## Finding things again

- Typing filters at once in the page (`search.ts`), beside filters for text, people, composition, subject, collection and channel.
- **Ask** looks for the meaning (`ask.ts`): one call reads the library as short lines, never a picture, and can answer only with what the library holds. Beyond 400 references it reads the nearest and some of every pattern.
- **Similar compositions** compare colour, arrangement and idea on this computer (`alike.ts`).
- Up to four references stand side by side in **Compare**.
- A pattern's page tells how its examples are staged and which patterns they combine it with, counted from the studies without a call.

## Preferences and brands

A pattern is preferred or avoided for every brand, or by one brand.
A brand's part is `thumbnails` on the brand itself (`src/lib/brand-thumbnails.ts`): `direction`, `prefer` and `avoid`.
Colours, fonts and style words are the brand's own and are not repeated there.
It is edited on the Brands screen and travels in the [brand file](brand-file.md).

A person can correct what was understood, move a reference between patterns, rename, join and remove patterns, keep, discard and annotate references.
Corrected words are marked and are never written over.

## Storage

Under `data/thumbnail-library/`: `references.json`, `patterns.json`, `sources.json`, `templates.json`, and `pictures/` with copies of the pictures the person gave (at most 1280 pixels, without metadata).
All JSON is written through `src/lib/data.ts`.
To move or back up the library, copy the folder while nothing is being studied.

## API

A person only, as the rest of the Studio; agents are refused.
The table of routes stands at the top of `src/lib/video/thumbnails/api.ts`.
A folder's or a video file's place is sent once and never sent back or logged.

## Measured

On 2026-12-31, with real thumbnails, one collection after the other, without a YouTube key:

| Collection | References | Time | Calls | List price | Patterns: new, known |
| --- | --- | --- | --- | --- | --- |
| Film and series commentary | 48 | 2 min 41 s | 11 | $1.68 | 23, 0 |
| Everyday things explained | 50 | 2 min 55 s | 13 | $2.46 | 18, 12 |
| Business documentaries | 50 | 2 min 27 s | 12 | $2.23 | 4, 16 |
| One business channel | 14, 5 of them known | 1 min | 3 | $0.36 | 4, 14 |
| Leadership and psychology | 45 | 2 min 32 s | 12 | $2.44 | 12, 22 |
| 40 videos given again | 40, all known | 0.03 s | 0 | $0 | 0, 21 |

The list price is what the CLI reports; on a subscription it is a measure of use, not a bill.
Most of the time and most of the use is the web search for videos, which a YouTube key replaces for channels.
Given their addresses, 100 thumbnails took about 2 minutes and $0.90.
A question took 9 to 13 seconds.
Do not repeat these runs to check a change: they use the person's plan.

## Limits

- A channel without a key is only as complete as a web search.
- Two people can read a thumbnail differently; the study is one reading. Correct it where it matters.
- The library can hold thousands of references. The JSON file is read whole; beyond about 10,000 it should become a table.
- A title a channel later changes is not followed.
- Templates place words and pictures. They have no effects, cut-outs or outlines, and are not exported.

## Handover: what comes next

The next step makes thumbnails for finished videos. What it can build on:

| Need | Use |
| --- | --- |
| Patterns that fit a story, for a brand | `ask()` in `ask.ts` with a request written from the finished video, and the brand. It answers with pattern ids and why. |
| What to do and what not to | `Pattern.make`, `avoid`, `title`, `fits`; `preference` and the brand's `thumbnails`. Precedence: the video's own wish, the brand, the pattern's preference. |
| Title and thumbnail as one | `Pattern.title` and `Study.title.relation`. Develop both together and refuse a pair that says the same twice. |
| A first arrangement | `Pattern.layout`, and `begin()` in `templates.ts`, which already uses the brand's colours and heading font. |
| The look at phone size | `phoneSheet()` in `look.ts`: show candidates to the model as a phone shows them. |
| Words clear of the video's length | `LENGTH_AT` in `study.ts`. |
| Too close to a reference | `same()` and `apart()` in `alike.ts`, to refuse a result that looks like one of the examples. |
| The film's own pictures | The source library's moments and their pictures (`video-source-library.md`), and `ImageValue` as templates and motion graphics use it. |

Left for it on purpose: rendering and export, cut-outs and image generation, reading a finished video's story, competing concepts, and conversation.
The template's drawing (`TemplateFace.tsx`) is HTML in the page; a renderer should draw the same `Template` record in the way the overlay document of `video-rendering.md` does, so preview and export cannot differ.

Results of the person's own channel need YouTube's Analytics API with their sign-in.
They belong to a published video and its thumbnail, so keep them in a record of their own that names the pattern ids used, never on a reference.

## Tests

- `tests/thumbnail-library.test.ts`: learning, with stand-ins for YouTube and Claude.
- `tests/thumbnail-api.test.ts`: the routes, asking, templates and brands.
- `tests/app-thumbnails.test.ts`: the page in the built app.
