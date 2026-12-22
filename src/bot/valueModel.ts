/**
 * Modelo de valor das aumentadas: decide se a odd aumentada paga mais do que a aposta vale.
 *
 *  1. Mercado: a odd normal sem a margem da casa. Prop de jogador só tem o lado "mais" na escada de
 *     linhas; a margem sai do mercado de dois lados do mesmo jogador (medida: ~10%), não de um chute.
 *  2. Outras casas: nos mercados de time, a chance justa do mesmo mercado nas casas pareadas.
 *  3. Histórico: ajusta a chance com peso limitado (o mercado já conhece as estatísticas). Nos
 *     jogadores os jogos recentes pesam mais (`recentChance`).
 *  4. Decisão: ganho esperado = chance × odd − 1, com folga maior quando falta informação. O histórico
 *     nunca cria valor sozinho: sem ele, a odd também precisa pagar.
 */
import type { EventDetails } from './altenarBet.js';
import { isPlayerSelection } from './playerStats.js';

/** Como a chance do mercado foi obtida: dois lados do mercado, margem medida no jogador, margem suposta. */
export type Quality = 'justa' | 'medida' | 'estimada';

/** O que entrou na conta (salvo com a análise, para refazer na hora da aposta e calibrar depois). */
export interface Signals {
  market: number;
  quality: Quality;
  hist: number | null;
  histGames: number;
  /** Chance justa nas outras casas (mediana) e quantas */
  books: number | null;
  booksN: number;
}

/**
 * Ganho esperado mínimo (%) para o bot apostar sozinho. É do modelo, não do usuário. Em 2026-12-22,
 * nas 56 apostas únicas resolvidas, o modelo estava otimista demais: com 5% ele previa 78% e bateram
 * 49% (39 apostas); com 15% previa 82% e bateram 63% (16). A folga alta cobre parte desse erro, mas
 * nenhum mínimo deu lucro na amostra: recalibrar com mais resultados.
 */
export const MIN_EV = 15;
/** Folga extra (pontos de %) quando a margem é suposta e quando não há histórico. */
const EXTRA_ESTIMATED = 3;
const EXTRA_NO_HISTORY = 3;
/** Azarão fica de fora: nas resolvidas, o que o mercado dava 39% bateu 14%. */
export const MIN_CHANCE = 0.55;
/** Menos jogos que isto não contam como histórico. */
const MIN_HIST_GAMES = 10;
/** Outras casas a mais que isto do preço da casa: provavelmente é outro mercado (pareamento errado). */
const MAX_BOOKS_GAP = 0.15;

/** Margem suposta sem nada para medir: props em linha e mercados de uma odd só (marcador é mais caro). */
const LINE_MARGIN = 1.1;
const SINGLE_MARGIN = 1.15;

const clamp = (p: number) => Math.min(0.97, Math.max(0.03, p));
const logit = (p: number) => Math.log(clamp(p) / (1 - clamp(p)));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2;
};

/**
 * Chance justa a partir das odds do mercado (a primeira é a da aposta). A margem sai por igual; no
 * azarão usa também o método da potência e fica com a menor (a casa cobra mais margem dele).
 */
export function fairFromPrices(prices: number[]): number {
  const inv = prices.map((o) => 1 / o);
  const p = inv[0]! / inv.reduce((a, v) => a + v, 0);
  if (p >= 0.5) return p;
  let lo = 1;
  let hi = 3;
  for (let i = 0; i < 40; i++) {
    const k = (lo + hi) / 2;
    if (inv.reduce((a, v) => a + v ** k, 0) > 1) lo = k;
    else hi = k;
  }
  return Math.min(p, inv[0]! ** lo);
}

