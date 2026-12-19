import { EventEmitter } from 'node:events';
import type { BookId, MarketSpec, Quote } from '../types.js';

/** Mercados de um evento que não são o vencedor (handicaps, totais, mapas), para o pareamento derivado. */
export interface EventMarkets {
  readonly list: Quote[];
  /** Primeiro quote de cada mercado (ver `marketSig`), montado na primeira consulta */
  bySig?: Map<string, Quote>;
}

/** Assinatura de mercado com a mesma igualdade de `sameMarket` (tipo, linha, mapa e período). */
export const marketSig = (type: string, line: number | undefined, map: number | undefined, period: string | undefined): string =>
  `${type}|${line ?? 0}|${map ?? 0}|${period ?? ''}`;

const sameSpec = (a: MarketSpec, b: MarketSpec): boolean =>
  a === b || (a.type === b.type && a.line === b.line && a.map === b.map && a.period === b.period);

/** Âncora do pareamento (vencedor do jogo inteiro): mudou algo que o pareamento usa? */
const anchorMoved = (a: Quote, b: Quote): boolean =>
  a.teamA !== b.teamA || a.teamB !== b.teamB || a.startTime !== b.startTime || a.game !== b.game || a.league !== b.league || a.eventName !== b.eventName;

interface BookIndex {
  readonly quotes: Map<string, Quote>;
  /** Muda quando entra/sai um vencedor de jogo ou muda nome, horário, liga ou jogo de um deles */
  anchorVer: number;
  /** Muda quando entra/sai qualquer mercado (ou o mercado de uma chave muda) */
  keysVer: number;
  anchors?: { ver: number; list: Quote[] };
  derived?: { ver: number; index: Map<string, EventMarkets> };
}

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
  /** Os mesmos quotes, por casa: os motores pedem as odds de uma casa centenas de vezes por minuto. */
  private readonly books = new Map<BookId, BookIndex>();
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

  private index(book: BookId): BookIndex {
    let b = this.books.get(book);
    if (!b) this.books.set(book, (b = { quotes: new Map(), anchorVer: 0, keysVer: 0 }));
    return b;
  }

  /** Guarda o quote na casa e avança as versões que a troca afeta. */
  private place(prev: Quote | undefined, next: Quote): void {
    if (prev && prev.book !== next.book) this.unplace(prev);
    const b = this.index(next.book);
    b.quotes.set(next.key, next);
    const same = prev && prev.book === next.book ? prev : undefined;
    if (!same || same.eventKey !== next.eventKey || !sameSpec(same.market, next.market)) b.keysVer++;
    const isAnchor = next.key === next.eventKey;
    const wasAnchor = !!same && same.key === same.eventKey;
    if ((isAnchor || wasAnchor) && (!same || isAnchor !== wasAnchor || anchorMoved(same, next))) b.anchorVer++;
  }

  private unplace(q: Quote): void {
    const b = this.books.get(q.book);
    if (!b || !b.quotes.delete(q.key)) return;
    b.keysVer++;
    if (q.key === q.eventKey) b.anchorVer++;
  }

  upsert(quote: Quote): void {
    const prev = this.quotes.get(quote.key);
    quote.changedAt = prev && prev !== quote && samePrice(prev, quote) ? (prev.changedAt ?? prev.updatedAt) : quote.updatedAt;
    const isNew = !prev;
    this.quotes.set(quote.key, quote);
    this.place(prev, quote);
    if (isNew) this.emit('keys', quote.book);
    this.emit('update', quote);
  }

  patch(key: string, partial: Partial<Quote>): Quote | undefined {
    const prev = this.quotes.get(key);
    if (!prev) return undefined;
    const next = { ...prev, ...partial };
    if (!samePrice(prev, next)) next.changedAt = next.updatedAt;
    this.quotes.set(key, next);
    this.place(prev, next);
    this.emit('update', next);
    return next;
  }

  remove(key: string): void {
    const prev = this.quotes.get(key);
    if (prev && this.quotes.delete(key)) {
      this.unplace(prev);
      this.emit('keys', prev.book);
    }
  }

  /** Remove todas as odds de uma casa (casa removida pelo admin). Devolve quantas saíram. */
  removeBook(book: BookId): number {
    let n = 0;
    for (const [key, q] of this.quotes) {
      if (q.book !== book) continue;
      this.quotes.delete(key);
      n++;
    }
    const b = this.books.get(book);
    if (b) {
      b.quotes.clear();
      b.keysVer++;
      b.anchorVer++;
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

  /** Todos os quotes na ordem da loja, sem copiar (não mexa na loja enquanto percorre). */
  values(): IterableIterator<Quote> {
    return this.quotes.values();
  }

  /** Quantas odds há na loja (sem copiar nada). */
  get size(): number {
    return this.quotes.size;
  }

  byBook(book: BookId): Quote[] {
    const b = this.books.get(book);
    return b ? [...b.quotes.values()] : [];
  }

  count(book: BookId): number {
    return this.books.get(book)?.quotes.size ?? 0;
  }

  /**
   * Versão das âncoras da casa: muda quando entra ou sai um vencedor de jogo, ou quando muda o que
   * o pareamento usa dele (times, horário, jogo, liga, nome). Igual = o pareamento daria o mesmo.
   */
  anchorVersion(book: BookId): number {
    return this.books.get(book)?.anchorVer ?? 0;
  }

  /** Versão do conjunto de mercados da casa (entrou/saiu mercado, ou o mercado de uma chave mudou). */
  keysVersion(book: BookId): number {
    return this.books.get(book)?.keysVer ?? 0;
  }

  /**
   * Vencedores de jogo da casa (âncoras do pareamento), montados uma vez por versão e divididos
   * entre os motores da casa. Os objetos podem ser de antes de um tick de preço: servem para
   * parear (nomes, horário), não para ler odds.
   */
  anchors(book: BookId): Quote[] {
    const b = this.books.get(book);
    if (!b) return [];
    if (b.anchors?.ver !== b.anchorVer) {
      const list: Quote[] = [];
      for (const q of b.quotes.values()) if (q.key === q.eventKey) list.push(q);
      b.anchors = { ver: b.anchorVer, list };
    }
    return b.anchors.list;
  }

  /**
   * Mercados derivados (handicap, total, mapa...) da casa por evento, montados uma vez por versão
   * de mercados e divididos entre os motores. Como em `anchors`, valem pela chave e pelo mercado.
   */
  derivedIndex(book: BookId): Map<string, EventMarkets> {
    const b = this.books.get(book);
    if (!b) return new Map();
    if (b.derived?.ver !== b.keysVer) {
      const index = new Map<string, EventMarkets>();
      for (const q of b.quotes.values()) {
        if (q.key === q.eventKey) continue;
        const e = index.get(q.eventKey);
        if (e) e.list.push(q);
        else index.set(q.eventKey, { list: [q] });
      }
      b.derived = { ver: b.keysVer, index };
    }
    return b.derived.index;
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
