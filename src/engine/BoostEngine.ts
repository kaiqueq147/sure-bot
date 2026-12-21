import { EventEmitter } from 'node:events';
import { bookName } from '../core/books.js';
import type { OddsStore } from '../core/OddsStore.js';
import { drawLabel, isHandicapType, isOrderIndependent, marketKey, WINNER } from '../core/markets.js';
import { indexRight, matchIndexed, type MatchOptions, type RightIndex } from '../matching/matcher.js';
import type { BoostOffer } from '../sources/stakeBoosts.js';
import type { BookId, BoostInfo, ClosedReason, Game, Leg, Opportunity, Quote } from '../types.js';
import { acceptPct, effectiveOdds, episodeStart, fairProbA, profitPct } from './math.js';
import { fairProbs3, orient } from './threeWay.js';
import { isAnchor, isThreeWay } from './ArbitrageEngine.js';

export interface BoostEngineOptions {
  minProfitPct: number;
  /** Sure perdendo: também lista operações com perda de até este % (0 = só lucro) */
  maxLossPct?: number;
  confirmMs: number;
  commissionPct: Partial<Record<BookId, number>>;
  match: MatchOptions;
  siteUrl: string;
  /** Oferta sem atualização por mais que isso é descartada (navegador fechado, consulta travada) */
  staleMs: number;
}

type Role = 'home' | 'draw' | 'away';

interface Cover {
  key: string;
  swapped: boolean;
  score: number;
}

interface Pick {
  odds: number;
  eff: number;
  leg: Leg;
  score: number;
}

/**
 * Arbitragem com odd aumentada: a seleção turbinada na Stake contra a melhor odd de cada um dos
 * outros resultados em outras casas pareadas, cada perna numa casa diferente (nunca a própria casa
 * da aumentada). No 1X2 também tenta o lay: o "Não" do resultado aumentado (Polymarket, Golazo).
 * A perna aumentada leva `stakeCap` (aposta máxima da promoção, limitada também pelo retorno
 * máximo), e o painel encolhe a banca para caber.
 *
 * Mesma API de eventos dos outros motores: `opportunity` (Opportunity) e `closed` (id, reason).
 */
/** Casas com as odds da Altenar */
const SAME_FEED: ReadonlySet<BookId> = new Set(['altenar', 'play99', 'br365', 'trunfo', 'velvetspin', 'betarobet', 'betou']);
/** Nome da casa nos avisos */
const bookOf = (o: BoostOffer): BookId => o.book ?? 'stake';
/** Jogo da casa da aumentada (os ids de jogo só são únicos dentro da casa) */
const fixtureKey = (o: BoostOffer) => `${bookOf(o)}:${o.fixtureId}`;

