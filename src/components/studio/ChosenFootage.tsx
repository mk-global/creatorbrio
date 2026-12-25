/**
 * The footage chosen for what the narrator says (#536): each line with its
 * pictures, where they are from, whether one is held or is no event of the
 * story here and now (a dream, a recap), and why they were chosen, so the person can judge a choice without playing the video. It shows the
 * choice as it was made; the timeline is what plays, and is edited there.
 */
import { momentPictureUrl } from "@/lib/video/studio/api";
import { mediaLabel, runningTime } from "@/lib/video/studio/media-labels";
import type { AutopilotRunView, MediaView } from "@/lib/video/studio/types";
import { TOLD_LABELS } from "@/lib/video/studio/understanding-view";
import type { Production } from "@/types/production";

export function ChosenFootage({ production, report, media }: { production: Production; report: AutopilotRunView["report"]; media: readonly Pick<MediaView, "mediaId" | "originalName">[] }) {
  const said = new Map((production.script?.sections ?? []).flatMap((s) => s.lines.map((l) => [l.id, l.text])));
  const lines = (report?.footage ?? []).flatMap((s) => s.lines).filter((l) => l.moments.length > 0 && said.has(l.lineId));
  if (lines.length === 0) return null;
  const names = new Map(media.map((m) => [m.mediaId, mediaLabel(m.originalName)]));
  const from = (m: (typeof lines)[number]["moments"][number]) => [names.get(m.mediaId)?.episode ?? names.get(m.mediaId)?.title, runningTime(m.atUs)].filter(Boolean).join(", ");
  const how = (m: (typeof lines)[number]["moments"][number]) => [m.told && TOLD_LABELS[m.told], m.hold && "Held still"].filter(Boolean).join(", ");
  return (
    <details className="mb-4 rounded-lg border border-border p-3 text-[13px]">
      <summary className="cursor-pointer font-medium">Why these pictures</summary>
      <p className="mt-1 text-[12px] text-muted-foreground">The pictures chosen for what the narrator says. Your edits on the timeline do not change this list.</p>
      <ul className="mt-3 space-y-4">
        {lines.map((l) => (
          <li key={l.lineId}>
            <p className="break-words">{said.get(l.lineId)}</p>
            <ul className="mt-1.5 grid grid-cols-3 gap-1.5">
              {l.moments.map((m) => (
                <li key={`${m.mediaId}/${m.momentId}/${m.picture}`} className="min-w-0">
                  {/* eslint-disable-next-line @next/next/no-img-element -- a picture served by the app itself, never cached */}
                  <img src={momentPictureUrl(m.mediaId, m.momentId, m.picture - 1)} alt="" loading="lazy" className="aspect-video w-full rounded-sm bg-muted object-contain" />
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">{from(m)}</p>
                  {how(m) && <p className="text-[11px] font-medium">{how(m)}</p>}
                </li>
              ))}
            </ul>
            {l.why && <p className="mt-1 break-words text-muted-foreground">{l.why}</p>}
          </li>
        ))}
      </ul>
    </details>
  );
}
