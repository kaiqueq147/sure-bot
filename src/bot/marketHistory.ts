/**
 * Histórico para qualquer mercado: transforma o mercado (ou cada perna de um combo) numa condição
 * sobre o jogo e conta em quantos dos últimos jogos de cada time ela teria batido.
 *
 *  - Números do jogo (Sofascore): placar final, do 1º e do 2º tempo, e por estatística (chutes,
 *    chutes a gol, escanteios, cartões, faltas, impedimentos) do time e do adversário.
 *  - Condição: comparação de um número (do time da casa, do visitante, a soma ou a diferença) com
 *    uma linha, combinada com "e", "ou" e "não". Vencedor = diferença > 0; placar exato = os dois
 *    placares iguais; ambas marcam = os dois > 0,5; handicap = diferença + linha > 0...
 *  - Jogos do time da casa: ele é "h" e o adversário faz o papel do visitante. Jogos do visitante:
 *    ele é "a". A chance é a média das duas frequências, como no resto do modelo.
 *  - Combo: as pernas do mesmo jogo são conferidas juntas em cada jogo (pega a correlação de
 *    "vence + ambos marcam + mais de 3,5"); jogos diferentes e pernas de jogador multiplicam.
 */
import type { SofaEvent, SofaEventStats } from '../sources/sofascore.js';
import { isPlayerSelection, parsePlayerPick, type PlayerPick } from './playerStats.js';

export type Stat = 'score' | 'shots' | 'sot' | 'corners' | 'cards' | 'fouls' | 'offsides';
/** Janela de minutos do relógio: `w0-15` = de 0:00 a 14:59 (o lance do minuto "15'" do Sofascore entra). */
export type Win = `w${number}-${number}`;
export type Per = 'ft' | 'h1' | 'h2' | Win;
/** O que dá para contar por minuto: escanteio e impedimento (narração), gol e cartão (lances). */
export const WIN_STATS: ReadonlySet<Stat> = new Set(['corners', 'offsides', 'score', 'cards']);
export const isWin = (per: Per): per is Win => per.startsWith('w');
export const winOf = (per: Win): [number, number] => per.slice(1).split('-').map(Number) as [number, number];
/** "de 0:00 a 14:59" */
export const perLabel = (per: Per): string =>
  isWin(per) ? `de ${winOf(per)[0]}:00 a ${winOf(per)[1] - 1}:59` : per === 'h1' ? 'no 1º tempo' : per === 'h2' ? 'no 2º tempo' : '';
/** h = time da casa, a = visitante, sum = os dois, diff = casa − visitante */
export type Who = 'h' | 'a' | 'sum' | 'diff';

export type Cond =
  | { k: 'cmp'; stat: Stat; per: Per; who: Who; op: 'gt' | 'lt' | 'eq'; v: number }
  | { k: 'and' | 'or'; c: Cond[] }
  | { k: 'not'; c: Cond };

/** Perna de time: condição num jogo de `teams[0]` (h) contra `teams[1]` (a; null = adversário qualquer). */
export interface TeamLeg {
  teams: [string, string | null];
  cond: Cond;
  text: string;
}

export interface MarketQuery {
  team: TeamLeg[];
  players: Array<{ pick: PlayerPick; text: string }>;
  /** Pernas que não deu para ler */
  unknown: string[];
}

/** Jogo passado visto pelo time: [do time, do adversário] por estatística e período. */
export interface GameRec {
  at: number;
  home: boolean;
  opp: string;
  v: Partial<Record<`${Stat}:${Per}`, [number, number]>>;
  /**
   * Lances com o minuto (só nos mercados de janela de minutos): [minuto do Sofascore, 0 = do time /
   * 1 = do adversário]. Acréscimo do 1º tempo fica fora (não é de nenhuma janela do relógio).
   */
  tl?: Partial<Record<Stat, Array<[number, 0 | 1]>>>;
}

/** Narração do jogo no Sofascore (`event/{id}/comments`). */
export interface SofaComment {
  type: string;
  isHome?: boolean;
  time?: number;
  periodName?: string;
}
/** Lance do jogo no Sofascore (`event/{id}/incidents`). */
export interface SofaIncident {
  incidentType: string;
  incidentClass?: string;
  isHome?: boolean;
  time?: number;
  addedTime?: number;
  homeScore?: number;
  awayScore?: number;
}
/** Lances por minuto de um jogo, como o Sofascore manda (narração e/ou lances). */
export interface Timeline {
  comments?: SofaComment[] | null;
  incidents?: SofaIncident[] | null;
}

export const STAT_NAME: Record<Stat, string> = {
  score: 'gols',
  shots: 'chutes',
  sot: 'chutes a gol',
  corners: 'escanteios',
  cards: 'cartões',
  fouls: 'faltas',
  offsides: 'impedimentos',
};

