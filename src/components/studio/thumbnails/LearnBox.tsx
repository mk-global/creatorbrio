"use client";

/**
 * What to learn from (#609): one box for addresses and for words, and the
 * pictures, folders and videos of this computer. What was understood is said
 * before anything is sent.
 */
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { Clapperboard, FolderOpen, Images, Loader2, MessagesSquare, Sparkles } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { NEW_DRAFT } from "@/components/claude/withClaude";
import { readDraft, writeDraft } from "@/components/workspace/drafts";
import { cn } from "@/lib/utils";
import { StudioApiError } from "@/lib/video/studio/api";
import type { SourceAsk } from "@/lib/video/studio/thumbnails";
import { channelSaid, wantedOf, youtubeChannel } from "@/lib/video/thumbnails/address";
import { LIMITS } from "@/lib/video/thumbnails/types";
import { problemOf } from "../motion/useMotion";
import { FromComputer } from "./FromComputer";
import { Choice } from "./parts";
import type { Thumbnails } from "./useThumbnails";

const IDEAS = [
  { label: "Series commentary", words: "Successful film and TV series commentary channels that analyse one character or one scene" },
  { label: "Everyday things explained", words: "Educational channels that make ordinary subjects look fascinating" },
  { label: "Business documentaries", words: "Business documentaries about companies that rose or collapsed" },
];

