import { bookName } from '../core/books.js';
import { EventEmitter } from 'node:events';
import type { OddsStore } from '../core/OddsStore.js';
import { queueWork, SLICE_MS } from '../core/workQueue.js';
import { marketLabel } from '../core/markets.js';
import type { MatchPair } from '../matching/matcher.js';
import type { BookId, Quote, ValueBet, ValueBookOdds } from '../types.js';
import { isThreeWay } from './ArbitrageEngine.js';
import { effectiveOdds, fairProbA, frozenFor } from './math.js';
import { fairProbs3, margin3, orient, OUTCOMES, outcomeLabel, sideOf, type Outcome } from './threeWay.js';

export interface ValueOptions {
  minEvPct: number;
  warnEvPct: number;
  maxOverroundPct: number;
  commissionPct: Partial<Record<BookId, number>>;
  /** Mínimo de outras casas no consenso para calcular a odd justa (padrão 2) */
  minConsensusBooks?: number;
  /**
   * Alguém olha a lista de EV agora? Sem ninguém, a varredura roda a cada `idleScanMs` (só as
   * contagens da aba dependem dela, enviadas a cada 2s); com alguém, a cada segundo.
   */
  watched?: () => boolean;
  idleScanMs?: number;
  /** Ao vivo: preço parado por este tempo enquanto outras casas se mexem = odd congelada (0 desliga) */
  frozenMs?: number;
}

/** Jogo pareado entre casas; `flip` = teamA da casa corresponde ao lado B do grupo. */
export interface EventGroup {
  id: string;
  members: Array<{ key: string; flip: boolean }>;
}

/**
 * Junta os pares de cada motor (polymarket×thunderpick, polymarket×duel, thunderpick×duel)
 * em grupos por jogo, orientando os times de todas as casas para o mesmo lado.
 * Grupos com orientação contraditória ou duas entradas da mesma casa são descartados.
 */