export class BoostEngine extends EventEmitter {
  /** Ofertas por fonte (Stake, 99play...): cada fonte substitui só as próprias */
  private readonly bySource = new Map<string, BoostOffer[]>();
  private offers: BoostOffer[] = [];
  private readonly opps = new Map<string, Opportunity>();
  /** fixtureId -> eventos de outras casas pareados com o jogo da Stake */
  private covers = new Map<string, Cover[]>();
  private evalScheduled = false;
  private rematchTimer?: NodeJS.Timeout;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly store: OddsStore,
    private readonly opts: BoostEngineOptions,
  ) {
    super();
    store.on('update', () => this.scheduleEvaluate());
    store.on('availability', () => this.scheduleEvaluate());
    store.on('keys', () => this.scheduleRematch());
  }

  start(): void {
    this.sweepTimer = setInterval(() => this.evaluate(), 2_000);
  }

  stop(): void {
    clearInterval(this.sweepTimer);
    clearTimeout(this.rematchTimer);
  }

  list(): Opportunity[] {
    return [...this.opps.values()].sort((a, b) => b.profitPct - a.profitPct);
  }

  setOffers(offers: BoostOffer[], source = 'stake'): void {
    this.bySource.set(source, offers);
    this.offers = [...this.bySource.values()].flat();
    this.rematch();
  }

  /**
   * Ticks de todas as casas chegam o tempo todo: no máximo uma avaliação a cada 250ms (aumentada
   * é pré-jogo; reavaliar a cada tick só ocupava o event loop).
   */
  private scheduleEvaluate(): void {
    if (this.evalScheduled) return;
    this.evalScheduled = true;
    setTimeout(() => {
      this.evalScheduled = false;
      this.evaluate();
    }, 250);
  }

  /** Sure perdendo: maior perda (%) que algum painel aberto pediu; 0 = só lucro. */
  setMaxLossPct(pct: number): void {
    if ((this.opts.maxLossPct ?? 0) === pct) return;
    this.opts.maxLossPct = pct;
    this.scheduleEvaluate();
  }

  /** Parear com milhares de jogos é caro: só quando entram/saem mercados ou ofertas. */
  private scheduleRematch(): void {
    clearTimeout(this.rematchTimer);
    this.rematchTimer = setTimeout(() => this.rematch(), 2_000);
  }

  /** Jogo da casa da aumentada como quote "âncora" para o matcher (só nomes, horário e jogo importam). */
  private anchorOf(o: BoostOffer): Quote {
    const key = fixtureKey(o);
    return {
      key,
      eventKey: key,
      market: WINNER,
      book: bookOf(o),
      marketId: o.fixtureId,
      game: o.game,
      league: o.league,
      eventName: o.eventName,
      teamA: o.home,
      teamB: o.away,
      startTime: o.startTime,
      oddsA: null,
      oddsB: null,
      url: o.url,
      updatedAt: o.updatedAt,
    };
  }

  private rematch(): void {
    const fixtures = new Map<string, BoostOffer>();
    for (const o of this.offers) if (!fixtures.has(fixtureKey(o))) fixtures.set(fixtureKey(o), o);
    const games = new Set([...fixtures.values()].map((o) => o.game));
    // Jogos das outras casas por jogo e casa (na ordem da loja), montados uma vez por repareamento:
    // antes cada aumentada varria a loja inteira e reindexava cada casa para parear um evento só.
    const byGame = new Map<Game, Map<BookId, Quote[]>>();
    for (const q of this.store.values()) {
      if (!isAnchor(q) || !games.has(q.game)) continue;
      let books = byGame.get(q.game);
      if (!books) byGame.set(q.game, (books = new Map()));
      const list = books.get(q.book);
      if (list) list.push(q);
      else books.set(q.book, [q]);
    }
    const indexes = new Map<Quote[], RightIndex>();
    const covers = new Map<string, Cover[]>();
    for (const [fk, o] of fixtures) {
      const left = [this.anchorOf(o)];
      const list: Cover[] = [];
      // Uma casa por vez: o matcher pareia cada evento com no máximo um da outra lista.
      for (const [book, qs] of byGame.get(o.game) ?? []) {
        // A própria casa da aumentada já entra com as odds normais do mesmo mercado.
        if (book === bookOf(o)) continue;
        let index = indexes.get(qs);
        if (!index) indexes.set(qs, (index = indexRight(qs)));
        for (const p of matchIndexed(left, index, this.opts.match)) list.push({ key: p.rightKey, swapped: p.swapped, score: p.score });
      }
      covers.set(fk, list);
    }
    this.covers = covers;
    this.evaluate();
  }

  /**
   * Chance justa (sem margem) da seleção aumentada nas outras casas pareadas: a mediana e quantas são.
   * As casas da Altenar ficam de fora: é a mesma fonte de preço, não confirma nada.
   */
  consensus(id: string, now = Date.now()): { p: number; n: number } | null {
    const o = this.offers.find((x) => x.id === id);
    if (!o) return null;
    const boosted = o.outcomes.find((x) => x.id === o.boostedOutcomeId);
    const ps: number[] = [];
    for (const c of this.covers.get(fixtureKey(o)) ?? []) {
      let q = this.store.get(c.key);
      let side: 'A' | 'B' | 'D';
      let threeWay: boolean;
      if (o.spec && o.side) {
        const swapped = !isOrderIndependent(o.spec.type) && c.swapped;
        const want = isHandicapType(o.spec.type) && swapped ? { ...o.spec, line: -o.spec.line! } : o.spec;
        q = this.store.get(`${c.key}:${marketKey(want)}`);
        side = o.side === 'D' || !swapped ? o.side : o.side === 'A' ? 'B' : 'A';
        threeWay = o.spec.type === 'result3';
      } else {
        if (!boosted || boosted.role === 'other') return null;
        side = this.sideFor(boosted.role, c.swapped);
        threeWay = o.outcomes.length === 3;
      }
      if (!q || SAME_FEED.has(q.book) || !this.store.isFresh(q, now) || isThreeWay(q) !== threeWay) continue;
      if (threeWay) {
        const odds = orient(q, false);
        if (odds) ps.push(fairProbs3(odds)[side === 'A' ? 'home' : side === 'B' ? 'away' : 'draw']);
      } else if (q.oddsA && q.oddsB && q.oddsA > 1 && q.oddsB > 1) {
        const a = fairProbA(q.oddsA, q.oddsB);
        ps.push(side === 'A' ? a : 1 - a);
      }
    }
    if (!ps.length) return null;
    ps.sort((x, y) => x - y);
    const i = ps.length >> 1;
    return { p: ps.length % 2 ? ps[i]! : (ps[i - 1]! + ps[i]!) / 2, n: ps.length };
  }

  /** Odd de outra casa para um resultado do jogo da Stake, já na orientação da Stake. */
  private coverOdds(q: Quote, swapped: boolean, role: Role): number | null {
    if (role === 'draw') return isThreeWay(q) ? (q.oddsDraw ?? null) : null;
    const home = role === 'home';
    return (home !== swapped ? q.oddsA : q.oddsB) ?? null;
  }

  private legOf(q: Quote, side: 'A' | 'B' | 'D', odds: number, selection: string): Leg {
    return {
      book: q.book,
      key: q.key,
      side,
      marketId: q.marketId,
      selection,
      odds,
      effectiveOdds: effectiveOdds(q, odds, this.opts.commissionPct),
      maxStake: side === 'A' ? q.maxStakeA : side === 'B' ? q.maxStakeB : q.maxStakeDraw,
      depth: side === 'A' ? q.depthA : side === 'B' ? q.depthB : undefined,
      takerFeeRate: q.takerFeeRate,
      commissionPct: this.opts.commissionPct[q.book],
      url: q.url,
      updatedAt: q.updatedAt,
    };
  }

  /** Lado do quote de outra casa para um resultado do jogo da casa da aumentada. */
  private sideFor(role: Role, swapped: boolean): 'A' | 'B' | 'D' {
    if (role === 'draw') return 'D';
    return (role === 'home') !== swapped ? 'A' : 'B';
  }

  /** Perna na casa da aumentada (a aumentada ou a odd normal de outro resultado do mesmo mercado). */
  private ownLeg(o: BoostOffer, outcome: BoostOffer['outcomes'][number], odds: number): Leg {
    const side = outcome.role === 'draw' ? 'D' : outcome.role === 'away' ? 'B' : 'A';
    const book = bookOf(o);
    return {
      book,
      key: `${fixtureKey(o)}:boost:${o.market.id}:${outcome.id}`,
      side,
      marketId: o.market.id,
      selection: outcome.role === 'draw' ? drawLabel(WINNER, o.game) : outcome.name,
      odds,
      effectiveOdds: effectiveOdds({ book }, odds, this.opts.commissionPct),
      url: o.url,
      updatedAt: o.updatedAt,
    };
  }

  evaluate(now = Date.now()): void {
    const alive = new Set<string>();
    for (const o of this.offers) {
      if (now - o.updatedAt > this.opts.staleMs) continue;
      if (o.startTime && o.startTime <= now) continue;
      // Oferta vencida não vira oportunidade.
      if (o.endsAt && o.endsAt <= now) continue;
      const covers = (this.covers.get(fixtureKey(o)) ?? [])
        .map((c) => ({ c, q: this.store.get(c.key) }))
        .filter((x): x is { c: Cover; q: Quote } => !!x.q && this.store.isFresh(x.q, now));

      const book = bookOf(o);
      const boosted = o.outcomes.find((x) => x.id === o.boostedOutcomeId);
      if (!boosted) continue;
      const boostLeg = this.ownLeg(o, boosted, o.boostedOdds);
      // Retorno máximo: acima disso o excedente não é pago, então a aposta útil é menor.
      const byPayout = o.maxPayout ? o.maxPayout / o.boostedOdds : Infinity;
      const cap = Math.min(o.maxStake ?? Infinity, byPayout);
      if (Number.isFinite(cap)) boostLeg.stakeCap = cap;
      boostLeg.baseOdds = o.baseOdds;
      if (o.side) boostLeg.side = o.side;

      let best: { legs: Leg[]; margin: number; score: number } | undefined;
      if (o.spec && o.side) {
        best = this.specCover(o, boostLeg, covers, now);
      } else {
      // Cobertura só em OUTRAS casas (os `covers` já excluem a casa da aumentada), uma casa por perna.
      const others = o.outcomes.filter((x) => x.id !== o.boostedOutcomeId);
      const cands = others.map((outcome) => {
        const list: Pick[] = [];
        if (outcome.role === 'other') return list;
        for (const { c, q } of covers) {
          // 1X2 só cobre com 1X2; vencedor de 2 vias só com 2 vias.
          if ((outcome.role === 'draw' || o.outcomes.length === 3) !== isThreeWay(q)) continue;
          const odds = this.coverOdds(q, c.swapped, outcome.role);
          if (!odds || odds <= 1) continue;
          const side = this.sideFor(outcome.role, c.swapped);
          const selection = side === 'D' ? drawLabel(q.market, q.game) : side === 'A' ? (q.selA ?? q.teamA) : (q.selB ?? q.teamB);
          const leg = this.legOf(q, side, odds, selection);
          list.push({ odds, eff: leg.effectiveOdds, leg, score: c.score });
        }
        return list;
      });

      const tryCombo = (picks: Pick[], legs: Leg[]) => {
        const books = [book, ...picks.map((p) => p.leg.book)];
        if (new Set(books).size !== books.length) return;
        const margin = legs.reduce((sum, l) => sum + 1 / l.effectiveOdds, 0);
        if (!best || margin < best.margin) best = { legs, margin, score: Math.min(1, ...picks.map((p) => p.score)) };
      };
      /** Pernas na ordem dos resultados do mercado (a aumentada no lugar dela). */
      const ordered = (picks: Pick[]) => {
        let k = 0;
        return o.outcomes.map((x) => (x.id === o.boostedOutcomeId ? boostLeg : picks[k++].leg));
      };
      if (others.length === 1) for (const a of cands[0]) tryCombo([a], ordered([a]));
      if (others.length === 2) {
        for (const a of cands[0]) for (const b of cands[1]) tryCombo([a, b], ordered([a, b]));
      }
      // Lay (Polymarket, Golazo): o "Não" do resultado aumentado cobre sozinho os outros dois (1X2).
      // Com lay lucrativo, ele tem prioridade sobre a cobertura com o empate.
      let bestLay: typeof best;
      if (o.outcomes.length === 3 && boosted.role !== 'other') {
        for (const { c, q } of covers) {
          if (!isThreeWay(q)) continue;
          const side = this.sideFor(boosted.role, c.swapped);
          const odds = side === 'A' ? q.layA : side === 'B' ? q.layB : q.layDraw;
          if (!odds || odds <= 1) continue;
          const leg: Leg = {
            ...this.legOf(q, side, odds, q.layIsDoubleChance ? `Dupla chance (sem ${boosted.name})` : `Não — ${boosted.name}`),
            lay: true,
            ...(q.layIsDoubleChance ? { doubleChance: true } : {}),
            maxStake: side === 'A' ? q.maxStakeLayA : side === 'B' ? q.maxStakeLayB : q.maxStakeLayDraw,
            depth: side === 'A' ? q.depthLayA : side === 'B' ? q.depthLayB : q.depthLayDraw,
          };
          const pick: Pick = { odds, eff: leg.effectiveOdds, leg, score: c.score };
          const margin = 1 / boostLeg.effectiveOdds + 1 / leg.effectiveOdds;
          if (leg.book !== book && (!bestLay || margin < bestLay.margin)) bestLay = { legs: [boostLeg, leg], margin, score: c.score };
        }
      }
      if (bestLay && bestLay.margin < 1) best = bestLay;
      }
      if (!best) continue;
      const { legs, margin, score } = best;
      const pct = profitPct(margin);
      if (!acceptPct(pct, this.opts.minProfitPct, this.opts.maxLossPct)) continue;
      const id = `boost:${o.id}`;
      alive.add(id);
      this.upsert(id, o, legs as Opportunity['legs'], margin, pct, score, now);
    }
    for (const id of this.opps.keys()) {
      if (alive.has(id)) continue;
      this.opps.delete(id);
      this.emit('closed', id, this.closeReason(id, now));
    }
  }

  /**
   * Proteção de uma aumentada fora do vencedor: o mesmo mercado (mesma linha e período) nas casas
   * pareadas. 2 vias: o outro lado, ou o lay do mesmo lado. 1X2 de período: os outros dois
   * resultados (uma casa por perna) ou o lay. Handicap com os times invertidos nega a linha.
   */
  private specCover(o: BoostOffer, boostLeg: Leg, covers: Array<{ c: Cover; q: Quote }>, now: number) {
    const spec = o.spec!;
    const own = bookOf(o);
    const sides: Array<'A' | 'B' | 'D'> = spec.type === 'result3' ? ['A', 'D', 'B'] : ['A', 'B'];
    const others = sides.filter((x) => x !== o.side);
    const cands: Pick[][] = others.map(() => []);
    const lays: Pick[] = [];
    for (const { c } of covers) {
      const swapped = !isOrderIndependent(spec.type) && c.swapped;
      const want = isHandicapType(spec.type) && swapped ? { ...spec, line: -spec.line! } : spec;
      const q = this.store.get(`${c.key}:${marketKey(want)}`);
      if (!q || !this.store.isFresh(q, now) || q.book === own) continue;
      if ((spec.type === 'result3') !== isThreeWay(q)) continue;
      // Lado da outra casa: com os times invertidos, A e B trocam (o empate fica).
      const theirs = (x: 'A' | 'B' | 'D') => (x === 'D' || !swapped ? x : x === 'A' ? 'B' : 'A');
      const sel = (x: 'A' | 'B' | 'D') => (x === 'D' ? drawLabel(q.market, q.game) : x === 'A' ? (q.selA ?? q.teamA) : (q.selB ?? q.teamB));
      others.forEach((x, i) => {
        const side = theirs(x);
        const odds = side === 'A' ? q.oddsA : side === 'B' ? q.oddsB : q.oddsDraw;
        if (!odds || odds <= 1) return;
        const leg = this.legOf(q, side, odds, sel(side));
        cands[i].push({ odds, eff: leg.effectiveOdds, leg, score: c.score });
      });
      const side = theirs(o.side!);
      const lay = side === 'A' ? q.layA : side === 'B' ? q.layB : q.layDraw;
      if (lay && lay > 1) {
        const leg: Leg = {
          ...this.legOf(q, side, lay, `Não — ${sel(side)}`),
          lay: true,
          maxStake: side === 'A' ? q.maxStakeLayA : side === 'B' ? q.maxStakeLayB : q.maxStakeLayDraw,
          depth: side === 'A' ? q.depthLayA : side === 'B' ? q.depthLayB : q.depthLayDraw,
        };
        lays.push({ odds: lay, eff: leg.effectiveOdds, leg, score: c.score });
      }
    }
    let best: { legs: Leg[]; margin: number; score: number } | undefined;
    const consider = (picks: Pick[], legs: Leg[]) => {
      const books = [own, ...picks.map((p) => p.leg.book)];
      if (new Set(books).size !== books.length) return;
      const margin = legs.reduce((sum, l) => sum + 1 / l.effectiveOdds, 0);
      if (!best || margin < best.margin) best = { legs, margin, score: Math.min(1, ...picks.map((p) => p.score)) };
    };
    /** Pernas na ordem do mercado (a aumentada no lugar dela). */
    const ordered = (picks: Pick[]) => {
      let k = 0;
      return sides.map((x) => (x === o.side ? boostLeg : picks[k++].leg));
    };
    if (others.length === 1) for (const a of cands[0]) consider([a], ordered([a]));
    else for (const a of cands[0]) for (const b of cands[1]) consider([a, b], ordered([a, b]));
    for (const l of lays) consider([l], [boostLeg, l.leg]);
    return best;
  }

  private closeReason(id: string, now: number): ClosedReason {
    const o = this.offers.find((x) => `boost:${x.id}` === id);
    if (!o) return 'unmatched';
    return now - o.updatedAt > this.opts.staleMs ? 'stale' : 'odds_moved';
  }

  private upsert(id: string, o: BoostOffer, legs: Opportunity['legs'], margin: number, pct: number, score: number, now: number): void {
    const prev = this.opps.get(id);
    const firstSeen = episodeStart(prev, pct, now) ?? now;
    const status = now - firstSeen >= this.opts.confirmMs ? 'confirmed' : 'pending';
    const book = bookOf(o);
    const name = bookName(book);
    const boost: BoostInfo = {
      book,
      promoId: o.promoId,
      name: o.name,
      kind: o.kind,
      value: o.value,
      baseOdds: o.baseOdds,
      boostedOdds: o.boostedOdds,
      maxStake: o.maxStake,
      maxPayout: o.maxPayout,
      currency: o.currency,
      endsAt: o.endsAt,
      claimed: o.claimed,
      termsUrl: o.termsSlug && book === 'stake' ? `${this.opts.siteUrl}/promotions/promotion/${o.termsSlug}` : undefined,
      welcome: o.welcome,
      welcomeSince: o.welcomeSince,
      betsLimit: o.betsLimit,
      betsUsed: o.betsUsed,
    };
    const warnings: string[] = [];
    if (o.claimed) warnings.push(`Você já usou esta aumentada na sua conta da ${name}.`);
    if (o.welcome) {
      const since = o.welcomeSince ? ` criadas a partir de ${new Date(o.welcomeSince).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}` : ' novas';
      warnings.push(`Oferta de boas-vindas da ${name}: só para contas${since}; a aposta máxima costuma ser baixa.`);
    }
    if (o.betsLimit && o.betsUsed != null) {
      const left = Math.max(0, o.betsLimit - o.betsUsed);
      if (left / o.betsLimit < 0.25) warnings.push(`Restam só ${left} das ${o.betsLimit} apostas desta aumentada: pode esgotar antes de você apostar.`);
    }
    if (o.maxStake === undefined) warnings.push(`A ${name} não informa a aposta máxima da aumentada: confira no bilhete antes de cobrir.`);
    if (score < 0.9) warnings.push(`Correspondência de times incerta (score ${score.toFixed(2)}).`);
    const lay = legs.find((l) => l.lay);
    if (lay) warnings.push(`Lay na ${bookName(lay.book)}: aposte no "Não" de "${lay.selection.replace(/^Não — /, '')}" (ganha com qualquer outro resultado).`);
    const opp: Opportunity = {
      id,
      pairId: `boost:${fixtureKey(o)}`,
      game: o.game,
      eventName: o.eventName,
      market: o.spec ?? (legs.length === 3 ? WINNER : { type: 'winner' }),
      marketLabel: `${o.market.name} · aumentada`,
      league: o.league,
      startTime: o.startTime,
      legs,
      margin,
      profitPct: pct,
      status,
      firstSeen,
      updatedAt: now,
      matchScore: score,
      warnings,
      boost,
    };
    const changed =
      !prev ||
      prev.status !== status ||
      prev.boost?.claimed !== o.claimed ||
      prev.legs.length !== legs.length ||
      prev.legs.some((lg, i) => lg.book !== legs[i].book || !lg.lay !== !legs[i].lay || lg.odds !== legs[i].odds || lg.stakeCap !== legs[i].stakeCap);
    this.opps.set(id, opp);
    if (changed) this.emit('opportunity', opp);
  }
}
