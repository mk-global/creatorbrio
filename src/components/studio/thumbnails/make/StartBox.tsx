"use client";

/** Where a thumbnail begins (#614): what the video is about in the person's words, and whatever they have for it. */
import { useRef, useState } from "react";
import { Clapperboard, FileText, Images, Library, Loader2, Shapes, Sparkles, Video, X } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { Menu } from "@/components/app/Menu";
import { cn } from "@/lib/utils";
import type { Begin, MakingCalls } from "@/lib/video/studio/making";
import { MAKE_LIMITS, type DesignTemplate, type Project } from "@/lib/video/thumbnails/make/project";
import type { Pattern } from "@/lib/video/thumbnails/types";
import { FolderChooser, PlaceField } from "../../library/FolderChooser";
import { Modal, ModalFooter } from "../../library/Modal";
import { problemOf } from "../../motion/useMotion";
import { useStudioApi } from "../../workspace";
import { Choice } from "../parts";
import { nextTry } from "./begun";

/** One thing to begin from beside the words, as it is named on the page. */
interface Given {
  key: "video" | "productionId" | "collectionId" | "templateId" | "patternId" | "rework";
  value: string;
  name: string;
}
const EXAMPLES = ["Why the smartest person in the room keeps losing", "How a zip knows which teeth fit", "A founder with nine days of money left"];

export interface StartBoxProps {
  calls: MakingCalls;
  templates: readonly DesignTemplate[];
  /** A pattern the person came here with. */
  pattern: Pattern | null;
  /** A template chosen below the form: a new object at every choice. */
  chosen: { template: DesignTemplate } | null;
  onBegun: (project: Project) => void;
}

