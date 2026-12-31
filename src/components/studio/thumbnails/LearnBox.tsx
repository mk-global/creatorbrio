"use client";

/**
 * What to learn from (#609): one box for addresses and for words, and the
 * pictures, folders and videos of this computer. What was understood is said
 * before anything is sent.
 */
import { useRef, useState, type ReactNode } from "react";
import { Clapperboard, FolderOpen, Images, Loader2, Sparkles } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { cn } from "@/lib/utils";
import { StudioApiError } from "@/lib/video/studio/api";
import type { SourceAsk } from "@/lib/video/studio/thumbnails";
import { channelSaid, wantedOf, youtubeChannel } from "@/lib/video/thumbnails/address";
import { LIMITS } from "@/lib/video/thumbnails/types";
import { FolderChooser } from "../library/FolderChooser";
import { Modal, ModalFooter } from "../library/Modal";
import { problemOf } from "../motion/useMotion";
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
  const [text, setText] = useState("");
  const [limit, setLimit] = useState<number>(LIMITS.usual);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<"folder" | "file" | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const wanted = wantedOf(text);
  const many = wanted?.kind === "channels" || wanted?.kind === "research";
  const youtube = thumbnails.library?.youtube ?? false;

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
      if (wanted?.kind === "videos") await learn({ kind: "videos", addresses: wanted.addresses });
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

  let said: ReactNode = "Paste the address of a video or a channel, or say in words what to look for.";
  if (wanted?.kind === "videos") said = `${wanted.addresses.length === 1 ? "One video" : `${wanted.addresses.length} videos`}: each thumbnail is studied together with its title.`;
  else if (wanted?.kind === "channels") said = `${wanted.addresses.map((a) => channelSaid(youtubeChannel(a)!)).join(", ")}: ${youtube ? "its newest videos, from YouTube's own list." : "the videos a web search finds, which is not the whole channel. A free YouTube key gives its whole list; see Settings."}`;
  else if (wanted?.kind === "research") said = "Claude searches the web for channels and videos that fit, and studies their thumbnails.";
  else if (wanted?.kind === "unknown") said = `This is not the address of a YouTube video or channel: ${wanted.address}`;

  return (
    <div className={cn("panel mt-7 p-5", !small && "sm:p-6")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (wanted && wanted.kind !== "unknown" && !busy) void send();
        }}
      >
        <label htmlFor="learn-from" className={cn("block font-semibold text-ink", small ? "text-[15px]" : "text-[17px]")}>
          {small ? "Learn from more" : "What should it learn from?"}
        </label>
        <textarea
          id="learn-from"
          rows={small && !text ? 1 : 3}
          maxLength={wanted?.kind === "research" ? LIMITS.request : 40_000}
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
          <button type="submit" className="btn btn-primary ml-auto" disabled={!wanted || wanted.kind === "unknown" || busy !== null}>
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
      <p className="mt-3 text-[13px] text-graphite">Claude sees small copies of the pictures, with their titles and channels, on your Claude plan. Of a file, its name and place stay here. YouTube&rsquo;s pictures are never stored.</p>
      {choosing && (
        <FromComputer
          kind={choosing}
          onClose={() => setChoosing(null)}
          onChosen={async (path, most) => {
            await learn(choosing === "folder" ? { kind: "folder", request: path, limit: most } : { kind: "video_file", request: path });
            setChoosing(null);
            toast(choosing === "folder" ? "The folder is being studied." : "The video is being studied.");
            await thumbnails.reload();
          }}
        />
      )}
    </div>
  );
}

function FromComputer({ kind, onClose, onChosen }: { kind: "folder" | "file"; onClose: () => void; onChosen: (path: string, limit: number) => Promise<void> }) {
  const [path, setPath] = useState("");
  const [limit, setLimit] = useState<number>(LIMITS.perRequest);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setSending(true);
    setError(null);
    try {
      await onChosen(path, limit);
    } catch (e) {
      setError(problemOf(e));
      setSending(false);
    }
  };
  return (
    <Modal
      title={kind === "folder" ? "Study a folder of pictures" : "Study a video's picture"}
      description={kind === "folder" ? "Every picture in the folder and in the folders inside it, five levels deep. CreatorBrio keeps a copy of each; your files are not changed." : "If a cover is stored with the video, that is studied. If not, a few of its frames are, and they are called frames: a frame is not a thumbnail anyone made."}
      onClose={onClose}
    >
      <div className="mt-4">
        <FolderChooser kind={kind} chosen={path} onChoose={setPath} />
      </div>
      {kind === "folder" && (
        <label className="mt-4 flex items-center gap-2 text-[14px] text-graphite">
          Up to
          <Choice label="How many pictures" value={String(limit)} onChange={(v) => setLimit(Number(v))} options={LIMITS.choices.map((n) => [String(n), `${n} pictures`])} />
        </label>
      )}
      <p className="mt-4 text-[13px] text-graphite">Small copies of the pictures go to Claude on your plan. Their names and places stay on this computer.</p>
      <ModalFooter error={error} onCancel={onClose}>
        <button type="button" className="btn btn-primary" disabled={!path || sending} onClick={() => void send()}>
          {sending && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Study it
        </button>
      </ModalFooter>
    </Modal>
  );
}
