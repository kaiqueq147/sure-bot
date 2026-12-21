/**
 * Histórico de jogador para as aumentadas de props (rebotes do Jokic, gol do Wirtz...).
 *
 * Fonte: API pública da ESPN, sem chave:
 *  - busca: `site.web.api.espn.com/apis/search/v2?query=<nome>&type=player` (id no `uid`, `~a:<id>`)
 *  - jogo a jogo: `.../apis/common/v3/sports/<esporte>/<liga>/athletes/<id>/gamelog`
 *    NBA: MIN, REB, AST, PTS, 3PT ("3-7")... · futebol: G, A, SHOT, SOG.
 *
 * Conta em quantos dos últimos jogos (até 20) o jogador passou da linha.
 */

import { recentChance } from './valueModel.js';

export const ESPN_SEARCH = 'https://site.web.api.espn.com/apis/search/v2';
export const ESPN_COMMON = 'https://site.web.api.espn.com/apis/common/v3/sports';

export type PlayerStat = 'pts' | 'reb' | 'ast' | '3pm' | 'stl' | 'blk' | 'pra' | 'pr' | 'pa' | 'ra' | 'g' | 'ga' | 'shots' | 'sog' | 'saves';

export interface PlayerPick {
  sport: 'basketball' | 'soccer';
  player: string;
  /** Sigla do time na casa (DEN, LIV...), quando vem */
  team?: string;
  stat: PlayerStat;
  line: number;
  over: boolean;
}

export const STAT_LABEL: Record<PlayerStat, string> = {
  pts: 'pontos',
  reb: 'rebotes',
  ast: 'assistências',
  '3pm': 'cestas de 3',
  stl: 'roubos de bola',
  blk: 'tocos',
  pra: 'pontos + rebotes + assistências',
  pr: 'pontos + rebotes',
  pa: 'pontos + assistências',
  ra: 'rebotes + assistências',
  g: 'gols',
  ga: 'gols + assistências',
  shots: 'chutes',
  sog: 'chutes no gol',
  saves: 'defesas',
};

const num = (s: string) => Number(s.replace(',', '.'));
const clean = (s: string) => s.replace(/\s+·\s+.*$/, '').trim();
const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ı/g, 'i').replace(/[øœ]/g, 'o').replace(/ł/g, 'l').replace(/ß/g, 'ss').replace(/đ/g, 'd').replace(/æ/g, 'ae')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "Mais de 0,5" / "mais 9,5" / "Menos de 2.5" -> linha e lado */
function overUnder(s: string): { over: boolean; line: number } | null {
  const m = /\b(mais|menos|over|under)( de)? ([\d]+(?:[.,]\d+)?)\s*$/i.exec(s.trim());
  return m ? { over: /^(mais|over)$/i.test(m[1]!), line: num(m[3]!) } : null;
}

/**
 * Seleção no formato de jogador da Altenar ("Isaiah Joe (DET) mais 1,5"). Se o mercado não for lido
 * como prop, a aposta fica sem histórico: nunca pode virar total do jogo (dava 98% falso).
 */
export const isPlayerSelection = (selection: string): boolean => /^[^+:]+\([A-Z0-9]{2,4}\)\s+(mais|menos|over|under)\b/i.test(selection.trim());

function basketStat(market: string): PlayerStat | null {
  const m = norm(market);
  // Siglas da Altenar: "Reb.-Ast", "Pts.-Reb.-Ast", "Pts.+Reb.", "Pts.-Ast", "Reb.", "Ast.", "Pts."
  const ab = m.replace(/\b(incluindo|incl|prorrogacao|do jogador|jogador)\b.*$/, '').trim();
  if (/^(pts|pontos) (reb|rebotes) (ast|assist|assistencias)$/.test(ab)) return 'pra';
  if (/^(pts|pontos) (reb|rebotes)$/.test(ab)) return 'pr';
  if (/^(pts|pontos) (ast|assist|assistencias)$/.test(ab)) return 'pa';
  if (/^(reb|rebotes) (ast|assist|assistencias)$/.test(ab)) return 'ra';
  if (/^reb$/.test(ab)) return 'reb';
  if (/^(ast|assist)$/.test(ab)) return 'ast';
  if (/^pts$/.test(ab)) return 'pts';
  if (/^(3pt|3pts|3 pt|3 pts|tri|triplos)( (conseguidos|convertidos|feitos))?$/.test(ab)) return '3pm';
  if (/^pontos rebotes (e )?assistencias/.test(m)) return 'pra';
  if (/^pontos (e )?rebotes/.test(m)) return 'pr';
  if (/^pontos (e )?assistencias/.test(m)) return 'pa';
  if (/^rebotes (e )?assistencias/.test(m)) return 'ra';
  if (/^(cestas de 3|arremessos de 3|3 pontos|triplos|cestas de tres)/.test(m)) return '3pm';
  if (/^rebotes/.test(m)) return 'reb';
  if (/^assistencias/.test(m)) return 'ast';
  if (/^roubos/.test(m)) return 'stl';
  if (/^(tocos|bloqueios)/.test(m)) return 'blk';
  if (/^pontos/.test(m)) return 'pts';
  return null;
}

