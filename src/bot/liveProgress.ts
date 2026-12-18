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
  at: number;
}

export type Progress = Omit<LiveProgress, 'at' | 'clock' | 'score'>;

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

/** Aposta de jogador: valor atual da estatística contra a linha. `value` null = ainda sem estatística. */
export function playerProgress(name: string, value: number | null, pick: PlayerPick): Progress {
  const label = STAT_LABEL[pick.stat];
  if (value === null) return { state: pick.over ? 'behind' : 'ahead', text: `${name} ainda não entrou ${pick.sport === 'soccer' ? 'em campo' : 'em quadra'}`, current: 0, target: pick.over ? needOver(pick.line) : maxUnder(pick.line) };
  if (pick.over) {
    const need = needOver(pick.line);
    if (value >= need) return { state: 'won', text: `${name} tem ${unit(value, label)} (precisava de ${need})`, current: value, target: need };
    return { state: 'behind', text: `${name}: ${value} de ${unit(need, label)} · ${need - value === 1 ? 'falta 1' : `faltam ${need - value}`}`, current: value, target: need };
  }
  const max = maxUnder(pick.line);
  if (value > max) return { state: 'lost', text: `${name} passou da linha: ${unit(value, label)} (máximo ${max})`, current: value, target: max };
  return { state: 'ahead', text: `${name}: ${unit(value, label)} · pode fazer até ${max}`, current: value, target: max };
}

/** Aposta de time pelo placar (gols ou pontos). */
export function teamProgress(pick: Pick, home: number, away: number, scoreUnit = 'gols'): Progress {
  if (pick.kind === 'total') {
    const sum = home + away;
    if (pick.over) {
      const need = needOver(pick.line);
      if (sum >= need) return { state: 'won', text: `${unit(sum, scoreUnit)} no jogo (precisava de ${need})`, current: sum, target: need };
      return { state: 'behind', text: `${unit(sum, scoreUnit)} de ${need} · ${need - sum === 1 ? 'falta 1' : `faltam ${need - sum}`}`, current: sum, target: need };
    }
    const max = maxUnder(pick.line);
    if (sum > max) return { state: 'lost', text: `Passou da linha: ${unit(sum, scoreUnit)} (máximo ${max})`, current: sum, target: max };
    return { state: 'ahead', text: `${unit(sum, scoreUnit)} · ${max === sum ? 'não pode sair mais nenhum' : `pode sair mais ${max - sum}`}`, current: sum, target: max };
  }
  if (pick.kind === 'btts') {
    const both = home > 0 && away > 0;
    if (pick.yes) return both ? { state: 'won', text: 'Os dois times já marcaram' } : { state: 'behind', text: home === 0 && away === 0 ? 'Faltam os dois times marcarem' : 'Falta um time marcar' };
    return both ? { state: 'lost', text: 'Os dois times marcaram' } : { state: 'ahead', text: home === 0 && away === 0 ? 'Ninguém marcou ainda' : 'Só um time marcou' };
  }
  if (pick.side === 'draw') return home === away ? { state: 'ahead', text: 'Empatado' } : { state: 'behind', text: `Não está empatado (${home} x ${away})` };
  const lead = pick.side === 'home' ? home - away : away - home;
  if (lead > 0) return { state: 'ahead', text: `Vencendo por ${lead}` };
  if (lead < 0) return { state: 'behind', text: `Perdendo por ${-lead}` };
  return { state: 'even', text: 'Empatado' };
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

export interface SofaLineups {
  home?: { players?: Array<{ player: { name: string; shortName?: string }; statistics?: Record<string, number> }> };
  away?: { players?: Array<{ player: { name: string; shortName?: string }; statistics?: Record<string, number> }> };
}

/** Estatística do jogador no jogo ao vivo (null se ainda não jogou; undefined se não achou). */
export function lineupValue(lu: SofaLineups, e: SofaEvent, pick: PlayerPick): { name: string; value: number | null } | undefined {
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
      if (p) return { name: p.player.shortName ?? p.player.name, value: sofaPlayed(p.statistics) ? sofaValue(p.statistics!, pick.stat) : null };
    }
  }
  return undefined;
}
