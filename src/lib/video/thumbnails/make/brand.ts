/** A brand in the words a designer is given (#614). It reads a brand and never changes one. */
import type { Brand } from "@/types/brand";

export function brandSaid(brand: Brand): string {
  const t = brand.thumbnails;
  const list = (what: string, all: { name: string }[] | undefined) => (all?.length ? `${what}: ${all.map((p) => p.name).join("; ")}.` : "");
  return [
    `${brand.name}.`,
    brand.playbook?.audience ? `Its audience: ${brand.playbook.audience}` : "",
    brand.styleKeywords.length > 0 ? `Style: ${brand.styleKeywords.join(", ")}.` : "",
    `Colours: ${brand.colors.primary}, ${brand.colors.secondary}, accent ${brand.colors.accent}, light ${brand.colors.background}.`,
    `Fonts: ${brand.fonts.heading} for headings, ${brand.fonts.body} for text.`,
    t?.direction ? `What makes its thumbnails its own: ${t.direction}` : "",
    t?.kept?.length ? `Decided for it before: ${t.kept.join(" ")}` : "",
    list("Likes these techniques", t?.prefer),
    list("Never uses", t?.avoid),
  ]
    .filter(Boolean)
    .join(" ");
}
