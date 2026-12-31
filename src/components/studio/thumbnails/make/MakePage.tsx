"use client";

/** Making thumbnails (#614): where one begins, the ones there are, and the templates kept from them. */
import { useCallback, useEffect, useState } from "react";
import { Loader2, MoreHorizontal } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { Menu } from "@/components/app/Menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { MakingCalls, MakingList } from "@/lib/video/studio/making";
import type { DesignTemplate, ProjectCard } from "@/lib/video/thumbnails/make/project";
import type { Pattern } from "@/lib/video/thumbnails/types";
import { problemOf } from "../../motion/useMotion";
import { DesignView } from "./DesignView";
import { NameDialog } from "./dialogs";
import { StartBox } from "./StartBox";

const POLL_MS = 3_000;

export function MakePage({ calls, list, reload, pattern, onOpen }: { calls: MakingCalls; list: MakingList | null; reload: () => Promise<void>; pattern: Pattern | null; onOpen: (projectId: string) => void }) {
  const { toast, brands } = useApp();
  const [template, setTemplate] = useState<DesignTemplate | null>(null);
  const [asking, setAsking] = useState<{ remove: ProjectCard | DesignTemplate } | { rename: DesignTemplate } | null>(null);
  const running = list?.projects.some((p) => p.work?.state === "running") ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, reload]);
  const act = useCallback(
    async (work: () => Promise<unknown>, done: string) => {
      try {
        await work();
        toast(done);
      } catch (e) {
        toast(problemOf(e));
      }
      await reload();
    },
    [reload, toast]
  );
  const removing = asking && "remove" in asking ? asking.remove : null;
  return (
    <>
      <StartBox key={template?.id ?? pattern?.id ?? "new"} calls={calls} templates={list?.templates ?? []} pattern={pattern} template={template} onBegun={(p) => onOpen(p.id)} />
      {!list && (
        <p role="status" className="mt-8 flex items-center gap-2 text-[14px] text-graphite">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Looking for the ones you have…
        </p>
      )}
      {list && list.projects.length > 0 && (
        <section aria-labelledby="your-thumbnails" className="mt-9">
          <h2 id="your-thumbnails" className="type-section">
            Your thumbnails
          </h2>
          <ul className="mt-4 grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {list.projects.map((p) => (
              <li key={p.id} className="group relative">
                <button type="button" className="block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4" onClick={() => onOpen(p.id)}>
                  <span className="paper block bg-hover">
                    {p.design ? (
                      <DesignView design={p.design} small />
                    ) : (
                      <span className="grid aspect-video place-items-center text-[13px] text-graphite">{p.work?.state === "running" ? <Loader2 className="size-5 animate-spin" aria-label="Being made" /> : "Nothing designed yet"}</span>
                    )}
                  </span>
                  <span className="mt-2 line-clamp-2 pr-9 text-[15px] font-semibold text-ink group-hover:underline">{p.name || p.title || "Without a name"}</span>
                  <span className="mt-0.5 block text-[13px] text-graphite">
                    {[p.work?.state === "running" ? "Being made" : p.concepts === 1 ? "1 concept" : `${p.concepts} concepts`, brands.find((b) => b.id === p.brandId)?.name].filter(Boolean).join(" · ")}
                  </span>
                </button>
                <span className="absolute right-0 bottom-4">
                  <Menu label={`More for ${p.name || "this one"}`} trigger={<MoreHorizontal className="size-4" aria-hidden />} items={[{ label: "Remove it", danger: true, disabled: p.work?.state === "running", onSelect: () => setAsking({ remove: p }) }]} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {list && list.templates.length > 0 && (
        <section aria-labelledby="your-templates" className="mt-10">
          <h2 id="your-templates" className="type-section">
            Templates
          </h2>
          <p className="mt-1 text-[14px] text-graphite">Designs you kept, to begin others from.</p>
          <ul className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {list.templates.map((t) => (
              <li key={t.id} className="relative">
                <button
                  type="button"
                  className="block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4"
                  onClick={() => {
                    setTemplate(t);
                    document.getElementById("make-about")?.scrollIntoView({ block: "center" });
                  }}
                >
                  <span className="paper block">
                    <DesignView design={t.design} small />
                  </span>
                  <span className="mt-1.5 block truncate pr-9 text-[14px] text-ink">{t.name}</span>
                </button>
                <span className="absolute right-0 -bottom-1">
                  <Menu
                    label={`More for the template ${t.name}`}
                    trigger={<MoreHorizontal className="size-4" aria-hidden />}
                    items={[
                      { label: "Rename", onSelect: () => setAsking({ rename: t }) },
                      { label: "Remove it", danger: true, onSelect: () => setAsking({ remove: t }) },
                    ]}
                  />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setAsking(null)}
        variant="destructive"
        title={`Remove "${removing?.name || "this one"}"?`}
        description={removing && "assets" in removing ? "The template is removed. Thumbnails made from it stay." : "All its concepts, versions and pictures are removed. Files you downloaded stay."}
        confirmLabel="Remove"
        onConfirm={() => {
          setAsking(null);
          if (removing) void act(() => ("assets" in removing ? calls.dropTemplate(removing.id) : calls.forget(removing.id)), "Removed.");
        }}
      />
      {asking && "rename" in asking && (
        <NameDialog
          title="Rename the template"
          description=""
          initial={asking.rename.name}
          confirm="Rename"
          onClose={() => setAsking(null)}
          onName={(name) => {
            const { id } = asking.rename;
            setAsking(null);
            void act(() => calls.renameTemplate(id, name), "Renamed.");
          }}
        />
      )}
    </>
  );
}
