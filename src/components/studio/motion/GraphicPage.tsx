"use client";

/**
 * One graphic (#528): it plays, large, in either shape; beside it, asking for
 * a change in words and setting its properties by hand. What is set by hand
 * shows at once and becomes a version when it is saved; a request saves first,
 * so nothing set is lost to it.
 */
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Clapperboard, Copy, Loader2, MessagesSquare, Save, Star, Trash2, TriangleAlert, Undo2 } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { withClaude } from "@/components/claude/withClaude";
import { rebaseEdits } from "@/lib/video/motion/design";
import type { GraphicView, MotionContent, MotionJob } from "@/lib/video/motion/library-types";
import type { CanvasLayout } from "@/lib/video/motion/types";
import { StudioApiError } from "@/lib/video/studio/api";
import { CATEGORY_LABELS, warningText } from "@/lib/video/studio/motion-library";
import { cn } from "@/lib/utils";
import { SectionPage } from "../StudioNav";
import { useStudioApi } from "../workspace";
import { Modal, ModalFooter } from "../library/Modal";
import { AskBox } from "./AskBox";
import { GraphicDetailsForm, VersionList } from "./GraphicDetails";
import { GraphicPlayer } from "./GraphicPlayer";
import { JobList } from "./JobList";
import { LearnedFromLine } from "./learn/LearnedFromLine";
import { MotionFields, type MotionByHandState } from "./MotionFields";
import { UseInVideo, type OpenVideo } from "./UseInVideo";
import { problemOf, useDraftPreview, useMotionRequests, type MotionLibraryState, type OnLearn } from "./useMotion";
import { VariationDialog } from "./VariationDialog";
import { COMPARED_IF_THERE } from "./learn/sent";

const LAYOUTS: { id: CanvasLayout; label: string }[] = [
  { id: "wide", label: "16:9" },
  { id: "tall", label: "9:16" },
];

interface Props {
  id: string;
  library: MotionLibraryState;
  onLibrary: () => void;
  onOpen: (id: string) => void;
  onOpenVideo: OpenVideo;
  onLearn: OnLearn;
}

const sameEdits = (a: MotionByHandState, b: MotionByHandState) => JSON.stringify([a.values, a.style, a.speed]) === JSON.stringify([b.values, b.style, b.speed]);

/** What was set by hand and not saved yet, and the graphic it was set on, by graphic, so leaving the page and coming back loses nothing. */
const unsaved = new Map<string, { set: MotionByHandState; on: MotionContent }>();

