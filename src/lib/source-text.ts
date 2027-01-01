/**
 * Turns a retrieved page into plain text for planning: the title, headings,
 * paragraphs and list items, in document order. Script, style and template
 * content is dropped, entities are decoded and whitespace is collapsed. The
 * result is untrusted data, never markup or instructions.
 */

export const MAX_SOURCE_TEXT_CHARS = 20_000;

export interface ExtractedText {
  title: string;
  text: string;
  truncated: boolean;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’",
  ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", copy: "©",
  reg: "®", trade: "™", middot: "·", bull: "•", deg: "°",
  times: "×", divide: "÷", euro: "€", pound: "£", yen: "¥", cent: "¢",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (match, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      // Out-of-range and surrogate code points are not characters.
      if (!Number.isFinite(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return " ";
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[ref.toLowerCase()] ?? match;
  });
}

const collapsed = (text: string): string => decodeEntities(text).replace(/\s+/g, " ").trim();

type Part = { text: string } | { tag: string; closes: boolean; attributes: string };

/** Elements whose content is never page text; it is left out with them. */
const NOT_TEXT = new Set(["script", "style", "template", "noscript", "svg", "iframe", "object"]);
/** What a tag's attributes are read from at most. */
const TAG_CHARS = 8_000;

/**
 * A page as its words and its tags, in order, without comments and without
 * what is never text. It goes through the page once and never back, whatever
 * is in it: a page is a stranger's, and one pattern over all of it that tries
 * again from every place can keep the server busy for minutes.
 */
function* partsOf(html: string): Generator<Part> {
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) break;
    if (open > at) yield { text: html.slice(at, open) };
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end < 0) return;
      at = end + 3;
      // What stood on both sides of it stays two words.
      yield { text: " " };
      continue;
    }
    // A sign in a sentence, such as "p < 0.05", begins no tag.
    if (!/[a-z/!?]/i.test(html[open + 1] ?? "")) {
      yield { text: "<" };
      at = open + 1;
      continue;
    }
    const end = html.indexOf(">", open);
    // No tag ends any more: the rest is words.
    if (end < 0) {
      at = open;
      break;
    }
    at = end + 1;
    const closes = html[open + 1] === "/";
    const from = open + (closes ? 2 : 1);
    const tag = /^[a-z][a-z0-9]*/i.exec(html.slice(from, from + 40))?.[0].toLowerCase() ?? "";
    yield { tag, closes, attributes: closes || tag === "" ? "" : html.slice(from + tag.length, Math.min(end, from + TAG_CHARS)) };
    if (closes || !NOT_TEXT.has(tag)) continue;
    const ending = new RegExp(`</${tag}\\s*>`, "gi");
    ending.lastIndex = at;
    if (!ending.exec(html)) return;
    at = ending.lastIndex;
  }
  if (at < html.length) yield { text: html.slice(at) };
}

/** A tag's attributes by name, the first of each. */
function attributesOf(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, name, quoted, single, bare] of tag.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g)) {
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, quoted ?? single ?? bare ?? "");
  }
  return found;
}

/** What a page says of itself for previews: these stand in its head also where the page itself shows nothing without a script. */
export interface PageCard {
  title: string;
  description: string;
  site: string;
  author: string;
  published: string;
  /** The address of its preview picture, as the page gives it. */
  picture: string;
}
export function pageCard(html: string): PageCard {
  const meta = new Map<string, string>();
  for (const part of partsOf(html)) {
    if (!("tag" in part) || part.tag !== "meta" || part.closes) continue;
    const of = attributesOf(part.attributes);
    const key = (of.get("property") ?? of.get("name") ?? of.get("itemprop"))?.toLowerCase();
    const value = of.get("content");
    if (key && value !== undefined && !meta.has(key)) meta.set(key, collapsed(value));
  }
  const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v) ?? "";
  return {
    title: first("og:title", "twitter:title"),
    description: first("og:description", "twitter:description", "description"),
    site: first("og:site_name", "application-name"),
    author: first("author", "article:author", "twitter:creator"),
    published: first("article:published_time", "og:updated_time", "date"),
    picture: first("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"),
  };
}

/** Where a page names an address in an attribute. */
const ADDRESSED = ["href", "src", "data-src", "poster", "content", "srcset"] as const;
const MAY_NAME = new RegExp(`\\b(?:${ADDRESSED.join("|")})\\b`, "i");

/** The addresses in a page's attributes, whole, in order, each as the page gives it and at most `most` of them. */
export function* namedAddresses(html: string, base: string, most: number): Generator<string> {
  let read = 0;
  for (const part of partsOf(html)) {
    if (!("tag" in part) || !MAY_NAME.test(part.attributes)) continue;
    const of = attributesOf(part.attributes);
    for (const name of ADDRESSED) {
      const value = decodeEntities(of.get(name) ?? "").trim();
      // What stands in "content" is mostly words.
      if (value === "" || (name === "content" && !/^(?:https?:|\/)/i.test(value))) continue;
      for (const one of name === "srcset" ? value.split(/,\s+/).map((v) => v.trim().split(/\s/)[0]) : [value]) {
        if (++read > most) return;
        if (URL.canParse(one, base)) yield new URL(one, base).href;
      }
    }
  }
}

