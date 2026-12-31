"use client";

/**
 * One video's thumbnails and titles (#614): its concepts beside each other,
 * the chosen one to work on, by hand or in words, and what it will look like
 * among others.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Bookmark, Copy, Download, Eye, Loader2, MoreHorizontal, Redo2, Trash2, Undo2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { Menu } from "@/components/app/Menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import type { TakePicture } from "@/lib/video/studio/making";
import type { Design, Layer, PictureLayer } from "@/lib/video/thumbnails/make/design";
import { sizeWords } from "@/lib/video/thumbnails/make/measure";
import { after, before, MAKE_LIMITS, type Asset, type Concept } from "@/lib/video/thumbnails/make/project";
import type { ThumbnailReference } from "@/lib/video/thumbnails/types";
import { problemOf } from "../../motion/useMotion";
import { SectionPage } from "../../StudioNav";
import { BackLink, Choice } from "../parts";
import { AskBox } from "./AskBox";
import { Canvas } from "./Canvas";
import { ConceptStrip, Unmade } from "./ConceptStrip";
import { DownloadDialog } from "./DownloadDialog";
import { addLayer, setLayer } from "./edit";
import { FeedPreview } from "./FeedPreview";
import { HistoryPanel } from "./HistoryPanel";
import { MoreIdeas, NameDialog } from "./dialogs";
import { PartsPanel } from "./PartsPanel";
import { PictureDialog } from "./PictureDialog";
import { TitlesPanel } from "./TitlesPanel";
import { useProject, working } from "./useProject";
import { WorkLine } from "./WorkLine";

const PANELS = [
  ["parts", "Parts"],
  ["title", "Title"],
  ["versions", "Versions"],
] as const;
type Panel = (typeof PANELS)[number][0];

export function ProjectPage({ id, cuts, makes, references, onBack }: { id: string; cuts: boolean; makes: boolean; references: readonly ThumbnailReference[]; onBack: () => void }) {
  const desk = useProject(id);
  const { project, designOf, edit, change, act, saving } = desk;
  const { brands, toast, reload: reloadBrands } = useApp();
  const [picked, setPicked] = useState<string | null>(null);
  const [part, setPart] = useState<string | null>(null);
  const [also, setAlso] = useState<ReadonlySet<string>>(new Set());
  const [panel, setPanel] = useState<Panel>("parts");
  const [open, setOpen] = useState<"feed" | "download" | "ideas" | "picture" | "replace" | "template" | "remove" | null>(null);
  const root = useRef<ShadowRoot | null>(null);
  /** Words to measure once they are drawn: made as large as their place takes, or only smaller when they no longer fit. */
  const [fit, setFit] = useState<{ id: string; fill: boolean } | null>(null);

  const concept = project?.concepts.find((c) => c.id === picked) ?? project?.concepts.find((c) => c.current) ?? project?.concepts[0] ?? null;
  const design = concept ? designOf(concept) : null;
  const busy = working(project) || desk.busy;
  const making = project?.work?.state === "running";

  const save = useCallback((next: Design, said: string) => concept && edit(concept.id, next, said), [concept, edit]);
  const onRoot = useCallback((r: ShadowRoot) => void (root.current = r), []);
  // Measured where they are drawn, once the words are there in their new form.
  useEffect(() => {
    if (!fit || !design || !root.current) return;
    const layer = design.layers.find((l) => l.id === fit.id);
    if (layer?.kind === "text" && layer.text.trim()) {
      const [sized] = sizeWords(root.current, [{ id: layer.id, size: layer.size, broken: layer.text.includes("\n"), may: true }], fit.fill);
      if (sized && sized.size !== layer.size)
        save(
          setLayer(design, layer.id, (l) => ({ ...l, size: sized.size }) as Layer),
          fit.fill ? `Made "${layer.name}" fill its space` : `Changed "${layer.name}"`
        );
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one measuring for one change
    setFit(null);
  }, [fit, design, save]);

  const undo = useCallback((action: "undo" | "redo") => concept && void change(concept.id, { action }), [change, concept]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || (e.target as HTMLElement).closest?.("input:not([type=range]):not([type=color]),textarea,[role=dialog]")) return;
      e.preventDefault();
      undo(e.shiftKey ? "redo" : "undo");
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [undo]);

  const choose = (p: string | null, more = false) => {
    if (more && part && p && p !== part) return setAlso(new Set(also.has(p) ? [...also].filter((o) => o !== p) : [...also, p]));
    setAlso(new Set());
    setPart(p);
  };

  const back = <BackLink onClick={onBack}>Thumbnails</BackLink>;
  if (!project)
    return (
      <SectionPage>
        {back}
        <p role="status" className="mt-6 flex items-center gap-2 text-[15px] text-graphite">
          {desk.error ?? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Opening it…
            </>
          )}
        </p>
      </SectionPage>
    );

  const added = async (work: () => Promise<Asset | null>) => {
    try {
      return await work();
    } catch (e) {
      toast(problemOf(e));
      return null;
    }
  };
  const upload = (files: File[]) =>
    added(async () => {
      let last: Asset | null = null;
      for (const file of files.slice(0, MAKE_LIMITS.given)) await act(async (c) => ((last = (await c.upload(id, file)).asset), c.read(id)));
      return last;
    });
  const take = (what: TakePicture) =>
    added(async () => {
      let asset: Asset | null = null;
      await act(async (c) => {
        const answer = await c.take(id, what);
        asset = answer.asset;
        return answer;
      });
      return asset;
    });
  const place = (asset: Asset) => {
    const replacing = open === "replace" ? part : null;
    setOpen(null);
    if (!design) return;
    if (replacing) return save(setLayer(design, replacing, (l) => ({ ...(l as PictureLayer), picture: asset.id, wanted: undefined, fit: asset.kind === "cut" ? "contain" : (l as PictureLayer).fit })), "Put in another picture");
    const shape = asset.width / asset.height;
    const h = 80;
    const w = Math.min(90, (h * shape * 9) / 16);
    const next = addLayer(design, { kind: "picture", name: asset.name.slice(0, 40), x: 50 - w / 2, y: 100 - h, w, h, picture: asset.id, fit: "contain", zoom: 1, at: [50, 50] } as Omit<PictureLayer, "id">);
    if (!next) return;
    save(next.design, "Added a picture");
    choose(next.id);
  };
  const cut = async () => {
    const layer = design?.layers.find((l) => l.id === part);
    if (layer?.kind !== "picture" || !layer.picture || !design) return;
    const asset = await take({ from: layer.picture, cut: true });
    if (!asset) return;
    save(
      setLayer(design, layer.id, (l) => ({ ...(l as PictureLayer), picture: asset.id, fit: "contain", zoom: 1, at: [50, 50], fade: undefined, round: undefined })),
      "Cut out the subject"
    );
  };
  /** What is taken from the stored design waits for what was just changed; where that cannot be saved, nothing is taken. */
  const stored = async (take: () => Promise<unknown>) => {
    if (await desk.saved()) await take();
  };
  const copy = (from: string) =>
    stored(() =>
      act(async (c) => {
        const next = await c.change(id, from, { action: "copy" });
        show(next.concepts.find((o) => !project.concepts.some((p) => p.id === o.id))?.id ?? from);
        return next;
      })
    );
  const brand = brands.find((b) => b.id === project.brandId) ?? null;
  const chosenPart = design?.layers.find((l) => l.id === part) ?? null;
  const show = (c: Concept["id"]) => {
    setPicked(c);
    choose(null);
  };

  return (
    <SectionPage>
      {back}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <input
          key={project.name}
          aria-label="Name of the project"
          defaultValue={project.name}
          placeholder="Name it"
          maxLength={MAKE_LIMITS.name}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== project.name && void act((c) => c.edit(id, { name: e.target.value.trim() }))}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="type-title min-w-0 flex-1 basis-[260px] rounded-[8px] bg-transparent py-1 outline-offset-4 placeholder:text-placeholder"
        />
        <Choice label="Brand" value={project.brandId ?? ""} onChange={(v) => void act((c) => c.edit(id, { brandId: v || null }))} options={brands.map((b) => [b.id, b.name || "Your brand"])} all="No brand" />
      </div>
      <WorkLine project={project} onStop={() => void act((c) => c.work(id, { action: "stop" }))} onGoOn={() => void act((c) => c.work(id, { action: "go_on" }))} />
      {project.concepts.length === 0 && (
        <div className="mt-5">
          {project.brief.words && <p className="max-w-[80ch] text-[15px] whitespace-pre-wrap text-ink">{project.brief.words}</p>}
          {making && (
            <div aria-hidden className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: project.work?.count ?? 0 }, (_, i) => (
                <span key={i} className="paper block aspect-video animate-pulse bg-hover" />
              ))}
            </div>
          )}
        </div>
      )}
      {project.concepts.length > 0 && <ConceptStrip concepts={project.concepts} designOf={designOf} chosen={concept?.id ?? null} onChoose={show} onMore={() => setOpen("ideas")} working={busy} />}
      {concept && (
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)] items-start gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_330px]">
          <div className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Undo" title="Undo" disabled={!before(concept) || busy} onClick={() => undo("undo")}>
                <Undo2 className="size-4" aria-hidden />
              </button>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label="Do it again" title="Do it again" disabled={!after(concept) || busy} onClick={() => undo("redo")}>
                <Redo2 className="size-4" aria-hidden />
              </button>
              <span role="status" className={cn("ml-1 text-[13px]", saving === "failed" ? "text-alert" : "text-graphite")}>
                {saving === "saved" ? "Saved" : saving === "saving" ? "Saving…" : "Not saved. Change something to try again."}
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                <button type="button" className="btn btn-quiet btn-sm" disabled={!design} onClick={() => setOpen("feed")}>
                  <Eye className="size-4" aria-hidden />
                  As viewers see it
                </button>
                <button type="button" className="btn btn-primary btn-sm" disabled={!design} onClick={() => setOpen("download")}>
                  <Download className="size-4" aria-hidden />
                  Download
                </button>
                <Menu
                  label="More for this thumbnail"
                  trigger={<MoreHorizontal className="size-4" aria-hidden />}
                  items={[
                    { label: "Copy it", hint: "To try something beside it", icon: <Copy className="size-4" />, disabled: !design, onSelect: () => void copy(concept.id) },
                    { label: "Keep as a template", hint: "To begin others from", icon: <Bookmark className="size-4" />, disabled: !design, onSelect: () => setOpen("template") },
                    { label: "Remove it", icon: <Trash2 className="size-4" />, danger: true, disabled: busy, onSelect: () => setOpen("remove") },
                  ]}
                />
              </span>
            </div>
            {design ? (
              <Canvas
                design={design}
                chosen={part}
                also={also}
                onChoose={(p, more) => {
                  choose(p, more);
                  if (p) setPanel("parts");
                }}
                onEdit={save}
                onRemove={() => {
                  const gone = design.layers.filter((l) => (l.id === part || also.has(l.id)) && !l.held);
                  save({ ...design, layers: design.layers.filter((l) => !gone.includes(l)) }, `Removed ${gone.length === 1 ? `"${gone[0].name}"` : `${gone.length} parts`}`);
                  choose(null);
                }}
                onRoot={onRoot}
                onFiles={(files) => void upload(files.filter((f) => f.type.startsWith("image/"))).then((asset) => asset && place(asset))}
                label={`Thumbnail: ${concept.name}`}
                waiting={project.talk.some((t) => t.state === "working" && t.conceptId === concept.id)}
              />
            ) : (
              <div className="paper bg-hover">
                <Unmade concept={concept} working={making} large />
              </div>
            )}
            {concept.title && <p className="mt-3 text-[18px] leading-snug font-semibold text-ink">{concept.title}</p>}
            {design && (
              <div className="mt-5">
                <AskBox key={concept.id} project={project} conceptId={concept.id} about={chosenPart} busy={busy} brandName={brand?.name ?? null} onAsk={(words, layerId) => change(concept.id, { action: "ask", words, ...(layerId ? { layerId } : {}) })} onStop={() => void act((c) => c.work(id, { action: "stop" }))} onKeep={(turnId) => void change(concept.id, { action: "keep", turnId }).then((ok) => ok && void reloadBrands())} onShow={show} />
              </div>
            )}
          </div>
          <div className="panel p-4 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-32px)] lg:overflow-y-auto">
            <div role="tablist" aria-label="Work on it" className="mb-4 flex gap-5 border-b border-rule">
              {PANELS.map(([p, label]) => (
                <button key={p} type="button" role="tab" aria-selected={p === panel} onClick={() => setPanel(p)} className={cn("relative h-9 text-[14px]", p === panel ? "font-semibold text-ink" : "font-medium text-graphite hover:text-ink")}>
                  {label}
                  {p === panel && <span className="absolute inset-x-0 bottom-0 h-[3px] rounded-t-full bg-crop" aria-hidden />}
                </button>
              ))}
            </div>
            {panel === "parts" && design && (
              <PartsPanel
                design={design}
                assets={project.assets}
                chosen={part}
                also={also}
                onChoose={choose}
                onEdit={save}
                onAddPicture={() => setOpen("picture")}
                actions={{ cuts, onCut: cut, onFill: () => part && setFit({ id: part, fill: true }), onWords: () => part && setFit({ id: part, fill: false }), onReplacePicture: () => setOpen("replace") }}
              />
            )}
            {panel === "title" && <TitlesPanel key={`${concept.id}${concept.title}`} project={project} concept={concept} busy={busy} onTitle={(title) => void change(concept.id, { action: "title", title })} onLock={(title, titleLocked) => void act((c) => c.edit(id, { title, titleLocked }))} onAsk={(words) => void change(concept.id, { action: "ask", words })} />}
            {panel === "versions" && <HistoryPanel concept={concept} onGo={(versionId) => void change(concept.id, { action: "go_to", versionId })} />}
          </div>
        </div>
      )}
      {open === "feed" && design && concept && <FeedPreview mine={project.concepts.flatMap((c) => (designOf(c) ? [{ id: c.id, design: designOf(c)!, title: c.title }] : []))} chosen={concept.id} channel={brand?.name ?? "Your channel"} references={references} onClose={() => setOpen(null)} />}
      {open === "download" && concept && <DownloadDialog calls={desk.calls} saved={desk.saved} projectId={id} conceptId={concept.id} name={concept.name} onClose={() => setOpen(null)} />}
      {(open === "picture" || open === "replace") && <PictureDialog project={project} makes={makes} onUpload={upload} onTake={take} onChoose={place} onClose={() => setOpen(null)} />}
      {open === "ideas" && (
        <MoreIdeas
          onClose={() => setOpen(null)}
          onMake={(count, words) => {
            setOpen(null);
            void act((c) => c.work(id, { action: "make", count, words }));
          }}
          onEmpty={() => {
            setOpen(null);
            void act(async (c) => {
              const next = await c.addConcept(id);
              setPicked(next.concepts.at(-1)!.id);
              return next;
            });
          }}
        />
      )}
      {open === "template" && concept && (
        <NameDialog
          title="Keep as a template"
          description="Its layout, fonts, colours and pictures, to begin other thumbnails from."
          initial={concept.name}
          confirm="Keep it"
          onClose={() => setOpen(null)}
          onName={(name) => {
            setOpen(null);
            void stored(() => act(async (c) => (await c.keepTemplate(id, concept.id, name), c.read(id)), "Kept. You find it where thumbnails begin."));
          }}
        />
      )}
      <ConfirmDialog
        open={open === "remove"}
        onOpenChange={(o) => !o && setOpen(null)}
        variant="destructive"
        title={`Remove "${concept?.name}"?`}
        description="This concept and all its versions are removed. The others stay."
        confirmLabel="Remove"
        onConfirm={() => {
          setOpen(null);
          if (concept) void change(concept.id, { action: "remove" }).then(() => setPicked(null));
        }}
      />
    </SectionPage>
  );
}
