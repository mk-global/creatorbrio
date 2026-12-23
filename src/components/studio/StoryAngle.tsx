import { cn } from "@/lib/utils";
import { storyNotes, storyOf } from "@/lib/video/studio/story";
import type { AutopilotRunView } from "@/lib/video/studio/types";
import type { Production, ScenePicture } from "@/types/production";

const LINK = { opening: "Opens on", cause: "Because of that", contrast: "But", discovery: "Then we learn" } as const;

/** The pictures chosen for lines the script still has (#513). */
function chosenPictures(production: Production): ScenePicture[] {
  const lines = new Set((production.script?.sections ?? []).flatMap((s) => s.lines.map((l) => l.id)));
  return (production.storyboard?.scenes ?? []).flatMap((s) => s.visual.pictures ?? []).filter((p) => lines.has(p.lineId));
}

/**
 * What the video's story is (#515): the question it raises, how it sees it,
 * why it opens as it does, its beats and its answer, as planned when the
 * script was written, the pictures chosen for its lines (#513), and what the review of the whole story still advises.
 * Nothing here asks for a decision. Empty for a video with neither.
 */
export function StoryAngle({ production, report }: { production: Production; report: AutopilotRunView["report"] }) {
  const story = storyOf(production);
  const notes = storyNotes(report);
  const pictures = chosenPictures(production);
  if (!story && notes.length === 0) return null;
  return (
    <section aria-label="The story" className="mb-4 rounded-lg border border-border p-3 text-[13px]">
      {story && (
        <>
          <h3 className="text-[14px] font-semibold text-balance">{story.plan.question}</h3>
          <p className="mt-1 text-muted-foreground">{story.plan.angle}</p>
          <details className="mt-2">
            <summary className="cursor-pointer font-medium">How it is told</summary>
            <dl className="mt-2 space-y-2">
              {story.opening && (
                <div>
                  <dt className="font-semibold">Why this opening</dt>
                  <dd className="text-muted-foreground">{story.opening}</dd>
                </div>
              )}
              <div>
                <dt className="font-semibold">Beats</dt>
                <dd>
                  <ol className="mt-1 space-y-1.5">
                    {story.plan.beats.map((b, i) => (
                      <li key={i} className="text-muted-foreground">
                        <span className="font-medium text-foreground">{LINK[b.link]}:</span> {b.beat}
                      </li>
                    ))}
                  </ol>
                </dd>
              </div>
              <div>
                <dt className="font-semibold">Ending</dt>
                <dd className="text-muted-foreground">{story.plan.ending}</dd>
              </div>
              {story.plan.pictures && (
                <div>
                  <dt className="font-semibold">Pictures that would help</dt>
                  {story.plan.pictures.map((p, i) => (
                    <dd key={i} className="text-muted-foreground">
                      {p.kind === "still" ? "A still" : "An illustration"}: {p.shows}
                    </dd>
                  ))}
                </div>
              )}
              {pictures.length > 0 && (
                <div>
                  <dt className="font-semibold">Pictures chosen for its lines</dt>
                  {pictures.map((p) => (
                    <dd key={p.lineId} className="text-muted-foreground">
                      {p.kind === "hold" ? `A held frame: ${p.purpose}` : `A card: “${p.text}”`}
                    </dd>
                  ))}
                </div>
              )}
            </dl>
            <p className="mt-2 text-[12px] text-muted-foreground">Planned when the script was written. Your edits do not change it.</p>
          </details>
        </>
      )}
      {notes.length > 0 && (
        <details className={cn(story && "mt-2 border-t border-border pt-2")}>
          <summary className="cursor-pointer font-medium">{notes.length === 1 ? "1 suggestion about the story" : `${notes.length} suggestions about the story`}</summary>
          <ul className="mt-2 space-y-2 text-muted-foreground">
            {notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
          <p className="mt-2 text-[12px] text-muted-foreground">Use them or leave them: they hold nothing up.</p>
        </details>
      )}
    </section>
  );
}
