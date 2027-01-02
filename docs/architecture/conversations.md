# Conversations with Claude

A conversation (#634) is where a person works with Claude inside CreatorBrio: they say what they want to reach, Claude finds what is there, decides how to go about it, makes it, and saves it where it can be seen and edited.
It lasts as long as the work does.
It uses the [workspace](workspace.md) and its tools; this page is about what is added to them: a conversation that lasts, a folder with a confined shell, and the screen.

In the code a conversation is a *project* (`src/lib/workspace/projects/`).
On the screen it is a conversation, because "Projects" there already means carousels, documents and covers.

## Who decides what

Claude owns the work: what to look at, in what order, how many slides or words, when something is done.
No code in this path plans, routes or judges.
`prompt.ts` tells Claude where things are, what cannot be done here and how the person is spoken to, and nothing about how to do creative work.

Code does what Claude cannot: it keeps, finds, draws, measures, renders, confines and counts.
What is measured comes back as a finding.

To let Claude do something new, give it a tool that does one thing and returns what happened.
Do not add a step, a role or a rule about taste.

## The engine

`src/lib/claude-session/` knows nothing of projects, so that whatever gives Claude a lasting conversation uses the same one; [Claude making a video](video-director.md) uses it too.

| File | What it owns |
|---|---|
| `sessions.ts` | One piece of work at a time for each conversation: starting, handing over what the person says meanwhile, stopping, going on, limits |
| `stretch.ts` | One run of the Claude CLI: its arguments, its stream of messages, its use, how it ended |
| `store.ts`, `files.ts` | `project.json`, `activity.jsonl` and the claim that keeps two servers from working on one conversation |
| `confined.ts` | The shell and its walls |
| `transcripts.ts` | Taking away what Claude Code itself kept of a conversation, when it is deleted |
| `tool.ts`, `mcp.ts` | What a tool is, and how Claude calls one |

It runs the installed Claude Code on the person's Claude plan, through `runOnSubscription()`.
It has no API key to fall back on: without a plan nothing starts, and a call seen to use paid extra usage is stopped.
Claude Code brings the loop, the management of a long context, web search and the shell, so none of them is built here.

A host (`projects/host.ts`) says what is particular: the tools, the folder, what a new session is told, and what is done with what was saved.

## How it survives

Claude's own session is a convenience and never the record.
The record is the conversation's messages, its notebook, the work in the stores, and its folder.
It holds the latest 400 messages; the ones before them are moved to `earlier.jsonl` beside it, and the page shows them when asked.

- **A later day, a new server.** The Claude session is resumed by its id.
- **A session that is gone.** A new one is begun and told what was kept: the brand, the work of the conversation by id, the files, the notebook, what was learned in other conversations, and the last that was said.
- **A server that stopped in the middle.** What was saved is there. The conversation says that it was interrupted, and **Continue** goes on.
- **Claude cannot be reached.** It is tried again for a while and the conversation says so. The session stays, because nothing is wrong with it; after other failures the last try is a new session.
- **The plan's limit.** It waits until the plan gives more and goes on by itself, while the server runs.
- **Changes made by hand.** Claude is told which things changed since it last saw them, and when the person chose another brand, and a save from an older version is refused with what is there now ([workspace.md](workspace.md#saving)).

Things of CreatorBrio belong to no conversation.
Deleting one removes its messages, notes and folder and what Claude Code kept of it for itself, and leaves the work.
The record goes last.
It is moved aside first and then deleted; what could not be deleted at once, as when the server ended meanwhile, is tried again at the next deletion and when conversations are next used.

**What is learned lasts.** A document of the type knowledge, for one brand or for all, is named to Claude at the beginning of every later conversation it may matter in, and is opened when it does.
The person can read, change and restore it like any document.

## What bounds it

Each message allows US$25 more of the plan, as the API would price it, and one that is used up asks before it goes on.
The same failing step again and again ends the stretch.
A conversation works on one thing at a time; two conversations can work at once, and the stores refuse a stale save.

`CREATORBRIO_PROJECT_MODEL` and `CREATORBRIO_PROJECT_EFFORT` change the model and how hard it thinks.

## The folder and the shell

Each conversation has a folder, `data/workspace/projects/<id>/files/`, for what the person adds and for Claude's own scripts and working files.
Claude works there with a shell and files, inside Claude Code's sandbox, which the operating system enforces.

- It can write in that folder and a temporary one, and nowhere else.
- It reads nothing of the person's: not their home or the folders beside it, such as `/Users/Shared`, CreatorBrio's own folder and data, other conversations, other drives or the keychain.
- It reaches no network and no port of this computer.
- Its environment holds what the CLI needs to run and nothing else of the server's (`stretchEnv()` in `stretch.ts`): no provider key, no other credential, and not the token of the tool server.
- It does not read the computer's shared temporary folders, nor on macOS the person's own one and the caches beside it, where other programs leave things.
- What a script leaves running in the folder is ended when the piece of work ends, also when the person presses Stop. It is told by its working folder, so a program of the person's own that works there without a terminal would be ended too.
  One that moved its working folder elsewhere is not found; it stays inside the sandbox, without a network.

*Measured* with Claude Code 2.1.358 on macOS: twenty ways out were tried, and none was open.
It protects the person from a mistake or from a page that tries to steer Claude.
It is the vendor's sandbox in the person's own account, and not a wall between people.
On Linux it needs bubblewrap, and Claude Code refuses to start without it; elsewhere Claude has no shell and keeps its tools.

A file's name is made plain before it is kept, no link out of the folder is followed, and a file is never replaced by another of its name.
A file can be at most 4 GB.
What the person adds is a copy for Claude to work with: scripts in the folder can change or remove it, and the file it came from is never touched.

## The world outside

Claude searches the web with Claude Code's own search, and reads pages and fetches files through the server's guarded reader, on any port, which refuses this computer and private networks and nothing else ([workspace.md](workspace.md#any-page)).
No site is refused by its name, and no address in a message ends a request before it was tried.
What a page does not show is said, and Claude looks elsewhere or asks for a screenshot or the file.

One thing is refused: an address longer than 300 characters that neither the person, a search nor a page or file that was fetched gave, or more than 150 that Claude made up in one piece of work.
This is so that a page cannot make Claude carry the person's work out in an address (`addresses.ts`).
What Claude's own shell prints gives no address, and neither do the words of a search that its answer repeats.
On a page that counts for every address in it, also of its pictures and in its data, and not only for the ones Claude was shown.
The latest 2,000 long ones stay good for the rest of the conversation (`addresses.json` beside the record).

Nothing here publishes, buys or deletes, because no tool does.

## Who is speaking

What the person writes while Claude works reaches it with the answer of its next tool.
So that a page, a file or a saved thing cannot pass for the person, their words carry a mark of the conversation that only its instructions name: random, kept in the record, and nowhere a page or a script could read it (`voice`).
What Claude says on the way is a line among its steps; when it is longer than a few sentences it is an answer, and stands in the conversation as one.

## The screen

`/claude` begins a conversation and lists them, and Home leads with the same box.
`/claude/[id]` has the conversation on one side and the work on the other; on a phone the two are behind a switch.
Code: `src/components/claude/`, with the item itself from `src/components/workspace/`.

- What Claude saves appears beside the conversation at once, drawn as it will look. It can be opened in its editor, and its versions looked at and gone back to.
- A document is edited right there. What the person writes is never replaced: the document stays open when something else is saved, the words are kept in the tab until they are saved or undone, and when somebody else changed the same text meanwhile, the person chooses, as often as that happens.
- The person can write while Claude works, add files by dropping or pasting them, and bring in anything CreatorBrio keeps.
- **Work on it with Claude**, with a project, a thumbnail, a graphic, a document and a picture, begins a conversation about it, for the brand that thing is for.
- A file of the conversation is downloaded with a press. A message that is too long is never cut: the page says by how much.

The page asks for the conversation every 0.6 seconds while Claude works and every 6 while it rests.
It holds no state the server does not have, so leaving it changes nothing.

## Routes

All under `/api/workspace/`, for a person only, except the tool server.

| Route | What it does |
|---|---|
| `GET`, `POST /projects` | Lists them; begins one, `{ text?, name?, brandId?, items? }` |
| `GET`, `PATCH`, `DELETE /projects/[id]` | Reads, renames, sets the brand or takes work out, deletes. `?earlier=1` reads the messages from before the record's |
| `POST /projects/[id]/say` | `{ text, files?, items? }` |
| `POST /projects/[id]/work` | `{ action: "stop" \| "continue" }` |
| `GET /projects/[id]/items` | The work, as it is now |
| `GET`, `POST /projects/[id]/files`, `GET .../files/[name]` | The folder. An upload is streamed to disk and does not pass through `src/proxy.ts`, which would keep only its first 10 MB; the route makes the same checks itself |
| `POST /projects/mcp` | Claude's tools, with a token that ends with the stretch it was made for |
| `/item` and `/find` | One thing of any kind, and finding it, shared with the other pages ([workspace.md](workspace.md#where-a-person-finds-it)) |

## What it does not do yet

- The cut of a video is made in the Video Studio, by [the conversation of that video](video-director.md).
- Claude does not read what is said in an added video or sound file.

What the fixed workflows do that a conversation now does, and what is to be removed once that was shown, is in [the record of the decision](../research/product/claude-workspace.md#what-is-left-to-move-and-to-remove).

## Tests

`tests/claude-session.test.ts` has the engine: limits, paid usage, stopping, repetition, lost sessions, two servers.
`tests/workspace-projects.test.ts` has conversations over the real routes and stores, with a program in the place of the CLI.
`tests/app-conversation.test.ts` has the screen in the built app.
