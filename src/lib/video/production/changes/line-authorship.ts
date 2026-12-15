/**
 * A script line's authorship stamp (#380): who last decided its words or
 * claims. Who made a line cannot be read back from history afterwards (the
 * journal is pruned), so the engine records it as the change is made.
 *
 * After every operation of a change set has applied, each line is compared
 * with the line of the same id in the production the change set was made
 * against: a line with other words or other claims than before, or one that
 * is new, is stamped with the change set's actor and id; any other line keeps
 * the stamp it had, so a change of its delivery or planned timing, or a move
 * that takes it out and puts it back as it was, never changes who decided it.
 * An operation never supplies a stamp (`validate.ts` refuses one), and a
 * line from before schema 5 that nothing changed keeps having none.
 */
import type { Production, Provenance, ScriptLine } from "@/types/production";

const linesOf = (doc: Production): ScriptLine[] => (doc.script?.sections ?? []).flatMap((s) => s.lines);

const sameClaims = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** Stamps every line of `after` whose words or claims differ from the same line in `before` (or that is new) with `author`, and keeps every other line's stamp as it was. */
export function stampLineAuthors(before: Production, after: Production, author: Provenance): void {
  const was = new Map(linesOf(before).map((l) => [l.id, l]));
  for (const line of linesOf(after)) {
    const prior = was.get(line.id);
    if (prior && prior.text === line.text && sameClaims(prior.claimIds, line.claimIds)) {
      if (prior.author) line.author = { ...prior.author };
      else delete line.author;
    } else {
      line.author = { by: author.by, changeSetId: author.changeSetId };
    }
  }
}
