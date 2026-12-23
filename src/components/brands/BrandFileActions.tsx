"use client";

import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { BRAND_FILE_MAX_BYTES, brandFileName, brandFileText, readBrandFile, withoutAField, type BrandSettings } from "@/lib/brand-file";

type Outcome = { ok: true; notes: string[] } | { ok: false; problems: string[] };

/** Whether this CreatorBrio has no such upload. When it cannot say, the reference is kept. */
async function isGone(path: string): Promise<boolean> {
  try {
    return (await fetch(path, { method: "HEAD" })).status === 404;
  } catch {
    return false;
  }
}

/**
 * The whole brand as one JSON file (#522): downloads the form as it stands and
 * fills the form from a file. Neither stores anything; the brand changes when
 * it is saved. A file with anything wrong in it leaves the form as it was.
 */
export function BrandFileActions({ settings, stored, isNew, onImport }: { settings: BrandSettings | null; stored: BrandSettings | undefined; isNew: boolean; onImport: (brand: BrandSettings) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const save = isNew ? "Create brand" : "Save brand";

  const download = () => {
    if (!settings) return;
    const url = URL.createObjectURL(new Blob([brandFileText(settings)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = brandFileName(settings.name);
    link.click();
    // The browser has the file once the click's task is over.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const read = async (file: File): Promise<Outcome> => {
    if (file.size > BRAND_FILE_MAX_BYTES) return { ok: false, problems: ["It is larger than 1 MB, which no brand file is."] };
    const reading = readBrandFile(await file.text(), stored);
    if (!reading.ok) return reading;
    const { brand, leftOut } = reading;
    const notes: string[] = [];
    if (brand.logoPath && (await isGone(brand.logoPath))) {
      brand.logoPath = null;
      notes.push("Its logo is not on this computer, so the brand has none. Upload it below.");
    }
    const gone = await Promise.all(brand.customFonts.map((f) => isGone(f.path)));
    const lost = brand.customFonts.filter((_, i) => gone[i]).map((f) => f.name);
    brand.customFonts = brand.customFonts.filter((_, i) => !gone[i]);
    if (lost.length > 0) notes.push(`These custom fonts are not on this computer and were left out: ${lost.join(", ")}.`);
    if (leftOut.length > 0) notes.push(`This brand has settings the file leaves out. Saving clears them or puts their defaults back: ${leftOut.join(", ")}.`);
    const unseen = withoutAField(brand);
    if (unseen.length > 0) notes.push(`Also imported, with no field of its own below: ${unseen.join("; ")}.`);
    onImport(brand);
    return { ok: true, notes };
  };

  const choose = async (file: File) => {
    setBusy(true);
    setOutcome(await read(file).catch((): Outcome => ({ ok: false, problems: ["It could not be read. Choose it again."] })));
    setBusy(false);
  };

  const lines = outcome === null ? [] : outcome.ok ? outcome.notes : outcome.problems;
  return (
    <section aria-label="Brand file" className="mt-5 max-w-[720px]">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => input.current?.click()}>
          <Upload className="size-4" aria-hidden="true" />
          Import Brand JSON
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={settings === null} onClick={download} aria-describedby="brand-file-hint">
          <Download className="size-4" aria-hidden="true" />
          Download Brand JSON
        </button>
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          aria-label="Brand JSON file"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void choose(file);
          }}
        />
      </div>
      <p id="brand-file-hint" className="mt-2 text-[13px] text-graphite">
        {settings === null
          ? "Fix what is marked in the form to download it."
          : isNew
            ? "Every setting in one file. Download a starter, fill it in yourself or with an AI assistant, and import it here."
            : "Every setting in one file, with what you have changed here. Edit it yourself or with an AI assistant, and import it here."}
      </p>
      {outcome && (
        <div role={outcome.ok ? "status" : "alert"} className={`mt-3 rounded-lg px-4 py-3 text-[14px] ${outcome.ok ? "bg-sheet shadow-[inset_0_0_0_1px_var(--color-rule)]" : "bg-alert-bg"}`}>
          <p className="font-semibold">{outcome.ok ? `The form is filled in from the file. Check it, then choose ${save}.` : "The file wasn't imported, and the form is as it was."}</p>
          {lines.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-1 pl-5">
              {lines.slice(0, 12).map((line) => (
                <li key={line} className="break-words">
                  {line}
                </li>
              ))}
              {lines.length > 12 && <li>And {lines.length - 12} more.</li>}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