export function GraphicPage({ id, library, onLibrary, onOpen, onOpenVideo, onLearn }: Props) {
  const api = useStudioApi();
  const { toast, brands } = useApp();
  const { cancel, dismiss } = useMotionRequests(library);
  const [graphic, setGraphic] = useState<GraphicView | null>(null);
  const [error, setError] = useState<{ missing: boolean; message: string } | null>(null);
  const [draft, keepDraft] = useState<MotionByHandState | null>(() => unsaved.get(id)?.set ?? null);
  const setDraft = useCallback(
    (next: MotionByHandState | null, on: MotionContent) => {
      if (next) unsaved.set(id, { set: next, on });
      else unsaved.delete(id);
      keepDraft(next);
    },
    [id]
  );
  /** Shows the graphic as it is now, with what is not saved yet laid over it: a change made meanwhile stays. */
  const shown = useRef(0);
  const show = useCallback(
    (g: GraphicView) => {
      shown.current++;
      const edits = unsaved.get(id);
      if (edits) {
        const next = rebaseEdits(g.content, edits.on, edits.set);
        setDraft(sameEdits(next, g.content) ? null : next, g.content);
      }
      setGraphic(g);
    },
    [id, setDraft]
  );
  const [layout, setLayout] = useState<CanvasLayout>("wide");
  const [ask, setAsk] = useState("");
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"variation" | "video" | "delete" | null>(null);
  const [tab, setTab] = useState<"properties" | "about" | "versions">("properties");

  const jobs = library.jobs.filter((j) => (j.graphicId === id && j.kind === "change") || (j.resultId === id && (j.status === "running" || j.status === "done")));
  const summary = library.graphics?.find((g) => g.id === id);
  // Read again whenever the library says it changed: a request saved a new state.
  const stamp = summary?.updatedAt ?? "";
  useEffect(() => {
    let current = true;
    const before = shown.current;
    api.motionGraphic(id).then(
      (g) => {
        // What the person did meanwhile is newer than this answer; the library says when to read again.
        if (!current || shown.current !== before) return;
        show(g);
        setError(null);
      },
      (e) => current && setError({ missing: e instanceof StudioApiError && e.status === 404, message: problemOf(e) })
    );
    return () => {
      current = false;
    };
  }, [api, id, stamp, show]);

  const stored = graphic?.content;
  const byHand = draft ?? (stored ? { values: stored.values, style: stored.style, speed: stored.speed } : null);
  const { preview, error: previewError, busy } = useDraftPreview(id, graphic ? `${graphic.revision}.${graphic.updatedAt}` : "", layout, graphic ? draft : null);

  const change = useCallback(
    (next: MotionByHandState) => {
      setSaveError(null);
      if (stored) setDraft(sameEdits(next, stored) ? null : next, unsaved.get(id)?.on ?? stored);
    },
    [id, stored, setDraft]
  );

  /** Saves what was set by hand; false when it could not be. */
  const save = async (): Promise<boolean> => {
    if (!graphic || !draft) return true;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await api.editMotionGraphic(id, { content: draft, basedOn: graphic.revision });
      // What was set while it was being saved is still to be saved.
      const edits = unsaved.get(id);
      if (edits) unsaved.set(id, { set: edits.set, on: { design: saved.content.design, ...draft } });
      show(saved);
      void library.reload();
      return true;
    } catch (e) {
      setSaveError(problemOf(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Asks for a change; false when it could not be asked. */
  const request = async (instruction: string): Promise<boolean> => {
    setAsking(true);
    setAskError(null);
    try {
      if (!(await save())) {
        setAskError("What you set by hand could not be saved, so nothing was asked for yet.");
        return false;
      }
      const job = await api.startMotionJob({ kind: "change", instruction, graphicId: id, brandId: graphic?.brandId ?? null });
      library.setJobs([job, ...library.jobs]);
      setAsk((typed) => (typed === instruction ? "" : typed));
      return true;
    } catch (e) {
      setAskError(problemOf(e));
      return false;
    } finally {
      setAsking(false);
    }
  };

  const file = async (details: Parameters<typeof api.editMotionGraphic>[1]["details"]) => {
    try {
      show(await api.editMotionGraphic(id, { details }));
      void library.reload();
      return true;
    } catch (e) {
      toast(problemOf(e), { tone: "alert" });
      return false;
    }
  };

  if (error && !graphic) {
    return (
      <SectionPage>
        <Back onLibrary={onLibrary} />
        <p role="alert" className="panel mt-6 px-5 py-4 text-[15px] text-ink">
          {error.missing ? "This graphic is not in the library any more." : error.message}
        </p>
      </SectionPage>
    );
  }
  if (!graphic || !byHand) {
    return (
      <SectionPage>
        <p role="status" className="flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Opening the graphic…
        </p>
      </SectionPage>
    );
  }

  const working = jobs.some((j) => j.status === "running");
  const brandName = brands.find((b) => b.id === graphic.brandId)?.name;
  return (
    <SectionPage>
      <Back onLibrary={onLibrary} />
      <div className="mt-3 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-[320px]">
          <h1 className="type-title break-words">{graphic.name}</h1>
          <p className="mt-2 max-w-[70ch] text-[15px] text-graphite">{graphic.description}</p>
          <p className="mt-1 text-[13px] text-graphite">
            {CATEGORY_LABELS[graphic.category]}
            {brandName ? ` · For ${brandName}` : " · For every brand"}
            {graphic.collection && ` · ${graphic.collection}`}
          </p>
          {graphic.learnedFrom && <LearnedFromLine from={graphic.learnedFrom} onLearn={onLearn} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-ghost btn-icon" aria-pressed={graphic.favourite} aria-label={graphic.favourite ? "Remove from favourites" : "Add to favourites"} onClick={() => void file({ favourite: !graphic.favourite })}>
            <Star className={cn("size-5", graphic.favourite && "fill-crop text-crop")} aria-hidden />
          </button>
          <button type="button" className="btn btn-ghost btn-icon" aria-label="Delete this graphic" onClick={() => setDialog("delete")}>
            <Trash2 className="size-[18px]" aria-hidden />
          </button>
          <Link href={withClaude(`graphic:${graphic.id}`)} className="btn btn-quiet">
            <MessagesSquare className="size-4" aria-hidden />
            Work on it with Claude
          </Link>
          <button type="button" className="btn btn-quiet" onClick={() => setDialog("variation")}>
            <Copy className="size-4" aria-hidden />
            Make a variation
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setDialog("video")}>
            <Clapperboard className="size-4" aria-hidden />
            Use in a video
          </button>
        </div>
      </div>

      <div className="mt-7 grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 lg:sticky lg:top-0">
          <div className="mb-3 flex items-center gap-3">
            <div role="group" aria-label="Shape of the video" className="flex rounded-[8px] bg-hover p-0.5">
              {LAYOUTS.map((l) => (
                <button key={l.id} type="button" aria-pressed={layout === l.id} onClick={() => setLayout(l.id)} className={cn("meta h-7 rounded-[6px] px-3", layout === l.id ? "bg-sheet text-ink shadow-[inset_0_0_0_1px_var(--color-rule)]" : "text-graphite hover:text-ink")}>
                  {l.label}
                </button>
              ))}
            </div>
            <span role="status" className="flex items-center gap-1.5 text-[13px] text-graphite">
              {busy && (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  Drawing it
                </>
              )}
            </span>
          </div>
          <GraphicPlayer key={layout} preview={preview} layout={layout} />
          {previewError && (
            <p role="alert" className="mt-3 rounded-[10px] bg-alert-bg px-3 py-2 text-[13.5px] text-ink">
              {previewError}
            </p>
          )}
          {!previewError && preview && preview.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-[10px] bg-early-bg px-3 py-2 text-[13.5px] text-ink" aria-label="What does not fit">
              {preview.warnings.slice(0, 4).map((w, i) => (
                <li key={i} className="flex items-start gap-2">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-early" aria-hidden />
                  {warningText(w)}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-6">
            {jobs.length > 0 && (
              <div className="mb-4">
                <JobList
                  jobs={jobs.filter((j) => j.status === "running" || j.status === "failed")}
                  onCancel={cancel}
                  onDismiss={dismiss}
                  onAgain={(j) => request(j.instruction).then((asked) => (asked ? dismiss(j) : undefined))}
                />
              </div>
            )}
            <LastAnswer jobs={jobs} />
            <AskBox label="Ask for a change" placeholder="Make this animation slower and more sophisticated." value={ask} onChange={setAsk} onSend={() => void request(ask)} sending={asking} error={askError} action="Change it" rows={2}>
              <span className="text-[13px] text-graphite">{working ? "You can ask again; it is worked on next." : "The version you have now is kept."}{graphic.learnedFrom && !graphic.learnedFrom.web && ` ${COMPARED_IF_THERE}`}</span>
            </AskBox>
          </div>
        </div>

        <div className="panel min-w-0">
          <div role="group" aria-label="About this graphic" className="flex gap-5 border-b border-rule px-5">
            {(
              [
                ["properties", "Properties"],
                ["about", "About"],
                ["versions", `Versions${graphic.versions.length > 0 ? ` (${graphic.versions.length + 1})` : ""}`],
              ] as const
            ).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)} className={cn("-mb-px h-11 border-b-2 text-[14px]", tab === key ? "border-crop font-semibold text-ink" : "border-transparent font-medium text-graphite hover:text-ink")}>
                {label}
              </button>
            ))}
          </div>
          <div>
            {tab === "properties" && (
              <>
                <div className="p-5">
                  <MotionFields design={graphic.content.design} state={byHand} onChange={change} />
                </div>
                <div className="sticky bottom-0 rounded-b-[14px] border-t border-rule bg-sheet px-5 py-3">
                  {saveError && (
                    <p role="alert" className="mb-2 text-[13px] text-alert">
                      {saveError}
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <span className="mr-auto text-[13px] text-graphite" aria-live="polite">
                      {draft ? "Not saved yet" : "Saved"}
                    </span>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={!draft || saving} onClick={() => change({ values: graphic.content.values, style: graphic.content.style, speed: graphic.content.speed })}>
                      <Undo2 className="size-3.5" aria-hidden />
                      Undo
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" disabled={!draft || saving || previewError !== null} onClick={() => void save()}>
                      {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Save className="size-3.5" aria-hidden />}
                      Save
                    </button>
                  </div>
                </div>
              </>
            )}
            {tab === "about" && <GraphicDetailsForm key={graphic.id} graphic={graphic} collections={[...new Set((library.graphics ?? []).flatMap((g) => (g.collection ? [g.collection] : [])))]} onSave={file} />}
            {tab === "versions" && (
              <VersionList
                graphic={graphic}
                onRestore={async (version) => {
                  try {
                    const restored = await api.restoreMotionGraphic(id, version);
                    setDraft(null, restored.content);
                    show(restored);
                    toast(`Version ${version} is the current one again.`);
                    void library.reload();
                  } catch (e) {
                    toast(problemOf(e), { tone: "alert" });
                  }
                }}
              />
            )}
          </div>
        </div>
      </div>

      {dialog === "variation" && (
        <VariationDialog
          graphic={graphic}
          byHand={draft}
          beforeAsking={save}
          onClose={() => setDialog(null)}
          onMade={(made) => {
            void library.reload();
            setDialog(null);
            onOpen(made);
          }}
          onAsked={(job) => {
            library.setJobs([job, ...library.jobs]);
            setDialog(null);
            onLibrary();
          }}
        />
      )}
      {dialog === "video" && <UseInVideo graphic={graphic} layout={layout} beforeOpening={save} onClose={() => setDialog(null)} onOpenVideo={onOpenVideo} />}
      {dialog === "delete" && (
        <Modal title={`Delete ${graphic.name}?`} description="It leaves the library with all its versions, and cannot be brought back. Videos that use it keep their own copy and do not change." onClose={() => setDialog(null)} width={480}>
          <ModalFooter error={null} cancelLabel="Keep it" onCancel={() => setDialog(null)}>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() =>
                void api.deleteMotionGraphic(id).then(
                  () => {
                    unsaved.delete(id);
                    void library.reload();
                    onLibrary();
                    toast(`${graphic.name} was deleted.`);
                  },
                  (e) => toast(problemOf(e), { tone: "alert" })
                )
              }
            >
              Delete
            </button>
          </ModalFooter>
        </Modal>
      )}
    </SectionPage>
  );
}

function Back({ onLibrary }: { onLibrary: () => void }) {
  return (
    <button type="button" className="btn btn-ghost btn-sm -ml-3" onClick={onLibrary}>
      <ArrowLeft className="size-4" aria-hidden />
      Creative Library
    </button>
  );
}

/** What the designer said of what it finished last. */
function LastAnswer({ jobs }: { jobs: readonly MotionJob[] }) {
  const last = jobs[0];
  if (!last || last.status !== "done" || !last.note) return null;
  return (
    <p className="mb-4 rounded-[10px] bg-sheet px-4 py-3 text-[14px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule)]">
      {last.kind === "change" && <span className="font-semibold">Changed. </span>}
      {last.note}
    </p>
  );
}