export function buildGroups(pairs: readonly MatchPair[], bookOf: (key: string) => BookId | undefined): EventGroup[] {
  const steps = groupSteps(pairs, bookOf);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Itens entre um `yield` e outro de `groupSteps`: quem fatia olha o relógio só entre eles. */
const GROUP_STEP = 1024;

/**
 * `buildGroups` em etapas: devolve a vez (`yield`) a cada ~mil itens, para quem monta os grupos em
 * fatias pela fila de trabalho. Em produção são ~70 mil pares e ~18 mil grupos (~200 ms de uma vez).
 */
export function* groupSteps(pairs: readonly MatchPair[], bookOf: (key: string) => BookId | undefined): Generator<void, EventGroup[], void> {
  let work = 0;
  // Chaves por índice e arestas na ordem dos pares (a ordem da busca define a ordem dos membros).
  const index = new Map<string, number>();
  const keys: string[] = [];
  const idOf = (k: string): number => {
    let i = index.get(k);
    if (i === undefined) {
      i = keys.length;
      index.set(k, i);
      keys.push(k);
    }
    return i;
  };
  const adj: number[][] = [];
  const swappedOf: boolean[][] = [];
  const link = (a: number, b: number, swapped: boolean) => {
    (adj[a] ??= []).push(b);
    (swappedOf[a] ??= []).push(swapped);
  };
  // Componentes por union-find: o grupo começa pela menor chave, como no laço pelas chaves em
  // ordem de antes, mas ordenando só um nome por grupo (milhares) em vez de todas as chaves.
  const parent: number[] = [];
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (const p of pairs) {
    const a = idOf(p.leftKey);
    const b = idOf(p.rightKey);
    if (parent[a] === undefined) parent[a] = a;
    if (parent[b] === undefined) parent[b] = b;
    link(a, b, p.swapped);
    link(b, a, p.swapped);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
    if (++work % GROUP_STEP === 0) yield;
  }
  const minOf = new Map<number, number>();
  for (let i = 0; i < keys.length; i++) {
    const r = find(i);
    const m = minOf.get(r);
    if (m === undefined || keys[i] < keys[m]) minOf.set(r, i);
    if (++work % GROUP_STEP === 0) yield;
  }
  const starts = [...minOf.values()].sort((x, y) => (keys[x] < keys[y] ? -1 : keys[x] > keys[y] ? 1 : 0));
  yield;

  // Busca em largura a partir da menor chave: a orientação (`flip`) é relativa a ela.
  const flipOf = new Int8Array(keys.length).fill(-1);
  const groups: EventGroup[] = [];
  const books: BookId[] = [];
  for (const start of starts) {
    flipOf[start] = 0;
    const order = [start];
    let consistent = true;
    for (let head = 0; head < order.length; head++) {
      const k = order[head];
      const to = adj[k];
      const sw = swappedOf[k];
      for (let e = 0; e < to.length; e++) {
        const expected = (flipOf[k] === 1) !== sw[e] ? 1 : 0;
        const known = flipOf[to[e]];
        if (known === -1) {
          flipOf[to[e]] = expected;
          order.push(to[e]);
        } else if (known !== expected) consistent = false;
      }
    }
    work += order.length;
    if (work >= GROUP_STEP) {
      work = 0;
      yield;
    }
    if (!consistent) continue;
    // Uma casa por grupo, e toda chave ainda na loja (sem montar membros do grupo descartado).
    books.length = 0;
    let valid = true;
    for (const i of order) {
      const book = bookOf(keys[i]);
      if (book === undefined || books.includes(book)) {
        valid = false;
        break;
      }
      books.push(book);
    }
    if (!valid) continue;
    const members = order.map((i) => ({ key: keys[i], flip: flipOf[i] === 1 }));
    groups.push({ id: groupId(members), members });
  }
  return groups;
}

/** Id do grupo: as chaves em ordem, separadas por `|` (metade dos grupos tem só duas casas). */
function groupId(members: ReadonlyArray<{ key: string }>): string {
  if (members.length === 2) {
    const a = members[0].key;
    const b = members[1].key;
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }
  return members
    .map((m) => m.key)
    .sort()
    .join('|');
}

/** Folga do filtro rápido de EV: somar as mesmas probabilidades em outra ordem muda só os últimos dígitos. */
const FAST_EPS = 1e-9;

const valid = (o: number | null | undefined): o is number => typeof o === 'number' && Number.isFinite(o) && o > 1;

/**
 * Odd de um resultado do 1X2 orientada para o grupo e a margem da casa, com as mesmas contas de
 * `orient` e `margin3` (na mesma ordem); undefined quando falta alguma das três odds.
 */
function oriented(q: Quote, flip: boolean, outcome: Outcome): { odds: number; margin: number } | undefined {
  const home = flip ? q.oddsB : q.oddsA;
  const away = flip ? q.oddsA : q.oddsB;
  const draw = q.oddsDraw;
  if (!valid(home) || !valid(away) || !valid(draw)) return undefined;
  scratch.odds = outcome === 'home' ? home : outcome === 'away' ? away : draw;
  scratch.margin = margin3(home, draw, away);
  return scratch;
}
const scratch = { odds: 0, margin: 0 };

/** Mesmas apostas com as mesmas odds em cada casa: só aí a lista do painel muda. */
function sameBets(a: ReadonlyMap<string, ValueBet>, b: ReadonlyMap<string, ValueBet>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, x] of b) {
    const y = a.get(id);
    if (!y || y.books.length !== x.books.length) return false;
    for (let i = 0; i < x.books.length; i++) if (x.books[i].odds !== y.books[i].odds) return false;
  }
  return true;
}

/** Uma varredura: os grupos saem na primeira volta, as apostas vão para `next` grupo a grupo. */
interface ScanPass {
  now: number;
  need: number;
  next: Map<string, ValueBet>;
  groups?: EventGroup[];
  /** Próximo grupo a varrer */
  i: number;
}

