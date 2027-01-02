<div align="center">

# CreatorBrio

### A local-first creative studio for branded social content.

**Describe a post. Get on-brand slides. Export for Instagram or LinkedIn.**

[![CI](https://github.com/mk-global/creatorbrio/actions/workflows/ci.yml/badge.svg)](https://github.com/mk-global/creatorbrio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1a1a2e.svg?style=flat-square)](./LICENSE)

![The CreatorBrio editor: the chat panel on the left, the first slide of a five-slide Instagram carousel in the centre, and the filmstrip of all five slides below it](./docs/screenshots/editor.png)

</div>

CreatorBrio designs Instagram carousels, LinkedIn documents and Reel covers from a conversation.
You describe a post in the chat panel; a planning step decides what the post should say and which slides need imagery, and a Claude design agent writes each slide as HTML and CSS in your brand's colours and fonts.
The slides render live in the editor, and you export them as Instagram PNGs or as a LinkedIn PDF whose text stays real, selectable text.

An early **Video Studio** keeps a library of your footage and makes a video from it, from a topic, or from a blank timeline.
From footage, you choose the films, give a creative direction, and it writes a narrated commentary from what is said and seen in them that quotes the original dialogue, assembles it from the footage and renders it as a Reel or a 16:9 YouTube video of the length you choose.
From a topic, it researches the topic, checks each fact against its sources, writes a script in chapters from the facts that hold up, and renders it as title cards with captions on your brand's colours.
You then review, edit and export the video on a timeline, where you can also edit footage and music by hand: trim and arrange clips, add titles and captions, and export a verified MP4.
It is the foundation for AI-assisted video editing, which is the main work in progress and is not built yet.

CreatorBrio runs on your computer and keeps your work in plain files, with no accounts and no cloud storage.
It is not offline: designing slides sends your request and brand details to Anthropic through your own Claude Code account (see [What leaves your machine](#what-leaves-your-machine)).

## Contents

- [Why CreatorBrio exists](#why-creatorbrio-exists)
- [What you can do today](#what-you-can-do-today)
- [Quick start](#quick-start)
- [What leaves your machine](#what-leaves-your-machine)
- [How it works](#how-it-works)
- [What we're building now](#what-were-building-now)
- [Roadmap](#roadmap)
- [How it is built](#how-it-is-built)
- [Known limitations](#known-limitations)
- [Your data](#your-data)
- [Commands and scripts](#commands-and-scripts)
- [Troubleshooting](#troubleshooting)
- [Project structure](#project-structure)
- [Contributing](#contributing)
- [Origin and license](#origin-and-license)

## Why CreatorBrio exists

Making a branded post usually takes several tools: a design app, an AI chat in another tab, a folder of brand assets, and an exporter, with the brand explained again each time.
CreatorBrio keeps the brand, the conversation, the slides and the exports together, so a request like "make slide 3 more minimal" changes that slide, in your fonts and colours, and the result is ready to post.

The same idea is being extended to video: one production that you can edit by hand today and, later, with AI help, without moving between apps.

## What you can do today

| What you can do | Status and notes |
|---|---|
| Design a carousel by chatting | **Works.** Needs Claude Code. A Visual Director plans the message, the slide count and the imagery; the design agent then writes the slides. A request that cannot be done as planned stops before any slide changes and says why. |
| Keep the intent across requests | **Works.** The plan's intent is saved as the carousel's Creative Brief, so "make it more dramatic" keeps the same subject and constraints. |
| Brands | **Works.** Several brands, each with five colours, heading and body fonts from a curated Google Fonts list, a logo and style keywords. The brand for new work is chosen in the sidebar; a project keeps the brand it was created in. A whole brand, its narration voice and Video Playbook included, can be downloaded and imported as [one JSON file](./docs/architecture/brand-file.md). Brands cannot be deleted yet. |
| Formats | **Works.** An **Instagram carousel** (4:5, 1:1 or 9:16, up to 20 slides), a **LinkedIn document** (4:5 or 1:1, exported first as one PDF) or a **Reel cover** (one 9:16 slide, exported as one PNG). All three are the same carousel engine; projects made before formats existed open as Instagram carousels. Changing the size does not reflow existing slides. |
| Reference images and links | **Works.** Attach PNG, JPG or WebP images to show on a slide or to follow as a style; paste up to three public links to use as sources. |
| Generated and edited images | **Optional.** With a separate local image service, which is not part of this repository, a plan can generate images or replace the background of your photo, up to five per message. Without it, everything else works. |
| Review and arrange | **Works.** Live preview in a sandboxed frame, an Instagram safe-zone overlay, full-window preview, drag to reorder, five undo steps per slide, delete, rename and duplicate. |
| Recover an unfinished design | **Works.** If a design stops, the slides it saved are kept, Export waits for you to accept them, and **Continue** makes only the missing ones. |
| Projects and templates | **Works.** Home shows recent work and templates for the current brand; Projects lists every project with search, a format filter and sorting. Save a project as a template and start new projects from it. |
| Work with Claude in the app | **Early.** Say what you want to reach, on Home or under **Claude**. Claude looks through everything CreatorBrio keeps, searches the web, makes and changes documents, carousels, thumbnails, graphics and pictures, and saves each where you see it beside the conversation and can edit it or go back. A conversation goes on days later, after a restart too, and what Claude learns about a brand is known in the next one. It runs on your Claude plan. It cannot publish, buy or delete, and it does not change the cut of a video yet ([docs/architecture/conversations.md](./docs/architecture/conversations.md)). |
| Work from your own Claude Code | **Early.** Settings, **Your own Claude**, gives one line for a terminal. Your Claude Code can then find, open and look at everything CreatorBrio keeps (work, brands, libraries and described footage) and save documents, pictures, carousels, motion graphics and thumbnails back as versions you can go back to. It cannot publish, buy or delete ([docs/architecture/workspace.md](./docs/architecture/workspace.md)). |
| Captions and hashtags | **Works.** The agent writes them on request; the editor shows them with copy buttons but does not edit them. |
| Export | **Works.** **Instagram · PNG ZIP** at exact pixel sizes (or one PNG for a one-slide carousel) and **LinkedIn · PDF**, printed natively so its text can be selected and searched. A slide the PDF cannot print faithfully is refused with the reason, not flattened into a picture. |
| Edit a video by hand (Video Studio) | **Early.** Import by file path, preview with sound, move, trim, split and delete clips, hold a frame of a video and move gently over a still, add titles, lower thirds and typed captions, undo and redo, lay your own music under a narrated video, and export an MP4 checked against Instagram's Reel requirements or, for 16:9, a 1920x1080 YouTube profile. Verified with synthetic media only. |
| Make a video from footage or a topic | **Early.** From footage: choose films from a collection in the source library, or a whole series, search what is said in them, give a creative direction, and a narrated commentary is written from what is said and what is seen in them, quoting the original dialogue, then assembled from the footage and rendered, the pictures under the narration chosen for what each line means. From a topic: your Claude Code researches the topic, has each fact checked against its sources in a separate call, writes a script in chapters whose lines cite only claims assessed as supported by their sources or stated by you, with any line citing anything else held out of the captions and the render, has each chapter reviewed against an editorial rubric that includes a check for facts no cited claim supports, and repairs its material findings for at most two rounds; CreatorBrio turns it into title cards with captions on your brand's colours, narrates each scene with your brand's voice (on by default in the Studio when the voice is set up here, within a narration allowance derived from the length) and times the captions from the words spoken, renders a 1920x1080 or 9:16 MP4 of about the length you choose (it aims at the middle of that length give or take 15%, at the pace your brand's voice has shown in the narration already made, refuses a script expected to run outside that range, and never exceeds what the format allows) and checks it, within a model spending limit you can change ($30 by default in the Studio, more for videos over ten minutes, and $8 through the API). When a fact is corrected, it rewrites and narrates again only the lines that cite it, never a line you edited. After you edit, it redoes only the work your edit affects, never overwrites a clip you edited by hand, and pauses after an undo until you continue. In a new video it may also put [motion graphics](./docs/architecture/video-motion-graphics.md) from your library on what is said, filled only with what the script and its sources say, checked in a separate call and shown in your brand's look. See [What we're building now](#what-were-building-now). |
| Change a video by talking to it (Video Studio) | **Early.** Say what should differ in ordinary words ("this part feels rushed", "find a better shot for this line", "make the ending more powerful") and the video is changed: pauses, footage, words, delivery, captions and the ending. It knows where the player is, lists what it changed, asks before it replaces work of yours or buys much narration, and every change can be taken back. Ask it to review the whole video and it says what would make it better, for you to choose from or have made at once. See [the assistant](./docs/architecture/video-assistant.md). |
| Make motion graphics (Video Studio) | **Early.** Describe an animated graphic in ordinary words, watch it, change it by saying what should differ or through its properties, keep it in a library, vary it for a brand, and use it in 16:9 and 9:16 videos with other words and pictures. Or choose a video on your computer, or with a free Gemini key a public one on YouTube, and say what to learn from it: its motion graphics, transitions, visual effects and editing techniques are found once, sorted into distinct techniques, and turned into original templates, or, where they change the footage itself, into transitions, effects and ways of cutting the editor can use, with the ones it cannot do marked so; or name a subject and have successful channels' techniques found and made into original graphics for you to keep or discard. See [motion graphics](./docs/architecture/video-motion-graphics.md). |
| Learn from thumbnails (Video Studio) | **Early.** Name YouTube channels or videos, give a folder or pictures of your own, or say what to look for, and hundreds of thumbnails are studied together with their titles. Give a video that shows and explains thumbnails, such as a reel or a tutorial, and each one it shows is cut out, and its advice is kept as lessons, marked as the presenter's. What they do becomes a library of patterns, with how to make an original one, when not to, and where its parts stand. Search it, ask it in your own words, compare, correct, and say what each of your brands prefers. See [the Thumbnail Library](./docs/architecture/video-thumbnail-library.md). |
| Make thumbnails and titles (Video Studio) | **Early.** Say what the video is about, or give its title, script, pictures, the video itself, one made here, or a thumbnail to make better, and get three different reasons to click, each a finished 16:9 design with titles that go with it. Say what should be different ("make her larger", "use the layout of the first and the colours of the third"), or move, crop, retype and recolour every part yourself. Undo, compare, keep versions and templates, see it among other thumbnails at the sizes YouTube uses, and download it up to 3840 by 2160. Works from your film, photographs and drawings; new pictures only while the local image service runs. See [Making thumbnails](./docs/architecture/video-thumbnail-making.md). |

<table>
<tr>
<td width="50%"><img src="./docs/screenshots/dashboard.png" alt="Home: the brand for new work in the sidebar, the four formats drawn at their real proportions, an idea field and recent projects"></td>
<td width="50%"><img src="./docs/screenshots/studio.png" alt="The Video Studio: a caption's properties beside a vertical preview with a title and a caption, over a five-track timeline"></td>
</tr>
<tr>
<td>Home: the four things CreatorBrio makes, for the brand you are creating for.</td>
<td>The Video Studio with synthetic footage and music, a title card and a caption.</td>
</tr>
</table>

## Quick start

### Requirements

- **Node.js 20.9 or later, with npm.** Next.js 16 refuses to start on older versions.
- **Git**, to get the code.
- **[Claude Code](https://docs.anthropic.com/en/docs/claude-code), installed and signed in**, to design slides.
  CreatorBrio runs the `claude` command on your machine, so it uses your Claude Code account and its usage limits.
  Without it the app opens, but it cannot create slide content.
- **About 300 MB of disk** for the Chromium build that PNG and PDF export use, downloaded during setup.
- **FFmpeg 6.0 or later, with ffprobe**, for the Video Studio only (for example `brew install ffmpeg` on macOS).
- **A local image service**, optional, for generated images only.
  It is separate from this repository and is reached at `http://127.0.0.1:8791` unless `IMAGE_SERVICE_URL` says otherwise.

CreatorBrio is developed on macOS, and CI runs on Linux.
Windows has code paths for starting the app but is not tested, and `/stop` does not work there.

The contained Design Agent profile, which is off by default, opt-in and not qualified, has stricter requirements.
It is also the only way to use the chat in the carousel editor while a provider key (`ELEVENLABS_API_KEY`, `BRAVE_SEARCH_API_KEY`, `GEMINI_API_KEY` or `YOUTUBE_API_KEY`) is set: the default design agent is refused while one is, and Home and Settings say so.
Conversations with Claude do not run on it and go on.
If it is ever activated, macOS is the first platform ([AD-48](docs/roadmap/content-platform/DECISION-REGISTER.md)).
On Linux it runs with **bubblewrap and socat** installed (for example `sudo apt install bubblewrap socat`), but it is unsupported there, because Claude Code's sandbox leaves the shared temporary folders writable on Linux; Debian 12 is the only Linux it has been tested on.
It is not available on native Windows or WSL2, which have not been tested.
It has been tested on Claude Code 2.1.328, refuses versions older than 2.1.219, and warns about any other version.
The contained Design Agent signs in with a separate token made from your Claude account, which counts against its usage, and not with your Claude Code sign-in.
Planning (the Visual Director) still uses your own Claude Code sign-in, so Claude Code must also be installed and signed in once in a terminal, and the planner shares your normal sign-in storage and locks.
Make the Design Agent's token with `claude setup-token`, save the token it prints, alone, in `~/.creatorbrio/design-agent-token` (or the absolute path `CREATORBRIO_DESIGN_AGENT_TOKEN_FILE` names), and `chmod 600` it; the token lasts a year.
CreatorBrio checks the token file, not that the token is still valid.
It never uses the `ANTHROPIC_BASE_URL` your own Claude Code uses, so its token is not sent wherever that points.
`CREATORBRIO_DESIGN_AGENT_API_BASE_URL` in `.env.local` is an evaluation and operator setting that gives it a model API address of its own: one absolute `http` or `https` address with no user name or password in it, or unset for the CLI's default.
A plain `http` address that is not on this computer sends the token unencrypted.
`HTTPS_PROXY` is still passed on and is a deliberate operator choice: an HTTPS proxy alone can see the token when its certificate authority is trusted by the system.
A managed policy settings file on the computer can name a key helper or set the model address, and the profile does not close that.
Only one CreatorBrio server at a time can run the contained agent over the same data folder and agent folders, and a legacy-profile server over the same folders is not kept out.
`npm run doctor` checks the platform, the sandbox prerequisites, the version, the token file and the model API setting, without printing the token.

### Install and start

With Claude Code:

```bash
git clone https://github.com/mk-global/creatorbrio.git
cd creatorbrio
claude
```

Then type `/start` at the Claude Code prompt.
It installs dependencies, downloads Chromium, seeds empty data files, starts the server in the background and opens http://localhost:3000.
`/start 3001` uses another port, and `/stop` stops this checkout's server.

Without Claude Code's slash commands:

```bash
git clone https://github.com/mk-global/creatorbrio.git
cd creatorbrio
npm run setup
```

Setup does the same and then runs the server in the foreground; press Ctrl+C to stop it and `npm run dev` to start it again.
To use another port, run `PORT=3001 npm run setup` or `PORT=3001 npm run dev` (in Windows PowerShell, `$env:PORT=3001; npm run dev`).
Setup always prints port 3000 in its last message ([#160](https://github.com/mk-global/creatorbrio/issues/160)); the server uses the port you set.
If setup cannot find the Claude CLI, set `CLAUDE_CLI_PATH` in `.env.local` to the full path of `claude` and restart.

### Make your first carousel

1. On first launch Home asks you to set up your brand: a name, colours, fonts and a few style keywords.
2. Choose a format on Home, or click **New project**, then pick the size, a description or a template, and **Create and open editor**.
3. In the chat panel, describe the post, for example: *"Create a 5-slide carousel about three small habits for a calmer morning. End with a gentle invitation to save the post."* What you wrote when creating the project is already there; nothing is designed until you press Send.
4. The chat shows each stage (planning, preparing images, creating the design), and slides appear in the filmstrip as they are saved. A five-slide request takes a few minutes.
5. Ask for changes in the same chat, such as *"make slide 3 more minimal"* or *"write the caption and hashtags"*.
6. Open **Export** and choose **Instagram · PNG ZIP** or **LinkedIn · PDF** (a Reel cover also offers its single PNG first).

To start from a topic instead, choose **Research a topic** under "Start from" in New project, or press **Research it** beside the idea field on Home.
Give the topic and, if you like, up to three links to pages you trust.
CreatorBrio searches the web for the topic with Claude's web search, through your Claude Code sign-in, so no other account or key is needed.
A Brave Search key of your own is optional (see Settings): with one, Brave does the searching, and Claude's web search stands in if Brave refuses the key, limits requests or can't be reached.
CreatorBrio reads the pages and shows what they say: findings found in a page show their quote and source, and the rest are marked not checked and left out of the design.
Review the findings and the sources, and edit the suggested direction if you want to.
Then press **Confirm and create design**: that confirmation is your request, so the editor opens and the design starts, and nothing is designed before it.
Research needs Claude Code signed in, as designing does.

The design step has a 30-minute time limit (`DESIGN_AGENT_TIMEOUT_SECONDS`, 60 to 3600) and no spending cap unless you set `DESIGN_AGENT_MAX_BUDGET_USD` in `.env.local`.
It is also stopped after 5 minutes without output (`DESIGN_AGENT_INACTIVITY_SECONDS`, 60 to 900 and shorter than the time limit), so a stuck run ends early; either way the saved slides are kept and **Continue** carries on from them.
Planning has a 120-second time limit and no spending cap unless you set `DIRECTOR_MAX_BUDGET_USD`.
Your Claude account's own usage limits always apply; the costs CreatorBrio logs are the CLI's list-price estimates, not invoiced charges.

### Try the Video Studio

1. Install FFmpeg 6.0 or later.
2. Open http://localhost:3000/studio in a browser on the same computer. It needs no sign-in or key.
3. Choose **Blank timeline**, name the production, then import a video and a sound file by their full paths and add them to the timeline.
4. Add a title card or captions in the **Properties** tab, then **Export** an Instagram Reel and download the MP4 once it passes the checks.

To work with your own series or films, open **Media Library**, choose **New collection**, then **Add footage** and the folder they are in: they are indexed where they are, never copied or changed, and you can leave the page meanwhile.
Claude summarises each video's scenes from its transcript as part of indexing, using your Claude account.

To have CreatorBrio make the video, choose **Create video**, then **From my library** (and the videos) or **From a topic**, write your creative direction, choose the platform, length, brand and narration, and press **Make this video**.
Claude then makes it: it looks through your footage, writes, cuts, narrates, watches its own drafts and goes on until it would put its name to the video.
Write to it at any time, or open the editor and change anything yourself: what you change stays yours, and each of Claude's changes is one step to undo.
When it is done, go on with the same Claude in the editor's **Claude** tab, or **Export**.

How the page works is described in [docs/architecture/video-studio-page.md](docs/architecture/video-studio-page.md).

## What leaves your machine

- **Designing slides.** Each chat request sends your message, the brand's settings, the open carousel's details and any reference images the agent opens to Anthropic, through Claude Code.
  The design agent runs under your Claude Code configuration, so your own Claude Code settings and instructions, and this repository's `CLAUDE.md`, also apply to it ([#156](https://github.com/mk-global/creatorbrio/issues/156)).
  The planning step is isolated from them.
- **Research.** Links you paste are fetched to read their text, and the design agent may fetch web pages while it researches a topic.
  Topic research sends the topic to Anthropic through Claude Code for Claude's web search, or to Brave Search when you have set `BRAVE_SEARCH_API_KEY` (and to Anthropic as well when Brave refuses the key, limits requests or can't be reached), reads the resulting pages and your links itself, and sends their text to Anthropic through Claude Code to find what they say ([docs/architecture/research.md](docs/architecture/research.md)).
- **Video Studio, when Claude makes or changes a video.** What you ask and write, the brand's name, look and Video Playbook with its rules and lessons, and what Claude looks up for the video go to Anthropic through Claude Code on your Claude plan: parts of transcripts, what the library notes of your footage, still pictures of the footage and of the video, and the names and descriptions in your Creative Library.
  No sound and no video file is sent: your computer tells Claude what is said and how loud it is.
  Claude may search the web and read public pages for it.
  The video's own voice, when your brand's is an online one, is sent the lines it is to speak, only within the characters you allow ([docs/architecture/video-director.md](docs/architecture/video-director.md)).
- **Videos of automatic production.** Automatic production, which made videos before, sends your instruction, the brand's name and its Video Playbook, with its example lines and lessons, and the sources or transcripts it works from to Anthropic through Claude Code.
  To choose motion graphics for a new video, it also sends the names, descriptions and example words of up to 40 graphics in your library, and what is noted about the film on screen.
- **Motion graphics.** Describing or changing a graphic sends your words, the graphic with what it says, the name, style words, colours and fonts of the brand you chose, and drawings of the graphic with stand-ins for its photographs to Anthropic through Claude Code. When you ask it to learn from a video you choose, small still pictures of that video, of the whole of it once when you ask for more than a moment, what you asked for, the times of its cuts and the description you may have corrected are sent too, with the names and descriptions of what your library has, so that nothing is made twice. After a search, the descriptions of the techniques it did not make into templates are sent once more, to find out what your videos can use them for, in at most 12 calls; any left over wait for your button. Changing or varying a graphic that was learned from a video sends that description and very small grey pictures of the video again, to compare the two. The video file, its sound, its name and its place on your computer are never sent. All of it uses your Claude subscription and never an API key, and the library shows an estimate of what it used. If paid extra usage is on for your Claude account, a request is stopped once Claude Code reports it; only turning it off in your claude.ai settings rules it out.
  When you name a public video on YouTube, YouTube is asked for its title and channel, and with your `GEMINI_API_KEY` Google's Gemini is sent the video's address, the seconds to watch, what you asked for and what it saw there before; the video is never downloaded, and it plays from YouTube only when you press play.
  When you research a subject, the subject goes to Anthropic through Claude Code for Claude's web search, YouTube is asked for the titles and channels of the videos found, Gemini is sent only their addresses, the seconds to look at and what it saw there before, and what it saw goes to Anthropic with the names and descriptions of the graphics in your library.
  Your own videos, brands and scripts are never sent to Gemini; on its free plan Google may use what it is sent to improve its products ([docs/architecture/video-motion-graphics.md](docs/architecture/video-motion-graphics.md#public-videos-on-youtube)).
- **Thumbnails.** When you name channels, videos or a subject to learn from, your words or the channel go to Anthropic through Claude Code for Claude's web search, YouTube is asked for each video's title, channel and thumbnail, and small copies of the thumbnails with their titles and channels go to Anthropic to be studied.
  Of a video on your computer, still pictures from all of it and what is said in it, as text, go to Anthropic, never its sound; asking about that video again sends what was kept of it in words.
  For what is shown inside a video on YouTube, your words go to Anthropic, Google's Gemini is sent the video's address and the same fixed instructions for every video, and what it found goes to Anthropic.
  Of pictures, folders and videos on your computer, small copies of the pictures are sent, never their names or places.
  Asking the library a question sends your question, what the library knows in words, and, when you choose a brand, its name, audience, style words and thumbnail preferences; no picture.
  Making a thumbnail sends Anthropic what you wrote, the title and script or what is said in the video as text and what was understood of it, small pictures of its moments, the pictures you gave and those of a template you chose, the names of your pictures and video (a file's name often says who or what is in it), the designs made so far and what you ask of them, what the library knows in words, and the brand's name, audience, colours, fonts, style words, thumbnail preferences and logo as a small picture; with footage of your media library, the notes of the moments that may fit go too.
  It never sends the folder a file is in, the video itself or its sound, or anybody else's thumbnail ([docs/architecture/video-thumbnail-making.md](docs/architecture/video-thumbnail-making.md#claude)).
  With a brand's **Prepare thumbnails and titles when a video is finished** on, that happens by itself for each finished video of the brand.
  With a `YOUTUBE_API_KEY` of your own, YouTube's Data API is asked for a channel's list of videos and their public views and dates, which are dropped after 30 days.
  YouTube's thumbnails are never stored: your browser loads them from YouTube when you look at them ([docs/architecture/video-thumbnail-library.md](docs/architecture/video-thumbnail-library.md)).
- **Narration.** `ELEVENLABS_API_KEY` configures the ElevenLabs engine automatic narration uses (#348); it is called for a run you give a narration budget, and in Brands when you prepare a voice sample or list your voices (#512).
  It sends each section's text (with your pronunciations applied), a bounded part of its neighbouring sections' text and the voice you chose to ElevenLabs, or the sample you prepare, which keeps them under its own terms.
  The local engine (#349) instead sends each section's text, the voice and the model only to a speech server you run on this computer, at the loopback address in `CREATORBRIO_LOCAL_NARRATION_URL`, and times its words with your whisper.cpp; nothing leaves the computer ([docs/architecture/video-narration.md](docs/architecture/video-narration.md#the-local-engine)).
  The key is never in the environment of any Claude process CreatorBrio starts.
  The default design agent profile runs under local trust and could read `.env.local`, where the key lives, so it is refused while any provider key (`ELEVENLABS_API_KEY`, `BRAVE_SEARCH_API_KEY`, `GEMINI_API_KEY` or `YOUTUBE_API_KEY`) is set in the environment or in an environment file, and the CLI of a run already going is sent the stop when one appears (SIGTERM, then SIGKILL after 5 seconds).
  The CLI ends the tool processes it runs when it exits on SIGTERM, but a process the agent detaches or starts in a new session can outlive the stop, so the contained profile is the isolation boundary.
  To keep a key, use the contained profile; otherwise remove the key ([docs/architecture/design-agent.md](docs/architecture/design-agent.md#provider-keys-and-the-legacy-profile), [docs/architecture/video-narration.md](docs/architecture/video-narration.md#no-provider-key-is-in-any-models-environment)).
- **Conversations with Claude.** What you write, the files you add that Claude opens, and what it finds, opens and looks at in CreatorBrio go to Anthropic through Claude Code on your plan: your work, your brands, what your library knows, and the notes, lines and still pictures of your footage.
  Its web searches go through Anthropic, and pages and files it asks for by address are fetched from this computer.
  Its shell works in the conversation's own folder, without a network and without sight of anything else on your computer ([docs/architecture/conversations.md](docs/architecture/conversations.md#the-folder-and-the-shell)).
- **Your own Claude.** When you connect it in Settings, what it finds, opens and looks at goes to Anthropic through your Claude Code: your work, your brands, what your library knows, and the notes, lines and still pictures of your footage.
  Pages and pictures it asks for by address are fetched from this computer ([docs/architecture/workspace.md](docs/architecture/workspace.md)).
- **Fonts.** CreatorBrio's server fetches the typefaces the preview and the export use from Google Fonts; the preview loads them from the server, never from Google itself.
  The brand font picker still loads the typefaces it shows from Google Fonts, in the app's own page.
- **Generated images** go only to the image service on this machine; any other address is refused.
- **The Video Studio** makes previews, transcripts, shots and exports on this computer, with bundled fonts, and sends no sound to Claude.
  Text and still pictures do leave it.
  Once a video in a Media Library collection has its transcript and shots, that transcript and the times of its shots go to Anthropic through Claude Code, by themselves, to have its scenes summarised (#519); `CREATORBRIO_SCENE_SUMMARIES=off` in the server's environment turns that off.
  Each such video is also watched, once (#534): small still pictures of its shots, about one for every two seconds, go to Anthropic with the transcript, so that its moments, who says what in them and its story can be found later; Media Library can pause it, and `CREATORBRIO_UNDERSTANDING=off` turns it off.
  It uses your Claude subscription, never an API key, and waits when the plan's limit is reached; if you have turned on paid extra usage in your Claude account, it stops as soon as a call is seen to use it.
  When you describe a moment to find (#535), your words and the notes of up to 160 moments and story parts that may answer it go to Anthropic the same way, also while the watching is paused or off; searching for a line of dialogue sends nothing.
  A video CreatorBrio makes for you sends your instruction and the text it researches the same way.
  When it is made from a Media Library collection, CreatorBrio also watches its own draft before it finishes it (#584): up to 640 small still pictures of the draft and how loud it is over time go to Anthropic the same way, with what a review sends (below), without your asking. That happens up to three times for each video, and again each time a look, or a request it makes, fails, or an edit, an undo or a stop of yours overtakes it. Neither setting above turns that off, and pausing the watching in Media Library does not either; the video file and its sound are never sent.
  When you ask the Assistant to change a video (#556), or to review or improve it (#557), your words, what was said before in that conversation, the video's script, the words on its screen and the instruction it was made from, the brand's Video Playbook, how the video is cut, the notes of its footage, the names and descriptions of the transitions, effects and editing techniques of your Creative Library and the names and lengths of up to 20 music files in your media library go to Anthropic the same way.
  No sound goes with what you ask of it, and no picture but these: when an effect is to lie on one thing in a shot, three small still pictures of that shot from your own footage are sent to find it, for at most eight things in a request (#615).
  This also happens when a review is made and by itself when a new video is directed.
  Each new automatic video is directed once, without being asked: that sends what a review sends, with the names and descriptions of the looks and editing techniques of your Creative Library, of its graphics when one is asked for, and the brand's Video Playbook, and it costs at most US$3 of the video's budget.
  It is done again only if an edit or a stop overtakes it before it is done.

The server listens on this machine only (127.0.0.1), and its API refuses requests from other websites.

## How it works

```mermaid
flowchart LR
  subgraph Carousels
    C["Chat panel"] -->|"message"| R["Chat route"]
    R --> D["Visual Director<br/>plans, read-only"]
    D -->|"validated plan"| R
    R -.->|"optional"| I["Local image service"]
    R --> A["Design agent<br/>Claude CLI"]
    A -->|"saves slides via the API"| S[("Carousels<br/>JSON files")]
    S --> P["Sandboxed preview"]
    S --> X["Export: PNG ZIP or PDF<br/>headless Chromium"]
  end
  subgraph Studio["Video Studio"]
    V["Studio page"] -->|"change sets"| API["Production API"]
    API --> ST[("Production store<br/>journal and history")]
    API --> M[("Media library")]
    API --> RD["Renderer: FFmpeg and<br/>script-free overlay"]
  end
```

**Carousels.**
The **Visual Director** is a separate Claude CLI call that can only read copies of the carousel's own images; it returns a plan the server validates in full (slide count, each slide's treatment, which images go where, and any to generate).
The plan's intent is stored on the carousel as its **Creative Brief**.
The **design agent** then receives your message and the plan, and saves each slide by calling the app's own API.
Today it runs with `--allowedTools Bash WebFetch Read` and your own Claude Code configuration without its MCP servers, under local trust: it acts with your own permissions on your own computer ([design-agent.md](docs/architecture/design-agent.md#legacy)).
A contained profile, which runs it inside Claude Code's sandbox with access to only its own carousel, is off by default, opt-in and not qualified (`CREATORBRIO_DESIGN_AGENT_PROFILE`, see [design-agent.md](docs/architecture/design-agent.md#profiles)).
While a provider key is set, the default profile is refused and only the contained one runs ([design-agent.md](docs/architecture/design-agent.md#provider-keys-and-the-legacy-profile)).
After it finishes, the server compares the slides with the plan and reports any differences without changing them.
Slides are body-level HTML; one function, `wrapSlideHtml()`, turns them into full documents for both the preview and the export, so what you see is what you download.

**Video Studio.**
A production is a typed document saved through an append-only journal, so every edit is one change set that can be undone, and nothing is lost on restart.
The Studio page owns no state: it sends each edit to the Production API and redraws from what the store holds.
The preview and the export are compiled from the same timeline by the same compiler, and the export is checked against the Instagram Reel profile before it can be downloaded.

More detail:

- [docs/architecture/README.md](docs/architecture/README.md): goals, components and boundaries.
- [docs/architecture/conversations.md](docs/architecture/conversations.md): conversations with Claude in the app, and the folder and shell it works in.
- [docs/architecture/workspace.md](docs/architecture/workspace.md): how Claude finds, opens and saves everything the app keeps.
- [docs/architecture/creative-workflow.md](docs/architecture/creative-workflow.md) and [visual-director.md](docs/architecture/visual-director.md): planning, the Creative Brief, retries, limits and the image lifecycle.
- [docs/architecture/design-agent.md](docs/architecture/design-agent.md): how the design agent runs and reaches the app.
- [docs/architecture/carousel-export.md](docs/architecture/carousel-export.md): export formats, how slides are printed, and the effects the native PDF refuses.
- [docs/architecture/design-decisions.md](docs/architecture/design-decisions.md): why it is built this way.
- The Video Studio: [architecture decision](docs/architecture/adr-creatorbrio-video-studio.md), [production store](docs/architecture/video-production-store.md), [Production API](docs/architecture/video-production-api.md), [media library](docs/architecture/video-media-registry.md), [rendering](docs/architecture/video-rendering.md), [motion graphics](docs/architecture/video-motion-graphics.md), [Thumbnail Library](docs/architecture/video-thumbnail-library.md), [making thumbnails](docs/architecture/video-thumbnail-making.md), [the Studio page](docs/architecture/video-studio-page.md), [Claude making a video](docs/architecture/video-director.md) and [automatic production](docs/architecture/video-autopilot.md), which made the earlier ones.

## What we're building now

New videos in the Studio are made by **one Claude session that owns the video** and uses the studio as its tools ([#622](https://github.com/mk-global/creatorbrio/issues/622)).
It is built and tested as software, and has not made a real video yet.

Before it, the work was **source-driven video** ([#398](https://github.com/mk-global/creatorbrio/issues/398)): automatic production that builds a video from source footage, researching its transcripts and cutting its pictures and dialogue into the story.
It is the next step of **autonomous video production**, a complete, editable documentary or short from one instruction, planned in the [architecture](docs/research/video-studio/autonomous-video-production.md) ([#272](https://github.com/mk-global/creatorbrio/issues/272)).
Its foundation is built ([#278](https://github.com/mk-global/creatorbrio/issues/278)): a durable run that makes a captioned title-card video from one instruction and redoes only the work an edit affects.
Research, fact checking, the chaptered script, its editorial review and narration through ElevenLabs or a local speech server you run (#349) are in place ([#274](https://github.com/mk-global/creatorbrio/issues/274)).
The local engine is tested against stand-ins only; its run with a real speech server and whisper.cpp model is still to come ([#276](https://github.com/mk-global/creatorbrio/issues/276)).
Archival and generated visuals, music and long-form finishing come after the source-driven slice ([#275](https://github.com/mk-global/creatorbrio/issues/275)-[#277](https://github.com/mk-global/creatorbrio/issues/277)).
The **Edit Studio** follows automatic video production: taking a creator's raw footage to a finished, editable short video, with AI doing the tedious parts and every AI change reversible.
It is tracked by [Campaign A, #135](https://github.com/mk-global/creatorbrio/issues/135), within the [Video Studio roadmap](docs/roadmap/video-studio/README.md).
The Video Studio foundation that both build on is merged, and the lists below show what it covers and what the Edit Studio still needs.

Merged so far:

- The production model, with typed change sets, undo and redo, and agent runs that can be kept or discarded as a whole.
- A durable production store that survives crashes and restarts.
- The Production API, with separate authority for a person and for agent runs, and a Studio that opens without sign-in on this computer.
- A media library that copies imports, never modifies originals, and prepares preview copies.
- A renderer that compiles the timeline into an MP4 with captions and graphics and checks it against Instagram's Reel requirements.
- The Studio page described above.

Still to come before a creator can go from raw footage to a finished video:

- Transcripts and editing by words, a storyboard, and AI-assisted rough cuts and B-roll.
- Sound: effects and cleanup; more graphics; reframing of moving clips.
- Rights and quality checks, more export profiles, and browser upload ([#141](https://github.com/mk-global/creatorbrio/issues/141)).
- Creative acceptance on real footage. So far the Studio has been verified only with synthetic media, and two qualification gates remain conditional (HDR iPhone footage, G2) or partly complete (licence review, G9).

The current status of every workstream and gate is in the [roadmap's status section](docs/roadmap/video-studio/README.md#current-status).

## Roadmap

Acceptance is based on evidence, not dates, so the roadmap has no release dates.

- **Next: source-driven video** ([#398](https://github.com/mk-global/creatorbrio/issues/398)), within autonomous video production.
  Automatic production researches a source collection's transcripts and cuts its footage and dialogue into a video, qualified first on open films and then judged for publishing.
- **Autonomous video production.**
  A complete, editable documentary or short from one instruction, with grounded research, narration through ElevenLabs or a local engine, archival media with recorded rights, and targeted corrections that redo only the affected work.
  The plan and its six tracked steps are in the [architecture](docs/research/video-studio/autonomous-video-production.md) ([#272](https://github.com/mk-global/creatorbrio/issues/272)).
  Its foundation is built ([#278](https://github.com/mk-global/creatorbrio/issues/278)), and research, fact checking, the chaptered script and narration, through ElevenLabs or a local engine not yet qualified with a real one, are in place ([#274](https://github.com/mk-global/creatorbrio/issues/274)); source-driven video is next, then archival sourcing, music and corrections.
- **Then: the Edit Studio and the rest of the Create Studio.**
  The remaining Edit Studio work above, and topic or script to a voiced, illustrated, animated video with consistent characters.
  Each is released only when it meets its acceptance tests and produces publishable results.
  Both share the same production model and renderer.
- **Carousels.** Topic research ([#252](https://github.com/mk-global/creatorbrio/issues/252)-[#256](https://github.com/mk-global/creatorbrio/issues/256)) and export hardening have shipped; further carousel capabilities follow the [product roadmap](https://github.com/mk-global/creatorbrio/issues/258).
- **Out of scope for now.** A hosted or paid version is a possible later direction that the roadmap deliberately does not plan.

The full plan, with its workstreams, qualification gates and the 113 product requirements behind it, is in [docs/roadmap/video-studio/](docs/roadmap/video-studio/README.md).

## How it is built

- **Local-first, in plain files.** No database and no accounts. Carousel data is JSON written through one module with per-file locks and atomic writes; video productions use an append-only journal with content-addressed documents, committed with a compare-and-swap that holds across processes.
- **Planning separate from execution.** The Director decides what to communicate and the design agent decides how to lay it out, but code carries out the binding parts of a plan, so every count and placement is checked and every failure is a typed outcome rather than a silent substitution.
- **Bounded agent authority.** The Director can only read copies of the carousel's images. The design agent has three tools. In the video API, an agent run gets its own token and scope, its edits are grouped so the whole run can be kept or discarded, and destructive commands must name the version they expect.
- **People stay in control.** A slide's last five versions can be restored and every video edit can be undone and redone; an interrupted design is not exported until you accept it or continue it; the Studio page never applies an edit the server has not stored.
- **Tests.** Vitest suites exercise API routes against the real stores, preview-to-export parity, the PDF's extracted text, crash recovery of the job runners, a browser run of the whole Studio flow against a production build, and a browser run of the app itself (formats, creation, brands, templates, exports, keyboard and five screen widths) that CI builds and runs on every change. Media-backed tests need FFmpeg and Chromium, which CI installs and checks for ([#142](https://github.com/mk-global/creatorbrio/issues/142)), so they run on Linux in CI as well as locally.
- **Change process.** Every material change starts from an issue that passes a ticket validator. A pull request merges, by squash, only after CI (typecheck, lint, tests and build) and an independent automated AI reviewer pass on its exact final commit. Product direction and creative acceptance are the maintainer's decisions.

## Known limitations

- **Slides are edited through the agent.** There is no manual text or layout editor; you can reorder, undo, delete and ask for changes.
- **Claude Code is required** to create slide content, and the design agent picks up your Claude Code configuration ([#156](https://github.com/mk-global/creatorbrio/issues/156)).
- **Export needs the network** to fetch Google Fonts, and the native PDF refuses some CSS effects (filters over text, masks, backdrop filters and others) rather than print them wrongly; see [Native PDF limits](docs/architecture/carousel-export.md#native-pdf-limits).
- **Custom font uploads and style presets** exist in the API but cannot be used yet ([#159](https://github.com/mk-global/creatorbrio/issues/159)).
- **The Video Studio is early.** Its editor imports by file path only, makes Instagram Reels only (1080×1920, 30 fps, up to 90 seconds), has no speed changes, and has been verified with synthetic media only. Preview sync is within a frame while playing but can lag briefly at the start of playback and when a clip begins ([#151](https://github.com/mk-global/creatorbrio/issues/151)).
- **Platforms.** Developed on macOS and tested in CI on Linux; Windows is untested.
- **Open security issues.** Carousel export hardening continues ([#196](https://github.com/mk-global/creatorbrio/issues/196), [#197](https://github.com/mk-global/creatorbrio/issues/197), [#198](https://github.com/mk-global/creatorbrio/issues/198)), and some dependencies have known advisories ([#162](https://github.com/mk-global/creatorbrio/issues/162), [#167](https://github.com/mk-global/creatorbrio/issues/167)). CreatorBrio is a single-user app meant to run on your own machine; do not expose it to a network.

## Your data

Application source and your data are kept apart: Git tracks only the source, and everything you create stays local and is ignored by Git.

| Location | Contents |
|---|---|
| `data/brands.json` | Brands, each with a stable ID, and which one is the default |
| `data/brand.json` | The single brand from before multiple brands existed; read once to create `brands.json`, then kept unchanged as a backup |
| `data/carousels.json` | Carousels and their slides, including undo history and captions |
| `data/templates.json` | Saved templates |
| `data/style-presets.json` | Style presets the design agent can save |
| `data/staged-actions.json` | Records for an internal API that the UI does not use |
| `data/.font-cache/` | Cached Google Fonts used by the preview and export |
| `data/design-agent-sessions.json` | Which Claude sessions each carousel's contained Design Agent may resume (only with the contained profile) |
| `data/generation-runs.json` | Whether each carousel's last chat run finished, and its last creative run, including a plan kept for 24 hours so a run stopped before design can be retried |
| `data/asset-staging/` | Generated images waiting to be added to a carousel; removed once added, or after 24 hours |
| `data/video/` | Video Studio productions, each with its full edit history |
| `data/video-media/` | The Video Studio media library: a read-only copy of every file imported by itself and its preview copies; a folder's videos stay where they are, with their index beside the folder |
| `data/video-renders/` | Exported videos, their captions and manifests |
| `data/video-studio.key` | The local key scripts use to call the Video Studio API; keep it private (`data/video-auth/` holds browser sessions from before #493 and is no longer used) |
| `data/workspace/` | Documents, the list of kept pictures, earlier versions of what Claude saved, a copy of the notes on your footage, and the connection of your own Claude (only a hash of its key) |
| `public/uploads/` | Uploaded logos and reference images, and generated images |
| `~/.creatorbrio/design-agent/` | Only with the contained Design Agent profile: each carousel's folder for its current conversation and its staged copies of reference images, and `.home`, the server-owned home of the agent's Claude Code, which holds the CLI's own state for contained conversations (account metadata and transcripts) and nothing of yours (`CREATORBRIO_DESIGN_AGENT_WORKSPACES` moves it); a new conversation replaces the previous folder; `/reset` does not remove it |
| `~/.creatorbrio/design-agent-token` | Only with the contained Design Agent profile: its own Claude Code sign-in token, which you create (see Requirements); keep it private (`chmod 600`) |
| `data/.contained-server`, `~/.creatorbrio/design-agent/.contained-server` | Only with the contained Design Agent profile: which server process runs the contained agent over these folders; removed when it stops |
| `/tmp/cb<user id in base 36>/` (under `/private/tmp/` on macOS) | Only with the contained Design Agent profile: each run's temporary folder and the Visual Director's image copies, private to you; removed after each run, and leftovers at the next server start |
| `.env.local` | Local settings such as `CLAUDE_CLI_PATH`, the time and spending limits above, `IMAGE_SERVICE_URL` (loopback addresses only), and, for topic research, an optional Brave Search key of your own (`BRAVE_SEARCH_API_KEY`) and a spending cap for each run (`RESEARCH_MAX_BUDGET_USD`), and an ElevenLabs key (`ELEVENLABS_API_KEY`), which configures the engine automatic narration uses when a run has a narration budget (#348), and a Gemini key (`GEMINI_API_KEY`), with which the Creative Library can learn from public videos on YouTube (#530), and a free YouTube Data API key (`YOUTUBE_API_KEY`), with which Thumbnails can read a channel's whole list (#609; while any of these keys is set, only the contained Design Agent runs), and, to check each narration take, a whisper.cpp model (`CREATORBRIO_WHISPER_MODEL`, with `whisper-cli` on the path or at `CREATORBRIO_WHISPER_CLI`; without them the check is reported as not run), and Tesseract (`tesseract` on the path or at `CREATORBRIO_TESSERACT`), which reads a film's own picture subtitles so that quotations are worded as they are; optional; and, for the local narration engine, the loopback address of a speech server you run (`CREATORBRIO_LOCAL_NARRATION_URL`, such as Kokoro-FastAPI at `http://127.0.0.1:8880`), which also needs that whisper.cpp model and FFmpeg to time its words ([setup](docs/architecture/video-narration.md#setting-up-a-local-engine)) |

Chat transcripts, and the session ID that lets the next message continue the conversation, are kept in your browser's local storage for each carousel; Claude Code also keeps its own record of each session.
Carousel exports are built in memory and downloaded, not stored; Video Studio exports are kept in `data/video-renders/` so they can be downloaded again.

`git pull` does not touch these files.
To back up your work, copy `data/`, `public/uploads/` and `.env.local`.
`/reset` deletes carousels, templates, brands, style presets and uploads and re-seeds empty defaults, after asking; it leaves Video Studio data, documents and conversations in `data/workspace/`, browser local storage and Claude Code's session records in place.

## Commands and scripts

Inside Claude Code:

| Command | What it does |
|---|---|
| `/start [port]` | Set up if needed, start the server in the background and open the browser. Safe to re-run. |
| `/stop [port]` | Stop this checkout's CreatorBrio server, whatever its port. With the contained Design Agent profile it also stops the processes of that agent (and a leftover Visual Director that has no controlling terminal) that outlive the server and work in the profile's folders; nothing else the server started is stopped. Other applications and other checkouts' servers are never stopped. macOS and Linux. |
| `/reset` | Delete local carousels, templates, brands, style presets and uploads, then re-seed defaults. Asks first. |
| `/doctor` | Check Node, the Claude CLI, dependencies, data files and port 3000 (or `PORT`), and whether the server running there must be restarted because Node.js was updated. |

From a terminal:

| Script | What it does |
|---|---|
| `npm run setup` | Install dependencies and Chromium, seed data, find the Claude CLI, then start the dev server. |
| `npm run dev` | Start the dev server. |
| `npm run build` / `npm start` | Build and run a production server. |
| `npm run doctor` | Run the environment check; works before `npm install`. |
| `node scripts/stop-server.mjs [port]` | What `/stop` runs. macOS and Linux. |
| `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` | The quality gate CI runs on every pull request. |

## Troubleshooting

**Node is too old.**
Install Node 20.9 or later from [nodejs.org](https://nodejs.org) or with [nvm](https://github.com/nvm-sh/nvm).
`npm run doctor` currently accepts any Node 20 ([#6](https://github.com/mk-global/creatorbrio/issues/6)), but Next.js needs 20.9.

**The chat panel says to connect the Claude CLI.**
Install Claude Code and sign in by running `claude` once.
On macOS and Linux, CreatorBrio looks for `claude` in `~/.local/bin`, `/usr/local/bin`, `/opt/homebrew/bin`, `~/.npm-global/bin` and on your `PATH`; on Windows, in `%APPDATA%\npm`, `%LOCALAPPDATA%\Programs\claude` and on your `PATH`.
If yours is elsewhere, set `CLAUDE_CLI_PATH` in `.env.local` and restart the server.

**Pages or a design hang after Node.js was updated.**
The development server that `/start` and `npm run dev` run keeps using the Node.js it was started with, and a package manager that removes the old version (Homebrew does) leaves it unable to build pages and API routes it has not used yet, so those requests never finish.
A production server (`npm start` after `npm run build`) builds nothing on demand and is not affected.
Home and Settings then say **Restart CreatorBrio to keep working**, designs are refused until you do, and `npm run doctor` reports it for the server on port 3000 (or `PORT`).
Stop CreatorBrio and start it again with `/stop` and `/start`; your projects are kept.
Keeping the app working across Node.js updates without a restart is tracked in [#308](https://github.com/mk-global/creatorbrio/issues/308).

**Port 3000 is in use.**
Run `/stop 3000` to stop it if it is this checkout's CreatorBrio server (anything else on the port is left alone and named), or use another port as shown in [Install and start](#install-and-start).

**Export fails.**
The editor shows the reason.
If Chromium is missing, re-run `npm run setup`, which downloads Chromium and test-launches it.
If Chromium is installed but fails to launch, setup prints the cached Chromium folder to delete and the command to download it again: `npx puppeteer browsers install chrome`.
On Linux you may need Chromium's system libraries, such as `libnss3`, `libatk1.0-0` and `libxss1`.

**Generated slides ignore my brand.**
The design agent uses the brand shown next to the project's name in the editor, not the brand for new work chosen in the sidebar.
Open **Brands**, choose **Edit** on that brand, and check that a brand name, colours and style keywords are saved; brand details reach the agent only when a brand name is set.

**Something else.**
Run `/doctor` or `npm run doctor`, and [open an issue](https://github.com/mk-global/creatorbrio/issues) if the problem persists.

## Project structure

```
creatorbrio/
├── .claude/commands/   Slash commands: /start, /stop, /reset, /doctor
├── .github/            CI workflow, issue and pull request templates
├── data/               Your data (ignored by Git)
├── docs/
│   ├── architecture/   How the carousel and video systems work
│   ├── brand/          CreatorBrio's brand guide, specimen page and logo files
│   ├── roadmap/        The Video Studio roadmap and gate records
│   ├── research/       The research and specification behind the Video Studio
│   └── screenshots/
├── eval/               Opt-in evaluations of the Visual Director and acceptance runs
├── public/uploads/     Your uploads (ignored by Git)
├── scripts/            Setup, doctor, server control, gate experiments, brand assets
├── src/
│   ├── app/            Pages (Home, Projects, Templates, Brands, Settings, the editor, /studio) and API routes
│   ├── components/     The app shell, Home, library, creation flow, brand, chat, editor, Studio and UI components
│   ├── lib/            Storage, planning, the design agent, rendering, export, and lib/video for the Studio
│   └── types/          Shared TypeScript types
└── tests/              Vitest suites
```

## Contributing

Issues and pull requests are welcome on [GitHub](https://github.com/mk-global/creatorbrio/issues).
CreatorBrio follows a no-ticket, no-work process: open an issue first for anything material, and reference it from your pull request with `Closes #N`.
Before opening a pull request, run the full gate:

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

[`docs/MAINTAINING.md`](./docs/MAINTAINING.md) covers branching, review, testing and releases, and [`CLAUDE.md`](./CLAUDE.md) covers code conventions, including the slide rendering contract between preview and export.

## Origin and license

CreatorBrio was named Framewoven until 2026-10-30 ([#29](https://github.com/mk-global/creatorbrio/issues/29)).
It was originally derived from [Open Carrusel](https://github.com/Hainrixz/open-carrusel), an MIT-licensed project, through a maintained fork, and is now independently maintained.
Its Git history, original authorship and the original copyright notice are preserved; see [`docs/PROVENANCE.md`](./docs/PROVENANCE.md).

CreatorBrio is maintained by [Manish Kumar](https://www.manishkumarglobal.com).

CreatorBrio is released under the [MIT License](./LICENSE).
