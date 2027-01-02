/**
 * What Claude wrote, with the little markup it uses: paragraphs, lists,
 * headings, bold, code and links. Everything becomes elements of the page,
 * never markup of its own, and a link leads only to the web.
 */
import { Fragment, type ReactNode } from "react";

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="break-words underline decoration-rule-strong underline-offset-4 hover:decoration-ink">
      {children}
    </a>
  );
}

function inline(text: string): ReactNode {
  return text.split(INLINE).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("**")) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={i} className="rounded bg-hover px-1 py-0.5 font-mono text-[0.88em]">{part.slice(1, -1)}</code>;
    const named = /^\[([^\]]+)\]\((.+)\)$/.exec(part);
    return <Link key={i} href={named ? named[2] : part}>{named ? named[1] : part}</Link>;
  });
}

type Block = { kind: "text" | "head"; lines: string[] } | { kind: "list"; ordered: boolean; start: number; lines: string[] };

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let open = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "") {
      open = false;
      continue;
    }
    const last = open ? blocks.at(-1) : undefined;
    const point = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    const head = /^#{1,4}\s+(.*)$/.exec(line);
    if (point) {
      const ordered = point[1] !== undefined;
      const list = blocks.at(-1);
      // A blank line between two points does not end a list.
      if (list?.kind === "list" && list.ordered === ordered) list.lines.push(point[2]);
      else blocks.push({ kind: "list", ordered, start: Number(point[1] ?? 1), lines: [point[2]] });
    } else if (head) blocks.push({ kind: "head", lines: [head[1]] });
    else if (last?.kind === "text") last.lines.push(line);
    else if (last?.kind === "list" && /^\s/.test(line)) last.lines[last.lines.length - 1] += ` ${line.trim()}`;
    else blocks.push({ kind: "text", lines: [line] });
    open = !head;
  }
  return blocks;
}

export function Said({ text }: { text: string }) {
  return (
    <div className="space-y-3 break-words">
      {blocksOf(text).map((b, i) => {
        if (b.kind === "list") {
          const points = b.lines.map((l, n) => <li key={n}>{inline(l)}</li>);
          return b.ordered ? <ol key={i} start={b.start} className="list-decimal space-y-1 pl-5">{points}</ol> : <ul key={i} className="list-disc space-y-1 pl-5">{points}</ul>;
        }
        const body = b.lines.map((l, n) => (
          <Fragment key={n}>
            {n > 0 && <br />}
            {inline(l)}
          </Fragment>
        ));
        return <p key={i} className={b.kind === "head" ? "font-semibold" : undefined}>{body}</p>;
      })}
    </div>
  );
}
