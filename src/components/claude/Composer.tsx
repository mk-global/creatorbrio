"use client";

/**
 * Where the person writes to Claude (#634), at any time, also while it works.
 * Files and things CreatorBrio has go along with the words. Enter sends, Shift
 * and Enter begins a line. What was not sent is kept for the tab.
 */
import { useEffect, useRef, useState, type ClipboardEvent, type Dispatch, type DragEvent, type KeyboardEvent, type SetStateAction } from "react";
import { ArrowUp, Library, Loader2, Paperclip, X } from "lucide-react";

import { SESSION_LIMITS } from "@/lib/claude-session/types";
import { kindWords } from "@/lib/workspace/words";
import { PROJECT_LIMITS } from "@/lib/workspace/projects/types";
import { cn } from "@/lib/utils";
import { PickItem } from "./PickItem";
import { readDraft, writeDraft } from "@/components/workspace/drafts";

export interface Along {
  id: string;
  name: string;
  /** The brand it is for, when it has one. */
  brandId?: string | null;
}
export interface Words {
  text: string;
  files: File[];
  items: Along[];
}

export function Composer({ draft, label, placeholder, disabled = false, large = false, items, onItems, onSend }: {
  /** Names the draft that is kept. */
  draft: string;
  label: string;
  placeholder: string;
  disabled?: boolean;
  large?: boolean;
  items: Along[];
  onItems: Dispatch<SetStateAction<Along[]>>;
  /** Throws when it was not sent: the words stay. */
  onSend: (words: Words) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [over, setOver] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const chooser = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Read once the page is there: the server knows nothing of it.
    const kept = readDraft(draft);
    if (kept) setText(kept);
  }, [draft]);
  const write = (next: string) => {
    setText(next);
    writeDraft(draft, next);
  };
  // What is being sent stays as it is until it was: nothing is added to it that would then be cleared.
  const still = disabled || sending;
  const add = (more: FileList | File[]) => {
    if (still) return;
    const all = [...files, ...more];
    setFiles(all.slice(0, PROJECT_LIMITS.filesAtOnce));
    setProblem(all.length > PROJECT_LIMITS.filesAtOnce ? `At most ${PROJECT_LIMITS.filesAtOnce} files go along with one message.` : null);
  };
  // All of a long paste stays in the field: cutting it would lose words without a sign.
  const tooMuch = text.trim().length - SESSION_LIMITS.message;
  const send = async () => {
    const said = text.trim();
    if (said === "" || tooMuch > 0 || still) return;
    setSending(true);
    setProblem(null);
    try {
      await onSend({ text: said, files, items });
      write("");
      setFiles([]);
      onItems((now) => now.filter((i) => !items.includes(i)));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That did not work. Try again.");
    } finally {
      setSending(false);
      field.current?.focus();
    }
  };
  const chip = "inline-flex max-w-full items-center gap-1.5 rounded-md bg-hover py-1 pr-1 pl-2 text-[13px]";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onDragOver={(e: DragEvent) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        setOver(false);
        if (e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        add(e.dataTransfer.files);
      }}
      // The ring goes around the whole box while its field has the focus.
      data-focus-ring
      className={cn("rounded-[14px] bg-sheet p-2 shadow-[inset_0_0_0_1px_var(--color-field)] focus-within:shadow-[inset_0_0_0_2px_var(--color-ink)]", over && "bg-blush")}
    >
      {(files.length > 0 || items.length > 0) && (
        <ul className="flex flex-wrap gap-1.5 px-1 pt-1 pb-2" aria-label="Goes along with your message">
          {items.map((i) => (
            <li key={i.id} className={chip}>
              <span className="truncate">{kindWords(i.id)}: {i.name}</span>
              <button type="button" className="rounded p-0.5 hover:bg-rule" aria-label={`Leave out ${i.name}`} disabled={sending} onClick={() => onItems(items.filter((x) => x.id !== i.id))}>
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className={chip}>
              <Paperclip className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{f.name || "Pasted picture"}</span>
              <button type="button" className="rounded p-0.5 hover:bg-rule" aria-label={`Leave out ${f.name || "the pasted picture"}`} disabled={sending} onClick={() => setFiles(files.filter((_, n) => n !== i))}>
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={field}
        className={cn("block max-h-56 w-full resize-none rounded-lg bg-transparent px-2.5 py-2 text-[15px] leading-relaxed outline-none placeholder:text-placeholder", large ? "min-h-24" : "min-h-14")}
        style={{ fieldSizing: "content" } as React.CSSProperties}
        rows={large ? 3 : 2}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        readOnly={sending}
        onChange={(e) => write(e.target.value)}
        onPaste={(e: ClipboardEvent) => {
          if (e.clipboardData.files.length === 0) return;
          e.preventDefault();
          add(e.clipboardData.files);
        }}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          void send();
        }}
      />
      <div className="flex items-center gap-1 pt-1">
        <input ref={chooser} type="file" multiple hidden aria-hidden="true" tabIndex={-1} data-add-files onChange={(e) => {
          if (e.target.files) add(e.target.files);
          e.target.value = "";
        }} />
        <button type="button" className="btn btn-ghost btn-sm" disabled={still} onClick={() => chooser.current?.click()}>
          <Paperclip className="size-4" aria-hidden="true" /> <span className="max-[380px]:sr-only">Add files</span>
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={still} onClick={() => setPicking(true)}>
          <Library className="size-4" aria-hidden="true" /> <span className="max-[380px]:sr-only">From CreatorBrio</span>
        </button>
        <button type="submit" className={cn("btn btn-icon btn-sm ml-auto", large ? "btn-create" : "btn-primary")} disabled={text.trim() === "" || tooMuch > 0 || still} aria-label={sending ? "Sending" : "Send"}>
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <ArrowUp className="size-4" aria-hidden="true" />}
        </button>
      </div>
      {tooMuch > 0 && <p role="alert" className="px-2 pt-1 pb-1 text-[13px] text-alert">This is {tooMuch.toLocaleString("en-US")} {tooMuch === 1 ? "character" : "characters"} too long for one message. Shorten it, send it in parts, or add it as a file.</p>}
      {problem && <p role="alert" className="px-2 pt-1 pb-1 text-[13px] text-alert">{problem}</p>}
      <PickItem open={picking} onOpenChange={setPicking} onPick={(i) => onItems([...items.filter((x) => x.id !== i.id), i].slice(-PROJECT_LIMITS.itemsAtOnce))} />
    </form>
  );
}
