import { EventEmitter } from 'node:events';
import type { BookId, Quote } from '../types.js';

/**
 * Estado em memória das odds de todas as casas.
 *
 * Eventos:
 *  - `update` (quote): preço mudou
 *  - `keys` (book?): conjunto de mercados da casa mudou (entrou/saiu) — dispara novo matching;
 *    sem casa = todas (ex.: lista de pares bloqueados mudou)
 *  - `availability` (book, available)
 */
export class OddsStore extends EventEmitter {
  private readonly quotes = new Map<string, Quote>();
  private readonly ttl = new Map<BookId, number>();
  private readonly unavailable = new Set<BookId>();
  /** Idade máxima de uma odd de jogo em andamento (0 = sem limite extra) */
  private liveMaxAgeMs = 0;
  /** Casas por push (WebSocket): preço parado continua valendo; a queda da conexão suspende a casa */
  private livePushBooks = new Set<BookId>();

  /** Define por quanto tempo uma odd sem atualização continua válida para a casa. */
  setTtl(book: BookId, ms: number): void {
    this.ttl.set(book, ms);
  }

  /**
   * Ao vivo a odd muda a cada lance: uma odd de jogo já começado que a casa não confirma há mais
   * de `ms` deixa de valer, qualquer que seja o TTL da casa. `pushBooks` ficam de fora.
   */
  setLiveMaxAge(ms: number, pushBooks: Iterable<BookId> = []): void {
    this.liveMaxAgeMs = ms;
    this.livePushBooks = new Set(pushBooks);
  }

  upsert(quote: Quote): void {
    const prev = this.quotes.get(quote.key);
    quote.changedAt = prev && prev !== quote && samePrice(prev, quote) ? (prev.changedAt ?? prev.updatedAt) : quote.updatedAt;
    const isNew = !prev;
    this.quotes.set(quote.key, quote);
    if (isNew) this.emit('keys', quote.book);
    this.emit('update', quote);
  }

  patch(key: string, partial: Partial<Quote>): Quote | undefined {
    const prev = this.quotes.get(key);
    if (!prev) return undefined;
    const next = { ...prev, ...partial };
    if (!samePrice(prev, next)) next.changedAt = next.updatedAt;
    this.quotes.set(key, next);
    this.emit('update', next);
    return next;
  }

  remove(key: string): void {
    const prev = this.quotes.get(key);
    if (prev && this.quotes.delete(key)) this.emit('keys', prev.book);
  }

  /** Remove todas as odds de uma casa (casa removida pelo admin). Devolve quantas saíram. */
  removeBook(book: BookId): number {
    let n = 0;
    for (const [key, q] of this.quotes) {
      if (q.book !== book) continue;
      this.quotes.delete(key);
      n++;
    }
    if (n) this.emit('keys', book);
    return n;
  }

  get(key: string): Quote | undefined {
    return this.quotes.get(key);
  }

  all(): Quote[] {
    return [...this.quotes.values()];
  }

  byBook(book: BookId): Quote[] {
    return [...this.quotes.values()].filter((q) => q.book === book);
  }

  count(book: BookId): number {
    let n = 0;
    for (const q of this.quotes.values()) if (q.book === book) n++;
    return n;
  }

  /** Marca a casa inteira como indisponível (ex: WebSocket caiu): nenhuma odd dela é usada. */
  setAvailable(book: BookId, available: boolean): void {
    const was = !this.unavailable.has(book);
    if (available) this.unavailable.delete(book);
    else this.unavailable.add(book);
    if (was !== available) this.emit('availability', book, available);
  }

  isAvailable(book: BookId): boolean {
    return !this.unavailable.has(book);
  }

  isFresh(q: Quote, now = Date.now()): boolean {
    if (this.unavailable.has(q.book) || q.suspended) return false;
    if (!q.oddsA || !q.oddsB || q.oddsA <= 1 || q.oddsB <= 1) return false;
    const age = now - q.updatedAt;
    if (this.liveMaxAgeMs > 0 && age > this.liveMaxAgeMs && q.startTime && q.startTime <= now && !this.livePushBooks.has(q.book)) {
      return false;
    }
    const ttl = q.ttlMs ?? this.ttl.get(q.book);
    return ttl === undefined || age <= ttl;
  }
}

const samePrice = (a: Quote, b: Quote) => a.oddsA === b.oddsA && a.oddsB === b.oddsB && !!a.suspended === !!b.suspended;
