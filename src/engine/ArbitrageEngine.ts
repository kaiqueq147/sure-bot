import { bookName } from '../core/books.js';
import { EventEmitter } from 'node:events';
import { marketSig, type EventMarkets, type OddsStore } from '../core/OddsStore.js';
import { createLogger } from '../core/logger.js';
import { queueWork, SLICE_MS } from '../core/workQueue.js';
import { isHandicapType, isOrderIndependent, isThreeWayType, marketLabel, sameMarket } from '../core/markets.js';
import { indexRight, matchSteps, type MatchPair } from '../matching/matcher.js';
import type { BookId, ClosedReason, Leg, Opportunity, Quote } from '../types.js';
import { acceptPct, arbMargin, effectiveOdds, episodeStart, frozenFor, profitPct, stakeMoved } from './math.js';
import { indexOpp, unindexOpp, type OppIndex } from './oppIndex.js';

export interface EngineOptions {
  minProfitPct: number;
  /** Sure perdendo: também lista operações com perda de até este % (0 = só lucro) */
  maxLossPct?: number;
  maxProfitPct: number;
  confirmMs: number;
  matchThreshold: number;
  maxStartDiffMs: number;
  commissionPct: Partial<Record<BookId, number>>;
  /** Ao vivo: preço parado por este tempo enquanto a outra casa se mexe = odd congelada (0 desliga) */
  frozenMs?: number;
  /**
   * Intervalo mínimo entre dois repareamentos (ms). Com milhares de eventos, as fontes trazem
   * mercados novos o tempo todo e cada repareamento custa centenas de ms de CPU: sem teto, os
   * motores ocupam o event loop e o painel demora a responder. Padrão 0 (sem teto).
   */
  rematchGapMs?: number;
}

/** Itens entre um `yield` e outro nas etapas finais do repareamento (comparar e indexar os pares). */
const PAIR_STEP = 2048;

/**
 * Mesmos pares, na mesma ordem, com a mesma orientação e score. Em etapas: casas com milhares de
 * jogos têm 15 mil pares ou mais. O par reaproveitado (`samePair`) é o mesmo objeto.
 */
function* samePairsSteps(a: readonly MatchPair[], b: readonly MatchPair[]): Generator<void, boolean, void> {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x !== y && (x.id !== y.id || x.swapped !== y.swapped || x.score !== y.score)) return false;
    if (i % PAIR_STEP === PAIR_STEP - 1) yield;
  }
  return true;
}

/**
 * O par que já existe com as mesmas chaves, orientação e score (`prev`: pares de uma das chaves),
 * ou undefined. Repareamento a cada poucos segundos recriava todos os pares e os ids: objetos que
 * duravam até o próximo e iam para a geração velha do GC, que depois tinha que limpá-los.
 */
function samePair(prev: readonly MatchPair[] | undefined, leftKey: string, rightKey: string, swapped: boolean, score: number): MatchPair | undefined {
  if (prev) for (const x of prev) if (x.leftKey === leftKey && x.rightKey === rightKey && x.swapped === swapped && x.score === score) return x;
  return undefined;
}

const DEFAULT_FROZEN_MS = 30_000;
/** Espera após a primeira mudança de mercados, para juntar a rajada de uma varredura da fonte. */
const REMATCH_DEBOUNCE_MS = 500;

const log = createLogger('engine');
const REOPEN_GRACE_MS = 15_000;

/** Âncora do pareamento: o vencedor do jogo inteiro (`key === eventKey`). */
export const isAnchor = (q: Quote): boolean => q.key === q.eventKey;

/**
 * Mercado de 3 vias (1X2 com empate, `result3`): duas pernas não cobrem o resultado. O tipo conta
 * mesmo com o empate suspenso (`oddsDraw` nulo), senão o mercado viraria "2 vias" por engano.
 */
export const isThreeWay = (q: Quote): boolean => q.oddsDraw != null || isThreeWayType(q.market.type);

/** Mercados derivados (não âncora) por evento: o índice da loja ou um montado na hora. */
type DerivedIndex = Map<string, EventMarkets>;

