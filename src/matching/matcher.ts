import { isSport } from '../core/sports.js';
import type { Game, Quote } from '../types.js';
import { gamesCompatible, modeOf, prepareName, preparedSimilarity, sportKeys, type Mode, type PreparedTeam } from './normalize.js';

export interface MatchPair {
  id: string;
  leftKey: string;
  rightKey: string;
  /** true quando teamA da esquerda corresponde a teamB da direita */
  swapped: boolean;
  score: number;
}

export interface MatchOptions {
  threshold: number;
  maxStartDiffMs: number;
  /** Similaridade mínima exigida para cada time individualmente */
  minTeamScore?: number;
}

/** Pares que o usuário marcou como errados (por `eventKey` das duas casas); padrão: nenhum. */
let isBlocked: (a: string, b: string) => boolean = () => false;

/** Define a lista de bloqueio consultada por `matchQuotes`; `undefined` desliga. */
export function setPairBlocklist(fn?: (a: string, b: string) => boolean): void {
  isBlocked = fn ?? (() => false);
}

/** Chave canônica de um par de eventos, independente da ordem. */
export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Jogo simulado por computador (Simulated Reality League, virtuais): não é a partida real de mesmo nome. */
const SIMULATED = /simulated reality|\bsrl\b|\bvirtual\b|\(sim\)/i;
/** Categoria de base (sub-17 a sub-23, Youth League): não é o time profissional de mesmo nome. */
const YOUTH = /\bu-?(1[5-9]|2[0-3])\b|\bsub-?(1[5-9]|2[0-3])\b|youth league|\bprimavera\b/i;

/**
 * O que o pareamento usa de um evento, guardado entre repareamentos pela chave do quote (vale
 * enquanto os campos forem os mesmos). Cada evento é comparado com dezenas de candidatos em cada
 * par de casas: normalizar nomes e testar as regex uma vez só tira quase toda a alocação.
 */
interface Meta {
  readonly game: Game;
  readonly teamA: string;
  readonly teamB: string;
  readonly eventName: string;
  readonly league?: string;
  /** 1 = simulado, 2 = categoria de base (ver `categoryMismatch`) */
  readonly cat: number;
  /** Chaves de nome (esportes tradicionais, ver `sportKeys`) */
  keys?: string[];
  /** Times preparados no modo da última comparação */
  mode?: Mode;
  a?: PreparedTeam;
  b?: PreparedTeam;
}

const metas = new Map<string, Meta>();

function metaOf(q: Quote): Meta {
  const m = metas.get(q.key);
  if (m && m.teamA === q.teamA && m.teamB === q.teamB && m.game === q.game && m.eventName === q.eventName && m.league === q.league) return m;
  const text = `${q.eventName} ${q.league ?? ''} ${q.teamA} ${q.teamB}`;
  const next: Meta = {
    game: q.game,
    teamA: q.teamA,
    teamB: q.teamB,
    eventName: q.eventName,
    league: q.league,
    cat: (SIMULATED.test(text) ? 1 : 0) | (YOUTH.test(text) ? 2 : 0),
  };
  if (metas.size > 200_000) metas.clear();
  metas.set(q.key, next);
  return next;
}

const keysOf = (m: Meta): string[] => (m.keys ??= sportKeys([m.teamA, m.teamB], m.game));

/** Times do evento preparados no modo pedido (o mesmo quase sempre: o do próprio jogo). */
function teams(m: Meta, mode: Mode): Meta & { a: PreparedTeam; b: PreparedTeam } {
  if (m.mode !== mode || !m.a || !m.b) {
    m.mode = mode;
    m.a = prepareName(m.teamA, mode);
    m.b = prepareName(m.teamB, mode);
  }
  return m as Meta & { a: PreparedTeam; b: PreparedTeam };
}

/** Um lado é simulado ou de base e o outro não: mesmos nomes, jogos diferentes. */
export function categoryMismatch(l: Quote, r: Quote): boolean {
  return metaOf(l).cat !== metaOf(r).cat;
}

/**
 * Score de dois times contra dois, nas duas orientações. Uma orientação só conta se os dois times
 * passarem de `minTeam`: com o primeiro abaixo, o segundo nem é calculado.
 */