/**
 * Aposta de jogador a partir do mercado e da seleção da Altenar. `null` se não for prop de jogador
 * que dá para conferir (primeiro marcador, cartão, jogador de outro esporte...).
 */
export function parsePlayerPick(marketRaw: string, selection: string, sport?: string | null): PlayerPick | null {
  const market = clean(marketRaw);
  const sp = norm(sport ?? '');
  // Basquete: mercado "Rebotes (incluindo Prorrogação)", seleção "Nikola Jokic (DEN) mais 9,5"
  const stat = basketStat(market);
  if (stat && (!sp || /basquete|basketball|nba/.test(sp))) {
    const m = /^(.+?)\s*\(([A-Z0-9]{2,4})\)\s+/.exec(selection.trim());
    const ou = overUnder(selection);
    if (m && ou) return { sport: 'basketball', player: m[1]!.trim(), team: m[2], stat, ...ou };
  }
  // fut365: mercado "Pontos do jogador (incluindo Prorrogação) Luka Doncic 34.5", seleção "Luka Doncic Mais de 34.5"
  const fj = /^(.+?) do jogador(?:\s*\([^)]*\))?\s+(.+?)\s+\d+(?:[.,]\d+)?$/i.exec(market);
  if (fj && (!sp || /basquete|basketball|nba/.test(sp))) {
    const st = basketStat(fj[1]!);
    const ou = overUnder(selection);
    if (st && ou) return { sport: 'basketball', player: fj[2]!.trim(), stat: st, ...ou };
  }
  if (sp && !/futebol|soccer|football/.test(sp)) return null;
  // Futebol
  // fut365: mercado "Marcador Michael Olise · Bayern Munich", seleção "A qualquer momento Michael Olise"
  const fm = /^Marcador\s+([^-(].+?)$/i.exec(market);
  if (fm && /qualquer momento|a qualquer|anytime/i.test(selection)) return { sport: 'soccer', player: fm[1]!.trim(), stat: 'g', line: 0.5, over: true };
  let m = /^Marcador\s*-\s*(.+?)\s*\(([A-Z0-9]{2,4})\)$/i.exec(market);
  if (m) return /qualq|qualquer|a qualquer|anytime/i.test(selection) ? { sport: 'soccer', player: m[1]!, team: m[2], stat: 'g', line: 0.5, over: true } : null;
  m = /^Jogador marcar ou dar assist[eê]ncia\s+(.+)$/i.exec(market);
  if (m) {
    const ou = overUnder(selection) ?? (/^sim$/i.test(selection) ? { over: true, line: 0.5 } : null);
    return ou ? { sport: 'soccer', player: m[1]!.replace(/\s*\([A-Z0-9]{2,4}\)$/, ''), stat: 'ga', ...ou } : null;
  }
  m = /^Chutes (a|ao|no) Gol\s*-\s*(.+?)\s*(?:\(\s*([A-Z0-9]{2,4})\s*\))?$/i.exec(market);
  if (m) {
    const ou = overUnder(selection);
    return ou ? { sport: 'soccer', player: m[2]!, team: m[3], stat: 'sog', ...ou } : null;
  }
  // Goleiro: "Total de Defesas do Goleiro (Temirlan Anarbekov) (incl. Prorrogação)" / "Defesas do goleiro - Nome (ABR)"
  m = /^(?:Total de )?Defesas(?: do goleiro)?\s*(?:\(([^)]+)\)|-\s*(.+?)(?:\s*\(([A-Z0-9]{2,4})\))?(?:\s*\(incl[^)]*\))?$)/i.exec(market);
  if (m) {
    const ou = overUnder(selection);
    const name = (m[1] ?? m[2] ?? '').trim();
    return ou && name && !/^incl/i.test(name) ? { sport: 'soccer', player: name, team: m[3], stat: 'saves', ...ou } : null;
  }
  m = /^Jogador\s*-\s*(.+?)\s*(?:\(([A-Z0-9]{2,4})\))?\s+Total de Chutes( no gol| a gol)?$/i.exec(market);
  if (m) {
    const ou = overUnder(selection);
    return ou ? { sport: 'soccer', player: m[1]!, team: m[2], stat: m[3] ? 'sog' : 'shots', ...ou } : null;
  }
  return null;
}