/**
 * Apostas de valor: para cada seleção, compara a melhor odd entre as casas com a probabilidade
 * justa (margem removida) que as outras casas atribuem a ela. Não exige arbitragem.
 *
 * Eventos: `changed` (ValueBet[]) quando a lista muda.
 */
export class ValueScanner extends EventEmitter {
  private bets = new Map<string, ValueBet>();
  private readonly opening = new Map<string, { a: number; b: number; d?: number }>();
  private timer?: NodeJS.Timeout;
  /** Varredura em fatias rodando (ver `scanInSlices`); `scan()` direta e `stop()` cancelam. */
  private pass?: ScanPass;
  /** Grupos da última lista de pares: só mudam quando os motores repareiam. */
  private groupsFor?: { pairs: readonly MatchPair[]; groups: EventGroup[] };
  /** Grupos de uma lista de pares nova sendo montados em fatias (ver `groupsUntil`). */
  private building?: { pairs: readonly MatchPair[]; steps: Generator<void, EventGroup[], void> };

  constructor(
    private readonly store: OddsStore,
    private readonly pairs: () => readonly MatchPair[],
    private readonly opts: ValueOptions,
  ) {
    super();
  }

  start(): void {
    this.timer = setInterval(() => {
      // A anterior ainda está nas voltas da fila (loja enorme ou event loop cheio): espera ela.
      if (this.pass) return;
      const now = Date.now();
      const every = this.opts.watched?.() === false ? (this.opts.idleScanMs ?? 1_000) : 1_000;
      // Folga de 100ms: o timer de 1s atrasa um pouco a cada volta.
      if (now - this.scannedAt < every - 100) return;
      this.scanInSlices(now);
    }, 1_000);
  }

  /** Última varredura (ver `start`) e última limpeza das odds de abertura. */
  private scannedAt = 0;
  private openingCleanedAt = 0;

  stop(): void {
    clearInterval(this.timer);
    this.pass = undefined;
    this.building = undefined;
  }

  list(): ValueBet[] {
    return [...this.bets.values()].sort((a, b) => b.evPct - a.evPct);
  }

  /*
   * Uma varredura por segundo (o timer de `start`). O painel recebe o EV no máximo uma vez por
   * segundo; varrer também a cada rajada de ticks (até 2x/s) só ocupava o event loop.
   */

  /** `buildGroups` percorre todos os pares de todos os motores: refaz só quando a lista muda. */
  private groups(): EventGroup[] {
    const pairs = this.pairs();
    if (this.groupsFor?.pairs !== pairs) {
      this.building = undefined;
      this.groupsFor = { pairs, groups: buildGroups(pairs, (k) => this.store.get(k)?.book) };
    }
    return this.groupsFor.groups;
  }

  /**
   * Os mesmos grupos montados em fatias até `until` (`performance.now()`); undefined = ainda
   * montando, continua na próxima chamada. A montagem começada vai até o fim mesmo que a lista de
   * pares mude no meio (a varredura seguinte pega a nova): recomeçar a cada lista nova, que chega a
   * cada ~2 s, podia nunca terminar com o event loop cheio.
   */
  private groupsUntil(until: number): EventGroup[] | undefined {
    if (!this.building) {
      const pairs = this.pairs();
      if (this.groupsFor?.pairs === pairs) return this.groupsFor.groups;
      this.building = { pairs, steps: groupSteps(pairs, (k) => this.store.get(k)?.book) };
    }
    const b = this.building;
    for (;;) {
      const r = b.steps.next();
      if (r.done) {
        this.building = undefined;
        this.groupsFor = { pairs: b.pairs, groups: r.value };
        return r.value;
      }
      if (performance.now() >= until) return undefined;
    }
  }

  private trackOpening(q: Quote): { a: number; b: number; d?: number } {
    let o = this.opening.get(q.key);
    if (!o) {
      o = { a: q.oddsA!, b: q.oddsB!, d: q.oddsDraw ?? undefined };
      this.opening.set(q.key, o);
    }
    return o;
  }

