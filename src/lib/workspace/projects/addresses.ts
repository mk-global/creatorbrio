/**
 * Which addresses Claude may ask for in a conversation. Any public one, on any
 * site. What a page says could still try to make Claude carry something out in
 * an address it makes up, so one that neither the person, a search nor a page
 * gave is kept short, and there are only so many of them in one stretch.
 */
import { ToolRefusal } from "@/lib/claude-session/read";
import { findSourceLinks } from "@/lib/source-retrieval";

const LONGEST = 300;
const MADE_UP = 150;
const KNOWN = 20_000;

const plain = (address: string): string => (URL.canParse(address) ? new URL(address).href.replace(/#.*$/, "") : address);

export class Addresses {
  private readonly known = new Set<string>();
  private readonly madeUp = new Set<string>();

  /** Addresses in something Claude was given, rather than wrote. */
  given(text: string): void {
    for (const link of findSourceLinks(text.replaceAll("\\n", " ").replaceAll('\\"', " "))) if (this.known.size < KNOWN) this.known.add(plain(link));
  }

  check(address: string): void {
    const at = plain(address);
    if (this.known.has(at) || this.madeUp.has(at)) return;
    if (at.length > LONGEST) throw new ToolRefusal("This address is long and came neither from the person nor from a search or a page that was read. Search for what you need, or read the page that links to it with links true; then it can be read. Otherwise ask the person to send the address in a message.");
    if (this.madeUp.size >= MADE_UP) throw new ToolRefusal("Many addresses that nothing gave were tried already. Search for what you need, and read what the search finds.");
    this.madeUp.add(at);
  }
}