const N = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ı/g, 'i').replace(/[øœ]/g, 'o').replace(/ł/g, 'l').replace(/ß/g, 'ss').replace(/đ/g, 'd').replace(/æ/g, 'ae')
    .replace(/\s+/g, ' ')
    .trim();
const num = (s: string) => Number(s.replace(',', '.'));
const cmp = (stat: Stat, per: Per, who: Who, op: 'gt' | 'lt' | 'eq', v: number): Cond => ({ k: 'cmp', stat, per, who, op, v });
const and = (...c: Cond[]): Cond => (c.length === 1 ? c[0]! : { k: 'and', c });
const or = (...c: Cond[]): Cond => ({ k: 'or', c });
const not = (c: Cond): Cond => ({ k: 'not', c });

// ---------------------------------------------------------------- times citados

const STOP = new Set(['fc', 'cf', 'sc', 'ac', 'as', 'afc', 'cd', 'ca', 'club', 'clube', 'de', 'del', 'da', 'do', 'the', 'sv', 'fk', 'sk', 'bk', 'if', 'us', 'ss', 'ssc', 'vfb', 'vfl', 'tsg', 'rc', 'rcd', 'ud', 'sd', 'real', 'sporting', 'united', 'city', 'town', 'new', 'los', 'las', 'san', 'santa', 'saint', 'st', 'fc.', 'women', 'u21', 'u20', 'u23']);
const words = (name: string) => N(name).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
const hasWord = (text: string, w: string) => new RegExp(`(^|[^a-z0-9])${w}($|[^a-z0-9])`).test(text);

/** Qual dos times o texto cita: pelo nome inteiro ou (sem `fullOnly`) por uma palavra que só um dos dois tem. */
export function mentioned(text: string, teams: readonly string[], fullOnly = false): number | null {
  const t = ` ${N(text).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ')} `;
  const full = teams.map((name, i) => [i, ` ${N(name).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()} `] as const).filter(([, n]) => n.trim() && t.includes(n));
  if (full.length) return full.sort((a, b) => b[1].length - a[1].length)[0]![0];
  if (fullOnly) return null;
  const ws = teams.map(words);
  const hits = ws.map((list, i) => list.filter((w) => !ws.some((o, j) => j !== i && o.includes(w))).some((w) => hasWord(t, w)));
  const found = hits.flatMap((h, i) => (h ? [i] : []));
  return found.length === 1 ? found[0]! : null;
}

/** O jogo do Sofascore tem mandante e visitante trocados em relação aos times do evento da casa. */
export function sidesSwapped(e: { homeTeam: { name: string }; awayTeam: { name: string } }, teams: readonly [string, string]): boolean {
  const home = mentioned(e.homeTeam.name, teams);
  return home != null ? home === 1 : mentioned(e.awayTeam.name, teams) === 0;
}

/** Time de base, feminino, reserva ou de veteranos: só serve se o nome pedido também for. */
const SIDE_TEAM = /\b(u ?\d{2}|sub ?\d{2}|ii|b|w|women|womens|feminino|fem|femenino|frauen|ladies|legends|reserves?|youth|academy|juniors?|amateur)\b/;

export interface SofaTeamHit {
  type: string;
  score?: number;
  entity: { id: number; name: string; gender?: string; sport?: { slug?: string } };
}

/**
 * Candidatos a time na busca do Sofascore. A busca já vem por relevância ("Cologne" -> 1. FC Köln,
 * "Bayern Munich" -> FC Bayern München), então segue a ordem dela, sem feminino, base, reserva e
 * veteranos (a não ser que o nome peça). Nome idêntico sobe para o topo só se for relevante: "1. FC
 * Cologne" com 380 seguidores não é o Köln.
 */
export function pickSofaTeams(hits: SofaTeamHit[], name: string, sport: string): Array<{ id: number; name: string }> {
  const clean = (x: string) => N(x).replace(/[^a-z0-9 ]+/g, ' ').replace(/\butd\b/g, 'united').replace(/\s+/g, ' ').trim();
  const want = clean(name);
  const side = SIDE_TEAM.test(want);
  const women = /\b(w|women|womens|feminino|fem|femenino|frauen|ladies)\b/.test(want);
  const teams = hits.filter(
    (h) => h.type === 'team' && h.entity.sport?.slug === sport && (side || !SIDE_TEAM.test(clean(h.entity.name))) && (women ? h.entity.gender !== 'M' : h.entity.gender !== 'F'),
  );
  // Sem palavra em comum, só o primeiro da busca (exônimo: "Cologne" -> "Köln").
  const ww = words(want);
  const near = teams.filter((h, i) => i === 0 || ww.some((w) => words(h.entity.name).includes(w)));
  const top = teams[0]?.score ?? 0;
  const exact = near.find((h) => clean(h.entity.name) === want && (h.score ?? top) >= 0.2 * top);
  return (exact ? [exact, ...near.filter((h) => h !== exact)] : near).map((h) => ({ id: h.entity.id, name: h.entity.name }));
}