export function StartBox({ calls, templates, pattern, chosen, onBegun }: StartBoxProps) {
  const api = useStudioApi();
  const { brands, selectedBrandId } = useApp();
  const [words, setWords] = useState("");
  const [title, setTitle] = useState("");
  const [locked, setLocked] = useState(false);
  const [script, setScript] = useState<string | null>(null);
  const [brandId, setBrandId] = useState<string | null>(null);
  const [given, setGiven] = useState<Given[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [rework, setRework] = useState<File | null>(null);
  const [count, setCount] = useState(String(MAKE_LIMITS.usual));
  const [choosing, setChoosing] = useState<"video" | "production" | "collection" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pictures = useRef<HTMLInputElement>(null);
  const old = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLInputElement>(null);
  /** The project a try that failed had begun, and what it was sent: while it holds nothing the next try goes on with it, so none is left empty at every try. */
  const begun = useRef<{ id: string; ask: string; files: Set<File>; rework: File | null } | null>(null);
  const has = (key: Given["key"]) => given.find((g) => g.key === key)?.value;
  const put = (g: Given) => setGiven((all) => [...all.filter((o) => o.key !== g.key && !(["video", "productionId"].includes(g.key) && ["video", "productionId"].includes(o.key))), g]);
  const brand = brandId ?? selectedBrandId ?? "";
  // What is chosen outside the form is put into it, and nothing that was typed or added is lost.
  const [taken, setTaken] = useState<{ pattern?: string; chosen: StartBoxProps["chosen"] }>({ chosen: null });
  if (taken.pattern !== pattern?.id || taken.chosen !== chosen) {
    setTaken({ pattern: pattern?.id, chosen });
    if (pattern && taken.pattern !== pattern.id) put({ key: "patternId", value: pattern.id, name: pattern.name });
    if (chosen && taken.chosen !== chosen) put({ key: "templateId", value: chosen.template.id, name: chosen.template.name });
  }
  const ready = Boolean(words.trim() || title.trim() || script?.trim() || has("video") || has("productionId") || rework || files.length > 0);

  const begin = async (make: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const ask: Begin = { words: words.trim(), title: title.trim(), titleLocked: locked && title.trim() !== "", ...(script?.trim() ? { script } : {}), ...(brand ? { brandId: brand } : { brandId: null }) };
      for (const g of given) if (g.key === "patternId") ask.patternIds = [g.value];
        else if (g.key !== "rework") ask[g.key] = g.value;
      let at = begun.current;
      let project = at ? await calls.read(at.id).catch(() => null) : null;
      const next = nextTry(project, {
        takenBack: at !== null && (at.ask !== JSON.stringify(ask) || [...at.files].some((f) => !files.includes(f)) || (at.rework !== null && at.rework !== rework)),
        added: at !== null && (files.some((f) => !at!.files.has(f)) || at.rework !== rework),
      });
      // Its answer was lost on the way: what was made of it is looked at, and nothing is asked twice.
      if (next === "open") return onBegun(project!);
      if (!project || !at || next !== "go_on") {
        if (next === "replace") await calls.forget(at!.id).catch(() => undefined);
        project = await calls.begin(ask);
        at = begun.current = { id: project.id, ask: JSON.stringify(ask), files: new Set(), rework: null };
      }
      for (const file of files.filter((f) => !at.files.has(f))) {
        project = (await calls.upload(project.id, file)).project;
        at.files.add(file);
      }
      if (rework && at.rework !== rework) {
        const { asset } = await calls.upload(project.id, rework);
        project = await calls.edit(project.id, { rework: asset.id });
        at.rework = rework;
      }
      project = make ? await calls.work(project.id, { action: "make", count: Number(count) }) : await calls.addConcept(project.id, has("templateId"));
      onBegun(project);
    } catch (e) {
      setError(problemOf(e));
      setBusy(false);
    }
  };
  const readText = async (file: File | undefined) => {
    if (!file) return;
    const said = (await file.text()).slice(0, MAKE_LIMITS.script);
    if (said.includes("\u0000")) setError("This file holds no plain text. Paste the script instead.");
    else setScript(said);
    if (text.current) text.current.value = "";
  };

  return (
    <div className="panel mt-6 p-5 sm:p-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void begin(true);
        }}
      >
        <label htmlFor="make-about" className="block text-[17px] font-semibold text-ink">
          What is the video about?
        </label>
        <textarea id="make-about" rows={3} maxLength={MAKE_LIMITS.words} value={words} onChange={(e) => setWords(e.target.value)} placeholder={`${EXAMPLES[1]}. Say what makes it interesting, or anything you want to see.`} className="field mt-2" />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input aria-label="Title, if you have one" value={title} maxLength={MAKE_LIMITS.title} onChange={(e) => setTitle(e.target.value)} placeholder="Title, if you have one" className="field !h-11 min-w-0 flex-1 basis-[280px]" />
          {title.trim() && (
            <label className="flex cursor-pointer items-center gap-2 text-[14px] text-ink">
              <input type="checkbox" checked={locked} onChange={(e) => setLocked(e.target.checked)} className="size-4 accent-[var(--color-ink)]" />
              It is decided
            </label>
          )}
        </div>
        {script !== null && (
          <label className="mt-3 block text-[14px] text-graphite">
            The script
            <textarea rows={5} maxLength={MAKE_LIMITS.script} value={script} onChange={(e) => setScript(e.target.value)} placeholder="Paste it here" className="field mt-1 !text-[14px]" />
          </label>
        )}
        {(given.length > 0 || files.length > 0 || rework) && (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="To begin from">
            {given.map((g) => (
              <Item key={g.key} name={`${{ video: "Video", productionId: "Video", collectionId: "Footage of", templateId: "Template", patternId: "Using", rework: "" }[g.key]} ${g.name}`} onRemove={() => setGiven(given.filter((o) => o !== g))} />
            ))}
            {files.map((f, i) => (
              <Item key={`${f.name}${i}`} name={f.name} onRemove={() => setFiles(files.filter((o) => o !== f))} />
            ))}
            {rework && <Item name={`Make better: ${rework.name}`} onRemove={() => setRework(null)} />}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Menu
            align="start"
            label="Add what you have"
            width={340}
            trigger={<>Add what you have</>}
            triggerClassName="btn btn-quiet"
            items={[
              { label: "Pictures", hint: "Photographs, illustrations, screenshots", icon: <Images className="size-4" />, onSelect: () => pictures.current?.click() },
              { label: "A video made here", hint: "Its script and its footage are known already", icon: <Clapperboard className="size-4" />, onSelect: () => setChoosing("production") },
              { label: "A video on this computer", icon: <Video className="size-4" />, onSelect: () => setChoosing("video") },
              { label: "Script, pasted", icon: <FileText className="size-4" />, onSelect: () => setScript(script ?? "") },
              { label: "Script, from a file", hint: "Plain text, Markdown or subtitles", icon: <FileText className="size-4" />, onSelect: () => text.current?.click() },
              { label: "Footage of your media library", hint: "Moments are looked for in it", icon: <Library className="size-4" />, onSelect: () => setChoosing("collection") },
              { label: "A thumbnail to make better", icon: <Sparkles className="size-4" />, onSelect: () => old.current?.click() },
              ...templates.slice(0, 6).map((t) => ({ id: t.id, label: `Template: ${t.name}`, icon: <Shapes className="size-4" />, onSelect: () => put({ key: "templateId", value: t.id, name: t.name }) })),
            ]}
          />
          <Choice label="Brand" value={brand} onChange={setBrandId} options={brands.map((b) => [b.id, b.name || "Your brand"])} all="No brand" />
          <Choice label="How many concepts" value={count} onChange={setCount} options={Array.from({ length: MAKE_LIMITS.most }, (_, i) => [String(i + 1), i === 0 ? "1 concept" : `${i + 1} concepts`])} />
          <button type="submit" className="btn btn-primary ml-auto" disabled={!ready || busy}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
            {busy ? "Starting" : "Make thumbnails"}
          </button>
        </div>
        <p className={cn("mt-3 text-[13.5px]", error ? "text-alert" : "text-graphite")} role={error ? "alert" : undefined}>
          {error ?? (
            <>
              You get different reasons to click, each with titles, ready to change. What you give goes to Claude as text and small pictures, with the names of your pictures and video, and the brand&apos;s logo and audience.{" "}
              <button type="button" className="font-medium text-ink underline underline-offset-4" disabled={busy} onClick={() => void begin(false)}>
                {has("templateId") ? "Or open the template and do it yourself" : "Or begin with an empty picture"}
              </button>
            </>
          )}
        </p>
        <input ref={pictures} type="file" multiple accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-label="Pictures" onChange={(e) => (setFiles([...files, ...(e.target.files ?? [])].slice(0, MAKE_LIMITS.given)), (e.target.value = ""))} />
        <input ref={old} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} aria-label="A thumbnail to make better" onChange={(e) => (setRework(e.target.files?.[0] ?? null), (e.target.value = ""))} />
        <input ref={text} type="file" accept=".txt,.md,.markdown,.srt,.vtt,text/plain,text/markdown" className="sr-only" tabIndex={-1} aria-label="Script" onChange={(e) => void readText(e.target.files?.[0])} />
      </form>
      {choosing === "video" && <VideoDialog onClose={() => setChoosing(null)} onChoose={(path) => (put({ key: "video", value: path, name: path.split("/").at(-1)! }), setChoosing(null))} />}
      {choosing === "production" && <ListDialog title="Which video?" empty="No video was made here yet." load={async () => (await api.listProductions()).flatMap((p) => (p.status === "ok" ? [{ id: p.productionId, name: p.name }] : []))} onClose={() => setChoosing(null)} onChoose={(p) => (put({ key: "productionId", value: p.id, name: p.name }), setChoosing(null))} />}
      {choosing === "collection" && <ListDialog title="Which footage?" empty="Your media library has no collection yet." load={async () => (await api.listCollections()).map((c) => ({ id: c.id, name: c.title }))} onClose={() => setChoosing(null)} onChoose={(c) => (put({ key: "collectionId", value: c.id, name: c.name }), setChoosing(null))} />}
    </div>
  );
}