  /** Quotes frescos do grupo da vez (reaproveitados: a varredura passa por milhares de grupos por segundo). */
  private readonly freshQ: Quote[] = [];
  private readonly freshFlip: boolean[] = [];

  /** Varredura completa agora, de uma vez (testes, casa apagada); cancela a que estiver em fatias. */
  scan(now = Date.now()): void {
    this.pass = undefined;
    const pass = this.newPass(now);
    this.begin(pass);
    this.scanGroups(pass, Infinity);
    this.finish(pass);
  }

  /**
   * A mesma varredura em fatias de ~`SLICE_MS` pela fila de trabalho: os ~18 mil grupos de uma vez
   * seguravam o event loop por 100–300 ms a cada segundo (requisições e WebSocket esperando), e
   * remontar os grupos quando os pares mudam (a cada ~2 s) outros ~200 ms. A lista nova só entra no
   * fim (até lá vale a anterior); fatias diferentes podem ler a loja de instantes diferentes, como
   * já acontecia entre uma varredura e a seguinte.
   */
  private scanInSlices(now: number): void {
    const pass = this.newPass(now);
    this.pass = pass;
    const step = (): void => {
      if (this.pass !== pass) return; // cancelada
      try {
        if (!pass.groups) {
          // Primeiro os grupos (em fatias, se os pares mudaram); com eles, a limpeza e varre na próxima.
          const groups = this.groupsUntil(performance.now() + SLICE_MS);
          if (!groups) return void queueWork(step, 'EV (grupos)');
          pass.groups = groups;
          this.begin(pass);
          return void queueWork(step, 'EV');
        }
        if (!this.scanGroups(pass, SLICE_MS)) return void queueWork(step, 'EV');
      } catch (err) {
        this.pass = undefined;
        throw err;
      }
      this.pass = undefined;
      this.finish(pass);
    };
    queueWork(step, 'EV (grupos)');
  }

  private newPass(now: number): ScanPass {
    this.scannedAt = now;
    // Melhor odd + pelo menos `minConsensusBooks` outras casas no consenso (e ao menos uma).
    return { now, need: 1 + Math.max(1, this.opts.minConsensusBooks ?? 2), next: new Map(), i: 0 };
  }

  private begin(pass: ScanPass): void {
    // Odd de abertura de mercado que saiu da loja: limpa a cada 10s (eram ~50 mil consultas por
    // varredura, só para liberar memória).
    if (pass.now - this.openingCleanedAt >= 10_000) {
      this.openingCleanedAt = pass.now;
      for (const key of this.opening.keys()) if (!this.store.get(key)) this.opening.delete(key);
    }
    pass.groups ??= this.groups();
  }

  /** Varre grupos a partir de `pass.i` por até `ms`; true quando acabou. */
  private scanGroups(pass: ScanPass, ms: number): boolean {
    const groups = pass.groups!;
    const until = ms === Infinity ? Infinity : performance.now() + ms;
    while (pass.i < groups.length) {
      this.scanGroup(groups[pass.i++], pass);
      // O relógio a cada 128 grupos (~0,5 ms de conta): olhar a cada grupo custaria mais que a conta.
      if ((pass.i & 127) === 0 && performance.now() >= until) break;
    }
    return pass.i >= groups.length;
  }

