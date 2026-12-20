"use client";

/**
 * "Make a video from one instruction" (#284): an instruction, a source (web
 * research, or one of the source library's collections, #494), a brand and a
 * format, then the server creates the production and starts its automatic
 * run, and the page opens it. The brand defaults to the one chosen for new
 * work; brand and format are fixed for the production's life. The server
 * checks everything again; the page checks only so a person hears early.
 */
import { useId, useState, type FormEvent } from "react";
import { Loader2, Sparkles } from "lucide-react";

import { useApp } from "@/components/app/AppContext";
import { brandDisplayName } from "@/lib/brand-display";
import { Button } from "@/components/ui/button";
import { BRIEF_LIMITS } from "@/lib/creative-brief";
import { DEFAULT_BUDGET_USD, MAX_NARRATION_CHARACTERS } from "@/lib/video/autopilot/budget-limits";
import { StudioApiError } from "@/lib/video/studio/api";
import { createErrorMessage } from "@/lib/video/studio/studio-messages";
import { cn } from "@/lib/utils";
import { useSourceCollections } from "./useSourceCollections";
import { useStudioApi } from "./workspace";

const FORMATS = [
  { id: "youtube", label: "YouTube", detail: "16:9, 1920 × 1080" },
  { id: "instagram-reel", label: "Instagram Reel", detail: "9:16, 1080 × 1920" },
] as const;

/** The lengths offered per format, in seconds, shortest first, inside the range the server accepts (#345). */
export const LENGTHS: Record<(typeof FORMATS)[number]["id"], ReadonlyArray<{ seconds: number; label: string }>> = {
  youtube: [
    { seconds: 60, label: "About 1 minute" },
    { seconds: 180, label: "About 3 minutes" },
    { seconds: 300, label: "About 5 minutes" },
    { seconds: 600, label: "About 10 minutes" },
  ],
  "instagram-reel": [
    { seconds: 30, label: "About 30 seconds" },
    { seconds: 60, label: "About 60 seconds" },
    { seconds: 90, label: "About 90 seconds" },
  ],
};

/** The length each format starts on. */
export const DEFAULT_LENGTH: Record<(typeof FORMATS)[number]["id"], number> = { youtube: 180, "instagram-reel": 60 };

/**
 * The length the field shows and the request sends: the person's choice for as long as the format offers it
 * (60 seconds is offered by both), and the format's own default when it does not (a Reel has no 5 minutes).
 */
export function lengthFor(format: (typeof FORMATS)[number]["id"], chosen: number | null): number {
  return LENGTHS[format].find((l) => l.seconds === chosen)?.seconds ?? DEFAULT_LENGTH[format];
}

/** What the form says when the server refuses the chosen collection (#494). */
export const COLLECTION_REFUSED =
  "The video was not started: the source collection could not be used. It may have been removed, or none of its media is transcribed yet. Choose the source again.";

const field =
  "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

