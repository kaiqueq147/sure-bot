import type { SofaEvent } from '../sources/sofascore.js';
import type { Pick } from './boostModel.js';
import { sofaPlayed, sofaValue, STAT_LABEL, type PlayerPick } from './playerStats.js';

/**
 * Como está uma aposta em aberto durante o jogo: quanto já tem, quanto falta e se está indo bem.
 * won/lost = já decidida antes do fim (over que já bateu, under que estourou); ahead/behind/even =
 * ainda depende do jogo.
 */
export interface LiveProgress {
  state: 'won' | 'lost' | 'ahead' | 'behind' | 'even';
  text: string;
  /** Barra de progresso (over): quanto tem e quanto precisa */
  current?: number;
  target?: number;
  /** "4º quarto", "2º tempo 67'" */
  clock?: string;
  /** Placar "97:108" */
  score?: string;
  /** Basquete, aposta de jogador: 'on' em quadra agora, 'off' no banco (some com o jogo parado ou fora do ar) */
  court?: 'on' | 'off';
  /** Cronômetro do jogo para o painel rodar sozinho (sem ele, só o `clock` em texto) */
  timer?: LiveTimer;
  at: number;
}

/**
 * Cronômetro do jogo no instante `at`: `secs` segundos (subindo no futebol, descendo no quarto do
 * basquete). Com `running`, o painel conta a partir de quando recebeu; parado, mostra fixo.
 */
export interface LiveTimer {
  mode: 'up' | 'down';
  secs: number;
  running: boolean;
}

export type Progress = Omit<LiveProgress, 'at' | 'clock' | 'score' | 'timer'>;

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "1 pontos" -> "1 ponto" nas estatísticas de uma palavra */
function unit(n: number, label: string): string {
  return `${n} ${n === 1 && /^\p{L}+s$/u.test(label) ? label.slice(0, -1) : label}`;
}

/** Over x,5 precisa de x+1; under x,5 aguenta até x. */
const needOver = (line: number) => Math.floor(line) + 1;
const maxUnder = (line: number) => Math.ceil(line) - 1;

const left = (n: number) => (n === 1 ? 'falta 1' : `faltam ${n}`);

const SINGULAR: Record<string, string> = { escanteios: 'escanteio', 'cartões': 'cartão', gols: 'gol', impedimentos: 'impedimento', chutes: 'chute', 'chutes a gol': 'chute a gol', faltas: 'falta' };
const qty = (n: number, label: string) => `${n} ${n === 1 ? (SINGULAR[label] ?? label) : label}`;

/**
 * Aposta de time sobre um número do jogo (escanteios, cartões, gols; no jogo, num tempo ou numa
 * janela de minutos). `whose` = "do Barcelona" / "no jogo"; `when` = "até 14:59"; `ended` = essa
 * parte do jogo já acabou (o número é o final). Over que bateu = won; under que estourou = lost.
 */
export function condProgress(c: { op: 'gt' | 'lt' | 'eq'; v: number }, value: number, label: string, whose: string, when: string, ended: boolean): Progress | undefined {
  const tail = [whose, when].filter(Boolean).join(' ');
  if (c.op === 'gt') {
    const need = needOver(c.v);
    if (value >= need) return { state: 'won', text: `${qty(value, label)} ${whose} · já bateu`.trim(), current: value, target: need };
    if (ended) return { state: 'lost', text: `${qty(value, label)} ${whose} · ${when ? 'a janela' : 'o jogo'} acabou`.trim(), current: value, target: need };
    return { state: 'behind', text: `${value} de ${qty(need, label)} ${tail} · ${left(need - value)}`, current: value, target: need };
  }
  if (c.op === 'lt') {
    const max = maxUnder(c.v);
    if (value > max) return { state: 'lost', text: `${qty(value, label)} ${whose} · passou do limite de ${max}`.trim(), current: value, target: max };
    if (ended) return { state: 'won', text: `${qty(value, label)} ${whose} · terminou dentro do limite`.trim(), current: value, target: max };
    return { state: 'ahead', text: `${qty(value, label)} ${tail} · pode até ${max}`, current: value, target: max };
  }
  return undefined;
}

/**
 * Aposta de jogador: valor atual da estatística contra a linha (`value` null = ainda não jogou).
 * O texto não repete o nome: o painel já mostra a aposta no título.
 */