// ---------------------------------------------------------------- leitura do mercado

const OU = /(mais|acima|over|menos|abaixo|under)( de| do)? (\d+(?:[.,]\d+)?)/;

function overUnder(text: string, typeId?: number, sv?: string): { over: boolean; line: number } | null {
  const m = OU.exec(text);
  if (m) return { over: /^(mais|acima|over)$/.test(m[1]!), line: num(m[3]!) };
  if ((typeId === 12 || typeId === 13) && sv) {
    const v = /(\d+(?:[.,]\d+)?)/.exec(sv.split('|')[0] ?? '');
    if (v) return { over: typeId === 12, line: num(v[1]!) };
  }
  return null;
}

function statOf(m: string): Stat | null {
  if (/vermelho|amarelo/.test(m) && !/cart(ao|oes)\b.*total|total.*cart/.test(m)) return null;
  if (/chutes? (a|ao|no|em) gol|finalizac\w* (no alvo|certas|ao? gol)|remates (a|na) baliza|shots on target/.test(m)) return 'sot';
  if (/chutes?|finalizac|remates|shots/.test(m)) return 'shots';
  if (/escanteio|cantos|corner/.test(m)) return 'corners';
  if (/cart(ao|oes)|cards|booking/.test(m)) return 'cards';
  if (/faltas|fouls/.test(m)) return 'fouls';
  if (/impedimento|offside/.test(m)) return 'offsides';
  return 'score';
}

/**
 * Janela de minutos citada: "de 0:00 a 14:59", "15:00 - 29:59", "1-15 min", "primeiros 10 minutos".
 * Só no tempo normal (até 90) e com o fim depois do começo.
 */
function winIn(m: string): Win | undefined {
  let a: number | undefined;
  let b: number | undefined;
  const clock = /(\d{1,2}):(\d{2})\s*(?:a|ate|-|–|to)\s*(\d{1,2}):(\d{2})/.exec(m);
  const range = /(?:^|[^\d:])(\d{1,2})\s*(?:-|–|a|ate)\s*(\d{1,2})\s*(?:min|minutos)\b/.exec(m);
  const first = /primeiros (\d{1,2}) min(?:utos)?/.exec(m);
  if (clock) {
    a = Number(clock[1]);
    b = Number(clock[3]) + (Number(clock[4]) >= 59 ? 1 : 0);
  } else if (range) {
    a = Number(range[1]);
    b = Number(range[2]);
    if (a % 5 === 1) a -= 1; // "1-15", "16-30": começa no minuto 0, 15...
  } else if (first) {
    a = 0;
    b = Number(first[1]);
  }
  if (a === undefined || b === undefined || !(b > a) || b > 90) return undefined;
  return `w${a}-${b}`;
}

/** Período citado; `undefined` = parte do jogo que o histórico não tem (quarto, set, minutos...). */
function perOf(m: string): Per | undefined {
  const w = winIn(m);
  if (w) return w;
  const t = m.replace(/(ambos|os dois|um dos|cada um dos|cada|qualquer um dos|pelo menos um dos) (os )?tempos/g, ' ');
  if (/(1[ºo°]?|primeiro) tempo|(1[ºo°]?|primeira) metade|1st half|^intervalo$|resultado (ao|no) intervalo|intervalo -|- intervalo/.test(t)) return 'h1';
  if (/(2[ºo°]?|segundo) tempo|(2[ºo°]?|segunda) metade|2nd half/.test(t)) return 'h2';
  if (/quarto|periodo|\bset\b|\bgame\b|\bmapa\b|inning|entrada|minuto|\d+ ?min|primeiro (a|gol|time|cartao|escanteio)|ultimo (a|gol|time)|proximo|par\/impar|\bimpar\b|metodo|intervalo de|corrida|race to|tie break/.test(t)) return undefined;
  return 'ft';
}

/** Resultado de um lado: casa vence, visitante vence ou empate (no período). */
const result = (per: Per, side: 0 | 1 | 'draw'): Cond => (side === 'draw' ? cmp('score', per, 'diff', 'eq', 0) : side === 0 ? cmp('score', per, 'diff', 'gt', 0) : cmp('score', per, 'diff', 'lt', 0));
const isDraw = (s: string) => /^(empate|x|draw|empatar)$/.test(s.trim());
const isNo = (s: string) => /^(nao|no)\b/.test(s.trim());

