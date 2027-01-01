"use client";

/** The work of a conversation beside it (#634): the piece that is open, everything made or brought in, the files, and Claude's own notes. */
import { useCallback, useEffect, useState } from "react";
import { Download, Loader2, MessageSquarePlus } from "lucide-react";

import { editedPhrase } from "@/lib/relative-time";
import { pictureUrl } from "@/lib/workspace/client";
import { claudeApi } from "@/lib/workspace/projects/client";
import { KIND_WORDS } from "@/lib/workspace/words";
import type { ProjectFile, ProjectView, ProjectWork } from "@/lib/workspace/projects/types";
import { cn } from "@/lib/utils";
import { saveBlob } from "@/components/studio/ExportDownloads";
import { ItemPane } from "@/components/workspace/ItemPane";

/** So many files are listed, the newest. */
const SHOWN = 40;
const size = (bytes: number) => (bytes < 1024 ** 2 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

function Thumb({ work }: { work: ProjectWork }) {
  const [broken, setBroken] = useState(false);
  if (!work.drawn || work.version === null || broken) return <span className="flex h-full items-center justify-center px-2 text-center text-[12px] text-graphite">{KIND_WORDS[work.kind]}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- drawn by this app for this page
  return <img src={pictureUrl(work.id, work.version)} alt="" loading="lazy" className="h-full w-full object-contain" onError={() => setBroken(true)} />;
}

export function WorkPanel({ view, chosen, onChoose, onAsk, onLeaveOut }: { view: ProjectView; chosen: string | null; onChoose: (id: string) => void; onAsk: (item: { id: string; name: string }) => void; onLeaveOut: (item: ProjectWork) => void }) {
  const [work, setWork] = useState<ProjectWork[] | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [turn, setTurn] = useState(0);
  const again = useCallback(() => setTurn((t) => t + 1), []);
  // What was saved is read again when something was, when Claude rests, and when the person comes back from an editor.
  const saves = view.activity.findLast((a) => a.kind === "changed")?.at ?? "";
  const { id, working, items } = view;
  useEffect(() => {
    const ended = new AbortController();
    void Promise.all([claudeApi.items(id, ended.signal), claudeApi.files(id, ended.signal)]).then(
      ([w, f]) => {
        setWork(w);
        setFiles(f);
      },
      () => undefined // The conversation says when the app does not answer.
    );
    return () => ended.abort();
  }, [id, saves, working, items.length, turn]);
  useEffect(() => {
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [again]);

  const open = chosen ?? work?.find((w) => w.version !== null)?.id ?? null;
  const known = work?.find((w) => w.id === open);
  if (work === null) return <p className="p-6 text-graphite" aria-busy="true">Reading the work…</p>;
  const nothing = work.length === 0 && open === null;
  return (
    <div className="flex min-h-full flex-col gap-6 p-4 sm:p-6">
      {nothing && files.length === 0 && view.notes === "" && (
        <div className="m-auto max-w-[36ch] py-16 text-center">
          <p className="type-section">The work appears here</p>
          <p className="mt-2 text-graphite">What Claude makes is saved in CreatorBrio and shown here as it grows. You can open it, change it yourself and go back to any version.</p>
        </div>
      )}
      {open && (known === undefined || known.version !== null ? <ItemPane key={open} id={open} version={known?.version ?? null} actions={(item) => <AskAbout onClick={() => onAsk({ id: item.id, name: item.name })} />} onChanged={again} onWriting={() => onChoose(open)} /> : <p className="text-graphite">“{known.name}” is not in CreatorBrio any more.</p>)}
      {(work.length > 1 || (work.length === 1 && open !== work[0].id)) && (
        <section aria-labelledby="all-work">
          <h3 id="all-work" className="text-[14px] font-semibold">In this conversation</h3>
          <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-3">
            {work.map((w) => (
              <li key={w.id} className="min-w-0">
                <button type="button" aria-pressed={w.id === open} onClick={() => onChoose(w.id)} className="block w-full rounded-lg text-left">
                  <span className={cn("block h-24 overflow-hidden rounded-lg bg-ground p-1", w.id === open ? "shadow-[inset_0_0_0_2px_var(--color-crop)]" : "shadow-[inset_0_0_0_1px_var(--color-rule)]")}>
                    <Thumb key={w.version} work={w} />
                  </span>
                  <span className="mt-1.5 line-clamp-2 text-[13.5px] leading-snug font-semibold break-words">{w.name}</span>
                  <span className="block text-[12.5px] text-graphite">{w.version === null ? "Not there any more" : `${KIND_WORDS[w.kind]}${w.how === "given" ? ", brought in" : ""}`}</span>
                </button>
                <button type="button" className="text-[12.5px] text-graphite underline-offset-4 hover:underline" aria-label={`Take ${w.name} out of this conversation`} onClick={() => onLeaveOut(w)}>Take out</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {files.length > 0 && <Files id={id} files={files} />}
      {view.notes && (
        <details className="text-[13.5px]">
          <summary className="cursor-pointer font-semibold">Claude’s notes on this</summary>
          <p className="mt-1 text-graphite">What Claude keeps so it can go on later. Ask it to change anything that is wrong.</p>
          <p className="mt-2 rounded-lg bg-ground px-3 py-2 break-words whitespace-pre-wrap">{view.notes}</p>
        </details>
      )}
    </div>
  );
}

function Files({ id, files }: { id: string; files: readonly ProjectFile[] }) {
  const [loading, setLoading] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const download = async (name: string) => {
    setLoading(name);
    setProblem(null);
    try {
      saveBlob(await claudeApi.file(id, name), name.split("/").pop()!);
    } catch (error) {
      setProblem(`“${name}” was not downloaded. ${error instanceof Error ? error.message : "Try again."}`);
    } finally {
      setLoading(null);
    }
  };
  return (
    <section aria-labelledby="files">
      <h3 id="files" className="text-[14px] font-semibold">Files</h3>
      <p className="mt-1 text-[13px] text-graphite">Copies for this conversation. Claude works with them and can change them.</p>
      <ul className="mt-2 divide-y divide-rule text-[13.5px]">
        {files.slice(0, SHOWN).map((f) => (
          <li key={f.name} className="flex items-center gap-2 py-2">
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline" aria-label={`Download ${f.name}`} disabled={loading !== null} onClick={() => void download(f.name)}>
              {loading === f.name ? <Loader2 className="size-3.5 shrink-0 animate-spin text-graphite" aria-hidden="true" /> : <Download className="size-3.5 shrink-0 text-graphite" aria-hidden="true" />}
              <span className="truncate">{f.name}</span>
            </button>
            <span className="num shrink-0 text-[12.5px] text-graphite">{size(f.bytes)}, {editedPhrase(f.at)}</span>
          </li>
        ))}
      </ul>
      {files.length > SHOWN && <p className="mt-2 text-[13px] text-graphite">The newest {SHOWN} are shown. Ask Claude about the others.</p>}
      {problem && <p role="alert" className="mt-2 text-[13px] text-alert">{problem}</p>}
    </section>
  );
}

const AskAbout = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="btn btn-ghost btn-sm" onClick={onClick}>
    <MessageSquarePlus className="size-4" aria-hidden="true" /> Ask about this
  </button>
);
