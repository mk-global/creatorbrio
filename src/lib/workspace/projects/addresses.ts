/**
 * Which addresses Claude may ask for in a conversation. Any public one, on any
 * site. What a page says could still try to make Claude carry something out in
 * an address it makes up, so one that neither the person, a search nor a page
 * gave is kept short, and there are only so many of them in one stretch.
 * Words of a search do not become an address that was given because its answer
 * repeats them.
 */
import { ToolRefusal } from "@/lib/claude-session/read";
import { findSourceLinks } from "@/lib/source-retrieval";

const LONGEST = 300;
const MADE_UP = 150;
const KNOWN = 20_000;
/** Of the long ones, so many are kept with the conversation. */
const KEPT = 1_000;

const plain = (address: string): string => (URL.canParse(address) ? new URL(address).href.replace(/#.*$/, "") : address);

/** The same words however they are escaped or written large, to tell whether one stands in the other. */
const bare = (text: string): string => {
  let words = text;
  try {
    words = decodeURIComponent(text);
  } catch {
    // Not every sign of a percent is an escape.
  }
  return words.toLowerCase().replace(/[\s"'\\]/g, "");
};

export class Addresses {
  private readonly known: Set<string>;
  private readonly madeUp = new Set<string>();

  /** `before`: what was given in earlier stretches (`long`). */
  constructor(before: Iterable<string> = []) {
    this.known = new Set(before);
  }

  /** Addresses in something Claude was given, rather than wrote. `asked`: Claude's own words, which the answer may repeat. */
  given(text: string, asked = ""): void {
    const own = bare(asked);
    for (const link of findSourceLinks(text)) if (this.known.size < KNOWN && !own.includes(bare(link.replace(/^https?:\/\/(?:www\.)?/i, "")))) this.known.add(plain(link));
  }

  /** Those that are refused when nothing gave them, for the next stretch. */
  get long(): string[] {
    return [...this.known].filter((a) => a.length > LONGEST).slice(-KEPT);
  }

  check(address: string): void {
    const at = plain(address);
    if (this.known.has(at) || this.madeUp.has(at)) return;
    if (at.length > LONGEST) throw new ToolRefusal("This address is long and came neither from the person nor from a search or a page that was read. Search for what you need, or read the page that links to it with links true; then it can be read. Otherwise ask the person to send the address in a message.");
    if (this.madeUp.size >= MADE_UP) throw new ToolRefusal("Many addresses that nothing gave were tried already. Search for what you need, and read what the search finds.");
    this.madeUp.add(at);
  }
}