/** Uma perna (mercado + seleção) num jogo de times `teams` (casa, visitante). */
export function parseLeg(marketRaw: string, selectionRaw: string, teams: readonly [string, string], sport: string, typeId?: number, sv?: string): Cond | null {
  const m = N(marketRaw.replace(/\s+·\s+.*$/, '').replace(/\s*\((?:incluindo|incl\.?)[^)]*\)/gi, ''));
  const s = N(selectionRaw);
  const both = `${m} ${s}`;
  const football = sport === 'football';
  const stat = statOf(both);
  if (!stat) return null;
  if (stat !== 'score' && !football) return null;
  const per = perOf(m);
  if (!per) return null;
  if (per !== 'ft' && !football && sport !== 'basketball') return null;
  if (isWin(per) && (!football || !WIN_STATS.has(stat))) return null;
  const sideOf = (text: string): 0 | 1 | null => {
    const i = mentioned(text, teams);
    if (i === 0 || i === 1) return i;
    if (/time da casa|mandante|\bcasa\b|^1$|^1 (para|vence|e)\b|equipe 1/.test(text)) return 0;
    if (/visitante|time de fora|\bfora\b|^2$|^2 (para|vence|e)\b|equipe 2/.test(text)) return 1;
    return null;
  };
  const who = (side: 0 | 1): Who => (side === 0 ? 'h' : 'a');

  // Prop de jogador que não deu para ler (as que dá vão para o histórico do jogador)
  if (/jogador|player|marcador|artilheiro/.test(m)) return null;
  // Placar exato no intervalo e no final: "0:0 1:0" ("4+" = outros, sem histórico)
  if (/intervalo ?\/ ?final|ht ?\/ ?ft/.test(m) && /placar|resultado (exato|correto)/.test(m)) {
    const sc = /^(\d+)\s*[:x-]\s*(\d+)\s*[ /]\s*(\d+)\s*[:x-]\s*(\d+)$/.exec(s);
    return sc
      ? and(cmp('score', 'h1', 'h', 'eq', Number(sc[1])), cmp('score', 'h1', 'a', 'eq', Number(sc[2])), cmp('score', 'ft', 'h', 'eq', Number(sc[3])), cmp('score', 'ft', 'a', 'eq', Number(sc[4])))
      : null;
  }
  // Mercado duplo: "1x2 e ambas equipes marcam" / "1 e sim", "Resultado e total de gols" / "Lazio e mais de 2,5"
  const dm = /^(.+?) e (ambas.*|ambos.*|total.*|mais\/menos.*)$/.exec(m);
  const ds = / e /.test(s) ? [s.slice(0, s.indexOf(' e ')), s.slice(s.indexOf(' e ') + 3)] : null;
  // Super Odd "Mais de 2.5 gols e ambos marcam: sim"
  const pre = /^(.+?) e (ambas.*|ambos.*)$/.exec(m);
  if (pre && !ds && /^(sim|nao)$/.test(s)) {
    const a = parseLeg(pre[1]!, pre[1]!, teams, sport);
    const b = parseLeg(pre[2]!, s, teams, sport);
    return a && b ? and(a, b) : null;
  }
  if (dm && ds && !/intervalo/.test(m)) {
    const a = parseLeg(dm[1]!, ds[0]!, teams, sport);
    const b = parseLeg(dm[2]!, ds[1]!, teams, sport);
    return a && b ? and(a, b) : null;
  }
  // Intervalo/final: "Toulouse/Toulouse", "Empate/Nice"
  if (/intervalo ?\/ ?final|ht ?\/ ?ft|intervalo e final|intervalo-final/.test(m)) {
    const parts = s.split(/\s*\/\s*/);
    if (parts.length !== 2) return null;
    const side = (p: string) => (isDraw(p) ? 'draw' : p === '1' ? 0 : p === '2' ? 1 : sideOf(p));
    const a = side(parts[0]!);
    const b = side(parts[1]!);
    return a === null || b === null ? null : and(result('h1', a), result('ft', b));
  }
  // Placar exato
  if (/multi ?resultados?|multi ?placar/.test(m)) {
    const list = s.split(/\s*(?:,|\bou\b|\/)\s*/).filter(Boolean).map((x) => /^(\d+)\s*[:x-]\s*(\d+)$/.exec(x));
    if (!list.length || list.some((x) => !x)) return null;
    return or(...list.map((x) => and(cmp('score', per, 'h', 'eq', Number(x![1])), cmp('score', per, 'a', 'eq', Number(x![2])))));
  }
  if (/resultado (correto|exato)|placar (exato|correto|final exato)|correct score/.test(m)) {
    const sc = /^(\d+)\s*[:x-]\s*(\d+)$/.exec(s);
    return sc ? and(cmp('score', per, 'h', 'eq', Number(sc[1])), cmp('score', per, 'a', 'eq', Number(sc[2]))) : null;
  }
  // Time marca nos dois tempos
  if (/marca(r)? (em|nos) (ambos os|os dois|dois) tempos/.test(both)) {
    const side = sideOf(m) ?? sideOf(s);
    if (side === null) return null;
    const c = and(cmp('score', 'h1', who(side), 'gt', 0.5), cmp('score', 'h2', who(side), 'gt', 0.5));
    return isNo(s) ? not(c) : c;
  }
  // Vence um dos tempos / os dois tempos
  const halves = /vence(r|dor)? (um dos|pelo menos um|qualquer um dos|em um dos|algum dos) tempos/.test(both) ? 'or' : /vence(r|dor)? (ambos|os dois|em ambos|nos dois) (os )?tempos/.test(both) ? 'and' : null;
  if (halves) {
    const side = sideOf(m.replace(/vence.*tempos/, '')) ?? sideOf(s.replace(/vence.*tempos/, '')) ?? sideOf(both);
    if (side === null) return null;
    const c = halves === 'or' ? or(result('h1', side), result('h2', side)) : and(result('h1', side), result('h2', side));
    return isNo(s) ? not(c) : c;
  }
  // Sem sofrer gol (e "vence sem sofrer gol")
  if (/sem sofrer|clean sheet|nao sofre(r)? gol|baliza inviolada/.test(both)) {
    const side = sideOf(m.replace(/sem sofrer.*$/, '')) ?? sideOf(s) ?? sideOf(both);
    if (side === null) return null;
    let c = cmp('score', per, who(side === 0 ? 1 : 0), 'eq', 0);
    if (/venc/.test(both)) c = and(result(per, side), c);
    return isNo(s) ? not(c) : c;
  }
  // Ambas marcam
  if (/ambas (as )?(equipes |equipas )?marcam|ambos (os times )?marcam|btts|both teams to score/.test(both)) {
    if (OU.test(both) || /venc|resultado/.test(m)) return null;
    const c = and(cmp('score', per, 'h', 'gt', 0.5), cmp('score', per, 'a', 'gt', 0.5));
    return isNo(s) ? not(c) : c;
  }
  // Dupla chance: "Casa ou empate", "1X", "Lazio ou Empate"
  if (/dupla (chance|hipotese|possibilidade)|double chance/.test(m)) {
    const code = /^(1x|x1|12|21|x2|2x)$/.exec(s.replace(/\s+/g, ''));
    const parts = code ? [...code[1]!] : s.split(/\s+ou\s+|\s*\/\s*/);
    const sides = parts.map((p) => (isDraw(p) ? 'draw' : p === '1' ? 0 : p === '2' ? 1 : sideOf(p)));
    if (sides.length !== 2 || sides.some((x) => x === null)) return null;
    return or(...sides.map((x) => result(per, x as 0 | 1 | 'draw')));
  }
  if (/empate anula|draw no bet|sem empate/.test(m)) return null;
  // Handicap: "Lazio -1,5", "Lazio (+1)", "(-1) Lazio"
  if (/handicap|asiatic|spread|linha de/.test(m)) {
    const ln = /([+-]\s?\d+(?:[.,]\d+)?)(?!.*[+-]\s?\d)/.exec(s) ?? /\(([+-]?\s?\d+(?:[.,]\d+)?)\)/.exec(s);
    if (!ln) return null;
    const line = num(ln[1]!.replace(/\s/g, ''));
    if (Math.abs((line * 4) % 2) === 1) return null; // linha de quarto (x,25 / x,75): paga metade
    if (isDraw(s.replace(/\(?[+-]?\s?\d+(?:[.,]\d+)?\)?/g, '').trim())) return null;
    const side = sideOf(s.replace(/\(?[+-]\s?\d+(?:[.,]\d+)?\)?/g, '')) ?? sideOf(m);
    if (side === null) return null;
    // casa: diff + linha > 0; visitante: −diff + linha > 0
    return side === 0 ? cmp(stat, per, 'diff', 'gt', -line) : cmp(stat, per, 'diff', 'lt', line);
  }
  const ou = overUnder(s, typeId, sv) ?? overUnder(m);
  // Vencedor / resultado
  if (!ou && /vencedor|resultado|^1x2|moneyline|para ganhar|vence(r)?\b|ganha(r)?\b|^1[ºo°]? tempo$|^2[ºo°]? tempo$|^(1[ºo°]?|2[ºo°]?) tempo - resultado$/.test(m)) {
    const side = isDraw(s) || typeId === 2 ? 'draw' : typeId === 1 ? 0 : typeId === 3 ? 1 : s === '1' ? 0 : s === '2' ? 1 : sideOf(s) ?? (/vence/.test(s) ? sideOf(s) : null);
    if (side === null) return null;
    return result(per, side);
  }
  // Total do time / time marca
  // "Total (mais/menos) Chutes a Gol Lazio", "Bayern Munich Total de gols", "Lazio - Total de Gols"
  const named = (text: string): 0 | 1 | null => {
    const i = mentioned(text, teams);
    return i === 0 || i === 1 ? i : /time da casa|mandante/.test(text) ? 0 : /visitante|time de fora/.test(text) ? 1 : null;
  };
  // (o número que sobra, como em "Total (mais/menos) Chutes 1", não é o time: a odd normal mostra que é o jogo todo)
  const teamSide = named(m.replace(/\d{1,2}:\d{2}|\d+ ?minutos?|\bbatidos?\b|\bmin\b/g, ' ').replace(/\(?mais\/menos\)?|\btotal\b|\bde\b|\bgols?\b|\bchutes?\b|\b(a|ao|no) gol\b|escanteios|cart(ao|oes)|faltas|impedimentos|[()\-]/g, ' ').replace(/\s+/g, ' ').trim());
  if (teamSide !== null && ou) return ou.over ? cmp(stat, per, who(teamSide), 'gt', ou.line) : cmp(stat, per, who(teamSide), 'lt', ou.line);
  if (teamSide !== null && /marca(r)?\b|para marcar/.test(both)) {
    const c = cmp('score', per, who(teamSide), 'gt', 0.5);
    return isNo(s) ? not(c) : c;
  }
  // Total do jogo ("Mais de 10.5" sem dizer de quê, no futebol, não é de gols)
  if (ou && football && stat === 'score' && ou.line > 7.5 && !/gol/.test(both)) return null;
  if (ou) return ou.over ? cmp(stat, per, 'sum', 'gt', ou.line) : cmp(stat, per, 'sum', 'lt', ou.line);
  // Só o nome do time (Super Odd "Bayern + Inter + Lazio") ou "Lazio vence"
  const side = isDraw(s) ? 'draw' : sideOf(s.replace(/\s+vence(r)?$/, ''));
  if (side !== null && (m === s || /vence/.test(s) || /^(1[ºo°]?|2[ºo°]?) tempo$/.test(m))) return result(per, side);
  return null;
}