export function playerProgress(value: number | null, pick: PlayerPick): Progress {
  const label = STAT_LABEL[pick.stat];
  if (value === null) return { state: pick.over ? 'behind' : 'ahead', text: `ainda não entrou ${pick.sport === 'soccer' ? 'em campo' : 'em quadra'}`, current: 0, target: pick.over ? needOver(pick.line) : maxUnder(pick.line) };
  if (pick.over) {
    const need = needOver(pick.line);
    if (value >= need) return { state: 'won', text: `${unit(value, label)} · já bateu`, current: value, target: need };
    return { state: 'behind', text: `${value} de ${unit(need, label)} · ${left(need - value)}`, current: value, target: need };
  }
  const max = maxUnder(pick.line);
  if (value > max) return { state: 'lost', text: `${unit(value, label)} · passou do limite de ${max}`, current: value, target: max };
  return { state: 'ahead', text: `${unit(value, label)} · pode fazer até ${max}`, current: value, target: max };
}

/** Aposta de time pelo placar (gols ou pontos). */
export function teamProgress(pick: Pick, home: number, away: number, scoreUnit = 'gols'): Progress {
  if (pick.kind === 'total') {
    const sum = home + away;
    if (pick.over) {
      const need = needOver(pick.line);
      if (sum >= need) return { state: 'won', text: `${unit(sum, scoreUnit)} · já bateu`, current: sum, target: need };
      return { state: 'behind', text: `${sum} de ${unit(need, scoreUnit)} · ${left(need - sum)}`, current: sum, target: need };
    }
    const max = maxUnder(pick.line);
    if (sum > max) return { state: 'lost', text: `${unit(sum, scoreUnit)} · passou do limite de ${max}`, current: sum, target: max };
    return { state: 'ahead', text: `${unit(sum, scoreUnit)} · ${max === sum ? 'não pode sair mais nenhum' : `pode sair mais ${max - sum}`}`, current: sum, target: max };
  }
  if (pick.kind === 'btts') {
    const both = home > 0 && away > 0;
    if (pick.yes) return both ? { state: 'won', text: 'os dois times já marcaram' } : { state: 'behind', text: home === 0 && away === 0 ? 'faltam os dois times marcarem' : 'falta um time marcar' };
    return both ? { state: 'lost', text: 'os dois times marcaram' } : { state: 'ahead', text: home === 0 && away === 0 ? 'ninguém marcou ainda' : 'só um time marcou' };
  }
  if (pick.side === 'draw') return home === away ? { state: 'ahead', text: 'empatado' } : { state: 'behind', text: 'não está empatado' };
  const lead = pick.side === 'home' ? home - away : away - home;
  if (lead > 0) return { state: 'ahead', text: `vencendo por ${lead}` };
  if (lead < 0) return { state: 'behind', text: `perdendo por ${-lead}` };
  return { state: 'even', text: 'empatado' };
}

/** "4th quarter" -> "4º quarto"; futebol com o minuto. */
export function sofaClock(e: SofaEvent & { status?: { description?: string }; time?: { currentPeriodStartTimestamp?: number; initial?: number } }, now = Date.now()): string | undefined {
  const d = e.status?.description ?? '';
  let m: RegExpExecArray | null;
  let out: string | undefined;
  if ((m = /^(\d)(?:st|nd|rd|th) quarter$/i.exec(d))) out = `${m[1]}º quarto`;
  else if ((m = /^(\d)(?:st|nd) half$/i.exec(d))) out = `${m[1]}º tempo`;
  else if (/^(halftime|pause|break)/i.test(d)) out = 'Intervalo';
  else if (/overtime|extra time/i.test(d)) out = 'Prorrogação';
  else if (/penalt/i.test(d)) out = 'Pênaltis';
  else if (/^ended|finished/i.test(d)) out = 'Encerrado';
  else out = d || undefined;
  const t = e.time;
  if (m && /half/i.test(d) && t?.currentPeriodStartTimestamp) {
    const min = Math.floor((now / 1000 - t.currentPeriodStartTimestamp + (t.initial ?? 0)) / 60) + 1;
    if (min > 0 && min < 130) out += ` ${min}'`;
  }
  return out;
}

/** Campos do relógio que o Sofascore manda (REST e websocket). */
export interface SofaTime {
  currentPeriodStartTimestamp?: number;
  initial?: number;
  played?: number;
  periodLength?: number;
  overtimeLength?: number;
  totalPeriodCount?: number;
  clockRunning?: boolean;
  playedLastUpdatedTimestamp?: number;
  clockRunningLastUpdatedTimestamp?: number;
}

/**
 * Cronômetro do jogo agora. Futebol: minutos desde o começo do tempo (sobe). Basquete: quanto falta no
 * quarto (desce), com o relógio parado quando a partida para. Sem relógio confiável: undefined.
 */
