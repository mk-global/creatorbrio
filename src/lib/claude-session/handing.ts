/**
 * What the person said, and what else Claude has to hear, on its way to it.
 * Handed over once in a stretch, and kept as waiting until Claude gave another
 * answer after it: a stretch that is stopped or breaks in between has not lost
 * it, and the next one hands it over again.
 */
import { Mutex } from "async-mutex";
import type { SessionStore } from "./store";
import type { SessionMessage, SessionRecord } from "./types";

/** Something Claude has to hear beside the person's words. */
export interface News<R> {
  text: string;
  /** Keeps that it was heard, once it was. */
  heard?(record: R): void;
}

export class Handing<R extends SessionRecord> {
  private readonly handed = new Set<string>();
  private open: Array<{ during: string | null; ids: string[]; news: News<R> | null }> = [];
  /** The answer Claude is giving. */
  private current: string | null = null;
  private written: Promise<unknown> = Promise.resolve();
  private readonly taking = new Mutex();

  constructor(
    private readonly store: SessionStore<R>,
    private readonly id: string,
    private readonly inWords: (message: SessionMessage) => string,
    /** `first` at the beginning of a stretch, before Claude asked for anything. */
    private readonly news?: (when: { first: boolean }) => Promise<News<R> | null>
  ) {}

  /** What Claude has not been given yet, in words. */
  async take({ first = false }: { first?: boolean } = {}): Promise<string[]> {
    return this.taking.runExclusive(async () => {
      const news = (await this.news?.({ first })) ?? null;
      const waiting = ((await this.store.read(this.id))?.messages ?? []).filter((m) => m.waiting && !this.handed.has(m.id));
      if (!news && waiting.length === 0) return [];
      for (const m of waiting) this.handed.add(m.id);
      this.open.push({ during: this.current, ids: waiting.map((m) => m.id), news });
      return [...(news ? [news.text] : []), ...waiting.map((m) => this.inWords(m))];
    });
  }

  /** Claude gives this answer: what it was handed during an earlier one has reached it. */
  answered(id: string): void {
    if (id === this.current) return;
    this.current = id;
    const reached = this.open.filter((h) => h.during !== id);
    if (reached.length === 0) return;
    this.open = this.open.filter((h) => h.during === id);
    const ids = new Set(reached.flatMap((h) => h.ids));
    this.written = this.written
      .then(() =>
        this.store.update(this.id, (r) => {
          for (const m of r.messages) if (ids.has(m.id)) delete m.waiting;
          for (const h of reached) h.news?.heard?.(r);
        })
      )
      .catch(() => undefined);
  }

  /** Until what reached Claude is on record. */
  async settled(): Promise<void> {
    await this.written;
  }
}