/** Combo = "perna + perna + ..." (Criar aposta, Super Odd, Múltipla, "Festa no ataque (3 seleções)"). */
const COMBO = /criar aposta|sele[cç](ao|oes|ões)|multipla|super odd|bet ?builder|combinada|acumulada/;

/**
 * Lê o mercado da aumentada em pernas de time e de jogador. `teamsOf` diz os times de cada jogo do
 * evento ("A vs B" ou "A x B + C x D" na múltipla).
 */
export function parseQuery(market: string, selection: string, eventName: string, sport: string, typeId?: number, sv?: string): MarketQuery | null {
  const matches = eventName
    .split(/\s+\+\s+/)
    .map((e) => e.split(/\s+(?:vs\.?|x|v|-|–|@)\s+/i).map((s) => s.trim()))
    .filter((p): p is [string, string] => p.length === 2 && !!p[0] && !!p[1]);
  if (!matches.length) return null;
  const q: MarketQuery = { team: [], players: [], unknown: [] };
  const legs = COMBO.test(N(market)) ? selection.split(/\s+\+\s+/).map((x) => x.trim()).filter(Boolean) : [null];
  // Múltipla com N jogos e as pernas em ordem: as pernas sem time citado vão para o jogo do bloco.
  const multi = /super odd|multipla|acumulada/.test(N(market));
  const block = legs.length > 1 && matches.length > 1 && legs.length % matches.length === 0 ? legs.length / matches.length : 0;
  legs.forEach((leg, i) => {
    const [mk, sel] = leg === null ? [market, selection] : leg.includes(': ') ? [leg.slice(0, leg.indexOf(': ')), leg.slice(leg.indexOf(': ') + 2)] : [leg, leg];
    const text = leg ?? selection;
    const pp = parsePlayerPick(mk, sel, sport === 'basketball' ? 'basketball' : sport === 'football' ? 'futebol' : sport);
    if (pp) return void q.players.push({ pick: pp, text });
    if (isPlayerSelection(sel)) return void q.unknown.push(text);
    // Jogo da perna: o que tem o time citado; sem time, o do bloco (múltipla) ou o único.
    const full = matches.findIndex((t) => mentioned(`${mk} ${sel}`, t, true) !== null);
    const cited = full >= 0 ? full : matches.findIndex((t) => mentioned(`${mk} ${sel}`, t) !== null);
    // Super Odd/múltipla com pernas repetidas e um jogo só no nome: cada uma é de outro jogo, que não se sabe.
    const lost = leg !== null && multi && matches.length < legs.length && !block && legs.filter((x) => x === leg).length > 1;
    const mi = cited >= 0 ? cited : block ? Math.floor(i / block) : matches.length === 1 && !lost ? 0 : -1;
    if (mi >= 0) {
      const teams = matches[mi]!;
      const cond = parseLeg(mk, sel, teams, sport, leg === null ? typeId : undefined, leg === null ? sv : undefined);
      if (cond) return void q.team.push({ teams: [teams[0], teams[1]], cond, text });
    }
    // Time de fora do evento (Super Odd com outros jogos): o próprio histórico, contra qualquer um.
    const lone = N(sel.replace(/\s+vence(r)?$/i, ''));
    if (leg !== null && lone && !/\d/.test(lone) && (mk === sel || /vence/i.test(sel))) {
      const name = sel.replace(/\s+vence(r)?$/i, '').trim();
      return void q.team.push({ teams: [name, null], cond: result('ft', 0), text });
    }
    const half = /^vence(r)? (um dos|os dois|ambos os) tempos$/i.exec(mk.trim());
    if (half && leg !== null) {
      const c = /um dos/i.test(half[1]!) ? or(result('h1', 0), result('h2', 0)) : and(result('h1', 0), result('h2', 0));
      return void q.team.push({ teams: [sel.trim(), null], cond: c, text });
    }
    q.unknown.push(text);
  });
  return q;
}