export function sofaTimer(e: { status?: { type?: string; description?: string }; time?: SofaTime; lastPeriod?: string }, now = Date.now()): LiveTimer | undefined {
  const t = e.time;
  const d = e.status?.description ?? '';
  if (!t || e.status?.type !== 'inprogress') return undefined;
  const nowS = now / 1000;
  if (t.played != null && t.periodLength) {
    // Quarto atual: "period4" (lastPeriod) ou "4th quarter"; prorrogação depois dos quartos normais.
    const n = Number(/(\d+)/.exec(e.lastPeriod ?? '')?.[1] ?? /^(\d)/.exec(d)?.[1] ?? 0);
    if (!n) return undefined;
    const total = t.totalPeriodCount ?? 4;
    const ot = t.overtimeLength ?? 300;
    const len = n > total ? ot : t.periodLength;
    const before = Math.min(n - 1, total) * t.periodLength + Math.max(0, n - 1 - total) * ot;
    const running = !!t.clockRunning && !/break|pause|halftime|interval/i.test(d);
    let played = t.played;
    const pu = t.playedLastUpdatedTimestamp;
    const cu = t.clockRunningLastUpdatedTimestamp;
    if (pu) {
      if (running) played += Math.max(0, nowS - pu);
      else if (cu && cu > pu) played += cu - pu;
    }
    const secs = Math.min(len, Math.max(0, len - (played - before)));
    return { mode: 'down', secs: Math.round(secs), running: running && secs > 0 };
  }
  if (t.currentPeriodStartTimestamp) {
    if (/halftime|pause|break/i.test(d)) return { mode: 'up', secs: t.initial ?? 2700, running: false };
    const secs = nowS - t.currentPeriodStartTimestamp + (t.initial ?? 0);
    return secs > 0 && secs < 150 * 60 ? { mode: 'up', secs: Math.round(secs), running: true } : undefined;
  }
  return undefined;
}

const STOP = new Set(['fc', 'cf', 'sc', 'ac', 'club', 'de', 'do', 'da', 'the', 'u20', 'u21', 'u23']);
const words = (s: string) => norm(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w));
function sameTeam(a: string, b: string): boolean {
  const na = norm(a);
  const nb = norm(b);
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wb = new Set(words(b));
  return words(a).some((w) => wb.has(w));
}

/** Jogo ao vivo do Sofascore com os dois times do evento da casa. */
export function findLiveEvent(events: SofaEvent[], home: string, away: string): SofaEvent | undefined {
  return events.find((e) => sameTeam(e.homeTeam.name, home) && sameTeam(e.awayTeam.name, away)) ?? events.find((e) => sameTeam(e.homeTeam.name, away) && sameTeam(e.awayTeam.name, home));
}

export interface SofaLineupPlayer {
  player: { name: string; shortName?: string };
  statistics?: Record<string, number>;
  /** Basquete: está em quadra agora (cinco por time; muda a cada substituição) */
  inPlay?: boolean;
}
export interface SofaLineups {
  home?: { players?: SofaLineupPlayer[]; missingPlayers?: Array<{ player: { name: string; shortName?: string } }> };
  away?: { players?: SofaLineupPlayer[]; missingPlayers?: Array<{ player: { name: string; shortName?: string } }> };
}

/** Estatística do jogador no jogo ao vivo (null se ainda não jogou; undefined se não achou). */
export function lineupValue(lu: SofaLineups, e: SofaEvent, pick: PlayerPick): { name: string; value: number | null; court?: 'on' | 'off'; out?: boolean } | undefined {
  const want = norm(pick.player);
  const last = want.split(' ').pop() ?? want;
  const homeFirst = !pick.team || e.homeTeam.nameCode === pick.team || e.awayTeam.nameCode !== pick.team;
  const sides = homeFirst ? [lu.home, lu.away] : [lu.away, lu.home];
  for (const exact of [true, false]) {
    for (const side of sides) {
      const p = side?.players?.find((x) => {
        const n = norm(x.player.name);
        return exact ? n === want : n.split(' ').pop() === last && n[0] === want[0];
      });
      if (p) return { name: p.player.shortName ?? p.player.name, value: sofaPlayed(p.statistics) ? sofaValue(p.statistics!, pick.stat) : null, ...(typeof p.inPlay === 'boolean' ? { court: p.inPlay ? ('on' as const) : ('off' as const) } : {}) };
    }
  }
  // Desfalque (lesão, descanso): o Sofascore lista em missingPlayers e ele não entra em quadra.
  for (const side of sides) {
    const m = side?.missingPlayers?.find((x) => norm(x.player.name) === want);
    if (m) return { name: m.player.shortName ?? m.player.name, value: null, out: true };
  }
  return undefined;
}
