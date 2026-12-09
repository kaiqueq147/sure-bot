import { EventEmitter } from 'node:events';
import { createLogger, sleep } from '../core/logger.js';
import type { BookId, Game, Source, SourceStatus } from '../types.js';
import { cdpUp, connectBrowser, pageFor, type Browser, type Page } from './cdpBrowser.js';
import { STAKE_SPORTS, STAKE_TRAD_SPORTS, type StakeTransport } from './stake.js';

/*
 * Odds aumentadas da Stake ("Turbinadas", promoções ENHANCED_PRICE).
 *
 * A API da Stake é protegida pelo Kasada. No modo padrão (`STAKE_BOOSTS_FEED=http`) as consultas
 * saem por HTTP puro com fingerprint de navegador (impit), sem abrir navegador e sem login — a
 * lista de promoções é pública. No modo `browser`, abre um navegador (Edge) com perfil próprio e
 * faz as MESMAS consultas de dentro da página. Nenhum dos modos clica em nada.
 */

// ------------------------------------------------------------------ dados da API

export interface StakePromoSpecifier {
  outcome?: { id: string; extId: string; name: string } | null;
  market?: { id: string; extId?: string; templateExtId?: string; specifiers?: string; name?: string } | null;
  data?: { __typename?: string; id?: string } | null;
}

export interface StakePromotion {
  id: string;
  name: string;
  description?: string;
  betType?: string;
  startsAt?: string;
  endsAt?: string;
  type?: { code?: string } | null;
  termsAndConditionsSlug?: string | null;
  specifiers?: StakePromoSpecifier[] | null;
  rule?: {
    min?: number | null;
    max?: number | null;
    currency?: string | null;
    maxPayoutValue?: number | null;
    conditions?: Array<{ value: string; tf?: { field?: { code?: string } | null } | null }> | null;
  } | null;
}

export interface StakeBoostOutcome { id: string; extId: string; name: string; odds: number; active: boolean }
export interface StakeBoostMarket { id: string; templateExtId: string; status: string; name: string; specifiers: string; outcomes: StakeBoostOutcome[] }

export interface StakeBoostFixture {
  id: string;
  slug: string;
  status: string;
  name: string;
  data?: { startTime?: string; competitors?: Array<{ name: string }> } | null;
  tournament?: { name?: string; slug?: string; category?: { slug?: string; sport?: { slug?: string } | null } | null } | null;
  groups?: Array<{ templates: Array<{ markets: StakeBoostMarket[] }> }> | null;
}

/** Uma seleção que pode receber o aumento (promoções "escolha um lado" têm várias). */
export interface BoostOffer {
  /** `${promoId}:${outcomeId}` */
  id: string;
  /** Casa da aumentada (padrão: Stake) */
  book?: BookId;
  promoId: string;
  name: string;
  kind: 'percent' | 'fixed';
  value: number;
  /** Sem valor = a casa não informa (o painel não limita a perna) */
  maxStake?: number;
  maxPayout?: number;
  currency: string;
  endsAt?: number;
  claimed: boolean;
  termsSlug?: string;
  /** Oferta de boas-vindas (só contas novas) */
  welcome?: boolean;
  /** Só contas criadas a partir desta data (epoch ms) */
  welcomeSince?: number;
  /** Limite de apostas da promoção no site inteiro e quantas já foram feitas */
  betsLimit?: number;
  betsUsed?: number;
  game: Game;
  fixtureId: string;
  eventName: string;
  league?: string;
  home: string;
  away: string;
  startTime?: number;
  url: string;
  market: { id: string; templateExtId: string; name: string };
  /** Todas as seleções do mercado com a odd normal; `boosted` marca a da promoção */
  outcomes: Array<StakeBoostOutcome & { role: 'home' | 'draw' | 'away' | 'other' }>;
  boostedOutcomeId: string;
  baseOdds: number;
  boostedOdds: number;
  updatedAt: number;
}

/** O menor dos instantes informados (validade da oferta). */
const earliest = (...ts: Array<number | undefined>) => {
  const xs = ts.filter((t): t is number => t != null && t > 0);
  return xs.length ? Math.min(...xs) : undefined;
};

/** Arredonda para baixo em 2 casas (o site mostra 1,91 × 1,5 = 2,865 como 2,86). */
const floor2 = (x: number) => Math.floor(x * 100 + 1e-6) / 100;

/** Odd com o aumento: percentual sobre a odd inteira, ou odd fixa. */
export function boostedOdds(base: number, kind: 'percent' | 'fixed', value: number): number {
  return kind === 'fixed' ? value : floor2(base * (1 + value / 100));
}

