import { isSport } from '../core/sports.js';
import type { Game } from '../types.js';

/** Tokens genéricos que as casas adicionam/omitem livremente. */
const STOPWORDS = new Set(['team', 'esports', 'esport', 'gaming', 'clan', 'club', 'the', 'org', 'gg']);

/** Tokens que distinguem equipes diferentes da mesma organização (T1 x T1 Academy). */
const DISTINGUISHING = new Set([
  'academy', 'youth', 'junior', 'jr', 'female', 'fe', 'women', 'ladies', 'young', 'challengers', 'ii', 'b',
]);

/** Nome normalizado (sem stopwords) ou forma compacta -> identificador canônico. */
const ALIASES: Record<string, string> = {
  'natus vincere': 'navi', navi: 'navi', natusvincere: 'navi',
  'ninjas in pyjamas': 'nip', nip: 'nip',
  mousesports: 'mouz', mouz: 'mouz',
  'gen g': 'geng', geng: 'geng',
  bilibili: 'blg', blg: 'blg',
  top: 'tes', tes: 'tes',
  weibo: 'wbg', wbg: 'wbg',
  jd: 'jdg', jdg: 'jdg', 'jingdong': 'jdg',
  cloud9: 'c9', 'cloud 9': 'c9', c9: 'c9',
  'virtus pro': 'vp', virtuspro: 'vp', vp: 'vp',
  'evil geniuses': 'eg', eg: 'eg',
  'royal never give up': 'rng', rng: 'rng',
  '100 thieves': '100t', '100t': '100t',
  'paper rex': 'prx', prx: 'prx',
  betboom: 'bb', bb: 'bb',
  complexity: 'col', col: 'col',
  gamerlegion: 'gl', gl: 'gl',
  'sk telecom t1': 't1', skt: 't1', 'skt t1': 't1',
  'dplus kia': 'dk', dplus: 'dk', dk: 'dk', 'damwon kia': 'dk',
  'kt rolster': 'kt', kt: 'kt',
  'hanwha life': 'hle', hle: 'hle',
  'mongolz': 'mongolz',
  'eternal fire': 'ef',
  'fnatic': 'fnc', fnc: 'fnc',
  'team liquid': 'liquid', liquid: 'liquid', tl: 'liquid',
  'nrg': 'nrg',
  'karmine corp': 'kc', kc: 'kc', 'karmine': 'kc',
  'team heretics': 'heretics', heretics: 'heretics', th: 'heretics',
  'leviatan': 'lev', lev: 'lev',
  'loud': 'loud',
  'furia': 'furia',
  'mibr': 'mibr',
};

/** Esportes tradicionais: siglas de clube que as casas põem ou tiram (FC Barcelona = Barcelona). */
const SPORT_STOPWORDS = new Set([
  'fc', 'cf', 'sc', 'ac', 'afc', 'cfc', 'cd', 'ca', 'club', 'de', 'del', 'la', 'futbol', 'football', 'calcio',
  'ssc', 'as', 'sv', 'fk', 'sk', 'bk', 'if', 'ik', 'rc', 'rcd', 'ud', 'sd', 'us', 'ac', 'vfb', 'vfl', 'tsg', 'the',
]);

/** Abreviações expandidas antes de comparar (Man Utd = Manchester United, LA Lakers = Los Angeles Lakers). */
const SPORT_EXPAND: Record<string, string> = {
  utd: 'united',
  man: 'manchester',
  la: 'los angeles',
  ny: 'new york',
  st: 'saint',
  munchen: 'munich',
  koln: 'cologne',
  psg: 'paris saint germain',
  okc: 'oklahoma city',
};

/** Equipes diferentes do mesmo clube (sub-21, feminino, reservas). */
const SPORT_DISTINGUISHING = new Set([...DISTINGUISHING, 'w', 'reserves', 'reserve', 'castilla', 'u17', 'u18', 'u19', 'u20', 'u21', 'u23']);