function scoreTeams(la: PreparedTeam, lb: PreparedTeam, ra: PreparedTeam, rb: PreparedTeam, minTeam: number): number {
  let straight = 0;
  const sA = preparedSimilarity(la, ra);
  if (sA >= minTeam) {
    const sB = preparedSimilarity(lb, rb);
    if (sB >= minTeam) straight = (sA + sB) / 2;
  }
  let crossed = 0;
  const xA = preparedSimilarity(la, rb);
  if (xA >= minTeam) {
    const xB = preparedSimilarity(lb, ra);
    if (xB >= minTeam) crossed = (xA + xB) / 2;
  }
  if (!straight && !crossed) return 0;
  // Negativo = cruzado (teamA de um lado é o teamB do outro).
  return crossed > straight ? -crossed : straight;
}

/** Score de correspondência entre dois eventos, considerando as duas orientações possíveis. */
export function scoreEvents(l: Quote, r: Quote, minTeam = 0.7): { score: number; swapped: boolean } | null {
  // O jogo liga as regras de nome de esportes tradicionais ('other' de uma casa herda o da outra).
  const mode = modeOf(l.game === 'other' ? r.game : l.game);
  const lm = teams(metaOf(l), mode);
  const la = lm.a;
  const lb = lm.b;
  const rm = teams(metaOf(r), mode);
  const s = scoreTeams(la, lb, rm.a, rm.b, minTeam);
  if (!s) return null;
  return s < 0 ? { score: -s, swapped: true } : { score: s, swapped: false };
}

/** Eventos da direita de um jogo, por índice no array da direita. */
interface Bucket {
  /** Ordenados por `startTime` */
  timed: number[];
  untimed: number[];
  /** Esportes tradicionais: prefixo de palavra dos times -> eventos (ver `sportKeys`) */
  byKey?: Map<string, number[]>;
  /** Chaves presentes em muitos jogos ("unit", "city", "real"): só usadas se não houver outra */
  common?: Set<string>;
}

