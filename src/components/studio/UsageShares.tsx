/**
 * How a video's time is shared, as one bar and its legend (#514). The legend
 * is a table that names every part with its seconds and share, and the
 * playbook's aim beside it when there is one, so nothing is told by colour
 * alone and the bar itself is left out of what a screen reader hears.
 */
import { cn } from "@/lib/utils";
import type { Measure } from "@/lib/video/usage/types";

export interface ShareRow {
  key: string;
  label: string;
  /** Its colour in the bar; absent for a total of rows above it. */
  tone?: string;
  measure: Measure;
  /** The playbook's aim, in percent. */
  aim?: number;
}

export function percentOf(frames: number, total: number): string {
  const percent = total > 0 ? (frames * 100) / total : 0;
  return percent > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`;
}

/** Seconds, to a tenth when there are few of them. An estimate says "about". */
export function secondsOf({ frames, basis }: Measure, fps: number): string {
  const s = frames / fps;
  const shown = s < 10 ? Math.round(s * 10) / 10 : Math.round(s);
  return `${basis === "estimated" ? "about " : ""}${shown} s`;
}

export function UsageShares({ title, rows, total, fps }: { title: string; rows: readonly ShareRow[]; total: number; fps: number }) {
  const parts = rows.filter((r) => r.tone && r.measure.frames > 0);
  const aims = rows.some((r) => r.aim !== undefined);
  return (
    <div className="mt-4">
      <div aria-hidden className="flex h-3 gap-px overflow-hidden rounded-full bg-muted">
        {parts.map((r) => (
          <span key={r.key} className={cn("min-w-[2px] basis-0", r.tone)} style={{ flexGrow: r.measure.frames }} />
        ))}
      </div>
      <table className="mt-2 w-full border-collapse text-xs">
        <thead>
          <tr className="text-[11px] text-muted-foreground">
            <th scope="col" className="pb-1 text-left text-xs font-medium text-foreground">
              {title}
            </th>
            <th scope="col" className="pb-1 pl-2 text-right font-normal">
              Time
            </th>
            <th scope="col" className="pb-1 pl-2 text-right font-normal">
              Share
            </th>
            {aims && (
              <th scope="col" className="pb-1 pl-2 text-right font-normal">
                Aim
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={cn("align-baseline", !r.tone && "border-t border-border font-medium")}>
              <th scope="row" className={cn("py-0.5 text-left text-foreground", r.tone ? "font-normal" : "font-medium")}>
                <span className="flex items-baseline gap-2">
                  {r.tone && <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-[2px]", r.tone)} />}
                  <span className="min-w-0">{r.label}</span>
                </span>
              </th>
              <td className="whitespace-nowrap py-0.5 pl-2 text-right tabular-nums text-muted-foreground">{secondsOf(r.measure, fps)}</td>
              <td className="whitespace-nowrap py-0.5 pl-2 text-right tabular-nums text-foreground">{percentOf(r.measure.frames, total)}</td>
              {aims && <td className="whitespace-nowrap py-0.5 pl-2 text-right tabular-nums text-muted-foreground">{r.aim === undefined ? "" : `${r.aim}%`}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