/** Estatísticas que a condição usa (além do placar, pedem o `event/statistics`). */
export function statsOf(c: Cond, out = new Set<Stat>()): Set<Stat> {
  if (c.k === 'cmp') out.add(c.stat);
  else if (c.k === 'not') statsOf(c.c, out);
  else for (const x of c.c) statsOf(x, out);
  return out;
}

// ---------------------------------------------------------------- jogos e contagem

const STAT_KEYS: Record<Exclude<Stat, 'score' | 'cards'>, string> = {
  shots: 'totalShotsOnGoal',
  sot: 'shotsOnGoal',
  corners: 'cornerKicks',
  fouls: 'fouls',
  offsides: 'offsides',
};
const PERIOD: Record<string, Per> = { ALL: 'ft', '1ST': 'h1', '2ND': 'h2' };

/** Um jogo do Sofascore visto pelo time `teamId` (com as estatísticas, se vierem). */
export function gameRec(e: SofaEvent, teamId: number, sport: string, stats?: SofaEventStats | null, timeline?: Timeline | null): GameRec | null {
  const hs = e.homeScore;
  const as = e.awayScore;
  const ftH = sport === 'football' ? (hs?.normaltime ?? hs?.current ?? hs?.display) : (hs?.current ?? hs?.display);
  const ftA = sport === 'football' ? (as?.normaltime ?? as?.current ?? as?.display) : (as?.current ?? as?.display);
  if (ftH == null || ftA == null) return null;
  const home = e.homeTeam.id === teamId;
  if (!home && e.awayTeam.id !== teamId) return null;
  const v: GameRec['v'] = {};
  const put = (key: `${Stat}:${Per}`, h: number | undefined, a: number | undefined) => {
    if (h == null || a == null || !Number.isFinite(h) || !Number.isFinite(a)) return;
    v[key] = home ? [h, a] : [a, h];
  };
  put('score:ft', ftH, ftA);
  const p = (s: typeof hs, n: 1 | 2 | 3 | 4) => s?.[`period${n}` as const];
  if (sport === 'football') {
    put('score:h1', p(hs, 1), p(as, 1));
    put('score:h2', p(hs, 2), p(as, 2));
  } else if (sport === 'basketball') {
    const sum = (s: typeof hs, a: 1 | 3, b: 2 | 4) => (p(s, a) != null && p(s, b) != null ? p(s, a)! + p(s, b)! : undefined);
    put('score:h1', sum(hs, 1, 2), sum(as, 1, 2));
    put('score:h2', sum(hs, 3, 4), sum(as, 3, 4));
  }
  for (const period of stats?.statistics ?? []) {
    const per = PERIOD[period.period];
    if (!per) continue;
    const items = new Map((period.groups ?? []).flatMap((g) => g.statisticsItems ?? []).map((it) => [it.key, it] as const));
    if (!items.size) continue;
    for (const [stat, key] of Object.entries(STAT_KEYS) as Array<[Stat, string]>) put(`${stat}:${per}`, items.get(key)?.homeValue, items.get(key)?.awayValue);
    // Cartões: amarelo + vermelho (o Sofascore omite o item quando é zero).
    const y = items.get('yellowCards');
    const r = items.get('redCards');
    put(`cards:${per}`, (y?.homeValue ?? 0) + (r?.homeValue ?? 0), (y?.awayValue ?? 0) + (r?.awayValue ?? 0));
  }
  const opp = home ? e.awayTeam : e.homeTeam;
  const tl = timeline ? timelineOf(timeline, home) : undefined;
  return { at: e.startTimestamp * 1000, home, opp: opp.name, v, ...(tl ? { tl } : {}) };
}

