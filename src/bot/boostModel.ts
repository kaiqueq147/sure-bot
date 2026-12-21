import { createLogger } from '../core/logger.js';
import type { HttpClient } from '../sources/impit.js';
import type { Game, PromoListing } from '../types.js';
import { isSport } from '../core/sports.js';
import { listingTarget, type EventDetails } from './altenarBet.js';
import type { Sofascore, SofaEvent } from '../sources/sofascore.js';
import { average, count, gameRec, isWin, parseQuery, perLabel, pickSofaTeams, STAT_NAME, statsOf, timelineNeeds, type Cond, type GameRec, type SofaComment, type SofaIncident, type TeamLeg } from './marketHistory.js';
import { findLiveEvent, lineupValue, playerProgress, sofaClock, sofaTimer, teamProgress, type LiveProgress, type SofaLineups } from './liveProgress.js';
import {
  ESPN_COMMON,
  ESPN_SEARCH,
  gamelogValues,
  isPlayerSelection,
  parsePlayerPick,
  pickAthlete,
  pickSofaPlayer,
  playerHistory,
  sofaNeedsDetail,
  sofaPlayed,
  sofaValue,
  STAT_LABEL,
  type EspnGamelog,
  type EspnSearch,
  type PlayerGame,
  type PlayerHistory,
  type PlayerPick,
} from './playerStats.js';

const log = createLogger('modelo');

/**
 * Modelo das aumentadas: diz se a odd aumentada vale a pena.
 *
 *  - Probabilidade do mercado: a odd normal da seleção sem a margem da casa (todas as odds do
 *    mesmo mercado no `GetEventDetails`). Mercado de uma odd só (artilheiro etc.): margem estimada.
 *  - Histórico (24liveresults, a fonte de estatísticas do próprio widget da Altenar):
 *    a tabela da liga traz os jogos recentes de cada time com placar, e os "fun facts" trazem
 *    vitórias e médias dos últimos 20 jogos. Conta quantas vezes a aposta teria batido.
 *  - Probabilidade final = mistura dos dois (o histórico pesa até 40%, conforme o número de jogos).
 *  - Valor esperado = p × odd aumentada − 1 (informativo).
 *  - Veredito pelo histórico: boa com 70%+ de acerto, neutra de 55% a 70%, fraca abaixo de 55%.
 *
 * Vencedor, total do jogo e ambas marcam usam primeiro a tabela da liga (24liveresults). Os outros
 * mercados (chutes, escanteios, cartões, placar exato, tempos, intervalo/final, handicap, dupla
 * chance, combos) e os jogos fora dessa fonte vão para `marketHistory.ts`, com os jogos do Sofascore.
 * Props de jogador: Sofascore, e sem ele a ESPN (pontos, rebotes, assistências, cestas de 3, gols, chutes...).
 */

export type Pick =
  | { kind: 'winner'; side: 'home' | 'draw' | 'away' }
  | { kind: 'total'; over: boolean; line: number }
  | { kind: 'btts'; yes: boolean };

export type Verdict = 'boa' | 'neutra' | 'fraca';

export interface PastGame {
  /** Pontos/gols do time */
  for: number;
  against: number;
  home: boolean;
  at: number;
  /** Adversário */
  opp?: string;
}

/** Forma recente salva com a análise: V/E/D dos últimos 5 e os jogos (para o alerta). */
export interface Form {
  home: string;
  away: string;
  homeName?: string;
  awayName?: string;
  last?: { home: PastGame[]; away: PastGame[] };
  /** Aposta de jogador: o histórico dele na estatística da aposta (ESPN) */
  player?: PlayerHistory;
}

export interface HistoryStats {
  /** Chance suavizada (20 de 20 não vira 100%): entra na mistura com o mercado */
  p: number;
  /** Frequência crua com que bateu (16 de 20 = 0,8): a % mostrada e a do corte mínimo. Sem ela, vale `p`. */
  hit?: number;
  /** Jogos usados (o menor entre os dois times) */
  n: number;
  /** Frases curtas para o painel */
  notes: string[];
}

export interface BoostAnalysis {
  listingId: string;
  eventId: number;
  pick: Pick | null;
  odds: number;
  /** Odd normal (sem aumento) */
  baseOdds: number | null;
  pMarket: number | null;
  pHist: number | null;
  histGames: number;
  p: number | null;
  ev: number | null;
  verdict: Verdict | null;
  notes: string[];
  /** Forma recente: V/E/D dos últimos 5 de cada time e os jogos */
  form?: Form;
  lrId: number | null;
  sport: string | null;
  at: number;
}

/** Margem estimada quando o mercado tem uma odd só (props de jogador são mais caras). */
const SINGLE_MARGIN = 1.08;
/** Peso máximo do histórico na mistura */
const MAX_HIST_WEIGHT = 0.4;
/**
 * Veredito pelo histórico, com a odd da aumentada (x) e a porcentagem em que a aposta bateu nos jogos
 * recentes (y, em %): boa se x > 100/y, ou seja, odd × chance > 1 (valor esperado positivo pelas stats).
 * Fraca se odd × chance fica abaixo de 0,825 (o que dava "bateu menos de 55%" na odd 1,50); o resto é neutra.
 */
export const BAD_VALUE = 0.825;

/** A odd paga mais do que o histórico exige? x > 100/y. */
export const beatsHistory = (odds: number, pHist: number | null | undefined): boolean => pHist != null && pHist > 0 && odds > 1 / pHist + 1e-9;

/** Odd mínima que a aumentada precisa pagar para a chance do histórico compensar (100/y). */
export const minOddsFor = (pHist: number): number | null => (pHist > 0 ? 1 / pHist : null);

type HitModel = { pHist: number | null; histGames: number; p: number | null; form?: Form | null };

/** Acerto mínimo do histórico (%) para o bot apostar sozinho, e a faixa aceita nos ajustes. */
export const DEFAULT_MIN_HIT = 80;
export const MIN_HIT_RANGE = [50, 99] as const;
/** Menos jogos que isto não sustentam a porcentagem (4 de 5 também é "80%"). */
export const MIN_HIT_GAMES = 10;

/**
 * Por que o bot não pega a aumentada no automático (null = pega). Precisa de tudo:
 *  - histórico lido de verdade, com 10+ jogos e acerto a partir do mínimo do usuário;
 *  - odd × chance > 1, com a chance que junta mercado e histórico (`p`). O histórico sozinho é
 *    otimista: na NBA, quem bateu 80% de 20 jogos bate ~77% no seguinte.
 */
