import Link from "next/link";

import type { LearnedRead } from "@/components/brands/useLearned";
import { playbookParts, saidOf, withLearned } from "@/lib/video-playbook";
import { measureInWords, STRENGTH_LABELS } from "@/lib/video/director/rules";
import { CATEGORY_LABELS } from "@/lib/video/studio/motion-library";
import type { Brand } from "@/types/brand";
import { GRAPHIC_KINDS, type BrandPlaybook, type PlaybookGraphics } from "@/types/playbook";
import { Row, Switch } from "./SummaryParts";

const link = "font-medium underline underline-offset-2 hover:text-ink";

/** How the brand likes its motion graphics (#531), in words; empty when they are as designed and of any kind. */
function graphicsSaid({ energy, pace, size, kinds = {} }: PlaybookGraphics): string {
  const how = [energy && energy !== "any" && `${energy} energy`, pace && pace !== "as-designed" && `${pace} than designed`, size && size !== "as-designed" && `${size} over the film`].filter(Boolean).join(", ");
  const never = GRAPHIC_KINDS.filter((kind) => kinds[kind] === "never").map((kind) => CATEGORY_LABELS[kind].toLowerCase()).join(", ");
  return [how && `${how[0].toUpperCase()}${how.slice(1)}.`, never && `Never: ${never}.`].filter(Boolean).join(" ");
}

const LEARNED = "Motion graphics, learned from your videos";

/** What the playbook says, by its parts: how the motion graphics are comes from the brand itself and then from its videos, as it does at a start. */
function partsOf(playbook: BrandPlaybook | undefined, learned: LearnedRead): Array<{ label: string; text: string }> {
  const own = playbook?.graphics;
  const taught = Array.isArray(learned) ? withLearned(null, learned.filter((l) => saidOf(own ?? {}, l) === undefined))?.graphics : undefined;
  const said = own && (graphicsSaid(own) || (taught ? "" : "As designed, of any kind."));
  return [
    ...(playbook?.rules?.length ? [{ label: "Rules", text: playbook.rules.map((r) => `${STRENGTH_LABELS[r.strength]}: ${r.text}${r.measure ? ` (${measureInWords(r.measure)})` : ""}`).join("\n") }] : []),
    ...(playbook ? playbookParts(playbook) : []),
    ...(playbook?.music ? [{ label: "Music", text: `${playbook.music.name}, ${playbook.music.level}.` }] : []),
    ...(said ? [{ label: "Motion graphics", text: said }] : []),
    ...(taught ? [{ label: LEARNED, text: graphicsSaid(taught) }] : []),
    ...(learned === "unread" ? [{ label: LEARNED, text: "This could not be read now." }] : []),
  ];
}

/**
 * What the video takes from its brand's Video Playbook (#512) and from what
 * the brand's videos taught (#531), readable before it is made and with
 * nothing to confirm. Turning it off leaves all of it out of this video only.
 * The video being set up is kept while the brand is edited.
 */
export function PlaybookRow({ brand, learned, on, onChange }: { brand: Brand | null; learned: LearnedRead; on: boolean; onChange: (on: boolean) => void }) {
  if (!brand) return null;
  const edit = `/brands/${encodeURIComponent(brand.id)}#playbook`;
  const playbook = brand.playbook;
  const parts = partsOf(playbook, learned);
  const lessons = playbook?.lessons ?? [];
  if (parts.length === 0 && lessons.length === 0 && !playbook?.mix) {
    return (
      <Row label="Video Playbook">
        <p className="text-[13px] text-graphite">
          {learned === null ? (
            "Reading what this brand’s videos teach…"
          ) : (
            <>
              None yet.{" "}
              <Link href={edit} className={link}>
                Set one up
              </Link>{" "}
              and this brand&apos;s videos start from it.
            </>
          )}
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
