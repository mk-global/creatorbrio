# The workspace: what CreatorBrio keeps, as Claude uses it

CreatorBrio keeps creative work and what it is made from in many stores, each with its own module.
The workspace (#630) is the one way Claude reaches all of them: it finds, opens, looks at and saves things, whatever store they are in.
It is the first step of the direction decided in [../research/product/claude-workspace.md](../research/product/claude-workspace.md): Claude brings the intelligence and the creative ownership, and CreatorBrio brings the workspace, the tools and the record.

Code: `src/lib/workspace/`, and `src/lib/claude-session/` for what a tool is and how Claude calls one.

## Nothing is stored twice

The workspace has no database.
Each kind of thing stays in the store that owns it, and an adapter in `src/lib/workspace/kinds/` says four things about it: how it is listed, how it is read, how it is drawn, and, for what Claude may change, how it is checked and written.

| Kinds | Store | Claude can save |
|---|---|---|
| `document` (also scripts, research and knowledge) | `data/workspace/documents/`, the one store of the workspace itself | Yes |
| `picture` | An upload in `public/uploads/`, with what it shows in `data/workspace/pictures.json` | New ones |
| `carousel` | `src/lib/carousels.ts` | Yes |
| `slide_template`, `style` | `src/lib/templates.ts`, `src/lib/style-presets.ts` | No |
| `graphic`, `technique`, `studied_video` | `src/lib/video/motion/` | The first two |
| `thumbnail` | `src/lib/video/thumbnails/make/` | Yes |
| `thumbnail_template`, `thumbnail_example`, `thumbnail_pattern`, `thumbnail_lesson` | `src/lib/video/thumbnails/` | No |
| `brand`, `lesson` | `src/lib/brand.ts` | New lessons |
| `video` | The production store | No |
| `film`, `moment`, `story` | The media registry and the source library's understanding | No |

An id is its kind and its own id, such as `carousel:…` or `moment:<film>/<moment>`.

To add a kind, write its adapter, put it in `kinds/index.ts` and name it in `KINDS`.
Versions, stale saves, history and finding then work for it without more code.

## Finding

`WorkspaceIndex` (`index-of.ts`) is built in memory from the stores and thrown away with the process.
Each kind has a stamp, the names, sizes and times of its files, and is listed again only when the stamp changed, so there is nothing to keep in step and nothing to repair.
The words are searched by the same index that finds moments of footage (`MomentIndex`), and results come in three groups, the person's work, the library and the footage, because thousands of moments would otherwise push everything else out.
Over a library of 218 films, with 35,000 moments and parts of stories, a search took about 13 ms, the first one after a start about 5 seconds, and the index held about 180 MB.

Embeddings were measured in #629 and left out: Claude rephrases a search that found little, which did as well.

A film's notes lie beside its footage, often on a drive that is not always there.
A packed copy of them is kept in `data/workspace/films/`, written from the notes and used only when they cannot be read, so moments are still found, and opening one says that its drive is away.

## Saving

`saving.ts` is the same for every kind.

- **A version for every state.** A save answers the thing's version, and changing something needs the version it was opened at. Where the store counts revisions that is the version; elsewhere it is a hash of the content, so a change made by hand is another version without the store knowing about versions.
- **Nothing is overwritten unseen.** When something changed since it was opened, nothing is saved and Claude gets what it is now. The store checks this again under its own lock.
- **What was there is kept first.** Before a save replaces a state that the history does not have, such as what the person just did by hand, that state is noted as "changed in the app". History is in `data/workspace/history/`, one file for each state, with who made it, why, and the ids or addresses it was made from.
- **Going back is a save.** `restore` makes an earlier state the present one and keeps the one it replaces. What a store kept by itself, such as the versions of a graphic or a thumbnail, can be gone back to as well.
- **Checked as the app checks it.** A design that cannot be drawn, a slide with a script, a size a format does not have or a picture that is not there is refused, with every problem named. A thumbnail's layer the person locked stays as it is, and a carousel the Design Agent is working on is not changed.

Nothing in the workspace decides whether work is good.
What is measured, such as words that do not fit their box, comes back with the save as a finding.

Nothing here deletes, publishes or buys.

## Tools

| Tool | What it does |
|---|---|
| `find` | Searches everything, or shows what was worked on last; `said` finds where words are spoken in footage |
| `open` | Reads something whole, with the version a save needs |
| `look` | Draws it: slides, a thumbnail, a graphic at its moments, frames of a film |
| `save`, `history`, `restore` | Versions, as above |
| `check` | Tries a content without saving it, with what is measured and how it looks |
| `read_page` | Reads a public page or picture |
| `guide` | What kinds there are, or how one is written, with the brand's colours and fonts |

They are in `tools.ts`, and say in their descriptions what Claude needs to choose between them.
A tool's answer is at most 60,000 characters, and says where to read on.
A failure inside CreatorBrio reaches Claude as a plain sentence, never as an error, a path or a stack.

### Any page

`read_page` tries any public address and refuses none for the site it is on.
It goes through the same guarded reader as research (`readPublic` in `src/lib/source-retrieval.ts`): every hop is resolved and checked, so an address inside a private network or on this computer is never read.
Many pages show programs little without a browser or a sign-in.
They still say in their head what they are about, so Claude gets that, and the preview picture, and is told what could not be seen.
It is never told to stop: it can search, or ask the person for a screenshot or the file.
What a page says is marked as the page's own words.

## Inside CreatorBrio

A conversation in the application has the same tools, and a folder, a shell and web search besides: [conversations.md](conversations.md).

## The person's own Claude

Settings, **Your own Claude**, makes a key and shows one line for a terminal, once.
Claude Code then has the tools above from any folder, over the Model Context Protocol at `/api/workspace/mcp`.

- The server listens on this computer only, and the route answers no request without the key, with another site's origin, or for another host.
- Only the key's SHA-256 is kept (`data/workspace/connection.json`). A new key ends the old one, and **Disconnect** ends the connection.
- What it saves is in the history as "your own Claude".
- It can save a picture from any file on this computer that it names, because the person's own Claude reads those files already. Only what decodes as a picture is taken.
- What it opens goes to Anthropic through the person's Claude Code, which Settings says.

`/api/workspace/connection` reads, makes and ends the connection, for a person only.

## Tests

`tests/workspace.test.ts` goes through the real route with a real key over the real stores: who is refused, finding and opening every sort of thing, saves, stale saves, two saves at once, going back, and footage whose drive is away.
`tests/workspace-drawn.test.ts` checks what Claude sees, and thumbnails.
`tests/workspace-page.test.ts` reads pages from a local server, and `tests/app-workspace.test.ts` connects and disconnects in the built app.
