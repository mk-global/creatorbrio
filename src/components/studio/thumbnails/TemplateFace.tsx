"use client";

/** A template as it stands (#609): its parts in its colours and font, drawn at any width. */
import type { CSSProperties } from "react";

import { pictureUrl } from "@/lib/video/studio/api";
import { hasWords, type Template, type TemplatePart } from "@/lib/video/thumbnails/types";
import { cn } from "@/lib/utils";
import { slotLabel } from "./parts";

/** Letters as large as the part takes: by its height for one line of a few words, and by its width for more. */
function sizeOf({ text, w, h }: TemplatePart): number {
  const words = text.split(/\s+/).filter(Boolean);
  const longest = Math.max(1, ...words.map((x) => x.length));
  let best = 2;
  // In percent of the picture's width; a capital letter is about 0.62 of its size wide, and lines stand 1.05 apart.
  for (let size = 2; size <= 30; size += 0.5) {
    const perLine = Math.floor(w / (size * 0.62));
    if (perLine < longest) break;
    let lines = 1;
    let used = 0;
    for (const x of words) {
      if (used > 0 && used + 1 + x.length > perLine) {
        lines++;
        used = x.length;
      } else used += (used > 0 ? 1 : 0) + x.length;
    }
    if (lines * size * 1.05 > (h * 9) / 16) break;
    best = size;
  }
  return best;
}

const placeOf = ({ x, y, w, h }: TemplatePart): CSSProperties => ({ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` });

export function PartFace({ part, template }: { part: TemplatePart; template: Pick<Template, "colours" | "font"> }) {
  const colour = template.colours[part.colour];
  if (hasWords(part.role))
    return (
      <span className="flex h-full w-full items-center leading-[1.05] font-extrabold break-words" style={{ color: colour, fontFamily: `"${template.font}", sans-serif`, fontSize: `${sizeOf(part)}cqw` }}>
        {part.text}
      </span>
    );
  if (part.picture)
    // eslint-disable-next-line @next/next/no-img-element -- the person's own picture, served by the app itself
    return <img src={pictureUrl(part.picture)} alt="" draggable={false} className="h-full w-full object-cover" style={{ objectPosition: part.picture.focus ? `${part.picture.focus[0]}% ${part.picture.focus[1]}%` : undefined }} />;
  if (part.role === "mark") return <span className="block h-full w-full rounded-[2cqw] border-[0.7cqw]" style={{ borderColor: colour }} />;
  if (part.role === "background") return <span className="block h-full w-full" style={{ background: colour }} />;
  return (
    <span className="grid h-full w-full place-items-center overflow-hidden rounded-[1cqw] border-[0.3cqw] border-dashed p-[1cqw] text-center text-[2.2cqw] leading-tight" style={{ borderColor: colour, color: colour }}>
      {part.note || slotLabel(part.role)}
    </span>
  );
}

export function TemplateFace({ template, className }: { template: Template; className?: string }) {
  return (
    <span className={cn("paper relative block aspect-video overflow-hidden [container-type:inline-size]", className)} style={{ background: template.colours.ground }}>
      {template.parts.map((p) => (
        <span key={p.id} className="absolute block" style={placeOf(p)}>
          <PartFace part={p} template={template} />
        </span>
      ))}
    </span>
  );
}