/** `small` is for a library that has something in it: the box then leaves the room to what was learned. */
export function LearnBox({ thumbnails, small }: { thumbnails: Thumbnails; small: boolean }) {
  const { toast } = useApp();
  const router = useRouter();
  const [text, setText] = useState("");
  const [limit, setLimit] = useState<number>(LIMITS.usual);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<"folder" | "file" | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const wanted = wantedOf(text);
  const blocked = !wanted || wanted.kind === "unknown" || wanted.kind === "elsewhere";
  const many = wanted?.kind === "channels" || wanted?.kind === "research";
  const wish = wanted?.kind === "videos" || wanted?.kind === "elsewhere" ? (wanted.wish ?? "") : "";
  const youtube = thumbnails.library?.youtube ?? false;
  const watches = thumbnails.library?.watches ?? false;

  const begin = async (doing: string, work: () => Promise<void>) => {
    setBusy(doing);
    setError(null);
    try {
      await work();
      await thumbnails.reload();
      return true;
    } catch (e) {
      setError(problemOf(e));
      await thumbnails.reload();
      return false;
    } finally {
      setBusy(null);
    }
  };
  const learn = (ask: SourceAsk) => thumbnails.calls.learn(ask);
  const send = () =>
    begin("Starting", async () => {
      if (wanted?.kind === "videos") await learn({ kind: "videos", addresses: wanted.addresses, ...(wish ? { wish } : {}) });
      else if (wanted?.kind === "channels") for (const request of wanted.addresses) await learn({ kind: "channel", request, limit });
      else await learn({ kind: "research", request: text.trim(), limit });
      setText("");
    });
  const add = (picked: File[]) =>
    begin(picked.length === 1 ? "Adding the picture" : `Adding ${picked.length} pictures`, async () => {
      const added: string[] = [];
      const refused: string[] = [];
      for (const file of picked.slice(0, LIMITS.upload)) await thumbnails.calls.addPicture(file).then((id) => added.push(id), (e: unknown) => refused.push(`${file.name}: ${problemOf(e)}`));
      if (added.length > 0) await learn({ kind: "pictures", references: [...new Set(added)] });
      if (picked.length > LIMITS.upload) refused.push(`Only the first ${LIMITS.upload} were added. For more, choose their folder.`);
      if (refused.length > 0) throw new StudioApiError(0, "pictures", refused.join(" "));
    }).then(() => files.current && (files.current.value = ""));

  let said: ReactNode = "Paste the address of a video or a channel, or say in words what to look for. With a video, you can say what you want from it.";
  if (wanted?.kind === "videos" && wish)
    said = watches
      ? "Claude reads your words first. If you mean the video's own thumbnail, that is studied. If you mean what is shown and explained inside it, Google's Gemini watches it on YouTube: it is sent the address and what to look for in every such video, not your words. On Gemini's free plan, Google may use what it is sent to improve its products."
      : "The video's own thumbnail is studied with its title. For what is shown and explained inside it, a free Gemini key is needed, see Settings, or choose the video as a file.";
  else if (wanted?.kind === "elsewhere") said = `This library cannot look at ${wanted.platform} itself. Claude can try the address in a conversation, and look for the same elsewhere. Or ${wanted.platform === "Instagram" ? "save the reel in Instagram's own app, if its maker allows that, or record your screen while it plays." : "record your screen while it plays, or use the file if you have it."} Then choose the file here: what is shown and said in it is studied.`;
  else if (wanted?.kind === "videos") said = `${wanted.addresses.length === 1 ? "One video" : `${wanted.addresses.length} videos`}: each thumbnail is studied together with its title.`;
  else if (wanted?.kind === "channels") said = `${wanted.addresses.map((a) => channelSaid(youtubeChannel(a)!)).join(", ")}: ${youtube ? "its newest videos, from YouTube's own list." : "the videos a web search finds, which is not the whole channel. A free YouTube key gives its whole list; see Settings."}`;
  else if (wanted?.kind === "research") said = "Claude searches the web for channels and videos that fit, and studies their thumbnails.";
  else if (wanted?.kind === "unknown") said = `This is not the address of a YouTube video or channel: ${wanted.address}`;

  return (
    <div className={cn("panel mt-7 p-5", !small && "sm:p-6")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (wanted && !blocked && !busy) void send();
        }}
      >
        <label htmlFor="learn-from" className={cn("block font-semibold text-ink", small ? "text-[15px]" : "text-[17px]")}>
          {small ? "Learn from more" : "What should it learn from?"}
        </label>
        <textarea
          id="learn-from"
          rows={small && !text ? 1 : 3}
          maxLength={wanted?.kind === "research" ? LIMITS.request : wish ? text.length - wish.length + LIMITS.request : 40_000}
          value={text}
          placeholder="https://www.youtube.com/@channel, one or more video addresses, or: business documentaries whose thumbnails show a collapse"
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          aria-describedby="learn-said"
          className={cn("field mt-2", small && !text && "!min-h-[46px] resize-none")}
        />
        <p id="learn-said" className={cn("mt-2 text-[14px] break-words", wanted?.kind === "unknown" ? "text-alert" : "text-graphite", small && !text && "sr-only")}>
          {said}
        </p>
        <div className={cn("mt-3 flex flex-wrap items-center gap-3", small && !text && !busy && "hidden")}>
          {many && (
            <label className="flex items-center gap-2 text-[14px] text-graphite">
              Up to
              <Choice label="How many thumbnails" value={String(limit)} onChange={(v) => setLimit(Number(v))} options={LIMITS.choices.map((n) => [String(n), `${n} thumbnails`])} />
            </label>
          )}
          {wanted?.kind === "elsewhere" && (
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => {
                  // After what they wrote there and did not send yet.
                  writeDraft(NEW_DRAFT, [readDraft(NEW_DRAFT).trim(), text.trim()].filter(Boolean).join("\n\n"));
                  router.push("/claude");
                }}
              >
                <MessagesSquare className="size-4" aria-hidden />
                Ask Claude about it
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setChoosing("file")}>
                <Clapperboard className="size-4" aria-hidden />
                Choose the file
              </button>
            </span>
          )}
          <button type="submit" className={cn("btn btn-primary ml-auto", wanted?.kind === "elsewhere" && "hidden")} disabled={blocked || busy !== null}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
            {busy ?? "Study them"}
          </button>
        </div>
      </form>
      {error && (
        <p role="alert" className="mt-3 text-[14px] break-words text-alert">
          {error}
        </p>
      )}
      <div className={cn("mt-4 flex flex-wrap items-center gap-2", (!small || text) && "border-t border-rule pt-4")}>
        {!small && <span className="text-[13px] text-graphite">Try</span>}
        {(small ? [] : IDEAS).map((idea) => (
          <button key={idea.label} type="button" title={idea.words} className="h-8 rounded-full bg-ground px-3 text-[13px] font-medium text-ink hover:bg-hover" onClick={() => setText(idea.words)}>
            {idea.label}
          </button>
        ))}
        <span className={cn("text-[13px] text-graphite", !small && "lg:ml-auto")}>From this computer</span>
        <input ref={files} type="file" multiple accept="image/jpeg,image/png,image/webp,image/avif,image/gif" className="sr-only" tabIndex={-1} aria-label="Pictures to study" onChange={(e) => e.target.files?.length && void add([...e.target.files])} />
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} onClick={() => files.current?.click()}>
          <Images className="size-4" aria-hidden />
          Pictures
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} onClick={() => setChoosing("folder")}>
          <FolderOpen className="size-4" aria-hidden />
          A folder
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} onClick={() => setChoosing("file")}>
          <Clapperboard className="size-4" aria-hidden />
          A video
        </button>
      </div>
      <p className="mt-3 text-[13px] text-graphite">Claude sees small copies of the pictures, with their titles and channels, and of a video what is said in it as text, on your Claude plan. Of a file, its name and place stay here. YouTube&rsquo;s pictures are never stored.</p>
      {choosing && (
        <FromComputer
          kind={choosing}
          onClose={() => setChoosing(null)}
          wish={wish}
          onChosen={async (path, most, wanting) => {
            await learn(choosing === "folder" ? { kind: "folder", request: path, limit: most } : { kind: "video_file", request: path, ...(wanting ? { wish: wanting } : {}) });
            setChoosing(null);
            if (wanted?.kind === "elsewhere") setText("");
            toast(choosing === "folder" ? "The folder is being studied." : "The video is being studied.");
            await thumbnails.reload();
          }}
        />
      )}
    </div>
  );
}