const idsOf = (m: { oddIds?: number[]; desktopOddIds?: number[][]; mobileOddIds?: number[][] }) => [...(m.oddIds ?? []), ...(m.desktopOddIds ?? []).flat(), ...(m.mobileOddIds ?? []).flat()];
const PROP = /^(.*\([A-Z0-9]{2,4}\))\s+(mais|menos)(?: de)?\s+(\d+(?:[.,]\d+)?)$/i;
const statOf = (market: string) => market.replace(/Mais de\/Menos de/i, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Chance de uma odd sem o outro lado: margem do mercado de dois lados do mesmo jogador, se houver. */
export function singleChance(d: EventDetails, odd: { price: number; name: string }, market: string): { p: number; quality: Quality } {
  const me = PROP.exec(odd.name.trim());
  if (!me) return { p: 1 / odd.price / SINGLE_MARGIN, quality: 'estimada' };
  const mine = (d.odds ?? []).filter((o) => o.name.startsWith(me[1]!) && o.price > 1 && !(o.oddStatus ?? 0));
  const byId = new Map(mine.map((o) => [o.id, o]));
  const same: number[] = [];
  const any: number[] = [];
  for (const m of [...(d.markets ?? []), ...(d.childMarkets ?? [])]) {
    const lines = new Map<string, { mais?: number; menos?: number }>();
    for (const id of new Set(idsOf(m))) {
      const o = byId.get(id);
      const x = o && PROP.exec(o.name.trim());
      if (!o || !x || x[1] !== me[1]) continue;
      const line = lines.get(x[3]!) ?? {};
      line[x[2]!.toLowerCase() as 'mais' | 'menos'] = o.price;
      lines.set(x[3]!, line);
    }
    for (const [line, v] of lines) {
      if (!v.mais || !v.menos) continue;
      const book = 1 / v.mais + 1 / v.menos;
      if (book < 1 || book > 1.25) continue;
      any.push(book);
      if (statOf(m.name) !== statOf(market)) continue;
      // Mesma linha com os dois lados: a chance justa direta.
      if (line === me[3]) return { p: fairFromPrices(me[2]!.toLowerCase() === 'mais' ? [v.mais, v.menos] : [v.menos, v.mais]), quality: 'justa' };
      same.push(book);
    }
  }
  const from = same.length ? same : any;
  return from.length ? { p: 1 / odd.price / median(from), quality: 'medida' } : { p: 1 / odd.price / LINE_MARGIN, quality: 'estimada' };
}

/**
 * Chance de passar da linha pelos jogos do jogador (mais recente primeiro): distribuição de contagem
 * (binomial negativa) com média e variância que dão metade do peso a cada 8 jogos para trás, e 10%
 * mais perto de 50%. Em 37 mil casos da NBA (2025-26) errou menos que contar "bateu X de 20", que
 * diz 98% quando o real é 89%.
 */
export function recentChance(values: number[], line: number, over: boolean): number {
  const v = values.slice(0, 20);
  if (v.length < 2) return 0.5;
  let w = 0;
  let mean = 0;
  v.forEach((x, i) => {
    const k = 0.5 ** (i / 8);
    w += k;
    mean += k * x;
  });
  mean = Math.max(0.05, mean / w);
  const variance = (v.reduce((a, x, i) => a + 0.5 ** (i / 8) * (x - mean) ** 2, 0) / w) * (v.length / (v.length - 1));
  // P(X <= top)
  const top = over ? Math.floor(line) : Math.ceil(line) - 1;
  let cdf = 0;
  if (variance <= mean * 1.02) {
    let term = Math.exp(-mean);
    for (let k = 0; k <= top; k++) {
      cdf += term;
      term *= mean / (k + 1);
    }
  } else {
    const r = (mean * mean) / (variance - mean);
    const q = r / (r + mean);
    let term = q ** r;
    for (let k = 0; k <= top; k++) {
      cdf += term;
      term *= ((k + r) / (k + 1)) * (1 - q);
    }
  }
  return sigmoid(0.9 * logit(over ? 1 - cdf : cdf));
}

/** Chance só pelas odds: a casa e, quando há, as outras casas (até 3 contam, cada uma como a casa). */
function priceChance(s: Signals): number {
  if (s.books == null || !s.booksN || Math.abs(s.books - s.market) > MAX_BOOKS_GAP) return s.market;
  const own = s.quality === 'estimada' ? 0.5 : 1;
  const others = Math.min(3, s.booksN);
  return sigmoid((own * logit(s.market) + others * logit(s.books)) / (own + others));
}

const hasHistory = (s: Signals) => s.hist != null && s.histGames >= MIN_HIST_GAMES;

/** Chance final: odds ajustadas pelo histórico (peso 0,23 com 10 jogos e 0,30 com 20). */
export function chanceOf(s: Signals): number {
  const p = priceChance(s);
  if (!hasHistory(s)) return p;
  const w = (0.45 * s.histGames) / (s.histGames + 10);
  return sigmoid((1 - w) * logit(p) + w * logit(s.hist!));
}

export interface ValueModel {
  signals?: Signals | null;
  form?: { player?: { name: string; out?: boolean } } | null;
}

const pc = (v: number) => `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

/**
 * Por que o bot não pega a aumentada (null = pega). `marketNow` é a chance do mercado lida na hora
 * da aposta: se a odd normal subiu desde a análise, o valor pode ter sumido.
 */
export function valueReject(b: { odds: number; selection: string }, m: ValueModel | undefined, marketNow?: { p: number; quality: Quality } | null, minEv = MIN_EV): string | null {
  if (m?.form?.player?.out) return `modelo: ${m.form.player.name} está fora do jogo (desfalque)`;
  if (!m) return 'modelo ainda analisando';
  if (!m.signals) return 'modelo: sem a odd normal para comparar';
  const s: Signals = marketNow ? { ...m.signals, market: marketNow.p, quality: marketNow.quality } : m.signals;
  // Jogador cujo histórico não foi lido como de jogador: o número é de outra coisa.
  if (isPlayerSelection(b.selection) && !m.form?.player) s.hist = null;
  const p = chanceOf(s);
  if (p < MIN_CHANCE) return `modelo: chance de ${pc(p)}, abaixo do mínimo de ${pc(MIN_CHANCE)}`;
  if (b.odds * priceChance(s) <= 1) return `modelo: a odd não paga a chance do mercado (${pc(priceChance(s))}, precisa passar de ${(1 / priceChance(s)).toFixed(2)})`;
  const need = minEv + (s.quality === 'estimada' ? EXTRA_ESTIMATED : 0) + (hasHistory(s) ? 0 : EXTRA_NO_HISTORY);
  const ev = (p * b.odds - 1) * 100;
  if (ev < need - 1e-9) return `modelo: valor de ${ev.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% (chance de ${pc(p)}), abaixo do mínimo de ${need}%`;
  return null;
}