/** Primeiro índice com startTime >= t (busca binária). */
function lowerBound(idx: number[], right: readonly Quote[], t: number): number {
  let lo = 0;
  let hi = idx.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (right[idx[mid]].startTime! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Eventos de uma casa prontos para parear: por jogo e, dentro do jogo, por horário (e por chave de
 * nome nos esportes tradicionais, montado na primeira consulta). Quem pareia vários eventos soltos
 * contra a mesma casa (aumentadas) monta isto uma vez e reaproveita.
 */
export interface RightIndex {
  readonly right: readonly Quote[];
  readonly meta: readonly Meta[];
  readonly byGame: Map<Game, Bucket>;
  readonly others?: Bucket;
  /** Candidato já visto para o evento atual da esquerda (o mesmo evento pode vir por várias chaves) */
  readonly seen: Int32Array;
  stamp: number;
}

export function indexRight(right: readonly Quote[]): RightIndex {
  // Separa a direita por jogo (cada evento só é comparado com o mesmo jogo ou com 'other') e,
  // dentro do jogo, por horário: com milhares de jogos de futebol, só a janela ±maxStartDiff conta.
  const byGame = new Map<Game, Bucket>();
  for (let i = 0; i < right.length; i++) {
    const r = right[i];
    let b = byGame.get(r.game);
    if (!b) byGame.set(r.game, (b = { timed: [], untimed: [] }));
    (r.startTime ? b.timed : b.untimed).push(i);
  }
  for (const b of byGame.values()) b.timed.sort((x, y) => right[x].startTime! - right[y].startTime!);
  return { right, meta: right.map(metaOf), byGame, others: byGame.get('other'), seen: new Int32Array(right.length), stamp: 0 };
}

/**
 * Cruza os eventos de duas casas. Atribuição gulosa pelo maior score, garantindo que
 * cada evento participe de no máximo um par (evita parear a mesma série com dois jogos diferentes).
 */
export function matchQuotes(left: readonly Quote[], right: readonly Quote[], opts: MatchOptions): MatchPair[] {
  return matchIndexed(left, indexRight(right), opts);
}

/** `matchQuotes` contra uma casa já indexada (`indexRight`). */
export function matchIndexed(left: readonly Quote[], index: RightIndex, opts: MatchOptions): MatchPair[] {
  const steps = matchSteps(left, index, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Eventos da esquerda entre um `yield` e outro de `matchSteps`. */
const MATCH_STEP = 32;

/**
 * `matchIndexed` em etapas: devolve a vez (`yield`) a cada `MATCH_STEP` eventos da esquerda, para
 * quem pareia em fatias pela fila (motor com milhares de jogos dos dois lados levava 50–90 ms de uma
 * vez). Cada evento da esquerda é visto inteiro entre um `yield` e outro (o carimbo `seen` é por evento).
 */
export function* matchSteps(left: readonly Quote[], index: RightIndex, opts: MatchOptions): Generator<void, MatchPair[], void> {
  const candidates: Array<MatchPair & { rank: number }> = [];
  const maxDiff = opts.maxStartDiffMs;
  const minTeam = opts.minTeamScore ?? 0.7;
  const { right, meta: rightMeta, byGame, others, seen } = index;
  let l: Quote;
  let lMeta: Meta;

  const consider = (ri: number): void => {
    const r = right[ri];
    if (!gamesCompatible(l.game, r.game)) return;
    if (isBlocked(l.eventKey, r.eventKey)) return;
    const rMeta = rightMeta[ri];
    if (lMeta.cat !== rMeta.cat) return;
    let startPenalty = 0;
    if (l.startTime && r.startTime) {
      const diff = Math.abs(l.startTime - r.startTime);
      if (diff > maxDiff) return;
      startPenalty = (diff / maxDiff) * 0.05;
    }
    const mode = modeOf(l.game === 'other' ? r.game : l.game);
    const lt = teams(lMeta, mode);
    const rt = teams(rMeta, mode);
    const s = scoreTeams(lt.a, lt.b, rt.a, rt.b, minTeam);
    const score = s < 0 ? -s : s;
    if (!s || score < opts.threshold) return;
    candidates.push({ id: `${l.key}|${r.key}`, leftKey: l.key, rightKey: r.key, swapped: s < 0, score, rank: score - startPenalty });
  };

  /** Eventos do balde que podem ser o mesmo jogo: horário na janela ±maxDiff, ou sem horário. */
  const near = (b: Bucket | undefined): void => {
    if (!b) return;
    if (!l.startTime) {
      for (const ri of b.timed) consider(ri);
    } else {
      const to = lowerBound(b.timed, right, l.startTime + maxDiff + 1);
      for (let k = lowerBound(b.timed, right, l.startTime - maxDiff); k < to; k++) consider(b.timed[k]);
    }
    for (const ri of b.untimed) consider(ri);
  };

  /**
   * Candidatos de esporte tradicional: só eventos que compartilham uma chave de nome e estão na
   * janela de horário. Com milhares de jogos de futebol por dia, a janela sozinha ainda deixa
   * centenas de candidatos por jogo.
   */
  const nearByKey = (b: Bucket | undefined): void => {
    if (!b) return;
    if (!b.byKey) {
      const byKey = new Map<string, number[]>();
      for (const ri of [...b.timed, ...b.untimed]) {
        for (const k of keysOf(rightMeta[ri])) {
          const list = byKey.get(k);
          if (list) list.push(ri);
          else byKey.set(k, [ri]);
        }
      }
      const limit = Math.max(50, (b.timed.length + b.untimed.length) * 0.02);
      b.byKey = byKey;
      b.common = new Set([...byKey].filter(([, list]) => list.length > limit).map(([k]) => k));
    }
    const keys = keysOf(lMeta);
    const common = b.common!;
    const rare = keys.some((k) => !common.has(k));
    const stamp = index.stamp;
    for (const k of keys) {
      if (rare && common.has(k)) continue;
      for (const ri of b.byKey.get(k) ?? []) {
        if (seen[ri] === stamp) continue;
        const r = right[ri];
        if (l.startTime && r.startTime && Math.abs(l.startTime - r.startTime) > maxDiff) continue;
        seen[ri] = stamp;
        consider(ri);
      }
    }
  };

  let n = 0;
  for (const q of left) {
    l = q;
    lMeta = metaOf(q);
    index.stamp++;
    if (q.game === 'other') {
      for (const b of byGame.values()) near(b);
    } else {
      if (isSport(q.game)) nearByKey(byGame.get(q.game));
      else near(byGame.get(q.game));
      near(others);
    }
    if (++n % MATCH_STEP === 0) yield;
  }

  candidates.sort((a, b) => b.rank - a.rank);
  const usedL = new Set<string>();
  const usedR = new Set<string>();
  const pairs: MatchPair[] = [];
  for (const c of candidates) {
    if (usedL.has(c.leftKey) || usedR.has(c.rightKey)) continue;
    usedL.add(c.leftKey);
    usedR.add(c.rightKey);
    const { rank: _rank, ...pair } = c;
    pairs.push(pair);
  }
  return pairs;
}
