import type { Opportunity, ValueBet } from './types.js';

/**
 * Filtros do painel aplicados no servidor: o que o painel esconderia de qualquer jeito nem sai
 * daqui. As preferências chegam como texto (query do `/ws` e mensagens `prefs`); chave ausente =
 * valor padrão do painel. Mesmas regras do `public/app.js` (passesFilter/passesEvFilter).
 */
export type Prefs = Record<string, string>;

export const baseBook = (book: string) => book.replace(/_boost$/, '');

/** Painel de antes destas preferências (aba aberta antes do deploy): recebe tudo, até recarregar. */
export const isLegacy = (prefs: Prefs) => !prefs.v;

/** Perda aceita (%) pelo painel, limitada ao que o servidor calcula; 0 = só lucro. */
export function lossOf(prefs: Prefs, cap: number): number {
  if (isLegacy(prefs)) return cap;
  return Math.min(cap, Math.max(0, Number(prefs.loss) || 0));
}

const booksCache = new WeakMap<Prefs, Set<string> | null>();
/** Casas do filtro "Casas" (`books=a,b,c`); ausente ou `*` = todas. */
function booksOf(prefs: Prefs): Set<string> | null {
  let set = booksCache.get(prefs);
  if (set === undefined) {
    const raw = prefs.books;
    booksCache.set(prefs, (set = !raw || raw === '*' ? null : new Set(raw.split(',').filter(Boolean))));
  }
  return set;
}

/** O painel mostra esta operação? Perda dentro do limite, casa fixa e filtro Casas. */
export function wantsOpp(prefs: Prefs, opp: Opportunity, lossCap: number): boolean {
  if (isLegacy(prefs)) return true;
  const focus = prefs.focus ?? '';
  if (opp.pinnedBook && opp.pinnedBook !== focus) return false;
  if (focus && !opp.legs.some((l) => baseBook(l.book) === focus)) return false;
  if (opp.profitPct <= 0) {
    const loss = lossOf(prefs, lossCap);
    if (!(loss > 0 && opp.profitPct >= -loss)) return false;
  }
  const books = booksOf(prefs);
  if (books && !(opp.legs.every((l) => books.has(baseBook(l.book))) && (!opp.boost || books.has(baseBook(opp.boost.book))))) return false;
  return true;
}

const evCache = new WeakMap<Prefs, (bet: ValueBet) => boolean>();
/**
 * Filtros numéricos da aba EV do painel (EV mínimo, diferença mínima, teto da menor e da maior
 * odd, só pré-jogo). Busca e modalidade ficam no painel: mudam a cada tecla/clique.
 */
export function evFilter(prefs: Prefs): (bet: ValueBet) => boolean {
  let fn = evCache.get(prefs);
  if (fn) return fn;
  if (isLegacy(prefs)) fn = () => true;
  else {
    const minEv = Number(prefs.evMin) || 0;
    const minDiff = prefs.evDiff === undefined ? 0.3 : Number(prefs.evDiff) || 0;
    const maxBase = prefs.evBase === undefined ? 4 : Number(prefs.evBase) || 0;
    const maxTop = Number(prefs.evTop) || 0;
    const pre = prefs.evPre === '1';
    fn = (bet) => {
      if (bet.evPct < minEv || bet.oddsDiff < minDiff - 1e-9 || (pre && bet.live)) return false;
      if (!maxBase && !maxTop) return true;
      let lo = Infinity;
      let hi = 0;
      for (const b of bet.books) {
        if (b.odds < lo) lo = b.odds;
        if (b.odds > hi) hi = b.odds;
      }
      return !(maxBase && lo > maxBase + 1e-9) && !(maxTop && hi > maxTop + 1e-9);
    };
  }
  evCache.set(prefs, fn);
  return fn;
}

export const searchable = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Apostas de valor que o painel mostraria, por modalidade (ele soma pela categoria e pelo chip
 * escolhidos): o número da aba EV sem mandar a lista inteira. Inclui a busca (`q`).
 */
export function evCounts(prefs: Prefs, bets: readonly ValueBet[]): Record<string, number> {
  const pass = evFilter(prefs);
  const terms = prefs.q ? searchable(prefs.q).split(/\s+/).filter(Boolean) : [];
  const out: Record<string, number> = {};
  for (const bet of bets) {
    if (!pass(bet)) continue;
    if (terms.length) {
      const text = searchable([bet.eventName, bet.league].filter(Boolean).join(' '));
      if (!terms.every((t) => text.includes(t))) continue;
    }
    out[bet.game] = (out[bet.game] ?? 0) + 1;
  }
  return out;
}

/**
 * Delta de EV para um painel: das apostas alteradas, as que passam no filtro dele entram (ou são
 * atualizadas); as que ele tinha e deixaram de passar, e as removidas que ele tinha, saem.
 * `have` (ids que o painel tem) é atualizado.
 */
export function evDeltaFor(
  pass: (bet: ValueBet) => boolean,
  have: Set<string>,
  upsert: readonly ValueBet[],
  remove: readonly string[],
): { upsert: ValueBet[]; remove: string[] } {
  const up: ValueBet[] = [];
  const rm: string[] = [];
  for (const bet of upsert) {
    if (pass(bet)) {
      up.push(bet);
      have.add(bet.id);
    } else if (have.delete(bet.id)) rm.push(bet.id);
  }
  for (const id of remove) if (have.delete(id)) rm.push(id);
  return { upsert: up, remove: rm };
}

// ------------------------------------------------------------------ casas exclusivas

/** A operação usa alguma casa escondida deste usuário (perna ou casa da aumentada)? */
export function oppHidden(hidden: ReadonlySet<string>, opp: Opportunity): boolean {
  if (!hidden.size) return false;
  return opp.legs.some((l) => hidden.has(baseBook(l.book))) || (!!opp.boost && hidden.has(baseBook(opp.boost.book)));
}

/** A aposta de valor fica de fora quando a melhor casa (a da aposta) está escondida. */
export const evHidden = (hidden: ReadonlySet<string>, bet: ValueBet): boolean => !!hidden.size && !!bet.books[0] && hidden.has(baseBook(bet.books[0].book));

const stripped = new WeakMap<ValueBet, Map<string, ValueBet>>();
/**
 * A aposta sem as linhas das casas escondidas (as outras casas da tabela de comparação). A
 * mesma cópia serve a todos os painéis com o mesmo conjunto escondido.
 */
export function evView(hidden: ReadonlySet<string>, bet: ValueBet): ValueBet {
  if (!hidden.size || !bet.books.some((b) => hidden.has(baseBook(b.book)))) return bet;
  const sig = [...hidden].sort().join(',');
  let bySig = stripped.get(bet);
  if (!bySig) stripped.set(bet, (bySig = new Map()));
  let view = bySig.get(sig);
  if (!view) bySig.set(sig, (view = { ...bet, books: bet.books.filter((b) => !hidden.has(baseBook(b.book))) }));
  return view;
}

/** Texto `casaA×casaB` do histórico usa alguma casa escondida? */
export const booksHidden = (hidden: ReadonlySet<string>, books: string): boolean => !!hidden.size && books.split('×').some((b) => hidden.has(baseBook(b.trim())));