function Item({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <li className="inline-flex h-8 max-w-full items-center gap-1 rounded-full bg-hover pr-1 pl-3 text-[13px] text-ink">
      <span className="truncate">{name}</span>
      <button type="button" className="grid size-6 shrink-0 place-items-center rounded-full hover:bg-sheet" aria-label={`Remove ${name}`} onClick={onRemove}>
        <X className="size-3.5" aria-hidden />
      </button>
    </li>
  );
}

function VideoDialog({ onClose, onChoose }: { onClose: () => void; onChoose: (path: string) => void }) {
  const [path, setPath] = useState("");
  return (
    <Modal title="Choose the video" description="It stays where it is. It is looked through on this computer; small pictures of it, what is said in it as text, and its file name go to Claude." onClose={onClose}>
      <div className="mt-4">
        <FolderChooser kind="file" chosen={path} onChoose={setPath} />
      </div>
      <PlaceField value={path} onChange={setPath} example="/Users/Shared/my-video.mp4" />
      <ModalFooter error={null} onCancel={onClose}>
        <button type="button" className="btn btn-primary" disabled={!path.trim().startsWith("/")} onClick={() => onChoose(path.trim())}>
          Use this video
        </button>
      </ModalFooter>
    </Modal>
  );
}

interface Listed {
  id: string;
  name: string;
}
function ListDialog({ title, empty, load, onClose, onChoose }: { title: string; empty: string; load: () => Promise<Listed[]>; onClose: () => void; onChoose: (item: Listed) => void }) {
  const [items, setItems] = useState<Listed[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const asked = useRef(false);
  const start = (el: HTMLDivElement | null) => {
    if (!el || asked.current) return;
    asked.current = true;
    load().then(setItems, (e: unknown) => setError(problemOf(e)));
  };
  const found = items?.filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Modal title={title} onClose={onClose} width={560}>
      <div ref={start} className="mt-4">
        {(items?.length ?? 0) > 8 && <input aria-label="Search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="field mb-2" />}
        {!found && !error && <Loader2 className="size-5 animate-spin text-graphite" aria-label="Loading" />}
        {(error || found?.length === 0) && <p className="text-[14px] text-graphite">{error ?? (items?.length ? "None has these words." : empty)}</p>}
        <ul className="max-h-[50dvh] overflow-y-auto">
          {found?.map((i) => (
            <li key={i.id}>
              <button type="button" className="w-full rounded-[8px] px-3 py-2.5 text-left text-[15px] text-ink hover:bg-hover" onClick={() => onChoose(i)}>
                {i.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