export function rejectReason(b: { odds: number; selection: string }, m: HitModel | undefined, minHit: number): string | null {
  if (m?.form?.player?.out) return `modelo: ${m.form.player.name} está fora do jogo (desfalque)`;
  if (m?.pHist == null || (isPlayerSelection(b.selection) && !m.form?.player)) return 'modelo: sem histórico para esta aposta';
  const pc = (v: number) => `${(Math.floor(v * 1000 + 1e-6) / 10).toLocaleString('pt-BR')}%`;
  if (m.pHist * 100 < minHit - 1e-9) return `modelo: bateu ${pc(m.pHist)} no histórico, abaixo do mínimo de ${minHit}%`;
  if (m.histGames < MIN_HIT_GAMES) return `modelo: só ${m.histGames} jogos no histórico (mínimo ${MIN_HIT_GAMES})`;
  const p = m.p ?? m.pHist;
  if (!beatsHistory(b.odds, p)) return `modelo: a odd não paga o risco (chance de ${pc(p)} com o mercado, precisa passar de ${(1 / p).toFixed(2)})`;
  return null;
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ı/g, 'i').replace(/[øœ]/g, 'o').replace(/ł/g, 'l').replace(/ß/g, 'ss').replace(/đ/g, 'd').replace(/æ/g, 'ae')
    .trim();

/** Linha do total ("Mais de 220,5", sv "220.5", "220.5|..."). */
const lineOf = (...vs: Array<string | undefined>): number | undefined => {
  for (const v of vs) {
    const m = /(\d+(?:[.,]\d+)?)/.exec(String(v ?? '').split('|')[0] ?? '');
    if (m) return Number(m[1]!.replace(',', '.'));
  }
  return undefined;
};

/** Partes do jogo e mercados que o histórico de placar final não cobre. */
const PARTIAL = /tempo|quarto|periodo|set|game|mapa|inning|entrada|jogador|escanteio|cart|handicap|asiatic|chute|falta|impedimento|assist|marcador|ponto[s]? do|rebote|cesta|exato|correto|intervalo|minuto|primeiro|ultimo|metade|hora|time da casa|visitante|turbinad|criar aposta/;

/**
 * Tipo da aposta pelo mercado e pela seleção (typeId da odd: 1 casa, 2 empate, 3 fora; 12 mais, 13 menos).
 * `null` = mercado sem histórico (props, handicap, parciais).
 */
export function classifyPick(market: string, selection: string, oddTypeId?: number, sv?: string): Pick | null {
  const m = norm(market.replace(/·.*$/, ''));
  const s = norm(selection);
  if (PARTIAL.test(m)) return null;
  if (/^(vencedor( do encontro| da partida| do jogo)?|resultado( final)?|1x2|vencedor \(incl[^)]*\)|moneyline|para ganhar)$/.test(m)) {
    if (oddTypeId === 1) return { kind: 'winner', side: 'home' };
    if (oddTypeId === 2 || s === 'empate' || s === 'x') return { kind: 'winner', side: 'draw' };
    if (oddTypeId === 3) return { kind: 'winner', side: 'away' };
    return null;
  }
  if (/^(ambas (as )?(equipes )?marcam|ambos marcam)( \(incl[^)]*\))?$/.test(m)) {
    if (/^sim/.test(s)) return { kind: 'btts', yes: true };
    if (/^nao/.test(s)) return { kind: 'btts', yes: false };
    return null;
  }
  if (/^total( de (gols|pontos|golos))?( \(incl[^)]*\))?$/.test(m)) {
    const over = oddTypeId === 12 || /^(mais|acima|over)/.test(s);
    const under = oddTypeId === 13 || /^(menos|abaixo|under)/.test(s);
    const line = lineOf(selection, sv);
    // Linha asiática (x,25 / x,75) paga metade: fora do histórico.
    if ((over || under) && line !== undefined && Math.abs((line * 4) % 2) !== 1) return { kind: 'total', over: over && !under, line };
  }
  return null;
}

/** Odds de um mercado do GetEventDetails (lista simples ou colunas). */
const oddIdsOf = (m: { oddIds?: number[]; desktopOddIds?: number[][]; mobileOddIds?: number[][] }): number[] => [
  ...new Set([...(m.oddIds ?? []), ...(m.desktopOddIds ?? []).flat(), ...(m.mobileOddIds ?? []).flat()]),
];

/** Odd normal e probabilidade justa (sem margem) da seleção. */
export function marketProbability(d: EventDetails, oddId: number): { base: number; p: number; fair: boolean; market: string; typeId?: number; sv?: string } | null {
  const odd = d.odds?.find((o) => o.id === oddId);
  if (!odd || !(odd.price > 1)) return null;
  const market = [...(d.markets ?? []), ...(d.childMarkets ?? [])].find((m) => oddIdsOf(m).includes(oddId));
  const sv = odd.sv || market?.sv;
  // Total com várias linhas no mesmo mercado: só as odds da mesma linha.
  const lineKey = (o: { sv?: string; name: string }) => o.sv || String(lineOf(o.name) ?? '');
  const mine = lineKey(odd);
  const others = (market ? oddIdsOf(market) : [oddId])
    .map((id) => d.odds?.find((o) => o.id === id))
    .filter((o): o is NonNullable<typeof o> => !!o && o.price > 1 && (o.oddStatus ?? 0) === 0);
  const same = others.filter((o) => lineKey(o) === mine);
  const prices = (same.length >= 2 ? same : others).map((o) => o.price);
  const book = prices.reduce((a, v) => a + 1 / v, 0);
  // Margem plausível (0-25%): senão o mercado não fecha (linhas misturadas, odd faltando).
  if (prices.length >= 2 && book >= 1 && book <= 1.25) return { base: odd.price, p: 1 / odd.price / book, fair: true, market: market?.name ?? '', typeId: odd.typeId, sv };
  return { base: odd.price, p: 1 / odd.price / SINGLE_MARGIN, fair: false, market: market?.name ?? '', typeId: odd.typeId, sv };
}

// ---------------------------------------------------------------- histórico

interface TableMatch {
  type?: string;
  start_date?: string;
  score?: string | null;
  score_normal_time?: string | null;
  home_team?: string;
  away_team?: string;
}
interface TableRow {
  name?: string;
  columns?: string[];
  matches?: TableMatch[];
}
export interface LrTable {
  tables?: Array<{ columns?: Array<{ short?: string }>; data?: { total?: TableRow[] } }>;
}

/** Números da temporada na tabela (quando a liga não traz a lista de jogos). */
export interface SeasonStats {
  played: number;
  won: number;
  drawn: number;
  lost: number;
  scored: number;
  conceded: number;
}