/**
 * Lances com minuto, vistos pelo time (`home` = ele é o mandante). Escanteio e impedimento vêm da
 * narração (só nas ligas com narração; no escanteio o `isHome` é de quem cedeu). Gol e cartão vêm
 * dos lances: o gol pelo placar depois dele (gol contra fica do lado certo).
 */
export function timelineOf(t: Timeline, home: boolean): NonNullable<GameRec['tl']> {
  const tl: NonNullable<GameRec['tl']> = {};
  const mine = (isHomeSide: boolean): 0 | 1 => (isHomeSide === home ? 0 : 1);
  const comments = t.comments ?? [];
  if (comments.length) {
    tl.corners = [];
    tl.offsides = [];
    for (const c of comments) {
      if (c.time == null || c.isHome == null) continue;
      // Acréscimo do 1º tempo (46', 47'... no 1ST): fora das janelas do relógio.
      if (c.periodName === '1ST' && c.time > 45) continue;
      if (c.type === 'cornerKick') tl.corners.push([c.time, mine(!c.isHome)]);
      else if (c.type === 'offside') tl.offsides.push([c.time, mine(c.isHome)]);
    }
  }
  if (t.incidents) {
    tl.score = [];
    tl.cards = [];
    let h = 0;
    let a = 0;
    // Os lances vêm do fim para o começo.
    const list = [...t.incidents].filter((i) => i.time != null).sort((x, y) => x.time! + (x.addedTime ?? 0) / 100 - (y.time! + (y.addedTime ?? 0) / 100));
    for (const i of list) {
      const stoppage1 = i.time === 45 && (i.addedTime ?? 0) > 0;
      const minute = i.time! + (i.addedTime ?? 0);
      if (i.incidentType === 'goal' && i.homeScore != null && i.awayScore != null) {
        const side = i.homeScore > h ? true : i.awayScore > a ? false : null;
        h = i.homeScore;
        a = i.awayScore;
        if (side !== null && !stoppage1) tl.score.push([minute, mine(side)]);
      } else if (i.incidentType === 'card' && i.isHome != null && !stoppage1) tl.cards.push([minute, mine(i.isHome)]);
    }
  }
  return tl;
}

