"use client";

/** A document, read and written in place (#634). What the person is writing is never replaced: when Claude saved the same one meanwhile, they choose. */
import { useEffect, useState } from "react";

import { claudeApi } from "@/lib/workspace/projects/client";

export function DocumentEditor({ id, version, text: saved, onSaved }: { id: string; version: string; text: string; onSaved: () => void }) {
  const [base, setBase] = useState({ version, text: saved });
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const dirty = text !== base.text;
  const newer = version !== base.version;
  // Nothing of the person's is in the way: the newer text is simply shown.
  if (newer && !dirty) {
    setBase({ version, text: saved });
    setText(saved);
  }
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const save = async (over: string) => {
    if (!dirty || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const now = await claudeApi.write(id, { base: over, text });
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
            setBase({ version, text: saved });
            setText(saved);
          }}>Show the other</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save(version)}>Save mine over it</button>
        </div>
      )}
      <textarea
        aria-label="The document's text"
        className="min-h-80 w-full flex-1 resize-none rounded-lg bg-ground px-4 py-3 text-[15px] leading-relaxed outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-ink)]"
        value={text}
        spellCheck
        onChange={(e) => setText(e.target.value)}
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
