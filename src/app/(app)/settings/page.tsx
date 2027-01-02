"use client";

import Link from "next/link";
import { RestartNotice } from "@/components/app/RestartNotice";
import { useAppStatus, type DesignAgentStatus } from "@/components/app/useAppStatus";
import { useStudioStatus } from "@/components/app/useStudioStatus";
import { Command } from "@/components/settings/Command";
import { ConnectClaude } from "@/components/settings/ConnectClaude";
import { ENVIRONMENT_FILE_LIST } from "@/lib/provider-secrets";

function Row({ id, title, status, children }: { id?: string; title: string; status?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div id={id} className="grid scroll-mt-28 grid-cols-[minmax(0,1fr)] gap-2 border-t border-rule py-6 first:border-0 sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-8">
      <div className="flex flex-wrap items-center gap-2 sm:block">
        <h2 className="text-[16px] font-semibold">{title}</h2>
        {status && <div className="sm:mt-2">{status}</div>}
      </div>
      <div className="max-w-[64ch] min-w-0 space-y-2 text-[15px] text-ink/85">{children}</div>
    </div>
  );
}

/** The Design Agent's profile (#227): contained, with its CLI version and any warning, or why it cannot run. */
function DesignAgentTag({ status }: { status: DesignAgentStatus }) {
  if (status.profile === "legacy" && status.legacyRefusedForProviderCredentials) return <span className="tag tag-alert">Editor chat paused</span>;
  if (status.profile !== "contained") return <span className="tag tag-neutral">{status.profile === "invalid" ? "Setting invalid" : "Not contained"}</span>;
  if (!status.available) return <span className="tag tag-alert">Unavailable</span>;
  return status.versionWarning ? <span className="tag tag-alert">Untested version</span> : <span className="tag tag-ok">Contained</span>;
}

/** What setting a provider key does to the default Design Agent, said before the person sets one. */
function PausesDesigning({ status }: { status?: DesignAgentStatus }) {
  if (status?.profile !== "legacy" || status.legacyRefusedForProviderCredentials) return null;
  return <p className="mt-2">While a key like this is set, the chat in the carousel editor is paused unless you use the contained Design Agent, described under Design Agent protection on this page. Conversations with Claude go on.</p>;
}

function DesignAgentDetail({ status }: { status?: DesignAgentStatus }) {
  if (!status) return <p>Whether the Design Agent runs inside Claude Code&apos;s sandbox, with only its own carousel in reach.</p>;
  if (status.profile === "legacy" && status.legacyRefusedForProviderCredentials) {
    return (
      <>
        <p>
          A provider key, such as your ElevenLabs, Brave Search, Gemini or YouTube key, is set, and the default Design Agent, which answers the chat in the carousel editor, can read the files it is
          kept in. So that chat is paused until you do one of these. Conversations with Claude do not run on it: ask there instead.
        </p>
        <div>
          <p>
            <strong>Use the contained Design Agent,</strong> which cannot read those files. Put this line in .env.local, make its separate sign-in token as the README&apos;s requirements
            describe, then restart CreatorBrio:
          </p>
          <Command>CREATORBRIO_DESIGN_AGENT_PROFILE=contained</Command>
        </div>
        <p>
          <strong>Or remove the key</strong> from your environment and from the environment files in the app folder ({ENVIRONMENT_FILE_LIST}), then restart CreatorBrio.
        </p>
      </>
    );
  }
  if (status.profile !== "contained") {
    return status.profile === "invalid" ? (
      <p>CREATORBRIO_DESIGN_AGENT_PROFILE in .env.local is neither legacy nor contained, so the chat in the carousel editor is refused until it is corrected. Conversations with Claude do not run on it.</p>
    ) : (
      <p>The Design Agent runs with your own Claude Code configuration and without the sandbox. The contained profile is off by default, optional and not qualified.</p>
    );
  }
  if (!status.available) {
    return (
      <>
        <p>{status.reason} The chat in the carousel editor is unavailable until it is fixed. Conversations with Claude do not run on it: ask there instead.</p>
        <p>{status.guidance}</p>
      </>
    );
  }
  return (
    <>
      <p>
        The Design Agent runs inside Claude Code&apos;s sandbox on Claude Code {status.cliVersion}. It is set up to reach only its own carousel through CreatorBrio, write only its own
        folders, and not read your home folder or CreatorBrio&apos;s files.
      </p>
      <p>This is not qualified. On Linux, its shell can also write the shared temporary folders.</p>
      {status.versionWarning && <p>{status.versionWarning} Run <code>npm run doctor</code> to check it.</p>}
    </>
  );
}

