import { EventEmitter } from 'node:events';
import { bookName } from '../core/books.js';
import type { OddsStore } from '../core/OddsStore.js';
import { queueWork, SLICE_MS } from '../core/workQueue.js';
import { drawLabel, marketLabel } from '../core/markets.js';
import type { MatchPair } from '../matching/matcher.js';
import type { BookId, ClosedReason, Leg, Opportunity, Quote } from '../types.js';
import { isThreeWay } from './ArbitrageEngine.js';
import { acceptPct, effectiveOdds, episodeStart, frozenFor, profitPct, stakeMoved } from './math.js';
import { indexOpp, unindexOpp, type OppIndex } from './oppIndex.js';
import { backOdds, coverLabel, layOdds, orient, outcomeLabel, OUTCOMES, sideOf, type Outcome, type ThreeWayMember } from './threeWay.js';
import { groupSteps } from './ValueScanner.js';

export interface ThreeWayOptions {
  minProfitPct: number;
  /** Sure perdendo: também lista operações com perda de até este % (0 = só lucro) */
  maxLossPct?: number;
  maxProfitPct: number;
  confirmMs: number;
  commissionPct: Partial<Record<BookId, number>>;
  /** Ao vivo: preço parado por este tempo enquanto outra casa se mexe = odd congelada (0 desliga) */
  frozenMs?: number;
}

const DEFAULT_FROZEN_MS = 30_000;
const REOPEN_GRACE_MS = 15_000;

type ThreeWayGroup = { id: string; score: number; members: Array<{ key: string; flip: boolean }> };

/**
 * Arbitragem de 3 vias: 1X2 do futebol (âncora) e `result3` (1X2 de período, tempo regulamentar).
 * Para cada mercado pareado entre as casas (pares dos motores de 2 vias, âncoras e derivados),
 * pega a melhor odd de casa, empate e fora entre todas as casas. Cada mercado é um grupo próprio:
 * as chaves dos quotes diferem por mercado/período, então 1º tempo nunca se mistura com o jogo inteiro.
 * Margem 1/casa + 1/empate + 1/fora < 1 = lucro garantido com três apostas.
 * Cada perna fica numa casa diferente (nunca duas apostas na mesma casa).
 *
 * Lay (Polymarket, Golazo): back de um resultado numa casa + "Não" desse resultado em outra
 * (o "Não" cobre os outros dois). Margem 1/back + 1/lay < 1 = lucro garantido com duas apostas.
 *
 * Mesma API de eventos do ArbitrageEngine: `opportunity` (Opportunity) e `closed` (id, reason).
 */
/** Mesmos membros, na mesma ordem e orientação, e o mesmo score: a conta daria o mesmo. */
function sameGroup(a: ThreeWayGroup, b: ThreeWayGroup): boolean {
  if (a.score !== b.score || a.members.length !== b.members.length) return false;
  return a.members.every((m, i) => m.key === b.members[i].key && m.flip === b.members[i].flip);
}