/** A condição pede lances com minuto? (aí o jogo precisa da narração/dos lances) */
export function timelineNeeds(c: Cond): { comments: boolean; incidents: boolean } {
  const out = { comments: false, incidents: false };
  const walk = (x: Cond) => {
    if (x.k === 'cmp') {
      if (!isWin(x.per)) return;
      if (x.stat === 'corners' || x.stat === 'offsides') out.comments = true;
      else out.incidents = true;
    } else if (x.k === 'not') walk(x.c);
    else x.c.forEach(walk);
  };
  walk(c);
  return out;
}

/** Valor de `who` no jogo; `asAway` = o time dono do jogo é o visitante da aposta. */
function valueOf(g: GameRec, stat: Stat, per: Per, who: Who, asAway: boolean): number | undefined {
  const x = isWin(per) ? winCount(g, stat, per) : g.v[`${stat}:${per}`];
  if (!x) return undefined;
  const [h, a] = asAway ? [x[1], x[0]] : x;
  return who === 'h' ? h : who === 'a' ? a : who === 'sum' ? h + a : h - a;
}

/** Número que a condição simples compara (`asAway` = o dono do jogo é o visitante da aposta). */
export function condValue(c: Extract<Cond, { k: 'cmp' }>, g: GameRec, asAway = false): number | undefined {
  return valueOf(g, c.stat, c.per, c.who, asAway);
}

/** Lances do time e do adversário dentro da janela (minuto do Sofascore: o "15'" é de 14:00 a 14:59). */
function winCount(g: GameRec, stat: Stat, per: Win): [number, number] | undefined {
  const list = g.tl?.[stat];
  if (!list) return undefined;
  const [a, b] = winOf(per);
  const out: [number, number] = [0, 0];
  for (const [t, side] of list) if (t > a && t <= b) out[side]++;
  return out;
}

/** A condição bateu no jogo? `undefined` = o jogo não tem o número. */
export function check(c: Cond, g: GameRec, asAway = false): boolean | undefined {
  if (c.k === 'cmp') {
    const v = valueOf(g, c.stat, c.per, c.who, asAway);
    if (v === undefined) return undefined;
    return c.op === 'gt' ? v > c.v : c.op === 'lt' ? v < c.v : v === c.v;
  }
  if (c.k === 'not') {
    const r = check(c.c, g, asAway);
    return r === undefined ? undefined : !r;
  }
  const rs = c.c.map((x) => check(x, g, asAway));
  if (c.k === 'and') return rs.includes(false) ? false : rs.includes(undefined) ? undefined : true;
  return rs.includes(true) ? true : rs.includes(undefined) ? undefined : false;
}

/** Quantos jogos bateram (e quantos tinham o número). */
export function count(c: Cond, games: GameRec[], asAway = false): { k: number; n: number } {
  let k = 0;
  let n = 0;
  for (const g of games) {
    const r = check(c, g, asAway);
    if (r === undefined) continue;
    n++;
    if (r) k++;
  }
  return { k, n };
}

/** Média do número da condição simples (para a nota: "média 4,2 chutes a gol"). */
export function average(c: Cond, games: GameRec[], asAway = false): number | null {
  if (c.k !== 'cmp' || c.who === 'diff') return null;
  const vs = games.map((g) => valueOf(g, c.stat, c.per, c.who, asAway)).filter((v): v is number => v !== undefined);
  return vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : null;
}