export function teamSeason(table: LrTable, team: string): SeasonStats | undefined {
  const key = norm(team);
  for (const t of table.tables ?? []) {
    const cols = (t.columns ?? []).map((c) => String(c.short ?? '').toUpperCase());
    const at = (row: TableRow, ...names: string[]) => {
      const i = cols.findIndex((c) => names.includes(c));
      return i >= 0 ? row.columns?.[i] : undefined;
    };
    for (const row of t.data?.total ?? []) {
      if (norm(row.name ?? '') !== key) continue;
      const played = Number(at(row, 'P', 'GP', 'M'));
      const won = Number(at(row, 'W'));
      const lost = Number(at(row, 'L'));
      const drawn = Number(at(row, 'D') ?? 0);
      const goals = scoreOf(at(row, 'GOALS', 'F/A', 'SCORE', 'G'));
      if (!(played > 0) || !Number.isFinite(won) || !Number.isFinite(lost)) continue;
      return { played, won, drawn: Number.isFinite(drawn) ? drawn : 0, lost, scored: goals?.[0] ?? NaN, conceded: goals?.[1] ?? NaN };
    }
  }
  return undefined;
}

function scoreOf(s?: string | null): [number, number] | null {
  const m = /^(\d+):(\d+)$/.exec(String(s ?? '').trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Jogos já disputados de um time, do mais novo para o mais velho, só antes de `before`. */
export function teamGames(table: LrTable, team: string, before = Infinity): PastGame[] {
  const key = norm(team);
  const games = new Map<string, PastGame>();
  for (const t of table.tables ?? [])
    for (const row of t.data?.total ?? []) {
      if (norm(row.name ?? '') !== key) continue;
      for (const m of row.matches ?? []) {
        if (m.type !== 'past') continue;
        const sc = scoreOf(m.score_normal_time ?? m.score);
        const at = Date.parse(m.start_date ?? '');
        if (!sc || !Number.isFinite(at) || at >= before) continue;
        const home = norm(m.home_team ?? '') === key;
        games.set(`${at}|${m.home_team}|${m.away_team}`, { for: home ? sc[0] : sc[1], against: home ? sc[1] : sc[0], home, at, opp: (home ? m.away_team : m.home_team) ?? undefined });
      }
    }
  return [...games.values()].sort((a, b) => b.at - a.at).slice(0, 20);
}

/** "Fun facts" dos últimos 20 jogos (inglês): vitórias, derrotas e médias de cada time. */
export interface FunStats {
  won?: number;
  lost?: number;
  of?: number;
  avgFor?: number;
  avgAgainst?: number;
}

export function parseFunfacts(facts: string[] | null | undefined, teams: string[]): Record<string, FunStats> {
  const out: Record<string, FunStats> = {};
  for (const t of teams) out[t] = {};
  for (const f of facts ?? []) {
    for (const t of teams) {
      if (!f.includes(t)) continue;
      const st = out[t]!;
      let m = new RegExp(`^${escapeRe(t)} has (won|lost) (\\d+) out of the last (\\d+) matches`).exec(f);
      if (m) {
        st[m[1] === 'won' ? 'won' : 'lost'] = Number(m[2]);
        st.of = Number(m[3]);
        continue;
      }
      m = new RegExp(`average number of (?:points|goals) (conceded )?(?:by|for) team ${escapeRe(t)} in the last (\\d+) matches is (\\d+(?:\\.\\d+)?)`).exec(f);
      if (m) st[m[1] ? 'avgAgainst' : 'avgFor'] = Number(m[3]);
    }
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const pct = (k: number, n: number) => `${k} de ${n}`;

/** Frequência (com suavização) de um evento em jogos */
const rate = (k: number, n: number, prior = 0.5) => (k + prior) / (n + 1);

/**
 * Probabilidade pelo histórico: quantas vezes a aposta bateu nos jogos recentes de cada time.
 * Vencedor: vitórias do time e derrotas do adversário (os 20 jogos dos fun facts, quando há).
 */
export interface Side {
  name: string;
  games: PastGame[];
  fun?: FunStats;
  season?: SeasonStats;
}

/** P(X > line) para Poisson(lambda) (gols) */
function poissonOver(lambda: number, line: number): number {
  let cdf = 0;
  let term = Math.exp(-lambda);
  for (let k = 0; k <= Math.floor(line); k++) {
    cdf += term;
    term *= lambda / (k + 1);
  }
  return 1 - cdf;
}

/** P(X > line) para Normal(mu, sd) (pontos no basquete) */
function normalOver(mu: number, sd: number, line: number): number {
  const z = (line - mu) / sd;
  // aproximação de Abramowitz-Stegun da erf
  const t = 1 / (1 + 0.3275911 * Math.abs(z / Math.SQRT2));
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-((z / Math.SQRT2) ** 2));
  const cdf = 0.5 * (1 + Math.sign(z) * erf);
  return 1 - cdf;
}

/** Mínimo de jogos da lista para contar jogo a jogo (abaixo disso, usa a temporada). */
const MIN_GAMES = 5;

export function historyProbability(pick: Pick, home: Side, away: Side): HistoryStats | null {
  const H = home.games;
  const A = away.games;
  const notes: string[] = [];
  if (pick.kind === 'winner') {
    const res = (g: PastGame) => (g.for > g.against ? 'W' : g.for < g.against ? 'L' : 'D');
    // Fun facts cobrem 20 jogos; a tabela pode ter só os 5 últimos.
    const count = (side: Side, want: 'W' | 'L' | 'D'): [number, number] | null => {
      const f = side.fun;
      if (f?.of && want === 'W' && f.won !== undefined) return [f.won, f.of];
      if (f?.of && want === 'L' && f.lost !== undefined) return [f.lost, f.of];
      if (f?.of && want === 'D' && f.won !== undefined && f.lost !== undefined) return [f.of - f.won - f.lost, f.of];
      if (side.games.length >= MIN_GAMES || !side.season) return side.games.length ? [side.games.filter((g) => res(g) === want).length, side.games.length] : null;
      const se = side.season;
      return [want === 'W' ? se.won : want === 'L' ? se.lost : se.drawn, se.played];
    };
    const [mine, other, wantMine, wantOther] =
      pick.side === 'home' ? [home, away, 'W', 'L'] as const : pick.side === 'away' ? [away, home, 'W', 'L'] as const : [home, away, 'D', 'D'] as const;
    const a = count(mine, wantMine);
    const b = count(other, wantOther);
    if (!a || !b) return null;
    const prior = pick.side === 'draw' ? 0.25 : 0.4;
    const p = (rate(a[0], a[1], prior) + rate(b[0], b[1], prior)) / 2;
    if (pick.side === 'draw') notes.push(`${mine.name} empatou ${pct(a[0], a[1])}`, `${other.name} empatou ${pct(b[0], b[1])}`);
    else notes.push(`${mine.name} venceu ${pct(a[0], a[1])}`, `${other.name} perdeu ${pct(b[0], b[1])}`);
    return { p, hit: (a[0] / a[1] + b[0] / b[1]) / 2, n: Math.min(a[1], b[1]), notes };
  }
  if (H.length < MIN_GAMES || A.length < MIN_GAMES) return seasonModel(pick, home, away);
  if (pick.kind === 'total') {
    const hit = (g: PastGame) => (pick.over ? g.for + g.against > pick.line : g.for + g.against < pick.line);
    const kh = H.filter(hit).length;
    const ka = A.filter(hit).length;
    const word = `${pick.over ? 'acima' : 'abaixo'} de ${String(pick.line).replace('.', ',')}`;
    notes.push(`${home.name}: ${pct(kh, H.length)} jogos ${word}`, `${away.name}: ${pct(ka, A.length)} jogos ${word}`);
    // Médias dos 20 jogos (fun facts) ajudam quando a tabela tem poucos jogos.
    const hf = home.fun;
    const af = away.fun;
    if (hf?.avgFor && hf.avgAgainst && af?.avgFor && af.avgAgainst) {
      const exp = (hf.avgFor + af.avgAgainst) / 2 + (af.avgFor + hf.avgAgainst) / 2;
      notes.push(`média esperada ${exp.toFixed(1)} (últimos 20)`);
    }
    return { p: (rate(kh, H.length) + rate(ka, A.length)) / 2, hit: (kh / H.length + ka / A.length) / 2, n: Math.min(H.length, A.length), notes };
  }
  const hit = (g: PastGame) => (g.for > 0 && g.against > 0) === pick.yes;
  const kh = H.filter(hit).length;
  const ka = A.filter(hit).length;
  notes.push(`${home.name}: ${pct(kh, H.length)} jogos com ${pick.yes ? '' : 'só um ou nenhum '}gol dos dois`.replace('com  ', 'com '), `${away.name}: ${pct(ka, A.length)}`);
  return { p: (rate(kh, H.length) + rate(ka, A.length)) / 2, hit: (kh / H.length + ka / A.length) / 2, n: Math.min(H.length, A.length), notes };
}

/**
 * Sem lista de jogos: média de gols/pontos da temporada dos dois times -> placar esperado
 * (Poisson para gols, Normal para pontos).
 */
function seasonModel(pick: Pick, home: Side, away: Side): HistoryStats | null {
  const h = home.season;
  const a = away.season;
  if (!h || !a || !Number.isFinite(h.scored) || !Number.isFinite(a.scored)) return null;
  const lh = (h.scored / h.played + a.conceded / a.played) / 2;
  const la = (a.scored / a.played + h.conceded / h.played) / 2;
  const n = Math.min(h.played, a.played);
  const points = lh + la > 40;
  if (pick.kind === 'total') {
    const mu = lh + la;
    const over = points ? normalOver(mu, 18, pick.line) : poissonOver(mu, pick.line);
    return { p: pick.over ? over : 1 - over, n, notes: [`média da temporada: ${mu.toFixed(1)} ${points ? 'pontos' : 'gols'} por jogo (${n} jogos)`] };
  }
  if (pick.kind === 'btts' && !points) {
    const yes = (1 - Math.exp(-lh)) * (1 - Math.exp(-la));
    return { p: pick.yes ? yes : 1 - yes, n, notes: [`gols esperados ${lh.toFixed(1)} x ${la.toFixed(1)} (temporada)`] };
  }
  return null;
}

/** Forma recente (V/E/D, mais novo à esquerda) */
export const formOf = (games: PastGame[], n = 5) =>
  games
    .slice(0, n)
    .map((g) => (g.for > g.against ? 'V' : g.for < g.against ? 'D' : 'E'))
    .join('');

/** Nome do esporte da casa -> slug do Sofascore */
export function sofaSport(name: string | null | undefined): string | null {
  const n = norm(name ?? '').replace(/_/g, ' ');
  if (/americano|american football/.test(n)) return 'american-football';
  if (/futebol|soccer|football/.test(n)) return 'football';
  if (/basquete|basketball/.test(n)) return 'basketball';
  if (/tenis|tennis/.test(n) && !/mesa/.test(n)) return 'tennis';
  if (/hoquei|hockey/.test(n)) return 'ice-hockey';
  if (/volei|volleyball/.test(n)) return 'volleyball';
  if (/handebol|handball/.test(n)) return 'handball';
  if (/beisebol|baseball/.test(n)) return 'baseball';
  if (/mma|ufc/.test(n)) return 'mma';
  if (/esports?|e sports/.test(n)) return 'esports';
  return null;
}

/** Jogo de cada eSport nos torneios do Sofascore */
const ESPORT_RE: Record<string, RegExp> = {
  cs2: /counter|cs2|cs:?go|\bcs\b|major|blast|esl pro|iem/i,
  dota2: /dota/i,
  lol: /league of legends|\blol\b|lck|lec|lpl|lta|worlds|msi/i,
  valorant: /valorant|vct/i,
};

const fmtLine = (n: number) => String(n).replace('.', ',');

/**
 * A aposta em palavras simples para o painel: "Jamal Murray mais de 19,5 pontos", "Mais de 3,5
 * gols", "Philadelphia 76ers vence". Mercado que não dá para ler vira "Mercado: seleção", sem o
 * nome da promoção ("· Golden Boost") nem o "(incluindo Prorrogação)".
 */
export function betLabel(b: { market: string; selection: string }, sportName: string | null, pick: Pick | null): string {
  const player = parsePlayerPick(b.market, b.selection, sportName);
  if (player) {
    if (player.over && player.line === 0.5 && player.stat === 'g') return `${player.player} marca`;
    if (player.over && player.line === 0.5 && player.stat === 'ga') return `${player.player} marca ou dá assistência`;
    return `${player.player} ${player.over ? 'mais' : 'menos'} de ${fmtLine(player.line)} ${STAT_LABEL[player.stat]}`;
  }
  if (pick?.kind === 'winner') return pick.side === 'draw' ? 'Empate' : `${b.selection} vence`;
  if (pick?.kind === 'btts') return `Ambos marcam: ${pick.yes ? 'sim' : 'não'}`;
  if (pick?.kind === 'total') {
    const sport = sofaSport(sportName);
    const unit = sport === 'basketball' ? ' pontos' : sport === 'football' || sport === 'ice-hockey' || sport === 'handball' ? ' gols' : '';
    return `${pick.over ? 'Mais' : 'Menos'} de ${fmtLine(pick.line)}${unit}`;
  }
  const market = (b.market.split(' · ')[0] ?? b.market).replace(/\s*\((?:incluindo|incl\.?)[^)]*\)/gi, '').trim();
  return market ? `${market}: ${b.selection}` : b.selection;
}

/** "A vs. B", "A x B", "A - B" -> [A, B] */
export function splitTeams(eventName: string): [string, string] | null {
  const parts = eventName.split(/\s+(?:vs\.?|x|v|-|–|@)\s+/i).map((s) => s.trim()).filter(Boolean);
  return parts.length === 2 ? [parts[0]!, parts[1]!] : null;
}

/** Jogo do Sofascore visto pelo time `team` (placar: gols, pontos, sets ou mapas). */
export function sofaGame(e: SofaEvent, team: string): PastGame | null {
  const hs = e.homeScore?.current ?? e.homeScore?.display;
  const as = e.awayScore?.current ?? e.awayScore?.display;
  if (hs == null || as == null) return null;
  const home = norm(e.homeTeam.name) === norm(team) || norm(e.awayTeam.name) !== norm(team);
  return { for: home ? hs : as, against: home ? as : hs, home, at: e.startTimestamp * 1000, opp: (home ? e.awayTeam : e.homeTeam).name };
}

/**
 * Mistura mercado + histórico (chance e valor, só informativos) e dá o veredito pelo histórico:
 * odd > 100/% de acerto nos jogos recentes (`beatsHistory`). Sem histórico (props etc.), sem veredito.
 */
export function evaluate(odds: number, pMarket: number | null, hist: HistoryStats | null): { p: number | null; ev: number | null; verdict: Verdict | null } {
  if (pMarket === null && !hist) return { p: null, ev: null, verdict: null };
  let p: number;
  if (pMarket === null) p = hist!.p;
  else if (!hist) p = pMarket;
  else {
    const w = Math.min(MAX_HIST_WEIGHT, hist.n / 50);
    p = (1 - w) * pMarket + w * hist.p;
  }
  const ev = p * odds - 1;
  const verdict: Verdict | null = !hist ? null : beatsHistory(odds, hist.p) ? 'boa' : odds * hist.p < BAD_VALUE ? 'fraca' : 'neutra';
  return { p, ev, verdict };
}

/** A aposta bateu? (placar do tempo normal). `null` = não dá para dizer. */
export function settlePick(pick: Pick, home: number, away: number): boolean | null {
  if (pick.kind === 'winner') return pick.side === 'home' ? home > away : pick.side === 'away' ? away > home : home === away;
  if (pick.kind === 'total') {
    const t = home + away;
    if (t === pick.line) return null;
    return pick.over ? t > pick.line : t < pick.line;
  }
  return (home > 0 && away > 0) === pick.yes;
}

// ---------------------------------------------------------------- busca

export const LR_BASE = 'https://altenar.24liveresults.com/api/';

interface LrMatch {
  id: number;
  code_state?: string;
  match_state?: string;
  season_id?: number;
  sport_code_name?: string;
  start_date?: string;
  participants?: Array<{ id: number; type?: string; name: string }>;
  funfacts?: string[] | null;
  score?: { home_team?: number | null; away_team?: number | null; home_team_normal_time?: number | null; away_team_normal_time?: number | null };
}

/** Resultado final de um jogo do 24liveresults (tempo normal). */
export function lrResult(m: LrMatch): { home: number; away: number } | null {
  if (m.code_state !== 'ended' && m.match_state !== 'after') return null;
  const h = m.score?.home_team_normal_time ?? m.score?.home_team;
  const a = m.score?.away_team_normal_time ?? m.score?.away_team;
  return typeof h === 'number' && typeof a === 'number' ? { home: h, away: a } : null;
}

/** Busca e cache das fontes do modelo (um HttpClient só, com intervalo entre chamadas). */
export class BoostAnalyzer {
  private readonly cache = new Map<string, { at: number; value: unknown }>();

  constructor(
    private readonly http: HttpClient,
    private readonly widgetBase: (book: string) => { base: string; integration: string; siteUrl: string } | undefined,
    /** Sofascore (com a chave do 2captcha): jogadores e times de todos os esportes e eSports */
    private readonly sofa?: Sofascore,
  ) {}

  /** Jogador pelo Sofascore: jogos em que entrou em quadra/campo, com a estatística da aposta. */
  /**
   * O jogador está na lista de desfalques (`missingPlayers`) do próximo jogo dele? Acha o jogo pela hora
   * da aumentada e lê as escalações (cache de 5 min). Sem lista ainda ou qualquer erro: false.
   */
  private async sofaOut(playerId: number, teamId: number | undefined, startTime?: number | null): Promise<boolean> {
    try {
      const sofa = this.sofa!;
      if (!teamId) return false;
      const next = (await sofa.teamNext(teamId))?.events ?? [];
      const at = startTime ?? 0;
      const ev = (at ? next.find((e) => Math.abs(e.startTimestamp * 1000 - at) < 6 * 3_600_000) : undefined) ?? (at ? undefined : next[0]);
      if (!ev) return false;
      const lu = await sofa.get<{ home?: { missingPlayers?: Array<{ player?: { id?: number } }> }; away?: { missingPlayers?: Array<{ player?: { id?: number } }> } }>(`event/${ev.id}/lineups`, 5 * 60_000);
      return [lu?.home, lu?.away].some((side) => side?.missingPlayers?.some((m) => m.player?.id === playerId));
    } catch (err) {
      log.debug('desfalques do jogo falhou', err);
      return false;
    }
  }

  private async sofaPlayer(pick: PlayerPick, startTime?: number | null): Promise<PlayerHistory | null> {
    const sofa = this.sofa!;
    // Nome completo da casa ("Rodrigo Muniz Carvalho", "William Cole Campbell"): tenta partes do nome.
    const parts = pick.player.split(/\s+/).filter(Boolean);
    const queries = [...new Set([pick.player, parts.slice(-2).join(' '), parts.slice(0, 2).join(' '), parts.at(-1) ?? ''])].filter((q) => q.length >= 3);
    // Fica com o melhor encaixe de nome entre as buscas (nome igual ou contido > sobrenome só).
    let who: { id: number; name: string; rank: number; teamId?: number } | null = null;
    for (const q of queries) {
      const hit = pickSofaPlayer(await sofa.search(q), pick);
      if (hit && (!who || hit.rank < who.rank)) who = hit;
      if (who && who.rank <= 1) break;
    }
    if (!who) return null;
    const ev = await sofa.playerEvents(who.id);
    const events = (ev?.events ?? [])
      .filter((e) => e.status?.type === 'finished' && sofaPlayed(ev?.statisticsMap?.[String(e.id)]))
      .sort((a, b) => b.startTimestamp - a.startTimestamp)
      .slice(0, 20);
    const games: PlayerGame[] = [];
    // Estatística de cada jogo em paralelo (o cliente do Sofascore limita quantas saem juntas).
    const stats = await Promise.all(
      events.map((e) => (sofaNeedsDetail(pick) ? sofa.playerEventStats(e.id, who.id).catch(() => null) : Promise.resolve(ev?.statisticsMap?.[String(e.id)]))),
    );
    for (const [i, e] of events.entries()) {
      const st = stats[i];
      if (!st) continue;
      const teamId = ev?.playedForTeamMap?.[String(e.id)];
      const home = teamId ? e.homeTeam.id === teamId : true;
      const opp = home ? e.awayTeam : e.homeTeam;
      games.push({ at: e.startTimestamp * 1000, home, opp: opp.nameCode ?? opp.name, value: sofaValue(st, pick.stat) });
    }
    const h = playerHistory(who.name, pick, games);
    if (await this.sofaOut(who.id, who.teamId, startTime)) h.out = true;
    return h;
  }

  /** Time (ou tenista) no Sofascore pelo nome, no esporte certo; nos eSports, no jogo certo. */
  private async sofaTeam(name: string, sport: string, game?: string | null): Promise<{ id: number; name: string; events: SofaEvent[] } | null> {
    const sofa = this.sofa!;
    // "Sheffield Utd" -> "Sheffield United" quando a busca pelo nome da casa não acha.
    const fixed = name
      .replace(/\bUtd\b\.?/gi, 'United')
      .replace(/([a-z])([A-Z])/g, '$1 $2') // "WestHam" -> "West Ham"
      .replace(/\bSt\.\s/g, 'St ');
    const queries = [...new Set([name, fixed])];
    for (const q of queries) {
      const candidates = pickSofaTeams(await sofa.search(q), name, sport);
      for (const h of candidates.slice(0, 4)) {
        const events = await sofa.teamEvents(h.id);
        if (events.length < 3) continue;
        // Mesmo nome em vários jogos (NAVI de CS, Dota e LoL): confere o jogo pelos torneios.
        const re = sport === 'esports' && game ? ESPORT_RE[game] : undefined;
        if (re && !events.slice(0, 5).some((e) => re.test(`${e.tournament?.category?.name ?? ''} ${e.tournament?.name ?? ''} ${e.slug ?? ''}`))) continue;
        return { id: h.id, name: h.name, events };
      }
    }
    return null;
  }

  /**
   * Últimos jogos do time no Sofascore; `withStats` traz chutes, escanteios e cartões (10 jogos) e
   * `timeline` os lances com minuto (mercados de janela, "de 0:00 a 14:59").
   */
  private async sofaGames(
    name: string,
    sport: string,
    game: string | null,
    withStats: boolean,
    timeline: { comments: boolean; incidents: boolean } = { comments: false, incidents: false },
  ): Promise<{ name: string; games: GameRec[] } | null> {
    const t = await this.sofaTeam(name, sport, game);
    if (!t) return null;
    const sofa = this.sofa!;
    const list = t.events.slice(0, withStats || timeline.comments || timeline.incidents ? 10 : 20);
    // Os jogos em paralelo (cada um: estatísticas, narração e lances, conforme o mercado pede).
    const games = await Promise.all(
      list.map(async (e) => {
        const [st, comments, incidents] = await Promise.all([
          withStats ? sofa.eventStats(e.id).catch(() => null) : null,
          timeline.comments ? sofa.eventComments<SofaComment>(e.id).catch(() => null) : null,
          timeline.incidents ? sofa.eventIncidents<SofaIncident>(e.id).catch(() => null) : null,
        ]);
        return gameRec(e, t.id, sport, st, timeline.comments || timeline.incidents ? { comments, incidents } : null);
      }),
    );
    return { name: t.name, games: games.filter((g): g is GameRec => !!g) };
  }

  /**
   * Histórico de qualquer mercado pelo Sofascore: cada perna vira uma condição sobre o jogo e conta
   * quantas vezes bateu nos jogos de cada time. Pernas do mesmo jogo juntas; jogos e jogadores diferentes
   * multiplicam. `notes` explica quando não deu (perna que não dá para ler, time não achado).
   */
  async marketHistory(l: PromoListing, typeId?: number, sv?: string): Promise<{ hist: HistoryStats | null; notes: string[]; form?: Form } | null> {
    if (!this.sofa) return null;
    const game = l.game && !isSport(l.game as Game) ? l.game : null;
    const sport = game ? 'esports' : sofaSport(l.sport ?? l.game);
    if (!sport) return null;
    const q = parseQuery(l.market, l.selection, l.eventName, sport, typeId, sv);
    if (!q || (!q.team.length && !q.players.length && !q.unknown.length)) return null;
    if (q.unknown.length) return { hist: null, notes: [`sem histórico para: ${q.unknown.join(' + ')}`.slice(0, 300)] };
    const cache = new Map<string, Promise<{ name: string; games: GameRec[] } | null>>();
    const load = (name: string, withStats: boolean, tl = { comments: false, incidents: false }) => {
      const key = `${norm(name)}|${withStats}|${tl.comments}|${tl.incidents}`;
      if (!cache.has(key)) cache.set(key, this.sofaGames(name, sport, game, withStats, tl));
      return cache.get(key)!;
    };
    const groups = new Map<string, TeamLeg[]>();
    for (const leg of q.team) groups.set(leg.teams.join('|'), [...(groups.get(leg.teams.join('|')) ?? []), leg]);
    const notes: string[] = [];
    let p = 1;
    let hit = 1;
    let n = Infinity;
    let parts = 0;
    let form: Form | undefined;
    for (const legs of groups.values()) {
      const [hn, an] = legs[0]!.teams;
      const cond: Cond = legs.length === 1 ? legs[0]!.cond : { k: 'and', c: legs.map((x) => x.cond) };
      const withStats = [...statsOf(cond)].some((st) => st !== 'score');
      const tl = timelineNeeds(cond);
      const [H, A] = await Promise.all([load(hn, withStats, tl), an ? load(an, withStats, tl) : null]);
      if (!H || (an && !A)) return { hist: null, notes: [`sem histórico de ${!H ? hn : an} no Sofascore`] };
      const ch = count(cond, H.games);
      const ca = A ? count(cond, A.games, true) : null;
      const few = ch.n < MIN_GAMES ? H.name : ca && ca.n < MIN_GAMES ? A!.name : null;
      if (few) {
        const st = [...statsOf(cond)].find((x) => x !== 'score');
        const byMinute = tl.comments ? ' por minuto (a liga não tem narração no Sofascore)' : tl.incidents ? ' por minuto' : '';
        return { hist: null, notes: [`${few}: poucos jogos${st ? ` com ${STAT_NAME[st]}` : ''}${byMinute} no histórico`] };
      }
      p *= ca ? (rate(ch.k, ch.n) + rate(ca.k, ca.n)) / 2 : rate(ch.k, ch.n);
      hit *= ca ? (ch.k / ch.n + ca.k / ca.n) / 2 : ch.k / ch.n;
      n = Math.min(n, ch.n, ca?.n ?? Infinity);
      parts++;
      const label = legs.length > 1 ? `${legs.map((x) => x.text).join(' + ')} (no mesmo jogo)` : q.team.length + q.players.length > 1 ? legs[0]!.text : '';
      notes.push(`${label ? `${label}: ` : ''}${H.name} ${pct(ch.k, ch.n)}${A && ca ? ` · ${A.name} ${pct(ca.k, ca.n)}` : ''} jogos`);
      // Média do número apostado (chutes, escanteios, gols do time...)
      if (cond.k === 'cmp' && cond.who !== 'diff' && (cond.stat !== 'score' || cond.who !== 'sum')) {
        const fmt = (v: number | null) => (v == null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }));
        const what = `${STAT_NAME[cond.stat]}${isWin(cond.per) ? ` ${perLabel(cond.per)}` : ''}`;
        if (cond.who === 'sum') notes.push(`média de ${what} por jogo: ${H.name} ${fmt(average(cond, H.games))}${A ? ` · ${A.name} ${fmt(average(cond, A.games, true))}` : ''}`);
        else {
          const [mine, other, mineAway] = cond.who === 'h' ? [H, A, false] : [A, H, true];
          if (mine && other) notes.push(`${mine.name} faz em média ${fmt(average(cond, mine.games, mineAway))} ${what}; ${other.name} cede ${fmt(average(cond, other.games, !mineAway))}`);
        }
      }
    }
    // Jogadores do combo em paralelo.
    const phs = await Promise.all(q.players.map(({ pick }) => this.player(pick).catch(() => null)));
    for (const [i, { pick, text }] of q.players.entries()) {
      const ph = phs[i]!;
      if (!ph || ph.n < MIN_GAMES) return { hist: null, notes: [`${pick.player}: ${ph ? `só ${ph.n} jogos` : 'sem histórico'}`] };
      p *= rate(ph.hits, ph.n);
      hit *= ph.hits / ph.n;
      n = Math.min(n, ph.n);
      parts++;
      notes.push(`${q.team.length + q.players.length > 1 ? `${text}: ` : ''}${ph.name} ${pct(ph.hits, ph.n)} jogos`);
    }
    if (parts > 1) notes.push(`chance de todas juntas: ${Math.round(p * 100)}%`);
    // Forma dos times do jogo (V/E/D e os últimos 5), para o alerta.
    const teams = splitTeams(l.eventName.split(/\s+\+\s+/)[0] ?? '');
    if (teams) {
      const [H, A] = await Promise.all([load(teams[0], false), load(teams[1], false)]);
      const past = (t: { games: GameRec[] }) =>
        t.games.flatMap((g) => (g.v['score:ft'] ? [{ for: g.v['score:ft'][0], against: g.v['score:ft'][1], home: g.home, at: g.at, opp: g.opp }] : []));
      if (H && A) {
        const hg = past(H);
        const ag = past(A);
        form = { home: formOf(hg), away: formOf(ag), homeName: H.name, awayName: A.name, last: { home: hg.slice(0, 5), away: ag.slice(0, 5) } };
      }
    }
    return { hist: { p, hit, n: Number.isFinite(n) ? n : 0, notes }, notes, form };
  }

  private async json<T>(key: string, ttl: number, url: string, headers?: Record<string, string>): Promise<T | null> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value as T | null;
    const r = await this.http.get(url, headers);
    let value: T | null = null;
    if (r.status === 200) {
      try {
        value = JSON.parse(r.text) as T;
      } catch {
        value = null;
      }
    } else if (r.status === 0 || r.status >= 500 || r.status === 429) {
      // falha passageira: não guarda
      return hit ? (hit.value as T | null) : null;
    }
    this.cache.set(key, { at: Date.now(), value });
    if (this.cache.size > 3000) for (const k of [...this.cache.keys()].slice(0, 500)) this.cache.delete(k);
    return value;
  }

  /**
   * Como está uma aposta em aberto agora. Jogador: estatística ao vivo pelo Sofascore (lineups).
   * Time: placar do Sofascore ou, sem ele, o da casa (`score` "1:3"). null = não dá para dizer.
   */
  async live(b: { eventName: string; market: string; selection: string; score?: string | null }, sportName: string | null, pick: Pick | null): Promise<LiveProgress | null> {
    const player = parsePlayerPick(b.market, b.selection, sportName);
    const slug = player ? (player.sport === 'soccer' ? 'football' : 'basketball') : sofaSport(sportName);
    const teams = splitTeams(b.eventName);
    let ev: SofaEvent | undefined;
    if (this.sofa && slug && teams) {
      const live = await this.sofa.get<{ events?: SofaEvent[] }>(`sport/${slug}/events/live`, 60_000).catch(() => null);
      ev = findLiveEvent(live?.events ?? [], teams[0], teams[1]);
    }
    const now = Date.now();
    const clock = ev ? sofaClock(ev, now) : undefined;
    const timer = ev ? sofaTimer(ev as never, now) : undefined;
    const sofaScore = ev && ev.homeScore?.current != null && ev.awayScore?.current != null ? `${ev.homeScore.current}:${ev.awayScore.current}` : undefined;
    const score = sofaScore ?? b.score ?? undefined;
    if (player) {
      if (!ev || !this.sofa) return null;
      const lu = await this.sofa.get<SofaLineups>(`event/${ev.id}/lineups`, 60_000).catch(() => null);
      const hit = lu ? lineupValue(lu, ev, player) : undefined;
      if (!hit) return null;
      return { ...playerProgress(hit.value, player), clock, score, timer, at: now };
    }
    const sc = /^(\d+):(\d+)$/.exec(score ?? '');
    if (!pick || !sc) return null;
    return { ...teamProgress(pick, Number(sc[1]), Number(sc[2]), slug === 'football' ? 'gols' : 'pontos'), clock, score, timer, at: now };
  }

  async eventDetails(book: string, eventId: number): Promise<EventDetails | null> {
    const w = this.widgetBase(book);
    if (!w) return null;
    const q = new URLSearchParams({ culture: 'pt-BR', timezoneOffset: '180', integration: w.integration, deviceType: '1', numFormat: 'pt-BR', countryCode: 'BR', eventId: String(eventId) });
    return this.json<EventDetails>(`d:${book}:${eventId}`, 15 * 60_000, `${w.base}GetEventDetails?${q}`, { origin: w.siteUrl, referer: `${w.siteUrl}/` });
  }

  /** Id do jogo no 24liveresults a partir do id da Altenar. */
  async lrId(eventId: number): Promise<number | null> {
    const ids = await this.json<number[]>(`lr:${eventId}`, 12 * 3_600_000, `${LR_BASE}my-matches-source?id=${eventId}&source=Altenar`);
    return Array.isArray(ids) && typeof ids[0] === 'number' ? ids[0] : null;
  }

  /** Histórico do jogador na estatística da aposta (Sofascore; sem ele, ESPN). */
  async player(pick: PlayerPick, startTime?: number | null): Promise<PlayerHistory | null> {
    if (this.sofa) {
      const h = await this.sofaPlayer(pick, startTime).catch((err) => {
        log.debug(`sofascore: ${pick.player} falhou`, err);
        return null;
      });
      if (h && h.n) return h;
    }
    const q = new URLSearchParams({ query: pick.player, limit: '8', type: 'player' });
    const search = await this.json<EspnSearch>(`ps:${pick.sport}:${pick.player}`, 24 * 3_600_000, `${ESPN_SEARCH}?${q}`);
    const who = search ? pickAthlete(search, pick) : null;
    if (!who) return null;
    const sport = pick.sport === 'basketball' ? 'basketball' : 'soccer';
    const url = `${ESPN_COMMON}/${sport}/${who.league}/athletes/${who.id}/gamelog`;
    const gl = await this.json<EspnGamelog>(`pg:${who.id}`, 3 * 3_600_000, url);
    if (!gl) return null;
    let games = gamelogValues(gl, pick.stat);
    // Começo de temporada: completa com a anterior.
    if (games.length < 10) {
      const season = Number(gl.filters?.find((f) => f.name === 'season')?.value);
      if (season > 2000) {
        const prev = await this.json<EspnGamelog>(`pg:${who.id}:${season - 1}`, 24 * 3_600_000, `${url}?season=${season - 1}`);
        if (prev) games = [...games, ...gamelogValues(prev, pick.stat)];
      }
    }
    return playerHistory(who.name, pick, games);
  }

  async match(lrId: number, ttl = 30 * 60_000): Promise<LrMatch | null> {
    const r = await this.json<LrMatch | { data: LrMatch }>(`m:${lrId}`, ttl, `${LR_BASE}match/${lrId}?lang=en`);
    return r && 'data' in r ? r.data : (r as LrMatch | null);
  }

  async table(seasonId: number): Promise<LrTable | null> {
    return this.json<LrTable>(`t:${seasonId}`, 30 * 60_000, `${LR_BASE}table/${seasonId}?lang=en`);
  }

  /** Analisa uma aumentada (Altenar). */
  async analyze(l: PromoListing): Promise<BoostAnalysis | null> {
    const target = listingTarget(l);
    if (!target) return null;
    const out: BoostAnalysis = {
      listingId: l.id,
      eventId: target.eventId,
      pick: null,
      odds: l.odds,
      baseOdds: l.baseOdds ?? null,
      pMarket: null,
      pHist: null,
      histGames: 0,
      p: null,
      ev: null,
      verdict: null,
      notes: [],
      lrId: null,
      sport: l.sport ?? l.game ?? null,
      at: Date.now(),
    };
    const details = await this.eventDetails(l.book, target.eventId).catch(() => null);
    const mk = details ? marketProbability(details, target.oddId) : null;
    if (mk) {
      out.baseOdds = mk.base;
      out.pMarket = mk.p;
      out.pick = classifyPick(mk.market || l.market, l.selection, mk.typeId, mk.sv);
      if (!mk.fair) out.notes.push('mercado de uma odd só: margem da casa estimada');
    } else if (l.baseOdds && l.baseOdds > 1) {
      out.pMarket = 1 / l.baseOdds / SINGLE_MARGIN;
      out.pick = classifyPick(l.market, l.selection);
      out.notes.push('odd normal da lista (jogo não carregou)');
    } else out.pick = classifyPick(l.market, l.selection);

    let hist: HistoryStats | null = null;
    try {
      out.lrId = await this.lrId(target.eventId);
      const m = out.lrId ? await this.match(out.lrId) : null;
      if (m) {
        out.sport = m.sport_code_name ?? out.sport;
        const home = m.participants?.find((p) => p.type === 'home_team');
        const away = m.participants?.find((p) => p.type === 'away_team');
        const table = m.season_id ? await this.table(m.season_id) : null;
        if (home && away) {
          const before = Date.parse(m.start_date ?? '') || Infinity;
          const hg = table ? teamGames(table, home.name, before) : [];
          const ag = table ? teamGames(table, away.name, before) : [];
          const fun = parseFunfacts(m.funfacts, [home.name, away.name]);
          if (hg.length || ag.length)
            out.form = { home: formOf(hg), away: formOf(ag), homeName: home.name, awayName: away.name, last: { home: hg.slice(0, 5), away: ag.slice(0, 5) } };
          const season = (n: string) => (table ? teamSeason(table, n) : undefined);
          if (out.pick)
            hist = historyProbability(
              out.pick,
              { name: home.name, games: hg, fun: fun[home.name], season: season(home.name) },
              { name: away.name, games: ag, fun: fun[away.name], season: season(away.name) },
            );
        }
      }
    } catch (err) {
      log.debug(`histórico de ${l.eventName} falhou`, err);
    }
    // Qualquer outro mercado (chutes, escanteios, cartões, placar exato, tempos, handicap, combos) e
    // jogos fora da fonte da Altenar (copas, tênis, eSports): Sofascore.
    if (!hist && this.sofa && !parsePlayerPick(l.market, l.selection, l.sport ?? l.game)) {
      const r = await this.marketHistory(l, mk?.typeId, mk?.sv).catch((err) => {
        log.debug(`sofascore: histórico de ${l.eventName} falhou`, err);
        return null;
      });
      if (r) {
        hist = r.hist;
        if (r.form && !out.form?.last) out.form = r.form;
        if (!hist) out.notes.push(...r.notes);
      }
    }
    // Prop de jogador: quantas vezes ele passou da linha nos últimos jogos.
    if (!hist) {
      const pp = parsePlayerPick(l.market, l.selection, l.sport ?? l.game);
      if (pp) {
        const ph = await this.player(pp, l.startTime).catch((err) => {
          log.debug(`histórico de ${pp.player} falhou`, err);
          return null;
        });
        if (ph && ph.n >= MIN_GAMES) {
          const fmt = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
          hist = {
            p: rate(ph.hits, ph.n),
            hit: ph.hits / ph.n,
            n: ph.n,
            notes: [`${ph.name}: ${ph.over ? 'mais' : 'menos'} de ${fmt(ph.line)} ${STAT_LABEL[ph.stat]} em ${ph.hits} dos últimos ${ph.n} jogos (média ${fmt(ph.avg)})`],
          };
          out.form = { ...(out.form ?? { home: '', away: '' }), player: ph };
        } else if (pp) out.notes.push(ph ? `${ph.name}: só ${ph.n} jogos no histórico` : `${pp.player}: sem histórico na ESPN`);
      }
    }
    if (hist) {
      out.pHist = hist.hit ?? hist.p;
      out.histGames = hist.n;
      out.notes.unshift(...hist.notes);
    } else if (out.pick && !out.notes.some((n) => /histórico/.test(n))) out.notes.push('sem histórico do jogo na fonte de estatísticas');
    else if (!out.notes.some((n) => /histórico/.test(n))) out.notes.push('mercado sem histórico (jogador, parcial ou handicap): só o mercado');
    Object.assign(out, evaluate(l.odds, out.pMarket, hist));
    // Desfalque: não joga, a casa anula; o bot não pega e o alerta mostra como fraca.
    if (out.form?.player?.out) {
      out.verdict = 'fraca';
      out.notes.unshift(`${out.form.player.name} está fora do jogo (desfalque): a casa deve anular`);
    }
    return out;
  }
}