export class ThreeWayEngine extends EventEmitter {
  private readonly opps = new Map<string, Opportunity>();
  /** Ids das oportunidades de cada grupo (ver `OppIndex`) */
  private readonly oppsByPair: OppIndex = new Map();
  private readonly recentlyClosed = new Map<string, { firstSeen: number; profitPct: number; at: number }>();
  /** Chave do quote -> grupos que a usam: uma odd nova reavalia só esses grupos. */
  private byKey = new Map<string, ThreeWayGroup[]>();
  private groupById = new Map<string, ThreeWayGroup>();
  /** Quotes que mudaram desde a última avaliação */
  private readonly dirty = new Set<string>();
  /** A próxima avaliação passa por todos os grupos */
  private fullPending = true;
  /** Grupos novos, mudados ou que sumiram desde a última avaliação (ver `groups`) */
  private readonly regrouped = new Set<string>();
  /** Casas fixadas em algum painel (variantes de casa fixa só para elas) */
  private pinBooks = new Set<BookId>();
  private evalScheduled = false;
  private sweepQueued = false;
  private stopped = false;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly store: OddsStore,
    private readonly pairs: () => readonly MatchPair[],
    private readonly opts: ThreeWayOptions,
  ) {
    super();
    // Só a chave que mudou entra na próxima avaliação; reavaliar todos os grupos a cada odd de
    // qualquer casa ocupava a CPU inteira.
    store.on('update', (q: Quote) => {
      this.dirty.add(q.key);
      this.scheduleEvaluate();
    });
    store.on('availability', () => {
      this.fullPending = true;
      this.scheduleEvaluate();
    });
  }

  start(): void {
    this.stopped = false;
    // Varredura: confirmação, odd vencida e congelada dependem do relógio, não de odd nova.
    // Pela fila de trabalho, como a dos motores de 2 vias (ver `queueWork`), e em fatias.
    this.sweepTimer = setInterval(() => {
      if (this.sweepQueued) return;
      this.sweepQueued = true;
      queueWork(() => this.sweepStep(), 'varredura 3 vias');
    }, 1_000);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.sweepTimer);
    this.building = undefined;
    this.sweepGroups = undefined;
    this.sweepQueued = false;
  }

  /** Varredura em andamento: grupos com oportunidade aberta e a posição (ver `sweepStep`). */
  private sweepGroups?: { list: ThreeWayGroup[]; i: number };
  private readonly sweepAlive = new Set<string>();

  /**
   * A varredura de uma vez reavaliava os ~mil grupos com oportunidade aberta (milhares com a perda
   * ligada em algum painel): ~30 ms todo segundo, às vezes 60+. Aqui ela anda em fatias pela fila.
   * Cada grupo é avaliado e fecha as oportunidades dele que não voltaram na mesma volta, então uma
   * avaliação por odd nova entre uma fatia e outra não tem o que desfazer.
   */
  private sweepStep(): void {
    if (this.stopped) {
      this.sweepQueued = false;
      return;
    }
    let now = Date.now();
    if (!this.sweepGroups) {
      if (this.fullPending) {
        // A passada completa já reavalia tudo e fecha o que sobrou.
        this.sweepQueued = false;
        return void this.run(now);
      }
      // Odd nova e grupo novo/mudado/sumido seguem o caminho de sempre (com o escopo deles).
      this.run(now);
      const list = new Set<ThreeWayGroup>();
      for (const [id, opp] of this.opps) {
        const g = this.groupById.get(opp.pairId);
        if (g) list.add(g);
        else this.close(id, now); // grupo que não existe mais
      }
      for (const [id, c] of this.recentlyClosed) if (now - c.at > REOPEN_GRACE_MS) this.recentlyClosed.delete(id);
      this.sweepGroups = { list: [...list], i: 0 };
      return void queueWork(() => this.sweepStep(), 'varredura 3 vias');
    }
    const pass = this.sweepGroups;
    const until = performance.now() + SLICE_MS;
    while (pass.i < pass.list.length) {
      const g = pass.list[pass.i++];
      // Grupo trocado ou removido no meio: a troca (`regrouped`) já cuidou das oportunidades dele.
      if (this.groupById.get(g.id) !== g) continue;
      const alive = this.sweepAlive;
      alive.clear();
      this.evaluateGroup(g, now, alive);
      const ids = this.oppsByPair.get(g.id);
      if (ids) for (const id of ids) if (!alive.has(id)) this.close(id, now);
      if ((pass.i & 15) === 0) {
        if (performance.now() >= until) break;
        now = Date.now();
      }
    }
    if (pass.i < pass.list.length) return void queueWork(() => this.sweepStep(), 'varredura 3 vias');
    this.sweepGroups = undefined;
    this.sweepQueued = false;
  }

  list(): Opportunity[] {
    return [...this.opps.values()].sort((a, b) => b.profitPct - a.profitPct);
  }

  private scheduleEvaluate(): void {
    if (this.evalScheduled) return;
    this.evalScheduled = true;
    queueWork(() => {
      this.evalScheduled = false;
      this.run();
    }, 'avaliação 3 vias');
  }

  /**
   * Sure perdendo: maior perda (%) que algum painel aberto pediu; 0 = só lucro. Sem ninguém
   * pedindo, as operações com perda nem são montadas.
   */
  setMaxLossPct(pct: number): void {
    if ((this.opts.maxLossPct ?? 0) === pct) return;
    this.opts.maxLossPct = pct;
    this.fullPending = true;
    this.scheduleEvaluate();
  }

  /** Casas fixadas em algum painel aberto: só elas ganham variantes de casa fixa. */
  setPinnedBooks(books: Iterable<BookId>): void {
    const next = new Set(books);
    if (next.size === this.pinBooks.size && [...next].every((b) => this.pinBooks.has(b))) return;
    this.pinBooks = next;
    this.fullPending = true;
    this.scheduleEvaluate();
  }

  /** Grupos da última lista de pares: só mudam quando os motores repareiam. */
  private groupsFor?: { pairs: readonly MatchPair[]; groups: ThreeWayGroup[] };
  /** Grupos de uma lista de pares nova sendo montados em fatias pela fila (ver `groups`). */
  private building?: { pairs: readonly MatchPair[]; steps: Generator<void, ThreeWayGroup[], void> };

  /**
   * Grupos de mercados de 3 vias em 2+ casas (1X2 âncora ou `result3` derivado). A lista de pares
   * muda a cada ~2 s (algum motor repareou) e montar de novo levava 50–95 ms de uma vez: monta em
   * fatias pela fila e, até terminar, valem os grupos anteriores. `now` (avaliação direta) e a
   * primeira montagem são na hora.
   */
  private groups(now = false): ThreeWayGroup[] {
    const pairs = this.pairs();
    if (this.groupsFor?.pairs === pairs) return this.groupsFor.groups;
    if (now || !this.groupsFor) {
      this.building = undefined;
      const steps = this.threeWaySteps(pairs);
      let r = steps.next();
      while (!r.done) r = steps.next();
      this.applyGroups(pairs, r.value);
    } else if (!this.building && !this.stopped) {
      this.buildInSlices(pairs);
    }
    return this.groupsFor!.groups;
  }

  private buildInSlices(pairs: readonly MatchPair[]): void {
    const b = { pairs, steps: this.threeWaySteps(pairs) };
    this.building = b;
    const step = (): void => {
      if (this.building !== b) return; // cancelada (montagem direta ou stop)
      const until = performance.now() + SLICE_MS;
      for (;;) {
        const r = b.steps.next();
        if (r.done) {
          this.building = undefined;
          // Avalia de novo só se algum grupo entrou, mudou ou saiu (o comum é tudo igual).
          if (this.applyGroups(b.pairs, r.value)) this.scheduleEvaluate();
          return;
        }
        if (performance.now() >= until) return void queueWork(step, 'grupos 3 vias');
      }
    };
    queueWork(step, 'grupos 3 vias');
  }

  /** Passa a usar os grupos novos; true se algum entrou, mudou ou saiu (vão para `regrouped`). */
  private applyGroups(pairs: readonly MatchPair[], groups: ThreeWayGroup[]): boolean {
    const before = this.groupById;
    let changed = false;
    this.groupsFor = { pairs, groups };
    this.byKey = new Map();
    this.groupById = new Map();
    for (const g of groups) {
      this.groupById.set(g.id, g);
      for (const m of g.members) {
        const list = this.byKey.get(m.key);
        if (list) list.push(g);
        else this.byKey.set(m.key, [g]);
      }
      // A lista de pares muda a cada poucos segundos (mercados de todas as casas), mas quase todos
      // os grupos continuam iguais e em dia: só o novo ou mudado faz conta; o que sumiu fecha.
      const old = before.get(g.id);
      if (!old || !sameGroup(old, g)) {
        this.regrouped.add(g.id);
        changed = true;
      }
    }
    for (const id of before.keys()) {
      if (this.groupById.has(id)) continue;
      this.regrouped.add(id);
      changed = true;
    }
    return changed;
  }

  /** Montagem dos grupos de 3 vias em etapas (`yield` = pode parar aqui e continuar depois). */
  private *threeWaySteps(pairs: readonly MatchPair[]): Generator<void, ThreeWayGroup[], void> {
    const threeWay: MatchPair[] = [];
    for (let i = 0; i < pairs.length; i++) {
      const p = pairs[i];
      const l = this.store.get(p.leftKey);
      const r = this.store.get(p.rightKey);
      if (l && r && isThreeWay(l) && isThreeWay(r)) threeWay.push(p);
      if ((i & 2047) === 2047) yield;
    }
    const scoreOf = new Map<string, number>();
    for (const p of threeWay) {
      for (const k of [p.leftKey, p.rightKey]) scoreOf.set(k, Math.min(scoreOf.get(k) ?? 1, p.score));
    }
    const groups = yield* groupSteps(threeWay, (k) => this.store.get(k)?.book);
    return groups.map((g) => ({
      ...g,
      score: Math.min(...g.members.map((m) => scoreOf.get(m.key) ?? 1)),
    }));
  }

  /** Avalia todos os grupos agora. */
  evaluate(now = Date.now()): void {
    this.fullPending = true;
    this.run(now, true);
  }

  /**
   * Avalia os grupos com odd nova (a varredura, `sweepStep`, passa pelos que têm oportunidade
   * aberta). A passada completa fica para pareamento novo, casa que voltou e mudança de limite de
   * perda ou de casa fixa.
   */
  private run(now = Date.now(), buildNow = false): void {
    const all = this.groups(buildNow);
    const alive = new Set<string>();
    let todo: Iterable<ThreeWayGroup>;
    /** Grupos avaliados (só fecha oportunidade de grupo que passou pela conta); null = todos. */
    let scope: Set<string> | null = null;
    if (this.fullPending) {
      this.fullPending = false;
      this.regrouped.clear();
      todo = all;
    } else {
      const set = new Set<ThreeWayGroup>();
      for (const k of this.dirty) for (const g of this.byKey.get(k) ?? []) set.add(g);
      for (const id of this.regrouped) {
        const g = this.groupById.get(id);
        if (g) set.add(g);
      }
      scope = new Set([...set].map((g) => g.id));
      // Grupo que sumiu entra no escopo para fechar as oportunidades dele.
      for (const id of this.regrouped) scope.add(id);
      this.regrouped.clear();
      todo = set;
    }
    this.dirty.clear();
    for (const g of todo) this.evaluateGroup(g, now, alive);

    // Fecha o que não voltou na conta: na avaliação incremental, só as oportunidades dos grupos
    // avaliados (pelo índice); na passada completa, todas.
    if (scope) {
      for (const groupId of scope) {
        const ids = this.oppsByPair.get(groupId);
        if (ids) for (const id of ids) if (!alive.has(id)) this.close(id, now);
      }
    } else {
      for (const id of this.opps.keys()) if (!alive.has(id)) this.close(id, now);
    }
    // Limpeza das recém-fechadas: 1x por segundo basta (percorrer a cada tick custava caro).
    if (!scope) for (const [id, c] of this.recentlyClosed) if (now - c.at > REOPEN_GRACE_MS) this.recentlyClosed.delete(id);
  }

  private evaluateGroup(g: ThreeWayGroup, now: number, alive: Set<string>): void {
    const id = `3w:${g.id}`;
    const c = this.opts.commissionPct;
    const accept = (pct: number) => acceptPct(pct, this.opts.minProfitPct, this.opts.maxLossPct);
    const fresh: Array<{ q: Quote; flip: boolean }> = [];
    const members: ThreeWayMember[] = [];
    for (const m of g.members) {
      const q = this.store.get(m.key);
      if (!q || !this.store.isFresh(q, now)) continue;
      fresh.push({ q, flip: m.flip });
      const odds = orient(q, m.flip);
      if (odds) members.push({ q, flip: m.flip, odds });
    }
    if (fresh.length < 2) return;
    // Referência para nomes/horário: um membro na orientação do grupo.
    const ref = (fresh.find((m) => !m.flip) ?? fresh[0]).q;
    const pins = this.pinBooks.size ? fresh.map((m) => m.q.book).filter((b) => this.pinBooks.has(b)) : [];

    // 2 pernas: back do resultado em uma casa + lay ("Não") dele em outra (Polymarket, Golazo,
    // dupla chance). O lay vem primeiro: com lay lucrativo no grupo, ele substitui o 3 vias.
    let hasLay = false;
    for (const o of OUTCOMES) {
      const layId = `lay:${g.id}:${o}`;
      // Só números no laço; as pernas (objetos, rótulos) saem só para a melhor e as de casa fixa.
      type Pick = { margin: number; b: number; l: number; bo: number; lo: number };
      let best: Pick | undefined;
      const byBook = pins.length ? new Map<BookId, Pick>() : undefined;
      for (let li = 0; li < fresh.length; li++) {
        const l = fresh[li];
        const lo = layOdds(l.q, o, l.flip);
        if (!lo) continue;
        const layInv = 1 / effectiveOdds(l.q, lo, c);
        for (let bi = 0; bi < fresh.length; bi++) {
          const b = fresh[bi];
          if (b.q.book === l.q.book) continue;
          const bo = backOdds(b.q, o, b.flip);
          if (!bo) continue;
          const margin = 1 / effectiveOdds(b.q, bo, c) + layInv;
          const pick = { margin, b: bi, l: li, bo, lo };
          if (!best || margin < best.margin) best = pick;
          if (byBook) {
            for (const bk of [b.q.book, l.q.book]) {
              if (!this.pinBooks.has(bk)) continue;
              const cur = byBook.get(bk);
              if (!cur || margin < cur.margin) byBook.set(bk, pick);
            }
          }
        }
      }
      if (!best) continue;
      const legsOf = (p: Pick): { legs: [Leg, Leg]; quotes: Quote[] } => {
        const b = fresh[p.b];
        const l = fresh[p.l];
        const back = this.leg({ q: b.q, flip: b.flip, odds: { home: p.bo, draw: p.bo, away: p.bo } }, o, effectiveOdds(b.q, p.bo, c));
        return { legs: [back, this.layLeg(l.q, o, l.flip, p.lo, ref)], quotes: [b.q, l.q] };
      };
      const pct = profitPct(best.margin);
      const bestOk = accept(pct);
      if (bestOk) {
        alive.add(layId);
        // Lay com perda não impede procurar as 3 pernas.
        if (pct > 0) hasLay = true;
        const { legs, quotes } = legsOf(best);
        this.upsert(layId, g.id, g.score, ref, legs, quotes, best.margin, pct, now);
      }
      // Casa fixa: só quando a melhor não usa a casa (senão seria a mesma operação).
      for (const [bk, p] of byBook ?? []) {
        if (bestOk && (fresh[best.b].q.book === bk || fresh[best.l].q.book === bk)) continue;
        const ppct = profitPct(p.margin);
        if (!accept(ppct)) continue;
        const vid = `${layId}@${bk}`;
        alive.add(vid);
        const { legs, quotes } = legsOf(p);
        this.upsert(vid, g.id, g.score, ref, legs, quotes, p.margin, ppct, now, bk);
      }
    }

    // 3 pernas (com o empate), uma casa diferente para cada resultado: só sem lay lucrativo.
    const picks = hasLay ? null : this.bestDistinct(members);
    if (!picks) return;
    let shown = new Set<BookId>();
    const margin = picks.reduce((s, p) => s + 1 / p.eff, 0);
    const pct = profitPct(margin);
    if (accept(pct)) {
      const legs = picks.map(({ o, m, eff }) => this.leg(m, o, eff)) as [Leg, Leg, Leg];
      alive.add(id);
      this.upsert(id, g.id, g.score, ref, legs, picks.map((p) => p.m.q), margin, pct, now);
      shown = new Set(picks.map((p) => p.m.q.book));
    }
    // Casa fixa: para cada casa fixada fora da melhor, a melhor combinação que a usa.
    for (const bk of pins) {
      if (shown.has(bk)) continue;
      const pp = this.bestDistinct(members, bk);
      if (!pp) continue;
      const pm = pp.reduce((s, p) => s + 1 / p.eff, 0);
      const ppct = profitPct(pm);
      if (!accept(ppct)) continue;
      const vid = `${id}@${bk}`;
      alive.add(vid);
      const legs = pp.map(({ o, m, eff }) => this.leg(m, o, eff)) as [Leg, Leg, Leg];
      this.upsert(vid, g.id, g.score, ref, legs, pp.map((p) => p.m.q), pm, ppct, now, bk);
    }
  }

  /**
   * Melhor atribuição de casa/empate/fora com uma casa diferente em cada perna (menor margem).
   * Os grupos têm poucas casas: a busca exaustiva é barata.
   */
  private bestDistinct(members: ThreeWayMember[], pin?: BookId): Array<{ o: Outcome; m: ThreeWayMember; eff: number }> | null {
    if (members.length < 3) return null;
    const eff = members.map((m) => OUTCOMES.map((o) => effectiveOdds(m.q, m.odds[o], this.opts.commissionPct)));
    let best: { margin: number; idx: [number, number, number] } | undefined;
    for (let h = 0; h < members.length; h++) {
      for (let d = 0; d < members.length; d++) {
        if (d === h) continue;
        for (let a = 0; a < members.length; a++) {
          if (a === h || a === d) continue;
          if (pin && members[h].q.book !== pin && members[d].q.book !== pin && members[a].q.book !== pin) continue;
          const margin = 1 / eff[h][0] + 1 / eff[d][1] + 1 / eff[a][2];
          if (!best || margin < best.margin) best = { margin, idx: [h, d, a] };
        }
      }
    }
    if (!best) return null;
    return OUTCOMES.map((o, i) => ({ o, m: members[best!.idx[i]], eff: eff[best!.idx[i]][i] }));
  }

  /** Perna lay: o "Não" do resultado (Polymarket, Golazo): ganha com os outros dois resultados. */
  private layLeg(q: Quote, o: Outcome, flip: boolean, odds: number, ref: Quote): Leg {
    const side = sideOf(o, flip);
    return {
      book: q.book,
      key: q.key,
      side,
      lay: true,
      ...(q.layIsDoubleChance ? { doubleChance: true } : {}),
      marketId: q.marketId,
      selection: q.layIsDoubleChance ? coverLabel(o, ref) : `Não — ${outcomeLabel(o, ref)}`,
      odds,
      effectiveOdds: effectiveOdds(q, odds, this.opts.commissionPct),
      maxStake: side === 'A' ? q.maxStakeLayA : side === 'B' ? q.maxStakeLayB : q.maxStakeLayDraw,
      depth: side === 'A' ? q.depthLayA : side === 'B' ? q.depthLayB : q.depthLayDraw,
      takerFeeRate: q.takerFeeRate,
      commissionPct: this.opts.commissionPct[q.book],
      url: q.url,
      updatedAt: q.updatedAt,
    };
  }

  private leg(m: ThreeWayMember, o: Outcome, eff: number): Leg {
    const side = sideOf(o, m.flip);
    const q = m.q;
    return {
      book: q.book,
      key: q.key,
      side,
      marketId: q.marketId,
      // Nome como aparece no site da casa onde a perna é apostada.
      selection: side === 'D' ? drawLabel(q.market, q.game) : side === 'A' ? (q.selA ?? q.teamA) : (q.selB ?? q.teamB),
      odds: m.odds[o],
      effectiveOdds: eff,
      maxStake: side === 'A' ? q.maxStakeA : side === 'B' ? q.maxStakeB : q.maxStakeDraw,
      depth: side === 'A' ? q.depthA : side === 'B' ? q.depthB : undefined,
      takerFeeRate: q.takerFeeRate,
      commissionPct: this.opts.commissionPct[q.book],
      url: q.url,
      updatedAt: q.updatedAt,
    };
  }

  private closeReason(opp: Opportunity, now: number): ClosedReason {
    const g = this.groupById.get(opp.pairId);
    if (!g) return 'unmatched';
    const fresh = g.members.filter((m) => {
      const q = this.store.get(m.key);
      return q && this.store.isFresh(q, now) && orient(q, false);
    });
    return fresh.length < 2 ? 'stale' : 'odds_moved';
  }


  private upsert(
    id: string,
    pairId: string,
    score: number,
    ref: Quote,
    legs: [Leg, Leg] | [Leg, Leg, Leg],
    quotes: Quote[],
    margin: number,
    pct: number,
    now: number,
    pinnedBook?: BookId,
  ): void {
    const prev = this.opps.get(id);
    const firstSeen = episodeStart(prev ?? this.recentlyClosed.get(id), pct, now) ?? now;
    this.recentlyClosed.delete(id);
    const status = now - firstSeen >= this.opts.confirmMs ? 'confirmed' : 'pending';

    const warnings: string[] = [];
    if (pct > this.opts.maxProfitPct) warnings.push('Lucro anormalmente alto: confira se é o mesmo jogo/mercado e se a odd não está congelada.');
    if (score < 0.9) warnings.push(`Correspondência de times incerta (score ${score.toFixed(2)}).`);
    if (ref.startTime && ref.startTime <= now) warnings.push('Jogo ao vivo: um gol muda as odds em segundos.');
    const layLeg = legs.find((l) => l.lay);
    if (layLeg) {
      warnings.push(`Lay na ${bookName(layLeg.book)}: aposte no "Não" de "${layLeg.selection.replace(/^Não — /, '')}" (ganha com qualquer outro resultado).`);
    }
    legs.forEach((lg, i) => {
      const peers = quotes.filter((q, j) => j !== i && q.key !== quotes[i].key);
      const frozen = frozenFor(quotes[i], peers, now, this.opts.frozenMs ?? DEFAULT_FROZEN_MS);
      if (frozen === undefined) return;
      lg.frozenMs = frozen;
      warnings.push(`Odd da ${bookName(lg.book)} parada há ${Math.round(frozen / 1000)}s com o jogo ao vivo: pode estar congelada.`);
    });

    const opp: Opportunity = {
      id,
      pairId,
      game: ref.game,
      eventName: ref.eventName,
      market: ref.market,
      marketLabel: marketLabel(ref.market, ref.game),
      league: ref.league,
      startTime: ref.startTime,
      legs,
      margin,
      profitPct: pct,
      status,
      firstSeen,
      updatedAt: now,
      matchScore: score,
      warnings,
      ...(pinnedBook ? { pinnedBook } : {}),
    };

    const changed =
      !prev ||
      prev.status !== status ||
      prev.legs.length !== legs.length ||
      prev.legs.some(
        (lg, i) =>
          lg.book !== legs[i].book ||
          !lg.lay !== !legs[i].lay ||
          lg.side !== legs[i].side ||
          lg.odds !== legs[i].odds ||
          stakeMoved(lg.maxStake, legs[i].maxStake) ||
          !lg.frozenMs !== !legs[i].frozenMs,
      );

    if (prev && prev.pairId !== pairId) unindexOpp(this.oppsByPair, prev.pairId, id);
    this.opps.set(id, opp);
    indexOpp(this.oppsByPair, pairId, id);
    if (changed) this.emit('opportunity', opp);
  }

  private close(id: string, now: number): void {
    const opp = this.opps.get(id)!;
    this.opps.delete(id);
    unindexOpp(this.oppsByPair, opp.pairId, id);
    this.recentlyClosed.set(id, { firstSeen: opp.firstSeen, profitPct: opp.profitPct, at: now });
    this.emit('closed', id, this.closeReason(opp, now));
  }
}