  private scanGroup(g: EventGroup, pass: ScanPass): void {
    const { now, need, next } = pass;
    const qs = this.freshQ;
    const flips = this.freshFlip;
    qs.length = 0;
    flips.length = 0;
    let threeWay = 0;
    for (const m of g.members) {
      const q = this.store.get(m.key);
      if (!q || !this.store.isFresh(q, now)) continue;
      this.trackOpening(q);
      qs.push(q);
      flips.push(m.flip);
      if (isThreeWay(q)) threeWay++;
    }
    // 1X2 (com empate) não se compara com um mercado de 2 vias: vai para a passada de 3 vias.
    if (threeWay) {
      if (threeWay >= need && this.mayHaveValue3(qs, flips)) {
        const fresh = qs.flatMap((q, i) => (isThreeWay(q) ? [{ key: q.key, flip: flips[i], q }] : []));
        this.scanThreeWay(g.id, fresh, now, next);
      }
      return;
    }
    if (qs.length < need) return;
    for (const side of ['A', 'B'] as const) {
      if (this.mayHaveValue2(qs, flips, side)) this.scanSide(g, qs.map((q, i) => ({ key: q.key, flip: flips[i], q })), side, now, next);
    }
  }

  private finish(pass: ScanPass): void {
    const prev = this.bets;
    this.bets = pass.next;
    if (!sameBets(prev, pass.next)) this.emit('changed', this.list());
  }