export function stripDiacritics(s: string): string {
  return s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

/** Minúsculas, sem acentos/pontuação, sem stopwords e sem sufixos de região/tag entre parênteses. */
export function normalizeTeam(name: string): string {
  const base = stripDiacritics(name)
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const tokens = base.split(/\s+/).filter(Boolean);
  const filtered = tokens.filter((t) => !STOPWORDS.has(t));
  return (filtered.length ? filtered : tokens).join(' ');
}

/** Nome de time de esporte tradicional: expande abreviações e tira siglas de clube. */
export function normalizeSportTeam(name: string): string {
  const base = stripDiacritics(name)
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  // `la` só é Los Angeles antes de outro nome (LA Lakers); sozinho/no fim é artigo (Real Sociedad de la...).
  const raw = base.split(/\s+/).filter(Boolean);
  const expanded = raw.flatMap((t, i) => {
    if (t === 'la' && i !== 0) return [t];
    if (t === 'man' && !['utd', 'united', 'city'].includes(raw[i + 1] ?? '')) return [t];
    return (SPORT_EXPAND[t] ?? t).split(' ');
  });
  const filtered = expanded.filter((t) => !SPORT_STOPWORDS.has(t));
  return (filtered.length ? filtered : expanded).join(' ');
}

export function canonicalTeam(name: string): string {
  const n = normalizeTeam(name);
  const compact = n.replace(/ /g, '');
  return ALIASES[n] ?? ALIASES[compact] ?? compact;
}

/** Linhas da tabela do Levenshtein, reaproveitadas: a conta roda milhões de vezes e não aloca nada. */
let rowPrev = new Int32Array(64);
let rowCurr = new Int32Array(64);

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const m = b.length;
  if (rowPrev.length <= m) {
    rowPrev = new Int32Array(m + 33);
    rowCurr = new Int32Array(m + 33);
  }
  let prev = rowPrev;
  let curr = rowCurr;
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1);
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const t = prev;
    prev = curr;
    curr = t;
  }
  return prev[m];
}

export function levenshteinRatio(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 1 : 1 - levenshtein(a, b) / max;
}

export type Mode = 'esports' | 'sport' | 'tennis';

/** Esportes individuais: nomes de pessoas ("Fury, Tyson" = "Tyson Fury"), comparados como no tênis. */
const isPlayerGame = (game?: Game): boolean => game === 'tennis' || game === 'boxing' || game === 'mma';

export const modeOf = (game?: Game): Mode => (isPlayerGame(game) ? 'tennis' : game && isSport(game) ? 'sport' : 'esports');

/**
 * Nome de time pronto para comparar. Nomes que normalizam igual ("FC Barcelona", "Barcelona")
 * dividem o mesmo `id`, e a similaridade é guardada por par de `id`: o mesmo par de times aparece
 * em dezenas de pares de casas e a cada repareamento.
 */
export interface PreparedTeam {
  readonly id: number;
  readonly mode: Mode;
  /** Nome original (tênis compara sobrenome e inicial do nome como veio). */
  readonly raw: string;
  readonly n: string;
  readonly c: string;
  /** Palavras do nome normalizado, sem repetição */
  readonly tokens: readonly string[];
  readonly set: ReadonlySet<string>;
  /** Palavras que separam equipes da mesma organização (academy, u21, women...) */
  readonly dist: readonly string[];
  readonly initials: string;
}

/** Nome cru -> preparado, por modo. Os ids nunca se repetem, então limpar estes mapas nunca troca um resultado. */
const preparedCache: Record<Mode, Map<string, PreparedTeam>> = { esports: new Map(), sport: new Map(), tennis: new Map() };
const internIds = new Map<string, number>();
let nextId = 1;

export function prepareName(name: string, mode: Mode): PreparedTeam {
  const cache = preparedCache[mode];
  let p = cache.get(name);
  if (p) return p;
  let n: string;
  let c: string;
  let distinguishing: ReadonlySet<string>;
  if (mode === 'esports') {
    n = normalizeTeam(name);
    const compact = n.replace(/ /g, '');
    c = ALIASES[n] ?? ALIASES[compact] ?? compact;
    distinguishing = DISTINGUISHING;
  } else {
    n = mode === 'sport' ? normalizeSportTeam(name) : name;
    c = n.replace(/ /g, '');
    distinguishing = SPORT_DISTINGUISHING;
  }
  // Tênis compara o nome como veio (playerSimilarity); os outros, só o normalizado.
  const internKey = `${mode}\u0000${mode === 'tennis' ? name : n}`;
  let id = internIds.get(internKey);
  if (id === undefined) {
    if (internIds.size > 500_000) internIds.clear();
    internIds.set(internKey, (id = nextId++));
  }
  const set = new Set(n.split(' '));
  const tokens = [...set];
  p = {
    id,
    mode,
    raw: name,
    n,
    c,
    tokens,
    set,
    dist: tokens.filter((t) => distinguishing.has(t)),
    initials: n
      .split(' ')
      .filter(Boolean)
      .map((t) => t[0])
      .join(''),
  };
  if (cache.size > 100_000) cache.clear();
  cache.set(name, p);
  return p;
}

