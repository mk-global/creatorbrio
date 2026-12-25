/** Plain words of bounded length, without anything invisible. */
export function plainWords(value: unknown, max: number): string {
  const text = typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\u2014/g, "-").replace(/\s+/g, " ").trim() : "";
  const all = Array.from(text);
  if (all.length <= max) return text;
  // Ends at a word, and says that it was cut.
  return `${all.slice(0, max - 1).join("").replace(/[\s,;:]+\S*$/, "")}\u2026`;
}
