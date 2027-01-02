"use client";

/** A document, read and written in place (#630). What the person is writing is never replaced: when Claude saved the same one meanwhile, they choose. What they did not save is kept for the tab, also while they look at something else. */
import { useEffect, useState } from "react";

import { workspaceApi } from "@/lib/workspace/client";
import { readDraft, writeDraft } from "./drafts";

interface Unsaved {
  base: { version: string; text: string };
  text: string;
  /** Their words while they read what somebody else saved, each time they did, the latest last. */
  aside: string[];
}
const unsaved = (id: string): Unsaved | null => {
  try {
    return JSON.parse(readDraft(id)) as Unsaved;
  } catch {
    return null;
  }
};

export function DocumentEditor({ id, version, text: saved, onSaved, onWriting }: { id: string; version: string; text: string; onSaved: () => void; /** The person writes in it: it is to stay open. */ onWriting?: () => void }) {
  const [kept] = useState(() => unsaved(id));
  const [base, setBase] = useState(kept?.base ?? { version, text: saved });
  const [text, setText] = useState(kept?.text ?? saved);
  const [aside, setAside] = useState<readonly string[]>(kept?.aside ?? []);
  /** The version a save of theirs took the place of, until what is read is newer than that. */
  const [replaced, setReplaced] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const dirty = text !== base.text;
  const newer = version !== base.version && version !== replaced;
  if (replaced !== null && version !== replaced) setReplaced(null);
  // Nothing of the person's is in the way: the newer text is simply shown.
  if (newer && !dirty) {
    setBase({ version, text: saved });
    setText(saved);
  }
  const held = dirty || aside.length > 0;
  useEffect(() => writeDraft(id, held ? JSON.stringify({ base, text, aside: [...aside] } satisfies Unsaved) : ""), [id, held, base, text, aside]);
  useEffect(() => {
    if (!held) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [held]);
  const save = async (over: string) => {
    if (!dirty || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const now = await workspaceApi.write(id, { base: over, text });
      setReplaced(version);
      setBase({ version: now.version, text });
      onSaved();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "It was not saved. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {newer && dirty && (
        <div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-blush px-3 py-2 text-[13.5px]">
          <span className="min-w-0 flex-1 basis-48">This was changed while you were writing. Your words are still here.</span>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => {
            setAside((kept) => [...kept.filter((t) => t !== text), text]);
            setBase({ version, text: saved });
            setText(saved);
          }}>Show the other</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save(version)}>Save mine over it</button>
        </div>
      )}
      {aside.length > 0 && !(newer && dirty) && (
        <div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-blush px-3 py-2 text-[13.5px]">
          <span className="min-w-0 flex-1 basis-48">{aside.length === 1 ? "This is the other text. Yours is kept." : `This is another text. ${aside.length} of yours are kept.`}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAside(aside.slice(0, -1))}>{aside.length === 1 ? "Let mine go" : "Let my latest go"}</button>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => {
            // What is shown now goes aside when they wrote in it, behind the others, so none is lost and each comes round.
            setAside([...(dirty ? [text] : []), ...aside.slice(0, -1)]);
            setText(aside.at(-1)!);
          }}>{aside.length === 1 ? "Bring mine back" : "Bring my latest back"}</button>
        </div>
      )}
      <textarea
        aria-label="The document's text"
        className="min-h-80 w-full flex-1 resize-none rounded-lg bg-ground px-4 py-3 text-[15px] leading-relaxed outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-ink)]"
        value={text}
        spellCheck
        onChange={(e) => {
          setText(e.target.value);
          onWriting?.();
        }}
        onKeyDown={(e) => {
          if (e.key !== "s" || !(e.metaKey || e.ctrlKey)) return;
          e.preventDefault();
          void save(base.version);
        }}
      />
      <div className="mt-2 flex min-h-8 items-center gap-3 text-[13px] text-graphite" aria-live="polite">
        <span className="min-w-0 flex-1">{problem ? <span role="alert" className="text-alert">{problem}</span> : dirty ? "Not saved yet." : "Saved. You can write here yourself."}</span>
        {dirty && !newer && (
          <>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setText(base.text)}>Undo my changes</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save(base.version)}>{busy ? "Saving…" : "Save"}</button>
          </>
        )}
      </div>
    </div>
  );
}