/** Nome preparado para o jogo (`game` escolhe as regras: eSports, esporte tradicional ou tênis). */
export const prepareTeam = (name: string, game?: Game): PreparedTeam => prepareName(name, modeOf(game));

/**
 * Similaridade por par de ids (o menor primeiro: a conta é simétrica), em duas gerações: quando a
 * nova enche, a velha sai e os pares ainda em uso voltam para a nova. Limpar tudo de uma vez, com
 * milhões de pares entre dezenas de casas, fazia o cache esvaziar a cada repareamento.
 */
const SIM_GENERATION = 400_000;
let simNew = new Map<number, Map<number, number>>();
let simOld = new Map<number, Map<number, number>>();
let simCount = 0;

/** Similaridade 0..1 entre dois nomes já preparados no mesmo modo. */
export function preparedSimilarity(a: PreparedTeam, b: PreparedTeam): number {
  if (a.id === b.id && a.mode !== 'tennis') return 1;
  const lo = a.id < b.id ? a : b;
  const hi = lo === a ? b : a;
  let row = simNew.get(lo.id);
  const hit = row?.get(hi.id);
  if (hit !== undefined) return hit;
  const old = simOld.get(lo.id)?.get(hi.id);
  const value = old ?? (lo.mode === 'tennis' ? playerSimilarity(lo.raw, hi.raw) : computeSimilarity(lo, hi));
  if (simCount >= SIM_GENERATION) {
    simOld = simNew;
    simNew = new Map();
    simCount = 0;
    row = undefined;
  }
  if (!row) simNew.set(lo.id, (row = new Map()));
  row.set(hi.id, value);
  simCount++;
  return value;
}

/**
 * Similaridade 0..1 entre dois nomes de time. `game` liga as regras de esportes tradicionais
 * (siglas de clube, abreviações; no tênis, sobrenome + inicial); sem ele, regras de eSports.
 */
export function teamSimilarity(a: string, b: string, game?: Game): number {
  const mode = modeOf(game);
  return preparedSimilarity(prepareName(a, mode), prepareName(b, mode));
}

function computeSimilarity(a: PreparedTeam, b: PreparedTeam): number {
  for (const t of a.dist) if (!b.set.has(t)) return 0.4;
  for (const t of b.dist) if (!a.set.has(t)) return 0.4;

  const ca = a.c;
  const cb = b.c;
  if (ca === cb) return 1;

  let score = levenshteinRatio(ca, cb);

  const short = ca.length <= cb.length ? ca : cb;
  const long = short === ca ? cb : ca;
  if (short.length >= 3 && long.includes(short)) score = Math.max(score, 0.88);

  let inter = 0;
  for (const t of a.tokens) if (b.set.has(t)) inter++;
  const union = a.tokens.length + b.tokens.length - inter;
  if (union) score = Math.max(score, inter / union);

  if ((a.initials.length >= 2 && a.initials === cb) || (b.initials.length >= 2 && b.initials === ca)) return Math.max(score, 0.9);

  // Clubes da mesma cidade/organização (Manchester United x City, Real Madrid x Sociedad): cada
  // lado tem uma palavra própria que não é só outra grafia da do outro lado.
  if (a.mode === 'sport' && hasUnmatched(a, b) && hasUnmatched(b, a)) return Math.min(score, 0.6);
  return score;
}

/** `a` tem palavra que `b` não tem e que não é só outra grafia (Olympiakos ~ Olympiacos) de uma palavra só de `b`. */
function hasUnmatched(a: PreparedTeam, b: PreparedTeam): boolean {
  outer: for (const x of a.tokens) {
    if (b.set.has(x)) continue;
    for (const y of b.tokens) {
      if (!a.set.has(y) && similarWord(x, y)) continue outer;
    }
    return true;
  }
  return false;
}

/** Grafias da mesma palavra (Levenshtein >= 0.75). A distância nunca é menor que a diferença de tamanho. */
function similarWord(x: string, y: string): boolean {
  const max = Math.max(x.length, y.length);
  if (Math.abs(x.length - y.length) > max * 0.25) return false;
  return levenshteinRatio(x, y) >= 0.75;
}

/**
 * Chaves de pré-filtro de um jogo de esporte tradicional: prefixo (4 letras) de cada palavra
 * relevante dos dois times. Dois nomes do mesmo time quase sempre compartilham uma delas
 * (sobrenome do tenista, nome da cidade/clube), então o matcher só compara quem compartilha.
 */