export interface PlayerGame {
  at: number;
  opp: string;
  home: boolean;
  value: number;
}

export interface EspnGamelog {
  filters?: Array<{ name?: string; value?: string }>;
  labels?: string[];
  events?: Record<string, { gameDate?: string; atVs?: string; opponent?: { abbreviation?: string; displayName?: string } }>;
  seasonTypes?: Array<{ displayName?: string; categories?: Array<{ events?: Array<{ eventId?: string; stats?: string[] }> }> }>;
}

/** Valor da estatística em cada jogo do gamelog (pré-temporada fica de fora), mais recente primeiro. */
export function gamelogValues(log: EspnGamelog, stat: PlayerStat): PlayerGame[] {
  const labels = (log.labels ?? []).map((l) => l.toUpperCase());
  const col = (name: string) => labels.indexOf(name);
  const read = (stats: string[], name: string): number | null => {
    const i = col(name);
    if (i < 0) return null;
    const raw = stats[i] ?? '';
    // "3-7" (feitas-tentadas): conta as feitas
    const v = Number(raw.split('-')[0]);
    return Number.isFinite(v) ? v : null;
  };
  const sum = (stats: string[], ...names: string[]) => {
    let t = 0;
    for (const n of names) {
      const v = read(stats, n);
      if (v === null) return null;
      t += v;
    }
    return t;
  };
  const cols: Record<PlayerStat, string[]> = {
    pts: ['PTS'],
    reb: ['REB'],
    ast: ['AST'],
    '3pm': ['3PT'],
    stl: ['STL'],
    blk: ['BLK'],
    pra: ['PTS', 'REB', 'AST'],
    pr: ['PTS', 'REB'],
    pa: ['PTS', 'AST'],
    ra: ['REB', 'AST'],
    g: ['G'],
    ga: ['G', 'A'],
    shots: ['SHOT'],
    sog: ['SOG'],
    saves: ['SV'],
  };
  const out = new Map<string, PlayerGame>();
  for (const st of log.seasonTypes ?? []) {
    if (/pre-?season|pré/i.test(st.displayName ?? '')) continue;
    for (const c of st.categories ?? [])
      for (const e of c.events ?? []) {
        if (!e.eventId || !e.stats) continue;
        // NBA: jogo sem minutos = não jogou
        const min = read(e.stats, 'MIN');
        if (min !== null && min <= 0) continue;
        const value = sum(e.stats, ...cols[stat]);
        const ev = log.events?.[e.eventId];
        const at = Date.parse(ev?.gameDate ?? '');
        if (value === null || !Number.isFinite(at)) continue;
        out.set(e.eventId, { at, value, home: ev?.atVs !== '@', opp: ev?.opponent?.abbreviation ?? ev?.opponent?.displayName ?? '?' });
      }
  }
  return [...out.values()].sort((a, b) => b.at - a.at);
}

export interface EspnSearch {
  results?: Array<{ type?: string; contents?: Array<{ uid?: string; displayName?: string; subtitle?: string; sport?: string; defaultLeagueSlug?: string }> }>;
}

/** Id ESPN do jogador certo na busca (mesmo esporte; no basquete, só NBA). */
export function pickAthlete(search: EspnSearch, pick: PlayerPick): { id: string; league: string; name: string } | null {
  const players = (search.results ?? []).filter((r) => r.type === 'player').flatMap((r) => r.contents ?? []);
  const want = norm(pick.player);
  const ok = players.filter((p) => (pick.sport === 'basketball' ? p.defaultLeagueSlug === 'nba' : p.sport === 'soccer'));
  // Nome igual primeiro; depois quem contém o sobrenome.
  const last = want.split(' ').pop() ?? want;
  const best = ok.find((p) => norm(p.displayName ?? '') === want) ?? ok.find((p) => norm(p.displayName ?? '').includes(last));
  const id = best?.uid && /~a:(\d+)/.exec(best.uid)?.[1];
  if (!best || !id) return null;
  return { id, league: pick.sport === 'basketball' ? 'nba' : 'all', name: best.displayName ?? pick.player };
}

