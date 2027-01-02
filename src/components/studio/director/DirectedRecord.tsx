"use client";

/** What stands behind a video Claude makes (#622): what was measured on it and how Claude answered, its notes, its facts and what it used. Each opens on its own. */
import type { ReactNode } from "react";

import type { DirectorFinding, DirectorView } from "@/lib/video/director/types";
import type { WorkAction } from "@/lib/video/studio/director";
import { frameTime } from "@/lib/video/studio/story";
import { cn } from "@/lib/utils";
import { Allowances } from "./Allowances";

const LEVEL: Record<DirectorFinding["level"], { label: string; className: string }> = {
  must: { label: "Has to be settled", className: "text-alert" },
  should: { label: "Worth settling", className: "text-ink" },
  note: { label: "Note", className: "text-graphite" },
};

function Part({ title, said, open = false, children }: { title: string; said: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="border-t border-rule px-5 py-3.5 first:border-t-0" open={open}>
      <summary className="flex cursor-pointer items-baseline justify-between gap-3 text-[14px] font-semibold text-ink">
        {title}
        <span className="text-[13px] font-normal text-graphite">{said}</span>
      </summary>
      <div className="mt-3 text-[13.5px]">{children}</div>
    </details>
  );
}

const count = (n: number, one: string, many: string) => `${n === 0 ? "No" : n} ${n === 1 ? one : many}`;

export function DirectedRecord({ view, fps, disabled, onContinue }: { view: DirectorView; fps: number; disabled: boolean; onContinue: (action: WorkAction) => Promise<boolean> }) {
  const open = view.findings.filter((f) => f.accepted === undefined);
  const when = (f: DirectorFinding) => (f.from === undefined ? null : `${frameTime(Math.round(f.from * fps), fps)}${f.to === undefined ? "" : ` to ${frameTime(Math.round(f.to * fps), fps)}`}`);
  return (
    <div className="panel overflow-hidden">
      {view.narration && view.draftParts > 0 && (
        <p className="border-b border-rule px-5 py-3 text-[13.5px] text-graphite">
          Narration in {view.draftParts === 1 ? "1 part is" : `${view.draftParts} parts is`} {view.ownVoice ? "in a free draft voice or not spoken yet. Claude records the video’s own voice once the words stand." : "not spoken yet. Set up a voice for the brand or on this computer, and ask Claude to record it."}
        </p>
      )}
      <Part title="Checks" said={view.findings.length === 0 ? (view.measured ? "Nothing found" : "Not measured yet") : `${count(open.length, "open", "open")}, ${view.findings.length - open.length} answered`}>
        {view.findings.length === 0 ? (
          <p className="text-graphite">{view.measured && view.findingsCurrent ? "Nothing stands out in the video as it is now." : "The video is measured when Claude asks for it."} What is found goes to Claude, who decides what to do about it; nothing is changed by itself.</p>
        ) : (
          <>
            {!view.findingsCurrent && <p className="mb-3 text-graphite">Measured before the last change.</p>}
            <ul className="space-y-3">
              {view.findings.map((f) => (
                <li key={f.id}>
                  <p className="text-[12.5px] text-graphite">
                    <span className={cn("font-semibold", f.accepted === undefined && LEVEL[f.level].className)}>{f.accepted === undefined ? LEVEL[f.level].label : "Kept on purpose"}</span>
                    {when(f) && <span className="num"> · {when(f)}</span>}
                  </p>
                  <p className="break-words">{f.about}</p>
                  <p className="break-words text-graphite">{f.evidence}</p>
                  {f.accepted !== undefined && <p className="mt-0.5 break-words">Claude: {f.accepted}</p>}
                </li>
              ))}
            </ul>
          </>
        )}
      </Part>
      <Part title="Claude's notes" said={view.notes.trim() === "" ? "None yet" : ""}>
        <p className="break-words whitespace-pre-wrap text-graphite">{view.notes.trim() === "" ? "Claude keeps the idea, its decisions and what is left to do here, so its work survives a pause." : view.notes}</p>
      </Part>
      <Part title="What its facts rest on" said={count(view.facts.length, "fact", "facts")}>
        {view.facts.length === 0 ? (
          <p className="text-graphite">A fact is listed with the words it was read in, which were found at their source.</p>
        ) : (
          <ul className="space-y-3">
            {view.facts.map((f) => (
              <li key={f.id} className="break-words">
                <p>{f.statement}</p>
                <p className="text-graphite">
                  “{f.quote}”{" "}
                  {f.from.kind === "page" ? (
                    <a href={f.from.url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">{f.from.title || new URL(f.from.url).host}</a>
                  ) : (
                    "In your footage"
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Part>
      <Part key={view.held?.code === "allowance" ? "held" : "used"} title="What it uses" said={`$${view.spent.usd.toFixed(2)} of $${view.spent.allowanceUsd.toFixed(2)}`} open={view.held?.code === "allowance"}>
        <Allowances view={view} disabled={disabled} onContinue={onContinue} />
      </Part>
    </div>
  );
}
