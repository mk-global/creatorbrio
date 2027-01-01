"use client";

/** Saying what to change in ordinary words (#614), and what came of it. */
import { useState } from "react";
import { ArrowUp, Check, Loader2, Square } from "lucide-react";

import { cn } from "@/lib/utils";
import { MAKE_LIMITS, type Project, type Turn } from "@/lib/video/thumbnails/make/project";

const IDEAS = ["Make the main subject larger", "Fewer words", "Simplify the background", "Give me three alternatives", "Better titles"];

export interface AskBoxProps {
  project: Project;
  conceptId: string;
  /** The part that was chosen, which "this" then means. */
  about: { id: string; name: string } | null;
  busy: boolean;
  brandName: string | null;
  onAsk: (words: string, layerId?: string) => Promise<boolean>;
  onStop: () => void;
  onKeep: (turnId: string) => void;
  onShow: (conceptId: string) => void;
}

export function AskBox({ project, conceptId, about, busy, brandName, onAsk, onStop, onKeep, onShow }: AskBoxProps) {
  const [words, setWords] = useState("");
  const [all, setAll] = useState(false);
  const talk = project.talk.filter((t) => t.conceptId === conceptId);
  const shown = all ? talk : talk.slice(-2);
  const running = talk.find((t) => t.state === "working");
  const send = async (said: string) => {
    if (!said.trim() || busy) return;
    if (await onAsk(said.trim(), about?.id)) setWords("");
  };
  return (
    <section aria-label="Change it in words">
      {talk.length > shown.length && (
        <button type="button" className="mb-2 text-[13px] font-medium text-graphite underline underline-offset-4 hover:text-ink" onClick={() => setAll(true)}>
          Show the {talk.length - shown.length} before
        </button>
      )}
      <ol className="space-y-3" aria-live="polite">
        {shown.map((t) => (
          <Said key={t.id} turn={t} project={project} brandName={brandName} onKeep={onKeep} onShow={onShow} />
        ))}
      </ol>
      <form
        className={cn("relative", shown.length > 0 && "mt-3")}
        onSubmit={(e) => {
          e.preventDefault();
          void send(words);
        }}
      >
        <label htmlFor="ask-change" className="sr-only">
          What should be different?
        </label>
        <textarea
          id="ask-change"
          rows={2}
          maxLength={MAKE_LIMITS.ask}
          value={words}
          placeholder={about ? `What should be different about "${about.name}", or anything else?` : "Say what should be different, or ask for alternatives"}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(words);
            }
          }}
          className="field !min-h-[68px] resize-none !pr-14"
        />
        {running ? (
          <button type="button" className="btn btn-quiet btn-icon absolute right-2 bottom-3" aria-label="Stop" title="Stop" onClick={onStop}>
            <Square className="size-4" aria-hidden />
          </button>
        ) : (
          <button type="submit" className="btn btn-primary btn-icon absolute right-2 bottom-3" aria-label="Change it" disabled={busy || !words.trim()}>
            <ArrowUp className="size-4" aria-hidden />
          </button>
        )}
      </form>
      {talk.length === 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {IDEAS.map((i) => (
            <button key={i} type="button" disabled={busy} className="h-8 rounded-full bg-sheet px-3 text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--color-rule)] hover:shadow-[inset_0_0_0_1px_var(--color-rule-strong)] disabled:opacity-50" onClick={() => void send(i)}>
              {i}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Said({ turn: t, project, brandName, onKeep, onShow }: { turn: Turn; project: Project; brandName: string | null; onKeep: (turnId: string) => void; onShow: (conceptId: string) => void }) {
  const made = (t.made ?? []).flatMap((id) => project.concepts.find((c) => c.id === id) ?? []);
  return (
    <li>
      <p className="w-fit max-w-[85%] rounded-[12px] rounded-bl-[4px] bg-hover px-3 py-2 text-[14px] whitespace-pre-wrap text-ink">{t.words}</p>
      <div className="mt-1.5 pl-3 text-[14px]">
        {t.state === "working" ? (
          <p className="flex items-center gap-2 text-graphite">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Working on it. Usually ten to thirty seconds; longer when a new picture is made.
          </p>
        ) : (
          <p className={t.state === "failed" ? "text-alert" : "text-ink"}>{t.said}</p>
        )}
        {made.length > 0 && (
          <p className="mt-1.5 flex flex-wrap gap-2">
            {made.map((c) => (
              <button key={c.id} type="button" className="btn btn-quiet btn-sm" onClick={() => onShow(c.id)}>
                {c.name}
              </button>
            ))}
          </p>
        )}
        {t.keep && brandName && (
          <p className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-graphite">
            {t.kept ? (
              <>
                <Check className="size-4 text-ok" aria-hidden />
                Kept for {brandName}: {t.keep}
              </>
            ) : (
              <>
                Do this for every thumbnail of {brandName}? &ldquo;{t.keep}&rdquo;
                <button type="button" className="btn btn-quiet btn-sm" onClick={() => onKeep(t.id)}>
                  Keep it
                </button>
              </>
            )}
          </p>
        )}
      </div>
    </li>
  );
}