function indexOf(qs: readonly Quote[] | DerivedIndex): DerivedIndex {
  if (qs instanceof Map) return qs;
  const m: DerivedIndex = new Map();
  for (const q of qs) {
    if (isAnchor(q)) continue;
    const e = m.get(q.eventKey);
    if (e) e.list.push(q);
    else m.set(q.eventKey, { list: [q] });
  }
  return m;
}

/** Primeiro quote de cada mercado do evento (o `find` de antes, por mapa). */
function bySig(e: EventMarkets): Map<string, Quote> {
  if (!e.bySig) {
    const m = new Map<string, Quote>();
    for (const q of e.list) {
      const k = marketSig(q.market.type, q.market.line, q.market.map, q.market.period);
      if (!m.has(k)) m.set(k, q);
    }
    e.bySig = m;
  }
  return e.bySig;
}

/**
 * Pareia handicaps e totais a partir dos jogos já pareados pelo vencedor: mesmo tipo e mesma
 * linha. Com os times invertidos entre as casas, a linha do teamA da direita é −linha. Aceita os
 * quotes das casas ou o índice por evento da loja (`OddsStore.derivedIndex`), que os motores dividem.
 */
export function derivedPairs(winners: readonly MatchPair[], left: readonly Quote[] | DerivedIndex, right: readonly Quote[] | DerivedIndex): MatchPair[] {
  const steps = derivedSteps(winners, left, right);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * `derivedPairs` em etapas (`yield` a cada 64 jogos pareados), para o repareamento em fatias.
 * `prev`: pares atuais do motor por chave; o par que não mudou sai o mesmo objeto (ver `samePair`).
 */
function* derivedSteps(
  winners: readonly MatchPair[],
  left: readonly Quote[] | DerivedIndex,
  right: readonly Quote[] | DerivedIndex,
  prev?: (key: string) => readonly MatchPair[] | undefined,
): Generator<void, MatchPair[], void> {
  const leftBy = indexOf(left);
  const rightBy = indexOf(right);
  const out: MatchPair[] = [];
  let n = 0;
  for (const p of winners) {
    if (++n % 64 === 0) yield;
    const ls = leftBy.get(p.leftKey);
    const rs = ls && rightBy.get(p.rightKey);
    if (!ls || !rs) continue;
    const markets = bySig(rs);
    for (const dl of ls.list) {
      // Total/ambas marcam não dependem da ordem dos times; handicap troca o lado e nega a linha;
      // mapa, empate anula e vencedor de período só trocam o lado.
      const m = dl.market;
      const swapped = !isOrderIndependent(m.type) && p.swapped;
      const line = isHandicapType(m.type) && swapped ? -m.line! : m.line;
      // Linha que não é número (handicap sem linha) não casa com nada, como no `sameMarket`.
      if (line !== undefined && Number.isNaN(line)) continue;
      const dr = markets.get(marketSig(m.type, line, m.map, m.period));
      if (!dr) continue;
      const same = prev && samePair(prev(dl.key), dl.key, dr.key, swapped, p.score);
      out.push(same || { id: `${dl.key}|${dr.key}`, leftKey: dl.key, rightKey: dr.key, swapped, score: p.score });
    }
  }
  return out;
}

/**
 * Eventos:
 *  - `opportunity` (Opportunity): nova ou alterada (odds, status)
 *  - `closed` (id, reason)
 *  - `pairs` (count)
 */
export class ArbitrageEngine extends EventEmitter {
  private pairs: MatchPair[] = [];
  /** Chave do quote -> pares que a usam: uma odd nova reavalia só esses pares. */
  private byKey = new Map<string, MatchPair[]>();
  private pairById = new Map<string, MatchPair>();
  /** Quotes que mudaram desde a última avaliação */
  private readonly dirty = new Set<string>();
  /** A próxima avaliação passa por todos os pares (casa voltou, limite de perda mudou). */
  private fullPending = true;
  /** Pares novos ou mudados no último repareamento: entram na próxima avaliação */
  private readonly repaired = new Set<string>();
  /** Pares que saíram no último repareamento: as oportunidades deles fecham na próxima avaliação */
  private readonly unpaired = new Set<string>();
  private readonly opps = new Map<string, Opportunity>();
  /** Ids das oportunidades de cada par (ver `OppIndex`) */
  private readonly oppsByPair: OppIndex = new Map();
  /** Oportunidades que acabaram de sumir: se voltarem logo, mantêm firstSeen (e a confirmação). */
  private readonly recentlyClosed = new Map<string, { firstSeen: number; profitPct: number; at: number }>();
  private evalScheduled = false;
  private rematchTimer?: NodeJS.Timeout;
  /** Repareamento na fila de trabalho (o timer venceu e ele ainda não rodou) */
  private rematchQueued = false;
  private sweepQueued = false;
  private stopped = false;
  private lastRematchAt = 0;
  /** Rótulos das tarefas na fila (aviso de tarefa lenta) */
  private readonly work: { rematch: string; sweep: string; evaluate: string };
  /** Vencedores pareados no último repareamento (reaproveitados enquanto as âncoras não mudam) */
  private winners: MatchPair[] = [];
  /** Versões da loja usadas no último repareamento (ver `OddsStore.anchorVersion`/`keysVersion`) */
  private seen = { lv: -1, rv: -1, lk: -1, rk: -1 };
  /** Repareia do zero mesmo com as âncoras iguais (lista de pares bloqueados mudou) */
  private forceMatch = true;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly store: OddsStore,
    private readonly opts: EngineOptions,
    private readonly left: BookId = 'polymarket',
    private readonly right: BookId = 'thunderpick',
  ) {
    super();
    const pair = `${left}×${right}`;
    this.work = { rematch: `repareamento ${pair}`, sweep: `varredura ${pair}`, evaluate: `avaliação ${pair}` };
    // Um motor por par de casas: ticks e mercados das outras casas não mudam nada aqui.
    // Cada tick marca só a própria chave: reavaliar todos os pares a cada odd ocupava a CPU inteira.
    store.on('update', (q: Quote) => {
      if (!this.involves(q.book)) return;
      this.dirty.add(q.key);
      this.scheduleEvaluate();
    });
    store.on('availability', (book: BookId) => {
      if (!this.involves(book)) return;
      this.fullPending = true;
      this.scheduleEvaluate();
    });
    store.on('keys', (book?: BookId) => {
      if (book === undefined) this.forceMatch = true;
      if (book === undefined || this.involves(book)) this.scheduleRematch();
    });
  }

  private involves(book: BookId): boolean {
    return book === this.left || book === this.right;
  }

  start(): void {
    this.stopped = false;
    // Varredura periódica: promove pending -> confirmed e expira odds stale mesmo sem novos ticks.
    // Vai pela fila: os timers dos motores vencem juntos e, rodando direto, seguravam a rede.
    this.sweepTimer = setInterval(() => {
      if (this.sweepQueued) return;
      this.sweepQueued = true;
      queueWork(() => {
        this.sweepQueued = false;
        if (!this.stopped) this.run(true);
      }, this.work.sweep);
    }, 1_000);
  }

  /**
   * Sure perdendo: maior perda (%) que algum painel aberto pediu; 0 = só lucro. Sem ninguém
   * pedindo, as operações com perda (milhares) nem são montadas.
   */
  setMaxLossPct(pct: number): void {
    if ((this.opts.maxLossPct ?? 0) === pct) return;
    this.opts.maxLossPct = pct;
    this.fullPending = true;
    this.scheduleEvaluate();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.sweepTimer);
    clearTimeout(this.rematchTimer);
    this.rematchTimer = undefined;
  }

  list(): Opportunity[] {
    return [...this.opps.values()].sort((a, b) => b.profitPct - a.profitPct);
  }

  listPairs() {
    return this.pairs.map((p) => {
      const l = this.store.get(p.leftKey);
      const r = this.store.get(p.rightKey);
      return {
        ...p,
        left: l && { event: l.eventName, teamA: l.teamA, teamB: l.teamB, oddsA: l.oddsA, oddsB: l.oddsB },
        right: r && { event: r.eventName, teamA: r.teamA, teamB: r.teamB, oddsA: r.oddsA, oddsB: r.oddsB },
      };
    });
  }

  matchedPairs(): readonly MatchPair[] {
    return this.pairs;
  }

  /**
   * Jogos pareados (só o mercado de vencedor; handicaps/totais ficam de fora da contagem). Conta
   * só os vencedores (os derivados nunca contavam): o painel pede isto a cada 2s.
   */
  get pairCount(): number {
    let n = 0;
    for (const p of this.winners) {
      const q = this.store.get(p.leftKey);
      if (q !== undefined && isAnchor(q)) n++;
    }
    return n;
  }

  /**
   * Rematching é caro (O(n·m)); só roda quando o conjunto de mercados muda. A primeira mudança
   * agenda um repareamento e as seguintes entram nele: sob fluxo contínuo de mercados novos ele
   * ainda roda (um debounce que reinicia a cada mudança poderia nunca rodar), no máximo um por
   * `rematchGapMs`.
   */
  private scheduleRematch(): void {
    // Já na fila: o repareamento lê as versões da loja quando roda, então cobre esta mudança.
    if (this.rematchTimer || this.rematchQueued) return;
    const wait = Math.max(REMATCH_DEBOUNCE_MS, this.lastRematchAt + (this.opts.rematchGapMs ?? 0) - Date.now());
    this.rematchTimer = setTimeout(() => {
      this.rematchTimer = undefined;
      // Pela fila: uma dúzia de motores repareando no mesmo instante travava o event loop por ~0,5 s.
      this.rematchQueued = true;
      queueWork(() => this.rematchStep(), this.work.rematch);
    }, wait);
  }

  /** Repareamento em andamento (ver `rematchStep`). */
  private rematching?: Generator<void, void, void>;

  /**
   * Repareamento em fatias de ~`SLICE_MS` pela fila: casas com milhares de jogos dos dois lados
   * (duel×bingoemcasa) levavam 50–90 ms de uma vez. Os pares novos só entram no fim. O que mudar
   * na loja no meio fica para o próximo, agendado aqui no fim (as versões foram lidas no começo).
   */
  private rematchStep(): void {
    if (this.stopped) {
      this.rematching = undefined;
      this.rematchQueued = false;
      return;
    }
    const steps = (this.rematching ??= this.rematchSteps());
    const until = performance.now() + SLICE_MS;
    for (;;) {
      if (steps.next().done) break;
      if (performance.now() >= until) return void queueWork(() => this.rematchStep(), this.work.rematch);
    }
    this.rematching = undefined;
    this.rematchQueued = false;
    const s = this.store;
    const moved =
      s.anchorVersion(this.left) !== this.seen.lv ||
      s.anchorVersion(this.right) !== this.seen.rv ||
      s.keysVersion(this.left) !== this.seen.lk ||
      s.keysVersion(this.right) !== this.seen.rk;
    if (this.forceMatch || moved) this.scheduleRematch();
  }

  private *rematchSteps(): Generator<void, void, void> {
    this.lastRematchAt = Date.now();
    const before = this.pairs.length;
    const s = this.store;
    const now = { lv: s.anchorVersion(this.left), rv: s.anchorVersion(this.right), lk: s.keysVersion(this.left), rk: s.keysVersion(this.right) };
    // Mercado que entra e sai (linha nova de handicap, ao vivo) muda as chaves, mas quase nunca os
    // jogos: com as âncoras iguais o pareamento dos vencedores daria o mesmo, só os derivados mudam.
    const matchAgain = this.forceMatch || now.lv !== this.seen.lv || now.rv !== this.seen.rv;
    if (!matchAgain && now.lk === this.seen.lk && now.rk === this.seen.rk) return;
    if (matchAgain) {
      // Antes de parear: lista de bloqueio que mudar no meio pede outro repareamento depois.
      this.forceMatch = false;
      const fresh = yield* matchSteps(s.anchors(this.left), indexRight(s.anchors(this.right)), {
        threshold: this.opts.matchThreshold,
        maxStartDiffMs: this.opts.maxStartDiffMs,
      });
      this.winners = fresh.map((p) => samePair(this.byKey.get(p.leftKey), p.leftKey, p.rightKey, p.swapped, p.score) ?? p);
    }
    this.seen = now;
    const winners = this.winners;
    const derived = yield* derivedSteps(winners, s.derivedIndex(this.left), s.derivedIndex(this.right), (k) => this.byKey.get(k));
    yield;
    const next = winners.concat(derived);
    // Pareamento igual ao anterior: mantém o mesmo array, e quem montou grupos a partir dele
    // (ValueScanner, ThreeWayEngine) não precisa refazer nada.
    if (yield* samePairsSteps(this.pairs, next)) return;
    // Índices novos em etapas (15 mil pares de uma vez levavam 20–60 ms): até a troca, as avaliações
    // seguem com os de agora, que batem com `this.pairs`.
    const old = this.pairById;
    const byKey = new Map<string, MatchPair[]>();
    const pairById = new Map<string, MatchPair>();
    const add = (k: string, p: MatchPair) => {
      const list = byKey.get(k);
      if (list) list.push(p);
      else byKey.set(k, [p]);
    };
    const repaired: string[] = [];
    for (let i = 0; i < next.length; i++) {
      const p = next[i];
      pairById.set(p.id, p);
      add(p.leftKey, p);
      add(p.rightKey, p);
      // Par igual ao de antes já está em dia (odd nova e varredura cuidam dele): só o novo ou mudado faz conta.
      const o = old.get(p.id);
      if (o !== p && (!o || o.swapped !== p.swapped || o.score !== p.score)) repaired.push(p.id);
      if (i % PAIR_STEP === PAIR_STEP - 1) yield;
    }
    const unpaired: string[] = [];
    let n = 0;
    for (const id of old.keys()) {
      if (!pairById.has(id)) unpaired.push(id);
      if (++n % PAIR_STEP === 0) yield;
    }
    this.pairs = next;
    this.byKey = byKey;
    this.pairById = pairById;
    for (const id of repaired) this.repaired.add(id);
    for (const id of unpaired) this.unpaired.add(id);
    if (this.pairs.length !== before) {
      log.info(`${winners.length} eventos pareados entre ${this.left} e ${this.right} (${this.pairs.length - winners.length} mercados de handicap/total/mapa)`);
    }
    this.emit('pairs', this.pairs.length);
    this.run();
  }

  /** Agrupa rajadas de ticks do WebSocket em uma única avaliação por ciclo do event loop. */
  private scheduleEvaluate(): void {
    if (this.evalScheduled) return;
    this.evalScheduled = true;
    queueWork(() => {
      this.evalScheduled = false;
      this.run();
    }, this.work.evaluate);
  }

  private leg(q: Quote, side: 'A' | 'B'): Leg {
    const odds = (side === 'A' ? q.oddsA : q.oddsB) as number;
    return {
      book: q.book,
      key: q.key,
      side,
      marketId: q.marketId,
      selection: side === 'A' ? (q.selA ?? q.teamA) : (q.selB ?? q.teamB),
      odds,
      effectiveOdds: effectiveOdds(q, odds, this.opts.commissionPct),
      maxStake: side === 'A' ? q.maxStakeA : q.maxStakeB,
      depth: side === 'A' ? q.depthA : q.depthB,
      takerFeeRate: q.takerFeeRate,
      commissionPct: this.opts.commissionPct[q.book],
      url: q.url,
      updatedAt: q.updatedAt,
    };
  }

  /** Avalia todos os pares agora. */
  evaluate(): void {
    this.fullPending = true;
    this.run();
  }

  /**
   * Avalia os pares cujas odds mudaram. A varredura (`sweep`, 1x por segundo) também passa pelos
   * que têm oportunidade aberta: promoção para confirmada, odd que venceu, odd congelada dependem
   * do relógio, não de odd nova. Antes isso rodava a cada tick e, com milhares de operações com
   * perda abertas, cada odd nova reavaliava todas. Oportunidade nova só nasce de odd nova, de casa
   * que voltou ou de pareamento novo; esses dois últimos pedem a passada completa.
   */
  private run(sweep = false): void {
    const now = Date.now();
    const alive = new Set<string>();
    let todo: Iterable<MatchPair>;
    /** Pares avaliados (só fecha oportunidade de par que passou pela conta); null = todos. */
    let scope: Set<string> | null = null;
    if (this.fullPending) {
      this.fullPending = false;
      this.repaired.clear();
      this.unpaired.clear();
      todo = this.pairs;
    } else {
      const set = new Set<MatchPair>();
      for (const k of this.dirty) for (const p of this.byKey.get(k) ?? []) set.add(p);
      for (const id of this.repaired) {
        const p = this.pairById.get(id);
        if (p) set.add(p);
      }
      this.repaired.clear();
      if (sweep) {
        for (const opp of this.opps.values()) {
          const p = this.pairById.get(opp.pairId);
          if (p) set.add(p);
        }
      } else {
        scope = new Set([...set].map((p) => p.id));
        for (const id of this.unpaired) scope.add(id);
      }
      // Na varredura (sem escopo) o par que saiu fecha do mesmo jeito: não está mais em `pairById`.
      this.unpaired.clear();
      todo = set;
    }
    this.dirty.clear();

    const c = this.opts.commissionPct;
    for (const p of todo) {
      const l = this.store.get(p.leftKey);
      const r = this.store.get(p.rightKey);
      if (!l || !r || !this.store.isFresh(l, now) || !this.store.isFresh(r, now)) continue;
      // 1X2 continua âncora do pareamento, mas fica com o ThreeWayEngine.
      if (isThreeWay(l) || isThreeWay(r)) continue;

      // Time A da casa esquerda contra o oponente na casa direita, e vice-versa. A conta sai das
      // odds; ids e pernas (objetos) só são montados para o que entra na lista.
      const lA = effectiveOdds(l, l.oddsA as number, c);
      const lB = effectiveOdds(l, l.oddsB as number, c);
      const rA = effectiveOdds(r, r.oddsA as number, c);
      const rB = effectiveOdds(r, r.oddsB as number, c);
      this.combo(p, l, r, 'A', p.swapped ? 'A' : 'B', lA, p.swapped ? rA : rB, now, alive);
      this.combo(p, l, r, 'B', p.swapped ? 'B' : 'A', lB, p.swapped ? rB : rA, now, alive);
    }

    // Fecha o que não voltou na conta: na avaliação incremental, só as oportunidades dos pares
    // avaliados (pelo índice); na varredura e na passada completa, todas.
    if (scope) {
      for (const pairId of scope) {
        const ids = this.oppsByPair.get(pairId);
        if (ids) for (const id of ids) if (!alive.has(id)) this.close(id, now);
      }
    } else {
      for (const id of this.opps.keys()) if (!alive.has(id)) this.close(id, now);
    }
    // Limpeza das recém-fechadas: 1x por segundo basta (percorrer a cada tick custava caro).
    if (!scope) for (const [id, c] of this.recentlyClosed) if (now - c.at > REOPEN_GRACE_MS) this.recentlyClosed.delete(id);
  }

  /** Uma perna de cada casa (`sideL` na esquerda contra `sideR` na direita): entra na lista se a conta fechar. */
  private combo(p: MatchPair, l: Quote, r: Quote, sideL: 'A' | 'B', sideR: 'A' | 'B', effL: number, effR: number, now: number, alive: Set<string>): void {
    const margin = arbMargin(effL, effR);
    const pct = profitPct(margin);
    if (!acceptPct(pct, this.opts.minProfitPct, this.opts.maxLossPct)) return;
    const id = `${p.id}#${sideL}`;
    alive.add(id);
    this.upsert(id, p, l, [this.leg(l, sideL), this.leg(r, sideR)], margin, pct, now);
  }

  private close(id: string, now: number): void {
    const opp = this.opps.get(id)!;
    this.opps.delete(id);
    unindexOpp(this.oppsByPair, opp.pairId, id);
    this.recentlyClosed.set(id, { firstSeen: opp.firstSeen, profitPct: opp.profitPct, at: now });
    this.emit('closed', id, this.closeReason(opp, now));
  }

  private closeReason(opp: Opportunity, now: number): ClosedReason {
    if (!this.pairById.has(opp.pairId)) return 'unmatched';
    const [lk, rk] = opp.pairId.split('|');
    const l = this.store.get(lk);
    const r = this.store.get(rk);
    if (!l || !r || !this.store.isFresh(l, now) || !this.store.isFresh(r, now)) return 'stale';
    return 'odds_moved';
  }

  private upsert(id: string, pair: MatchPair, l: Quote, legs: [Leg, Leg], margin: number, pct: number, now: number): void {
    const prev = this.opps.get(id);
    const firstSeen = episodeStart(prev ?? this.recentlyClosed.get(id), pct, now) ?? now;
    this.recentlyClosed.delete(id);
    const status = now - firstSeen >= this.opts.confirmMs ? 'confirmed' : 'pending';

    const warnings: string[] = [];
    if (pct > this.opts.maxProfitPct) warnings.push('Lucro anormalmente alto: confira se é o mesmo jogo/mercado e se a odd não está congelada.');
    if (pair.score < 0.9) warnings.push(`Correspondência de times incerta (score ${pair.score.toFixed(2)}).`);
    // Vencedor do mapa guarda o número em `line`; os demais mercados de um mapa, em `map`.
    const mapNo = l.market.type === 'map' ? l.market.line : l.market.map;
    if (mapNo !== undefined && mapNo >= 3) {
      warnings.push(`O mapa ${mapNo} pode não ser jogado se a série acabar antes; cada casa tem sua regra de anulação, confira antes de apostar.`);
    }
    if (mapNo !== undefined && l.startTime && l.startTime <= now) {
      warnings.push('Jogo em andamento: o mapa pode já ter começado ou terminado em uma das casas.');
    }
    if (l.market.type === 'map_rounds_hcp' || l.market.type === 'map_rounds_total') {
      warnings.push('Rounds: confira se as duas casas contam a prorrogação (overtime) do mesmo jeito.');
    }
    const quotes = legs.map((lg) => this.store.get(lg.key));
    legs.forEach((lg, i) => {
      const q = quotes[i];
      const peer = quotes[1 - i];
      if (!q || !peer) return;
      const frozen = frozenFor(q, [peer], now, this.opts.frozenMs ?? DEFAULT_FROZEN_MS);
      if (frozen === undefined) return;
      lg.frozenMs = frozen;
      warnings.push(`Odd da ${bookName(lg.book)} parada há ${Math.round(frozen / 1000)}s com o jogo ao vivo: pode estar congelada.`);
    });

    const opp: Opportunity = {
      id,
      pairId: pair.id,
      game: l.game,
      eventName: l.eventName,
      market: l.market,
      marketLabel: marketLabel(l.market, l.game),
      league: l.league,
      startTime: l.startTime,
      legs,
      margin,
      profitPct: pct,
      status,
      firstSeen,
      updatedAt: now,
      matchScore: pair.score,
      warnings,
    };

    const changed =
      !prev ||
      prev.status !== status ||
      prev.legs.some(
        (lg, i) => lg.odds !== legs[i].odds || stakeMoved(lg.maxStake, legs[i].maxStake) || !lg.frozenMs !== !legs[i].frozenMs,
      );

    if (prev && prev.pairId !== pair.id) unindexOpp(this.oppsByPair, prev.pairId, id);
    this.opps.set(id, opp);
    indexOpp(this.oppsByPair, pair.id, id);
    if (changed) this.emit('opportunity', opp);
  }
}