/** Tipo e valor do aumento (PERCENTAGE ou FIXED_PRICE); null se for outro tipo de regra. */
export function promoBoost(p: StakePromotion): { kind: 'percent' | 'fixed'; value: number } | null {
  for (const c of p.rule?.conditions ?? []) {
    const code = c.tf?.field?.code;
    const value = Number(c.value);
    if (!Number.isFinite(value) || value <= 0) continue;
    if (code === 'PERCENTAGE') return { kind: 'percent', value };
    if (code === 'FIXED_PRICE' && value > 1) return { kind: 'fixed', value };
  }
  return null;
}

/**
 * Papel de cada seleção: 1X2 (template 1) = 1/2/3; vencedor de 2 vias = 4/5. Os demais mercados
 * de 2 seleções (sim/não, mais/menos) são complementares, mas sem lado de time ("other").
 */
function roleOf(m: StakeBoostMarket, o: StakeBoostOutcome): 'home' | 'draw' | 'away' | 'other' {
  if (m.templateExtId === '1') return o.extId === '1' ? 'home' : o.extId === '2' ? 'draw' : o.extId === '3' ? 'away' : 'other';
  if (m.outcomes.length === 2 && (o.extId === '4' || o.extId === '5')) return o.extId === '4' ? 'home' : 'away';
  return 'other';
}

/**
 * Só mercados que cobrem todos os resultados com poucas seleções: 2 seleções (vencedor, sim/não,
 * mais/menos) ou o 1X2. "Dupla chance" (3 seleções que se sobrepõem) e afins ficam de fora.
 */
function coverable(m: StakeBoostMarket): boolean {
  if (m.outcomes.length === 2) return true;
  return m.outcomes.length === 3 && m.templateExtId === '1';
}

const gameOf = (sport?: string): Game | undefined => {
  if (!sport) return undefined;
  if (sport === 'boxing') return 'boxing';
  if (sport === 'mma' || sport === 'ufc') return 'mma';
  return STAKE_SPORTS[sport] ?? STAKE_TRAD_SPORTS[sport];
};

const parseTime = (s?: string) => {
  const t = Date.parse(s ?? '');
  return Number.isFinite(t) ? t : undefined;
};