export function ProductionPickerAutopilot({ onCreated }: { onCreated: (id: string) => void }) {
  const api = useStudioApi();
  const { brands, selectedBrandId, defaultBrandId } = useApp();
  const [instruction, setInstruction] = useState("");
  const [format, setFormat] = useState<(typeof FORMATS)[number]["id"]>("youtube");
  const [brandId, setBrandId] = useState<string | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  // No default: a video is narrated only within a cap the person chose (#348).
  const [narration, setNarration] = useState("");
  // "" is web research; otherwise the id of the collection the video is made from (#494).
  const [source, setSource] = useState("");
  const collections = useSourceCollections();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const chosenBrand = brandId ?? selectedBrandId ?? defaultBrandId ?? brands[0]?.id ?? null;
  const length = instruction.replace(/\s+/g, " ").trim().length;
  const durationSeconds = lengthFor(format, seconds);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    if (length === 0) return setError("Say what the video should be about.");
    if (length > BRIEF_LIMITS.value) return setError(`The instruction can be at most ${BRIEF_LIMITS.value} characters.`);
    const characters = narration.trim() === "" ? undefined : Number(narration.trim());
    if (characters !== undefined && (!Number.isSafeInteger(characters) || characters < 1 || characters > MAX_NARRATION_CHARACTERS)) {
      return setError(`The narration budget is a whole number of characters from 1 to ${MAX_NARRATION_CHARACTERS.toLocaleString("en-US")}, or empty for a silent video.`);
    }
    setSending(true);
    setError(null);
    try {
      const started = await api.startAutopilot({ instruction, format, durationSeconds, ...(chosenBrand ? { brandId: chosenBrand } : {}), budgetUsd: DEFAULT_BUDGET_USD, ...(characters === undefined ? {} : { narrationCharacters: characters }), ...(source === "" ? {} : { collectionId: source }) });
      onCreated(started.productionId);
    } catch (e) {
      const refusal = e instanceof StudioApiError ? e : new StudioApiError(0, "unexpected_error", "something went wrong in the page");
      // The form checks every other field before sending, so a field refusal with a collection chosen is about the
      // collection: it was removed, or none of its media is transcribed yet (#494). Decided by the code, never the words.
      setError(source !== "" && refusal.code === "invalid_field" ? COLLECTION_REFUSED : createErrorMessage(refusal));
      setSending(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="rounded-xl border border-border bg-surface p-4" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Sparkles className="h-3.5 w-3.5" aria-hidden />
        Make a video from one instruction
      </h3>
      <p id={`${id}-help`} className="mt-0.5 text-xs text-muted-foreground">
        CreatorBrio researches the topic, checks each fact against its sources, writes a script in chapters, renders it with captions on your brand&apos;s colours and checks the result. You can edit every part after.
      </p>
      <label htmlFor={`${id}-instruction`} className="sr-only">
        Instruction
      </label>
      <textarea
        id={`${id}-instruction`}
        value={instruction}
        onChange={(e) => {
          setInstruction(e.target.value);
          if (error) setError(null);
        }}
        rows={3}
        placeholder="e.g. Explain three small habits that help busy people sleep better"
        disabled={sending}
        aria-describedby={error ? `${id}-help ${id}-count ${id}-error` : `${id}-help ${id}-count`}
        aria-invalid={error ? true : undefined}
        className={cn(field, "mt-3 resize-y")}
      />
      <p id={`${id}-count`} className={cn("mt-1 text-right text-[11px] tabular-nums", length > BRIEF_LIMITS.value ? "text-destructive" : "text-muted-foreground")}>
        {length} / {BRIEF_LIMITS.value}
      </p>

      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <fieldset disabled={sending}>
          <legend className="text-xs font-medium text-foreground">Format</legend>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {FORMATS.map((f) => (
              <label key={f.id} className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                <input type="radio" name={`${id}-format`} value={f.id} checked={format === f.id} onChange={() => setFormat(f.id)} className="accent-foreground" />
                {f.label}
                <span className="text-xs text-muted-foreground">{f.detail}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-col gap-3">
          <div>
            <label htmlFor={`${id}-source`} className="block text-xs font-medium text-foreground">
              Source
            </label>
            <select id={`${id}-source`} value={source} onChange={(e) => setSource(e.target.value)} disabled={sending} aria-describedby={`${id}-source-help`} className={cn(field, "mt-1.5 h-10")}>
              <option value="">Research the web</option>
              {collections.status === "ready" &&
                collections.collections.map((c) => (
                  <option key={c.id} value={c.id} disabled={c.mediaIds.length === 0}>
                    {c.title}
                    {c.rights.use === "internal-only" ? " (internal only)" : ""}
                    {c.mediaIds.length === 0 ? " (no media yet)" : ""}
                  </option>
                ))}
            </select>
            <p id={`${id}-source-help`} className="mt-1 text-xs text-muted-foreground">
              {collections.status === "error"
                ? "The source library could not be read, so only web research is offered."
                : source === ""
                  ? "Researches the topic on the web."
                  : "Researches, scripts and cuts the video from this collection's footage and transcripts."}
            </p>
          </div>
          <div>
            <label htmlFor={`${id}-length`} className="block text-xs font-medium text-foreground">
              Length
            </label>
            <select id={`${id}-length`} value={durationSeconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={sending} className={cn(field, "mt-1.5 h-10")}>
              {LENGTHS[format].map((l) => (
                <option key={l.seconds} value={l.seconds}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-brand`} className="block text-xs font-medium text-foreground">
              Brand
            </label>
            <select id={`${id}-brand`} value={chosenBrand ?? ""} onChange={(e) => setBrandId(e.target.value)} disabled={sending || brands.length === 0} className={cn(field, "mt-1.5 h-10")}>
              {brands.length === 0 && <option value="">Default brand</option>}
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {brandDisplayName(b)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-narration`} className="block text-xs font-medium text-foreground">
              Narration budget (characters)
            </label>
            <input
              id={`${id}-narration`}
              inputMode="numeric"
              value={narration}
              onChange={(e) => setNarration(e.target.value)}
              placeholder="None: a silent video"
              disabled={sending}
              aria-describedby={`${id}-narration-help`}
              className={cn(field, "mt-1.5 h-10 tabular-nums")}
            />
            <p id={`${id}-narration-help`} className="mt-1 text-xs text-muted-foreground">
              The most characters narration may use. ElevenLabs bills them as credits; a local engine uses none, but narrates only with a cap set.
            </p>
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Uses your Claude Code, up to an estimated ${DEFAULT_BUDGET_USD.toFixed(2)} of model spend. You can raise it later.
        </p>
        <Button type="submit" disabled={sending} className="shrink-0">
          {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
          Make video
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
