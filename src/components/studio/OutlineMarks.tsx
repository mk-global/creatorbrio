/** The marks beside an Outline line: their tones, their ids, and the latest pass's editorial findings (#356). */
import { AlertTriangle, MessageSquare } from "lucide-react";

import type { EditorialLineMark } from "@/lib/video/studio/autopilot-status";
import { cn } from "@/lib/utils";
import type { Scene } from "@/types/production";

const NEUTRAL = { box: "border-border bg-muted/40", icon: "text-muted-foreground", Icon: MessageSquare } as const;

/** A held line needs the person's attention and nothing failed, so its mark is in the Warning tone, as an open finding's is. */
export const HELD = { box: "border-warning/40 bg-warning-surface", icon: "text-warning" } as const;

/**
 * An editorial finding's mark, by its code, and by whether the line has changed since the review judged it, when the
 * finding is about words the line no longer has and asks nothing more of it. The Warning tone is `Notice`'s
 * (`src/components/ui/notice.tsx`), text in the foreground colour.
 */
const EDITORIAL = {
  editorial_open: { label: "Editorial finding, open.", says: "It holds the video from review; rewriting the line here makes it yours and settles it.", box: "border-warning/40 bg-warning-surface", icon: "text-warning", Icon: AlertTriangle },
  editorial_on_your_line: { label: "Editorial finding on your line.", says: "Automatic production never rewrites it.", ...NEUTRAL },
  changed: { label: "Editorial finding, from before this line changed.", says: "The latest pass reviewed the line as it was; the next pass reviews it as it is now, and leaves out a line you rewrote, which is yours.", ...NEUTRAL },
} as const;

export function EditorialMarks({ id, marks }: { id: string; marks: readonly EditorialLineMark[] }) {
  return (
    <div id={id} className="col-start-2 space-y-1">
      {marks.map((mark, i) => {
        const { label, says, box, icon, Icon } = EDITORIAL[mark.changed ? "changed" : mark.code];
        return (
          <p key={i} className={cn("flex items-start gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-relaxed text-foreground", box)}>
            <Icon aria-hidden className={cn("mt-0.5 h-3 w-3 shrink-0", icon)} />
            <span className="min-w-0 break-words">
              <span className="font-medium">{label}</span> {mark.message} {says}
            </span>
          </p>
        );
      })}
    </div>
  );
}

/** A mark's id, by its scene and its line: ids hold no `:`, so no two pairs give one id. */
export const markId = (kind: "held" | "editorial" | "locked" | "voice", scene: Scene, lineId: string) => `outline-${kind}-${scene.id}:${lineId}`;