const BLOCK = /^(h[1-6]|p|li)$/;

export function extractText(html: string): ExtractedText {
  let title: string | null = null;
  let lines: string[] = [];
  /** The words of the title, heading, paragraph or list item it is in. */
  let inTitle: string[] | null = null;
  let block: { tag: string; words: string[] } | null = null;
  /** How many lines there were when the head began: what is in it is no page text once it ends. */
  let head: number | "over" | null = null;
  const ended = () => {
    const text = block ? collapsed(block.words.join("")) : "";
    if (text) lines.push(block!.tag[0] === "h" ? `${"#".repeat(Number(block!.tag[1]))} ${text}` : block!.tag === "li" ? `- ${text}` : text);
    block = null;
  };
  for (const part of partsOf(html)) {
    if ("text" in part) {
      inTitle?.push(part.text);
      block?.words.push(part.text);
      continue;
    }
    const { tag, closes } = part;
    if (tag === "title") {
      if (!closes) inTitle ??= title === null ? [] : null;
      else if (inTitle) {
        title = collapsed(inTitle.join(""));
        inTitle = null;
      }
    }
    if (tag === "head" && !closes) head ??= lines.length;
    if (tag === "head" && closes && typeof head === "number") {
      lines = lines.slice(0, head);
      block = null;
      head = "over";
    }
    if (BLOCK.test(tag) && !closes) {
      ended();
      block = { tag, words: [] };
    } else if (block?.tag === tag && closes) ended();
    else {
      inTitle?.push(" ");
      block?.words.push(" ");
    }
  }
  ended();
  const full = [title, ...lines].filter(Boolean).join("\n");
  const truncated = full.length > MAX_SOURCE_TEXT_CHARS;
  const text = truncated ? full.slice(0, MAX_SOURCE_TEXT_CHARS) : full;
  return { title: title ?? "", text, truncated };
}

/** Plain text pages are kept as they are, with whitespace collapsed per line. */
export function extractPlainText(body: string): ExtractedText {
  const full = body
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  const truncated = full.length > MAX_SOURCE_TEXT_CHARS;
  return { title: "", text: truncated ? full.slice(0, MAX_SOURCE_TEXT_CHARS) : full, truncated };
}

/** Of a page with more links than this, the first are enough. */
const LINKS_READ = 5_000;

/** The addresses a page links to, each once, with the words of its link. */
export function linksOf(html: string, base: string): Array<{ text: string; url: string }> {
  const found = new Map<string, string>();
  let link: { href: string; words: string[] } | null = null;
  let read = 0;
  const ended = () => {
    const href = link ? decodeEntities(link.href).trim() : "";
    const words = link ? collapsed(link.words.join("")).slice(0, 120) : "";
    link = null;
    if (!href || !URL.canParse(href, base)) return;
    const url = new URL(href, base);
    url.hash = "";
    if ((url.protocol === "https:" || url.protocol === "http:") && url.href !== base && !found.get(url.href)) found.set(url.href, words);
  };
  for (const part of partsOf(html)) {
    if ("text" in part) link?.words.push(part.text);
    else if (part.tag !== "a") link?.words.push(" ");
    else {
      ended();
      if (part.closes) continue;
      if (++read > LINKS_READ) break;
      const href = attributesOf(part.attributes).get("href");
      if (href) link = { href, words: [] };
    }
  }
  ended();
  return [...found].map(([url, text]) => ({ text, url }));
}

/** The delimiters of an untrusted page block; page text can never contain them. */
export const UNTRUSTED_PAGE_OPEN = "<untrusted-page-content>";
export const UNTRUSTED_PAGE_CLOSE = "</untrusted-page-content>";

/**
 * Makes any spelling of the block's delimiters in page text inert, so a page
 * cannot close its block early or open a new one. Extraction decodes entities,
 * so `&lt;/untrusted-page-content&gt;` in a page arrives here as the real
 * delimiter; it becomes `‹/untrusted-page-content>`.
 */
export function neutralizePageDelimiters(text: string): string {
  return text.replace(/<(\s*(?:\/\s*)?untrusted-page-content)/gi, "\u2039$1");
}

/** A page's text inside the untrusted-content delimiters, with any delimiter in it made inert. */
export function untrustedPageContent(page: { title: string; text: string; truncated: boolean }): string {
  const title = page.title ? `Title: ${neutralizePageDelimiters(page.title)}\n` : "";
  return `${UNTRUSTED_PAGE_OPEN}\n${title}${neutralizePageDelimiters(page.text)}${page.truncated ? "\n[truncated]" : ""}\n${UNTRUSTED_PAGE_CLOSE}`;
}
