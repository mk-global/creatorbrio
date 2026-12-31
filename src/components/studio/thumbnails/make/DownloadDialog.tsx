"use client";

/** The finished picture as a file (#614). The project keeps every part editable; the file is only a picture of it. */
import { useState } from "react";
import { Download, Loader2 } from "lucide-react";

import type { MakingCalls } from "@/lib/video/studio/making";
import { saveBlob } from "../../ExportDownloads";
import { Modal } from "../../library/Modal";
import { problemOf } from "../../motion/useMotion";

const FILES = [
  { width: 3840, format: "jpeg", name: "For YouTube", hint: "3840 by 2160, JPEG. The size YouTube recommends." },
  { width: 1280, format: "jpeg", name: "Small", hint: "1280 by 720, JPEG. For sending and for older tools." },
  { width: 1920, format: "png", name: "For further work", hint: "1920 by 1080, PNG, without loss." },
  { width: 3840, format: "png", name: "Largest", hint: "3840 by 2160, PNG, without loss. A larger file." },
] as const;

const sizeSaid = (bytes: number) => (bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

export function DownloadDialog({ calls, saved, projectId, conceptId, name, onClose }: { calls: MakingCalls; saved: () => Promise<boolean>; projectId: string; conceptId: string; name: string; onClose: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const get = async ({ width, format }: (typeof FILES)[number]) => {
    setBusy(`${width}${format}`);
    setSaid(null);
    try {
      // The file is drawn from what is stored, so what was just changed is stored first.
      if (!(await saved())) return setSaid({ ok: false, text: "Your last change could not be saved, so the file would not show it. Download again to try once more." });
      const { blob, name: file } = await calls.picture(projectId, conceptId, width, format);
      saveBlob(blob, file);
      setSaid({ ok: true, text: `Downloaded ${file}, ${sizeSaid(blob.size)}.` });
    } catch (e) {
      setSaid({ ok: false, text: problemOf(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal title="Download" description={name} onClose={onClose} width={520}>
      <ul className="mt-4 divide-y divide-rule">
        {FILES.map((f) => {
          const key = `${f.width}${f.format}`;
          return (
            <li key={key} className="flex items-center gap-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">{f.name}</span>
                <span className="block text-[13px] text-graphite">{f.hint}</span>
              </span>
              <button type="button" className={f === FILES[0] ? "btn btn-primary btn-sm" : "btn btn-quiet btn-sm"} disabled={busy !== null} aria-label={`Download: ${f.name}`} onClick={() => void get(f)}>
                {busy === key ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Download className="size-4" aria-hidden />}
                Download
              </button>
            </li>
          );
        })}
      </ul>
      <p role="status" className={said?.ok === false ? "mt-2 text-[14px] text-alert" : "mt-2 text-[14px] text-graphite"}>
        {said?.text ?? "Everything stays here to be changed later; the file is a picture of it."}
      </p>
    </Modal>
  );
}