/** Cruza as promoções com as odds dos jogos e devolve uma oferta por seleção que pode ser aumentada. */
export function buildOffers(
  promos: StakePromotion[],
  fixtures: Map<string, StakeBoostFixture>,
  claimed: Set<string>,
  siteUrl: string,
  now = Date.now(),
): BoostOffer[] {
  const out: BoostOffer[] = [];
  for (const p of promos) {
    if (p.type?.code && p.type.code !== 'ENHANCED_PRICE') continue;
    const boost = promoBoost(p);
    const maxStake = Number(p.rule?.max);
    if (!boost || !(maxStake > 0)) continue;
    const endsAt = parseTime(p.endsAt);
    if (endsAt && endsAt <= now) continue;
    for (const s of p.specifiers ?? []) {
      const fixtureId = s.data?.__typename === 'SportFixture' || !s.data?.__typename ? s.data?.id : undefined;
      const outcomeId = s.outcome?.id;
      const marketId = s.market?.id;
      const fx = fixtureId ? fixtures.get(fixtureId) : undefined;
      if (!fx || !outcomeId || !marketId || fx.status !== 'active') continue;
      const market = (fx.groups ?? []).flatMap((g) => g.templates.flatMap((t) => t.markets)).find((m) => m.id === marketId);
      if (!market || market.status !== 'active' || !coverable(market)) continue;
      const target = market.outcomes.find((o) => o.id === outcomeId);
      const [home, away] = (fx.data?.competitors ?? []).map((c) => c.name);
      const game = gameOf(fx.tournament?.category?.sport?.slug);
      if (!target || !target.active || !(target.odds > 1) || !home || !away || !game) continue;
      const startTime = parseTime(fx.data?.startTime);
      // Promoções de pré-jogo: o aumento vale só até o início.
      if (p.betType === 'prematch' && startTime && startTime <= now) continue;
      const boosted = boostedOdds(target.odds, boost.kind, boost.value);
      if (!(boosted > target.odds)) continue;
      const cat = fx.tournament?.category;
      const path = [cat?.sport?.slug, cat?.slug, fx.tournament?.slug, fx.slug].filter(Boolean).join('/');
      const league = fx.tournament?.name;
      const maxPayout = Number(p.rule?.maxPayoutValue) > 0 ? Number(p.rule?.maxPayoutValue) : undefined;
      out.push({
        id: `${p.id}:${outcomeId}`,
        promoId: p.id,
        name: p.name,
        ...boost,
        maxStake,
        maxPayout,
        currency: (p.rule?.currency ?? 'usd').toUpperCase(),
        // Validade da oferta: fim da promoção e, no pré-jogo, no máximo até o início do jogo.
        endsAt: p.betType === 'prematch' ? earliest(endsAt, startTime) : endsAt,
        claimed: claimed.has(p.id),
        termsSlug: p.termsAndConditionsSlug ?? undefined,
        game,
        fixtureId: fx.id,
        eventName: league ? `${home} vs ${away} - ${league}` : `${home} vs ${away}`,
        league,
        home,
        away,
        startTime,
        url: `${siteUrl}/sports/${path}`,
        market: { id: market.id, templateExtId: market.templateExtId, name: market.name },
        outcomes: market.outcomes.map((o) => ({ ...o, role: roleOf(market, o) })),
        boostedOutcomeId: outcomeId,
        baseOdds: target.odds,
        boostedOdds: boosted,
        updatedAt: now,
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ consultas (as mesmas do site)

const PROMOTIONS_QUERY = `query ActiveSportPromotion($limit: Int, $offset: Int, $filters: GetActiveSportPromotionListFiltersInput) {
  claimed: sportPromotionUserClaimed
  active: getActiveSportPromotionList(limit: $limit, offset: $offset, filters: $filters) {
    id name description betType startsAt: startDate endsAt: endDate termsAndConditionsSlug
    type { code }
    specifiers {
      outcome { id extId name }
      market { ... on SportMarket { id extId templateExtId specifiers name } }
      data: identifier { __typename ... on SportFixture { id } }
    }
    rule { min: minBet max: maxBet currency maxPayoutValue conditions { value tf: promotionTypeField { field { code } } } }
  }
}`;

const FIXTURE_QUERY = `query BoostFixture($id: String!) {
  sportFixture(fixtureId: $id) {
    id slug status name
    data { ... on SportFixtureDataMatch { startTime competitors { name } } }
    tournament { name slug category { slug sport { slug } } }
    groups(groups: ["main", "winner"], status: [active]) {
      templates(includeEmpty: false) { markets { id templateExtId status specifiers name outcomes { id extId active name odds } } }
    }
  }
}`;

// ------------------------------------------------------------------ fonte

export interface StakeBoostOptions {
  siteUrl: string;
  /** Endpoint do GraphQL das aumentadas (modo HTTP) */
  apiUrl: string;
  /** Executável do navegador (padrão: Edge) */
  browserPath: string;
  cdpPort: number;
  profileDir: string;
  startUrl: string;
  /** Lista de promoções (muda pouco) */
  promoIntervalMs: number;
  /** Odds dos jogos com promoção */
  oddsIntervalMs: number;
  /** Transporte HTTP puro (impit); sem ele, usa a aba do navegador */
  transport?: StakeTransport;
}

class KasadaBlockedError extends Error {}

/**
 * Eventos: `offers` (BoostOffer[]) a cada atualização.
 */
export class StakeBoostSource extends EventEmitter implements Source {
  readonly name = 'stake_boost';
  private stopped = true;
  private browser?: Browser;
  private page?: Page;
  private state: SourceStatus['state'] = 'idle';
  private detail?: string;
  private lastOkAt?: number;
  private promos: StakePromotion[] = [];
  private claimed = new Set<string>();
  private promosAt = 0;
  private readonly fixtures = new Map<string, StakeBoostFixture>();
  private offers: BoostOffer[] = [];
  private readonly log = createLogger('stake-boost');

  constructor(private readonly opts: StakeBoostOptions) {
    super();
  }

  list(): BoostOffer[] {
    return this.offers;
  }

  status(): SourceStatus {
    return {
      book: 'stake_boost',
      state: this.state,
      quotes: this.offers.length,
      lastMessageAt: this.lastOkAt,
      detail: this.detail,
    };
  }

  start(): void {
    this.stopped = false;
    this.state = 'connecting';
    void this.loop();
  }

  /** Só desconecta: o navegador continua aberto e é reaproveitado no próximo início. */
  async stop(): Promise<void> {
    this.stopped = true;
    try {
      await this.browser?.close();
    } catch {
      /* já desconectado */
    }
    this.browser = undefined;
    this.page = undefined;
  }

  /** Abre o navegador (se ainda não estiver aberto nessa porta) e conecta por CDP. */
  private async connect(): Promise<void> {
    if (!(await cdpUp(this.opts.cdpPort))) this.detail = 'abrindo o navegador…';
    this.browser = await connectBrowser(this.opts, (err) => this.log.warn(`não abriu o navegador (${this.opts.browserPath})`, err));
    this.browser.on('disconnected', () => {
      this.browser = undefined;
      this.page = undefined;
    });
    this.page = await pageFor(this.browser, /stake\.com/, this.opts.startUrl);
    // O script do Kasada precisa rodar antes da primeira consulta.
    await sleep(5_000);
  }

  /** Conversa com a API (HTTP puro via impit ou, sem transporte, pela aba da página). */
  private async gql<T>(operationName: string, query: string, variables: Record<string, unknown>): Promise<T> {
    let status: number;
    let text: string;
    if (this.opts.transport) {
      const r = await this.opts.transport.post({ operationName, query, variables });
      status = r.status;
      text = r.text;
    } else {
      const r = (await this.page.evaluate(
        async ({ operationName, query, variables }: { operationName: string; query: string; variables: Record<string, unknown> }) => {
          const res = await fetch('/_api/v1/graphql', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-language': 'br', 'x-operation-name': operationName, 'x-operation-type': 'query' },
            body: JSON.stringify({ query, variables, operationName }),
          });
          return { status: res.status, text: await res.text() };
        },
        { operationName, query, variables },
      )) as { status: number; text: string };
      status = r.status;
      text = r.text;
    }
    if (status === 403 || status === 429) throw new KasadaBlockedError(`Stake recusou a consulta (HTTP ${status})`);
    if (status !== 200) throw new Error(status ? `HTTP ${status}` : text);
    const body = JSON.parse(text) as { data?: T; errors?: Array<{ message: string }> };
    if (!body.data) throw new Error(body.errors?.[0]?.message ?? 'resposta sem data');
    return body.data;
  }

  private async refreshPromos(): Promise<void> {
    const data = await this.gql<{ claimed?: string[] | null; active?: StakePromotion[] | null }>('ActiveSportPromotion', PROMOTIONS_QUERY, {
      limit: 40,
      offset: 0,
      filters: { type: 'ENHANCED_PRICE' },
    });
    this.promos = data.active ?? [];
    this.claimed = new Set(data.claimed ?? []);
    this.promosAt = Date.now();
  }

  private async refreshFixtures(): Promise<void> {
    const ids = new Set<string>();
    for (const p of this.promos) for (const s of p.specifiers ?? []) if (s.data?.id && (!s.data.__typename || s.data.__typename === 'SportFixture')) ids.add(s.data.id);
    for (const id of this.fixtures.keys()) if (!ids.has(id)) this.fixtures.delete(id);
    for (const id of ids) {
      if (this.stopped) return;
      try {
        const data = await this.gql<{ sportFixture: StakeBoostFixture | null }>('BoostFixture', FIXTURE_QUERY, { id });
        if (data.sportFixture) this.fixtures.set(id, data.sportFixture);
        else this.fixtures.delete(id);
      } catch (err) {
        if (err instanceof KasadaBlockedError) throw err;
        this.log.warn(`jogo ${id} falhou`, err);
      }
      await sleep(400);
    }
  }

  private async loop(): Promise<void> {
    let failures = 0;
    while (!this.stopped) {
      const startedAt = Date.now();
      try {
        if (!this.opts.transport && (!this.browser || !this.page || this.page.isClosed())) await this.connect();
        if (startedAt - this.promosAt >= this.opts.promoIntervalMs) await this.refreshPromos();
        await this.refreshFixtures();
        this.offers = buildOffers(this.promos, this.fixtures, this.claimed, this.opts.siteUrl);
        this.emit('offers', this.offers);
        failures = 0;
        this.lastOkAt = Date.now();
        this.state = 'connected';
        const open = this.offers.filter((o) => !o.claimed).length;
        this.detail = `${this.promos.length} promoções · ${this.offers.length} seleções aumentadas (${open} não usadas)`;
        await sleep(Math.max(1_000, this.opts.oddsIntervalMs - (Date.now() - startedAt)));
      } catch (err) {
        failures++;
        const blocked = err instanceof KasadaBlockedError;
        this.state = failures >= 2 ? 'error' : 'degraded';
        this.detail = (err as Error).message;
        if (failures === 1 || failures % 10 === 0) this.log.warn(`falhou (${failures}x)`, err);
        // Recusa do anti-bot: renova a sessão (token do Kasada) antes de tentar de novo.
        if (blocked) {
          if (this.opts.transport) await this.opts.transport.reset();
          else await this.page?.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
        }
        if (!blocked && this.browser && !(await cdpUp(this.opts.cdpPort))) this.browser = undefined;
        await sleep(Math.min(10 * 60_000, 15_000 * 2 ** Math.min(failures - 1, 5)));
      }
    }
  }
}
