"use client";

/** The templates there are (#609): layouts a person opened, with everything in them to change. */
import { Plus } from "lucide-react";

import { useGoogleFonts } from "@/components/app/useGoogleFonts";
import { TemplateFace } from "./TemplateFace";
import type { Loaded, OpenThumbnail } from "./ThumbnailLibrary";

export function TemplatesView({ loaded, onOpen }: { loaded: Loaded; onOpen: OpenThumbnail }) {
  const { library, patterns, thumbnails } = loaded;
  useGoogleFonts(library.templates.map((t) => t.font));
  const begin = () =>
    void thumbnails.act(async (c) => {
      const t = await c.addTemplate(null, null);
      await thumbnails.reload();
      onOpen({ template: t.id });
    });
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-[300px] text-[14px] text-graphite">A template is a layout with your own words, colours and pictures in it. Begin one from a pattern, where &ldquo;Open as a template&rdquo; stands, or from an empty one.</p>
        <button type="button" className="btn btn-quiet btn-sm" onClick={begin}>
          <Plus className="size-4" aria-hidden />
          Empty template
        </button>
      </div>
      <ul className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3" aria-label="Templates">
        {library.templates.map((t) => (
          <li key={t.id} className="min-w-0">
            <button type="button" className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4" onClick={() => onOpen({ template: t.id })}>
              <TemplateFace template={t} />
              <span className="mt-2 block text-[14px] font-medium text-ink group-hover:underline">{t.name}</span>
              {t.patternId && patterns.get(t.patternId) && <span className="block text-[13px] text-graphite">From {patterns.get(t.patternId)!.name}</span>}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