/**
 * Whether everything is working, and where work is kept (#175). Apart from that connection read-only:
 * the statuses come from the app itself, and nothing here shows a path, a
 * key or a token, apart from the key a person makes for their own Claude, once.
 */
export default function SettingsPage() {
  const status = useAppStatus();
  const studio = useStudioStatus();
  const checking = <span className="tag tag-neutral">Checking</span>;

  return (
    <div>
      <h1 className="type-title">Settings</h1>
      <p className="mt-2 max-w-[62ch] text-graphite">Whether everything is working, and where your work is kept.</p>
      {status?.server?.restartRequired && (
        <div className="mt-6">
          <RestartNotice status={status} />
        </div>
      )}

      <div className="panel mt-8 px-6">
        <Row
          id="claude"
          title="Claude Code"
          status={!status ? checking : status.claude.available ? <span className="tag tag-ok">Found</span> : <span className="tag tag-alert">Not found</span>}
        >
          {status?.claude.available === false ? (
            <>
              <p>CreatorBrio couldn&apos;t find Claude Code. You can still open, arrange and export existing work.</p>
              <p>Install Claude Code, sign in once in a terminal, then restart CreatorBrio.</p>
              {status.designAgent?.profile === "contained" && <p>The Design Agent also needs a token of its own, described under Design Agent protection below.</p>}
            </>
          ) : status?.designAgent?.profile === "contained" ? (
            <>
              <p>
                Designing by chat runs Claude Code on this computer. Planning (the Visual Director) uses your own Claude Code sign-in, which it shares with your normal Claude Code, including its sign-in storage and locks, so you still sign in once in a terminal.
              </p>
              <p>
                The Design Agent signs in with a separate token made from your Claude account, which counts against its usage. CreatorBrio checks that Claude Code can be found and that the token file is there and private, not that you are signed in or that the token is
                still valid.
              </p>
            </>
          ) : (
            <p>Designing by chat runs Claude Code on this computer, with your own Claude account. CreatorBrio checks that it can be found, not that you are signed in.</p>
          )}
        </Row>
        <Row id="connect-claude" title="Your own Claude">
          <ConnectClaude />
        </Row>
        <Row
          id="design-agent"
          title="Design Agent protection"
          status={!status?.designAgent ? (status ? null : checking) : <DesignAgentTag status={status.designAgent} />}
        >
          <DesignAgentDetail status={status?.designAgent} />
        </Row>
        <Row
          title="Image generation"
          status={!status ? checking : status.imageGeneration.configured ? <span className="tag tag-ok">Set up</span> : <span className="tag tag-neutral">Not set up</span>}
        >
          <p>
            Optional. When an image service is set up, designs can generate or edit images on this computer.
            {status?.imageGeneration.configured && " Whether it is running is only known when a design asks it for an image."}
          </p>
        </Row>
        <Row
          id="research"
          title="Web search for research"
          status={
            !status ? (
              checking
            ) : status.research?.search.provider === "brave" ? (
              <span className="tag tag-ok">Brave Search</span>
            ) : status.research?.search.provider === "claude" ? (
              <span className="tag tag-ok">Claude web search</span>
            ) : (
              <span className="tag tag-neutral">Needs Claude Code</span>
            )
          }
        >
          <p>
            Research searches the web for your topic with Claude&apos;s web search, through your Claude Code sign-in, so no other account or key is needed. It then
            reads the pages itself, together with any links you give it. Claude&apos;s web search isn&apos;t offered on every Claude Code connection (Amazon Bedrock
            doesn&apos;t have it, for example); when it isn&apos;t available, research says so and you can add links or use Brave Search.
          </p>
          <p>
            <strong>Brave Search, optional.</strong> With a Brave Search API key of your own, Brave does the searching and Claude reads what the pages say. Brave is a
            separate search service: it works where Claude&apos;s web search isn&apos;t available, and its searches count against your Brave allowance instead of your
            Claude usage. If Brave refuses the key, limits requests or can&apos;t be reached, research uses Claude&apos;s web search instead.
          </p>
          {status && !status.research?.search.configured && (
            <div>
              <p>To add it, put this line in .env.local in the CreatorBrio folder with your key, then restart CreatorBrio:</p>
              <Command>BRAVE_SEARCH_API_KEY=your-key</Command>
              <PausesDesigning status={status.designAgent} />
            </div>
          )}
          <p>
            Searching with Claude and reading the pages use your Claude Code sign-in. To cap what one research run may spend in all, set RESEARCH_MAX_BUDGET_USD in
            .env.local as well.
          </p>
        </Row>
        <Row
          id="gemini"
          title="Videos on YouTube"
          status={!status ? checking : status.webVideos?.configured ? <span className="tag tag-ok">Set up</span> : <span className="tag tag-neutral">Not set up</span>}
        >
          <p>
            Optional. The Creative Library can learn from public videos on YouTube, and research a subject&apos;s channels, with a Gemini API key of your own. Google&apos;s
            Gemini watches the video; CreatorBrio never downloads it. Thumbnails uses it for what is shown and explained inside a video. Whether the key works is only known when a video is watched.
          </p>
          <p>
            A key from Google AI Studio in a project without billing is free. Its requests are limited, it is often overloaded, and Google may use what it is sent to
            improve its products.
          </p>
          {status && !status.webVideos?.configured && (
            <div>
              <p>To add it, put this line in .env.local in the CreatorBrio folder with your key, then restart CreatorBrio:</p>
              <Command>GEMINI_API_KEY=your-key</Command>
              <PausesDesigning status={status.designAgent} />
            </div>
          )}
        </Row>
        <Row
          id="youtube"
          title="YouTube channels"
          status={!status ? checking : status.channelLists?.configured ? <span className="tag tag-ok">Set up</span> : <span className="tag tag-neutral">Not set up</span>}
        >
          <p>
            Optional. The Thumbnail Library studies videos and channels without it, but for a channel it then finds only what a web search finds. With a YouTube Data
            API key of your own it reads the channel&apos;s whole list, and shows public views and dates.
          </p>
          <p>A key from the Google Cloud console is free and needs no billing. YouTube allows 10,000 units a day; a channel of 500 videos takes about 20.</p>
          {status && !status.channelLists?.configured && (
            <div>
              <p>To add it, put this line in .env.local in the CreatorBrio folder with your key, then restart CreatorBrio:</p>
              <Command>YOUTUBE_API_KEY=your-key</Command>
              <PausesDesigning status={status.designAgent} />
            </div>
          )}
        </Row>
        <Row
          title="Video Studio"
          status={
            studio.state === "checking" ? (
              checking
            ) : studio.state === "ready" ? (
              <span className="tag tag-ok">Ready</span>
            ) : (
              <span className="tag tag-neutral">Didn&apos;t answer</span>
            )
          }
        >
          <p>
            Open the{" "}
            <Link href="/studio" className="font-semibold underline underline-offset-4">
              Video Studio
            </Link>{" "}
            in this browser. It needs no sign-in on this computer.
          </p>
          <p>The Studio needs FFmpeg 6 or later, with ffprobe.</p>
        </Row>
        <Row title="Your data">
          <p>
            Everything you make is saved as files on this computer: projects, brands, templates and videos in the{" "}
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px] text-ink">data</code> folder inside CreatorBrio, and uploaded images and fonts in{" "}
            <code className="rounded bg-hover px-1.5 py-0.5 font-mono text-[13px] text-ink">public/uploads</code>.
          </p>
          <p>To back up your work, copy both folders while CreatorBrio is stopped.</p>
        </Row>
        <Row title="What leaves this computer">
          <p>When you design by chat, your message, your brand and the project go to Claude through Claude Code. Links you paste are fetched while designing.</p>
          <p>
            When you research a topic, CreatorBrio fetches the pages itself: your links and the pages a web search finds. To search, the topic goes to Claude through
            Claude Code for Claude&apos;s web search, or to Brave Search when it is set up (and to Claude as well when Brave refuses the key, limits requests or can&apos;t be
            reached). The topic, the project&apos;s format, your brand&apos;s name and style words, and each page&apos;s address, title and text go to Claude through
            Claude Code.
          </p>
          <p>
            What is kept on this computer is the topic, your links, the findings with the short quotes they cite, what the pages don&apos;t establish and the
            suggested direction, with each page&apos;s address, title and a fingerprint of its text. The text of a page is never kept.
          </p>
          <p>
            Videos in your Media Library are worked on by themselves: what is said in them and still pictures from them go to Claude through Claude Code, to summarise
            their scenes and understand what happens. Media Library can pause the watching. When you describe a moment to find, your
            words and the notes of the moments that may answer it go to Claude too, and when you ask the Assistant for a change to a video, or to review or improve it, your words, the video&apos;s script and
            the words on its screen, what it was asked to be, the brand&apos;s Video Playbook, the notes of its footage, the names and descriptions of the transitions,
            effects and editing techniques of your Creative Library and the names and lengths of the music files in your library do; searching for a line of dialogue sends
            nothing. No sound goes with what you ask of the Assistant, and no picture but these: when an effect is to lie on one thing in a shot, three small still pictures of that
            shot from your own footage are sent to find it, for at most eight things in a request. This also happens when a review is made and by itself when a new video is
            directed. Your video files and their sound are never uploaded.
          </p>
          <p>
            When you describe or change a motion graphic, your words, the graphic, drawings of it, and the name, style words, colours and fonts of the brand you
            chose go to Claude through Claude Code. When you ask it to learn from a video you choose, small still pictures of that video, of the whole of it once when you ask for more than a moment, what you asked for, the times of its cuts and the description you may have
            corrected go to Claude too, with the names and descriptions of what your library has, so that nothing is made twice. After a search, the descriptions of the techniques it did not make into templates go to Claude once more, to find out what your videos can use them for, in at most 12 calls; any left over wait for your button. Changing or varying a graphic that was learned from a video sends that description and very small grey pictures of the video
            again, to compare the two. The video file, its sound, its name and its place on this computer are never sent.
          </p>
          <p>
            When you ask it to learn from a public video on YouTube, YouTube is asked for its title and channel, and Google&apos;s Gemini is sent its address, the
            seconds to watch, what you asked for and what it saw there before. When you research a subject, the subject goes to Claude, whose web search looks for channels and videos, and Gemini
            is sent only the addresses of the videos found, the seconds to look at and what it saw there before; YouTube is asked for their titles and channels. What Gemini saw, and the names and descriptions of the graphics you have, go to Claude to choose and make new
            ones. Your own videos, brands and scripts are never sent to Gemini. The original plays from YouTube only when you press play.
          </p>
          <p>
            When you name channels, videos or a subject in Thumbnails, YouTube is asked for the titles, channels and thumbnails of the videos, what to search for goes to Claude, whose web search looks for them, and small copies of the thumbnails
            with their titles and channels go to Claude to be studied. Of pictures, folders and videos on this computer, small copies of the pictures are sent, never their names or places. Of a video you want to learn from, still pictures from all of it and what is said in it, as text, go to Claude, and never its sound; with what you want from it, what was kept of
            that video goes to Claude again. When you give the address of a video on YouTube together with what you want from it, your words go to Claude, and if you mean what is shown inside it, Google&apos;s Gemini is sent the address and the same fixed instructions
            for every video, and what it found goes to Claude. When you ask the library something, your
            question, what it knows in words, and the name, audience, style words and thumbnail preferences of the brand you chose go to Claude. YouTube&apos;s thumbnails are shown from YouTube and never kept.
          </p>
          <p>
            Making a thumbnail sends Claude what you wrote, the title, the script or what is said in the video as text and what was understood of it, small pictures of its moments, the pictures you gave, the names of your pictures and video (a file&apos;s name often says who
            or what is in it), the designs made so far and what you ask of them, what the library knows in words, and the brand&apos;s name, audience, colours, fonts, style words, thumbnail preferences and logo as a small picture. With footage of your media library, the
            notes of the moments that may fit go too. The folder a file is in, the video itself, its sound and other people&apos;s thumbnails are never sent. When a brand prepares thumbnails for finished videos, that happens by itself for each of them.
          </p>
          <p>
            Making a video automatically sends your instruction, your brand&apos;s name and Video Playbook, the pages or transcripts it works from, what is noted about
            the film on screen, and the names, descriptions and example words of graphics in your library to Claude through Claude Code; for a video about a topic, the web is searched as it is for research. Each new automatic video is also directed once, without being asked: that sends what a review sends, with the names and descriptions of the looks and editing techniques of your Creative Library, of its graphics when one is asked for, and the brand&apos;s Video Playbook, and it costs at most US$3 of the video&apos;s budget. It is done again only if an edit or a stop of yours overtakes it before it is done. A video made from your own footage is also watched by CreatorBrio before it is finished: small still pictures of the draft, how loud it is and what a review sends, the names and lengths of music files in your library included, go to Claude, up to three times for each video and again each time a look, or a request it makes, fails, or an edit, an undo or a stop of yours overtakes it, whether or not the watching in Media Library is paused. Narration text goes to ElevenLabs only when you choose an
            ElevenLabs voice, for a video or for a sample you prepare in Brands.
          </p>
          <p>
            When you connect your own Claude, what it finds, opens and looks at here goes to Claude through your Claude Code: your work, your brands, what your library knows, and the notes, lines and still pictures of your footage. Pages and
            pictures it asks for by their address are fetched from this computer.
          </p>
          <p>Fonts for slides load from Google Fonts.</p>
        </Row>
        <Row title="About">
          <p>CreatorBrio, a local-first creative studio. Derived from Open Carrusel, MIT licence.</p>
        </Row>
      </div>
    </div>
  );
}