export function sportKeys(names: string[], game: Game): string[] {
  const words =
    isPlayerGame(game)
      ? names.flatMap((n) => n.split(/\s*[/&]\s*/).flatMap((p) => parsePlayer(p).surname.split(' ')))
      : names.flatMap((n) => normalizeSportTeam(n).split(' '));
  return [...new Set(words.filter((w) => w.length >= 3).map((w) => w.slice(0, 4)))];
}

interface Player {
  surname: string;
  initial?: string;
}

/**
 * Nome de tenista nas formas "Jannik Sinner", "Sinner J.", "J. Sinner" e "Sinner, Jannik".
 * Sobrenome composto ("Alex de Minaur", "De Minaur A.") fica com todas as palavras.
 */
export function parsePlayer(name: string): Player {
  const raw = stripDiacritics(name).toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').trim();
  const clean = (s: string) => s.replace(/[^a-z\s-]/g, ' ').replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  if (raw.includes(',')) {
    const [last, first] = raw.split(',', 2);
    return { surname: clean(last).join(' '), initial: clean(first)[0]?.[0] };
  }
  const tokens = clean(raw.replace(/\./g, ' . '));
  const words = tokens.filter((t) => t !== '.');
  if (words.length < 2) return { surname: words.join(' ') };
  // "Sinner J." / "De Minaur A.": inicial no fim.
  if (words[words.length - 1].length === 1) return { surname: words.slice(0, -1).join(' '), initial: words[words.length - 1] };
  // "J. Sinner": inicial no começo.
  if (words[0].length === 1) return { surname: words.slice(1).join(' '), initial: words[0] };
  return { surname: words.slice(1).join(' '), initial: words[0][0] };
}

/** Um sobrenome contém o outro em palavras inteiras no fim ("de minaur" ~ "minaur"). */
const surnameMatch = (a: string, b: string): boolean => {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.endsWith(` ${short}`) || long.startsWith(`${short} `);
};

function singlePlayer(a: string, b: string): number {
  const pa = parsePlayer(a);
  const pb = parsePlayer(b);
  if (!pa.surname || !pb.surname) return 0;
  const sameInitial = !pa.initial || !pb.initial || pa.initial === pb.initial;
  if (surnameMatch(pa.surname, pb.surname)) return sameInitial ? 1 : 0.4;
  // Grafias diferentes do sobrenome (transliteração): só com a inicial igual.
  const ratio = levenshteinRatio(pa.surname.replace(/ /g, ''), pb.surname.replace(/ /g, ''));
  return sameInitial ? ratio : Math.min(ratio, 0.4);
}

/** Tênis: simples por sobrenome + inicial; duplas ("A / B") pela melhor combinação das duplas. */
function playerSimilarity(a: string, b: string): number {
  const split = (s: string) => s.split(/\s*[/&]\s*/).filter(Boolean);
  const sa = split(a);
  const sb = split(b);
  if (sa.length !== sb.length) return 0;
  if (sa.length !== 2) return singlePlayer(a, b);
  const straight = Math.min(singlePlayer(sa[0], sb[0]), singlePlayer(sa[1], sb[1]));
  const crossed = Math.min(singlePlayer(sa[0], sb[1]), singlePlayer(sa[1], sb[0]));
  return Math.max(straight, crossed);
}

export function detectGame(...hints: Array<string | undefined | null>): Game {
  const s = hints.filter(Boolean).join(' ').toLowerCase();
  if (/counter[- ]?strike|\bcs ?(2|go)\b|\bcs:/.test(s)) return 'cs2';
  if (/dota/.test(s)) return 'dota2';
  if (/league[- ]of[- ]legends|\blol\b/.test(s)) return 'lol';
  if (/valorant/.test(s)) return 'valorant';
  if (/rainbow|\br6\b|siege/.test(s)) return 'r6';
  if (/overwatch/.test(s)) return 'overwatch';
  if (/rocket[- ]league/.test(s)) return 'rl';
  if (/call[- ]of[- ]duty|\bcod\b/.test(s)) return 'cod';
  if (/starcraft/.test(s)) return 'sc2';
  if (/mobile[- ]legends|\bmlbb\b/.test(s)) return 'mlbb';
  if (/honor[- ]of[- ]kings|king[- ]of[- ]glory|king[- ]pro[- ]league|\bhok\b|\bkpl\b/.test(s)) return 'hok';
  if (/arena[- ]of[- ](valor|glory)|\baov\b/.test(s)) return 'aov';
  return 'other';
}

export function gamesCompatible(a: Game, b: Game): boolean {
  return a === b || a === 'other' || b === 'other';
}
