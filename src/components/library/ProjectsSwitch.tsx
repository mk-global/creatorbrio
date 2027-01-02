import Link from "next/link";
import { cn } from "@/lib/utils";

const PARTS = [
  { href: "/projects", label: "Designs" },
  { href: "/projects/documents", label: "Documents and pictures" },
] as const;

/** The two parts of Projects: what is designed, and the words and pictures kept beside it (#630). */
export function ProjectsSwitch({ at }: { at: (typeof PARTS)[number]["href"] }) {
  return (
    <nav aria-label="Parts of Projects" className="mt-5 inline-flex max-w-full rounded-lg bg-hover p-1">
      {PARTS.map(({ href, label }) => (
        <Link key={href} href={href} aria-current={at === href ? "page" : undefined} className={cn("flex h-8 items-center rounded-md px-3 text-[13.5px] font-medium whitespace-nowrap", at === href ? "bg-sheet shadow-[0_1px_2px_color-mix(in_srgb,var(--color-ink)_15%,transparent)]" : "text-graphite hover:text-ink")}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