  /**
   * Filtro rápido, sem montar nada: o lado pode dar EV? Mesma conta de `scanSide` (melhor odd
   * efetiva contra a média justa das outras casas no consenso), só que somando na ordem dos
   * membros; a folga cobre a diferença de arredondamento. Quase nenhum grupo passa daqui.
   */
  private mayHaveValue2(qs: readonly Quote[], flips: readonly boolean[], side: 'A' | 'B'): boolean {
    const c = this.opts.commissionPct;
    let bestI = -1;
    let bestEff = -Infinity;
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      const odds = ((side === 'A') !== flips[i] ? q.oddsA : q.oddsB)!;
      const eff = effectiveOdds(q, odds, c);
      if (Number.isNaN(eff)) return true;
      if (eff > bestEff) {
        bestEff = eff;
        bestI = i;
      }
    }
    let sum = 0;
    let count = 0;
    for (let i = 0; i < qs.length; i++) {
      if (i === bestI) continue;
      const q = qs[i];
      const ownA = (side === 'A') !== flips[i];
      const odds = (ownA ? q.oddsA : q.oddsB)!;
      const other = (ownA ? q.oddsB : q.oddsA)!;
      if ((1 / odds + 1 / other - 1) * 100 > this.opts.maxOverroundPct) continue;
      const fair = fairProbA(odds, other);
      if (Number.isNaN(fair)) return true;
      sum += fair;
      count++;
    }
    if (!count || count < (this.opts.minConsensusBooks ?? 2)) return false;
    return (bestEff * (sum / count) - 1) * 100 >= this.opts.minEvPct - FAST_EPS;
  }

  /** Como `mayHaveValue2`, para os três resultados do 1X2 (só membros de 3 vias com as três odds). */
  private mayHaveValue3(qs: readonly Quote[], flips: readonly boolean[]): boolean {
    const c = this.opts.commissionPct;
    for (const outcome of OUTCOMES) {
      let bestI = -1;
      let bestEff = -Infinity;
      for (let i = 0; i < qs.length; i++) {
        const q = qs[i];
        const o = isThreeWay(q) ? oriented(q, flips[i], outcome) : undefined;
        if (!o) continue;
        const eff = effectiveOdds(q, o.odds, c);
        if (Number.isNaN(eff)) return true;
        if (eff > bestEff) {
          bestEff = eff;
          bestI = i;
        }
      }
      let sum = 0;
      let count = 0;
      for (let i = 0; i < qs.length; i++) {
        if (i === bestI) continue;
        const q = qs[i];
        const o = isThreeWay(q) ? oriented(q, flips[i], outcome) : undefined;
        if (!o) continue;
        if ((o.margin - 1) * 100 > this.opts.maxOverroundPct) continue;
        const fair = 1 / o.odds / o.margin;
        if (Number.isNaN(fair)) return true;
        sum += fair;
        count++;
      }
      if (!count || count < (this.opts.minConsensusBooks ?? 2)) continue;
      if ((bestEff * (sum / count) - 1) * 100 >= this.opts.minEvPct - FAST_EPS) return true;
    }
    return false;
  }

  /** Um lado de um grupo de 2 vias: monta a aposta de valor se a melhor odd passar do EV mínimo. */
  private scanSide(g: EventGroup, members: Array<{ key: string; flip: boolean; q: Quote }>, side: 'A' | 'B', now: number, next: Map<string, ValueBet>): void {
    const rows = members.map(({ q, flip }): { q: Quote; own: 'A' | 'B'; row: ValueBookOdds } => {
      const own: 'A' | 'B' = (side === 'A') !== flip ? 'A' : 'B';
      const odds = (own === 'A' ? q.oddsA : q.oddsB)!;
      const other = (own === 'A' ? q.oddsB : q.oddsA)!;
      const open = this.opening.get(q.key)!;
      const overroundPct = (1 / odds + 1 / other - 1) * 100;
      return {
        q,
        own,
        row: {
          book: q.book,
          key: q.key,
          side: own,
          odds,
          effectiveOdds: effectiveOdds(q, odds, this.opts.commissionPct),
          openingOdds: own === 'A' ? open.a : open.b,
          fairProb: fairProbA(odds, other),
          overroundPct,
          inConsensus: overroundPct <= this.opts.maxOverroundPct,
          maxStake: own === 'A' ? q.maxStakeA : q.maxStakeB,
          url: q.url,
          updatedAt: q.updatedAt,
        } satisfies ValueBookOdds,
      };
    });
    rows.sort((a, b) => b.row.effectiveOdds - a.row.effectiveOdds);
    const best = rows[0];
    // A odd justa vem só das outras casas dentro do consenso; com poucas, um erro de uma casa vira "EV".
    const others = rows.slice(1).filter((r) => r.row.inConsensus);
    if (!others.length || others.length < (this.opts.minConsensusBooks ?? 2)) return;
    const fairProb = others.reduce((s, r) => s + r.row.fairProb, 0) / others.length;
    const evPct = (best.row.effectiveOdds * fairProb - 1) * 100;
    if (evPct < this.opts.minEvPct) return;

    const id = `${g.id}#${side}`;
    const prev = this.bets.get(id);
    const ref = best.q;
    const live = !!ref.startTime && ref.startTime <= now;
    const warnings = this.warnings(evPct, best, rows.slice(1).map((r) => r.q), others.length, live, now);

    const minOdds = Math.min(...rows.map((r) => r.row.odds));
    next.set(id, {
      id,
      game: ref.game,
      eventName: ref.eventName,
      market: ref.market,
      marketLabel: marketLabel(ref.market, ref.game),
      league: ref.league,
      startTime: ref.startTime,
      live,
      selection: best.own === 'A' ? (ref.selA ?? ref.teamA) : (ref.selB ?? ref.teamB),
      opponent: best.own === 'A' ? (ref.selB ?? ref.teamB) : (ref.selA ?? ref.teamA),
      books: rows.map((r) => r.row),
      bestBook: best.row.book,
      fairProb,
      fairOdds: 1 / fairProb,
      evPct,
      disparityPct: (best.row.odds / minOdds - 1) * 100,
      oddsDiff: best.row.odds - minOdds,
      firstSeen: prev?.firstSeen ?? now,
      updatedAt: now,
      warnings,
    });
  }

  /** Avisos comuns de uma aposta de valor; marca `frozenMs` na melhor linha quando congelada. */
  private warnings(
    evPct: number,
    best: { q: Quote; row: ValueBookOdds },
    peers: Quote[],
    consensus: number,
    live: boolean,
    now: number,
  ): string[] {
    const warnings: string[] = [];
    if (evPct > this.opts.warnEvPct) warnings.push('EV anormalmente alto: confira se é o mesmo jogo e se a odd não está congelada.');
    if (live) warnings.push('Jogo ao vivo: as odds mudam em segundos.');
    if (consensus === 1) warnings.push('Consenso baseado em uma única casa.');
    const frozen = frozenFor(best.q, peers, now, this.opts.frozenMs ?? 30_000);
    if (frozen !== undefined) {
      best.row.frozenMs = frozen;
      warnings.push(`Odd da ${bookName(best.row.book)} parada há ${Math.round(frozen / 1000)}s com o jogo ao vivo: pode estar congelada.`);
    }
    if (best.row.maxStake != null && best.row.maxStake < 50)
      warnings.push(`Pouca liquidez na melhor odd ($${best.row.maxStake.toFixed(2)}).`);
    return warnings;
  }

  /**
   * EV no 1X2: para cada resultado, a melhor odd contra a probabilidade justa das outras casas
   * (margem das três seleções removida proporcionalmente em cada casa).
   */
  private scanThreeWay(
    groupId: string,
    fresh: Array<{ key: string; flip: boolean; q: Quote }>,
    now: number,
    next: Map<string, ValueBet>,
  ): void {
    const members = fresh.flatMap((m) => {
      const odds = orient(m.q, m.flip);
      return odds ? [{ ...m, odds }] : [];
    });
    if (members.length < 2) return;
    const ref = (members.find((m) => !m.flip) ?? members[0]).q;
    const live = !!ref.startTime && ref.startTime <= now;

    for (const outcome of OUTCOMES) {
      const rows = members.map(({ q, flip, odds }): { q: Quote; row: ValueBookOdds } => {
        const side = sideOf(outcome, flip);
        const open = this.opening.get(q.key);
        const overroundPct = (margin3(odds.home, odds.draw, odds.away) - 1) * 100;
        return {
          q,
          row: {
            book: q.book,
            key: q.key,
            side,
            odds: odds[outcome],
            effectiveOdds: effectiveOdds(q, odds[outcome], this.opts.commissionPct),
            openingOdds: side === 'A' ? open?.a : side === 'B' ? open?.b : open?.d,
            fairProb: fairProbs3(odds)[outcome],
            overroundPct,
            inConsensus: overroundPct <= this.opts.maxOverroundPct,
            maxStake: side === 'A' ? q.maxStakeA : side === 'B' ? q.maxStakeB : q.maxStakeDraw,
            url: q.url,
            updatedAt: q.updatedAt,
          },
        };
      });
      rows.sort((a, b) => b.row.effectiveOdds - a.row.effectiveOdds);
      const best = rows[0];
      const others = rows.slice(1).filter((r) => r.row.inConsensus);
      if (!others.length || others.length < (this.opts.minConsensusBooks ?? 2)) continue;
      const fairProb = others.reduce((sum, r) => sum + r.row.fairProb, 0) / others.length;
      const evPct = (best.row.effectiveOdds * fairProb - 1) * 100;
      if (evPct < this.opts.minEvPct) continue;

      const id = `${groupId}#${outcome === 'home' ? 'A' : outcome === 'away' ? 'B' : 'D'}`;
      const warnings = this.warnings(evPct, best, rows.slice(1).map((r) => r.q), others.length, live, now);
      const opponent: Outcome = outcome === 'home' ? 'away' : 'home';
      const minOdds = Math.min(...rows.map((r) => r.row.odds));
      next.set(id, {
        id,
        game: ref.game,
        eventName: ref.eventName,
        market: ref.market,
        marketLabel: marketLabel(ref.market, ref.game),
        league: ref.league,
        startTime: ref.startTime,
        live,
        selection: outcomeLabel(outcome, ref),
        opponent: outcome === 'draw' ? `${ref.teamA} x ${ref.teamB}` : outcomeLabel(opponent, ref),
        books: rows.map((r) => r.row),
        bestBook: best.row.book,
        fairProb,
        fairOdds: 1 / fairProb,
        evPct,
        disparityPct: (best.row.odds / minOdds - 1) * 100,
        oddsDiff: best.row.odds - minOdds,
        firstSeen: this.bets.get(id)?.firstSeen ?? now,
        updatedAt: now,
        warnings,
      });
    }
  }
}
