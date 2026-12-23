import Link from "next/link";

import { playbookParts } from "@/lib/video-playbook";
import type { Brand } from "@/types/brand";
import { Row, Switch } from "./SummaryParts";

const link = "font-medium underline underline-offset-2 hover:text-ink";

/**
 * What the video takes from its brand's Video Playbook (#512), readable before
 * it is made and with nothing to confirm. Turning it off leaves it out of this
 * video only. The video being set up is kept while the brand is edited.
 */
export function PlaybookRow({ brand, on, onChange }: { brand: Brand | null; on: boolean; onChange: (on: boolean) => void }) {
  if (!brand) return null;
  const edit = `/brands/${encodeURIComponent(brand.id)}#playbook`;
  const playbook = brand.playbook;
  const parts = playbook ? playbookParts(playbook) : [];
  const lessons = playbook?.lessons ?? [];
  if (!playbook || (parts.length === 0 && lessons.length === 0 && !playbook.mix)) {
    return (
      <Row label="Video Playbook">
        <p className="text-[13px] text-graphite">
          None yet.{" "}
          <Link href={edit} className={link}>
            Set one up
          </Link>{" "}
          and this brand&apos;s videos start from it.
        </p>
      </Row>
    );
  }
  return (
    <Row label="Video Playbook">
      <label className="flex cursor-pointer items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold text-ink">{on ? "Used for this video" : "Not used"}</span>
          <span className="block text-[13px] text-graphite">{on ? "What you write here comes first." : "Only what you write here is followed."}</span>
        </span>
        <Switch checked={on} onChange={onChange} />
      </label>
      {on && (
        <details className="mt-2 text-[13px] text-graphite">
          <summary className="cursor-pointer font-medium hover:text-ink">See what it says</summary>
          <dl className="mt-2 max-h-[280px] space-y-2 overflow-y-auto">
            {parts.map((p) => (
              <div key={p.label}>
                <dt className="font-semibold text-ink">{p.label}</dt>
                <dd className="break-words whitespace-pre-line">{p.text}</dd>
              </div>
            ))}
            {lessons.length > 0 && (
              <div>
                <dt className="font-semibold text-ink">Lessons</dt>
                {lessons.map((l) => (
                  <dd key={l.id} className="break-words">{l.text}</dd>
                ))}
              </div>
            )}
          </dl>
          <Link href={edit} className={`${link} mt-2 inline-block`}>
            Edit the brand
          </Link>
        </details>
      )}
    </Row>
  );
}