export interface PlayerHistory {
  name: string;
  stat: PlayerStat;
  /** "rebotes", "gols"... (o alerta do Discord mostra sem depender deste arquivo) */
  label: string;
  line: number;
  over: boolean;
  hits: number;
  n: number;
  avg: number;
  /** Chance de bater no próximo jogo, com mais peso nos recentes (`recentChance`) */
  chance: number;
  /** Últimos 10 jogos, mais recente primeiro */
  games: PlayerGame[];
  /** Está na lista de desfalques do próximo jogo (lesão, descanso): não joga, a casa anula a aposta */
  out?: boolean;
}

/** Quantas vezes passou da linha nos últimos `max` jogos. */
export function playerHistory(name: string, pick: PlayerPick, games: PlayerGame[], max = 20): PlayerHistory {
  const g = games.slice(0, max);
  const hit = (v: number) => (pick.over ? v > pick.line : v < pick.line);
  return {
    name,
    stat: pick.stat,
    label: STAT_LABEL[pick.stat],
    line: pick.line,
    over: pick.over,
    hits: g.filter((x) => hit(x.value)).length,
    n: g.length,
    avg: g.length ? g.reduce((a, x) => a + x.value, 0) / g.length : 0,
    chance: recentChance(g.map((x) => x.value), pick.line, pick.over),
    games: g.slice(0, 10),
  };
}

// ---------------------------------------------------------------- Sofascore

/** Chaves do Sofascore de cada estatística (o Sofascore omite as que deram zero). */
const SOFA_KEYS: Record<PlayerStat, string[]> = {
  pts: ['points'],
  reb: ['rebounds'],
  ast: ['assists'],
  '3pm': ['threePointsMade'],
  stl: ['steals'],
  blk: ['blocks'],
  pra: ['points', 'rebounds', 'assists'],
  pr: ['points', 'rebounds'],
  pa: ['points', 'assists'],
  ra: ['rebounds', 'assists'],
  g: ['goals'],
  ga: ['goals', 'goalAssist'],
  shots: ['totalShots'],
  sog: ['onTargetScoringAttempt'],
  saves: ['saves'],
};

/** Jogou o jogo (minutos ou segundos em quadra). */
export const sofaPlayed = (s: Record<string, number> | null | undefined) => !!s && ((s.minutesPlayed ?? 0) > 0 || (s.secondsPlayed ?? 0) > 0);

export const sofaValue = (s: Record<string, number>, stat: PlayerStat) => SOFA_KEYS[stat].reduce((t, k) => t + (Number(s[k]) || 0), 0);

/** Basquete: o resumo do jogo (statisticsMap) já tem as estatísticas; futebol pede o jogo a jogo. */
export const sofaNeedsDetail = (pick: PlayerPick) => pick.sport === 'soccer';

export interface SofaHit {
  type: string;
  entity: { id: number; name: string; team?: { id?: number; nameCode?: string; sport?: { slug?: string } } };
}

/**
 * Jogador certo na busca do Sofascore: mesmo esporte, de preferência o time da casa (DEN, LIV).
 * `rank`: 0 nome igual, 1 um nome dentro do outro ("Rodrigo Muniz" em "Rodrigo Muniz Carvalho"),
 * 2 só o sobrenome ("Noni Madueke" para "Chukwunonso Madueke").
 */
export function pickSofaPlayer(hits: SofaHit[], pick: PlayerPick): { id: number; name: string; rank: number; teamId?: number } | null {
  const slug = pick.sport === 'basketball' ? 'basketball' : 'football';
  const players = hits.filter((h) => h.type === 'player' && h.entity.team?.sport?.slug === slug);
  const want = norm(pick.player);
  const wantWords = want.split(' ');
  const last = wantWords.at(-1) ?? want;
  const rankOf = (name: string) => {
    const n = norm(name);
    const ws = n.split(' ');
    if (n === want) return 0;
    if (ws.length >= 2 && (ws.every((w) => wantWords.includes(w)) || wantWords.every((w) => ws.includes(w)))) return 1;
    if (ws.at(-1) === last) return 2;
    return 9;
  };
  const named = players.map((p) => ({ p, r: rankOf(p.entity.name) })).filter((x) => x.r < 9);
  if (!named.length) return null;
  const best = Math.min(...named.map((x) => x.r));
  const top = named.filter((x) => x.r === best);
  const hit = top.find((x) => pick.team && x.p.entity.team?.nameCode === pick.team) ?? top[0]!;
  return { id: hit.p.entity.id, name: hit.p.entity.name, rank: best, teamId: hit.p.entity.team?.id };
}
