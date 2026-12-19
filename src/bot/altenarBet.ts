import { randomUUID } from 'node:crypto';
import type { HttpClient } from '../sources/impit.js';
import type { BetResult } from './BotStore.js';

/**
 * Apostar com a conta do usuário nos sites da Altenar (99play, BR365, Trunfo, Velvet Spin,
 * Betarobet, Betou). Todos rodam na plataforma evoxgames, e o caminho é o mesmo do site:
 *
 *  1. `POST <api do site>/auth/login` {email, password} -> `data.accessToken` (JWT do site).
 *     O site é escolhido pelo cabeçalho `Origin` (a API é compartilhada);
 *  2. `POST <api do site>/sportsbook/altenar/session` (Bearer do passo 1) -> `data.token`;
 *  3. `POST sb2auth-altenar2/api/WidgetAuth/SignIn` {culture, integration..., token} ->
 *     `accessToken` da Altenar (JWT, ~1 h);
 *  4. `POST sb2betgateway-altenar2/api/widget/placeWidget` (Bearer do passo 3) com o bilhete no
 *     mesmo formato do widget (`betMarkets`). A odd aumentada vai com `priceType: 3` (Boosted;
 *     0 é Prelive, e a casa recusa com `odds_changed` porque o preço não bate com a odd normal).
 *
 * O bilhete é montado a partir do `GetEventDetails` lido na hora: confere que a odd ainda está
 * aberta e ainda aumentada (sem aumento, não aposta).
 */

export interface BotSite {
  /** Casa no painel (as aumentadas vêm com este `book`) */
  book: string;
  name: string;
  siteUrl: string;
  /** API da plataforma (evoxgames) */
  apiBase: string;
  integration: string;
  /** API pública do widget (GetEventDetails) */
  widgetBase: string;
}

export const ALTENAR_AUTH = 'https://sb2auth-altenar2.biahosted.com/api/';
export const ALTENAR_BETTING = 'https://sb2betgateway-altenar2.biahosted.com/api/';
export const ALTENAR_HISTORY = 'https://sb2bethistory-gateway-altenar2.biahosted.com/api/';

/** Parâmetros que o widget manda em toda requisição. */
export const commonParams = (integration: string) => ({
  culture: 'pt-BR',
  timezoneOffset: 180,
  integration,
  deviceType: 1,
  numFormat: 'pt-BR',
  countryCode: 'BR',
});

interface DetailsOdd {
  id: number;
  typeId?: number;
  name: string;
  price: number;
  oddStatus?: number;
  sv?: string;
  isMB?: boolean;
  boostInfo?: { id?: number; price?: number } | null;
}
interface DetailsMarket {
  id: number;
  typeId?: number;
  name: string;
  sv?: string;
  oddIds?: number[];
  desktopOddIds?: number[][];
  mobileOddIds?: number[][];
}
export interface EventDetails {
  id: number;
  name: string;
  startDate?: string;
  rc?: boolean;
  dbId?: number;
  extraInfo?: unknown;
  sport?: { id?: number; typeId?: number; name?: string };
  category?: { id?: number; name?: string };
  champ?: { id?: number; name?: string };
  markets?: DetailsMarket[];
  childMarkets?: DetailsMarket[];
  odds?: DetailsOdd[];
}

/** Ids das odds de um mercado (lista simples ou as colunas do desktop/celular). */
const oddIdsOf = (m: DetailsMarket): number[] => [...(m.oddIds ?? []), ...(m.desktopOddIds ?? []).flat(), ...(m.mobileOddIds ?? []).flat()];

/** Erro de aposta com o motivo em português (`retry` = vale tentar de novo mais tarde). */
export class BetError extends Error {
  constructor(
    message: string,
    readonly retry = false,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Status da aposta na Altenar */
const BET_STATUS: Record<number, string> = { 0: 'aceita', 3: 'pendente', 5: 'recusada', 6: 'recusada', 7: 'recusada', 9: 'pendente', 10: 'pendente', 17: 'pendente' };
const ACCEPTED = new Set([0, 3, 9, 10, 17]);
/** `priceType` do widget: Prelive 0, Live 1, SP 2, Boosted 3 */
export const PRICE_TYPE_BOOSTED = 3;

/** A odd é a odd alvo (com folga de arredondamento: 1.495 a 1.505 contam como 1.50). */
export function onTarget(odds: number, target: number | readonly number[]): boolean {
  return (typeof target === 'number' ? [target] : target).some((t) => Math.abs(odds - t) < 0.005 + 1e-9);
}

/**
 * Bilhete simples da odd `oddId` no formato do `placeWidget`. Recusa odd fechada, odd sem aumento
 * (a promoção acabou) e, com `targetOdds`, odd aumentada diferente do alvo.
 */
export function buildPlaceBody(d: EventDetails, oddId: number, stake: number, integration: string, opts: { targetOdds?: number | readonly number[]; requestId?: string } = {}) {
  const odd = d.odds?.find((o) => o.id === oddId);
  if (!odd) throw new BetError('a seleção não está mais no jogo');
  const market = [...(d.markets ?? []), ...(d.childMarkets ?? [])].find((m) => oddIdsOf(m).includes(oddId));
  if (!market) throw new BetError('mercado da seleção não encontrado');
  if ((odd.oddStatus ?? 0) !== 0) throw new BetError('odd suspensa', true);
  const boosted = Number(odd.boostInfo?.price);
  if (!(boosted > 1)) throw new BetError('a aumentada acabou (odd sem aumento)');
  if (opts.targetOdds !== undefined && !onTarget(boosted, opts.targetOdds)) throw new BetError(`odd ${boosted.toFixed(2)} diferente do alvo`);
  return {
    ...commonParams(integration),
    betType: 0,
    isAutoCharge: false,
    stakes: [stake],
    eachWays: [false],
    // 1 = só aceita se a odd ficar igual ou maior
    oddsChangeAction: 1,
    betMarkets: [
      {
        id: d.id,
        isBanker: false,
        dbId: d.dbId ?? 10,
        sportName: d.sport?.name,
        rC: d.rc ?? false,
        eventName: d.name,
        extraEventInfo: d.extraInfo,
        catName: d.category?.name,
        champName: d.champ?.name,
        sportTypeId: d.sport?.typeId,
        odds: [
          {
            id: odd.id,
            priceType: PRICE_TYPE_BOOSTED,
            sPOV: odd.sv || market.sv,
            marketId: market.id,
            price: boosted,
            marketName: market.name,
            marketTypeId: market.typeId,
            mostBalanced: odd.isMB,
            selectionTypeId: odd.typeId,
            selectionName: odd.name,
          },
        ],
      },
    ],
    requestId: opts.requestId ?? randomUUID(),
    confirmedByClient: false,
    device: 1,
  };
}

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

export type PlaceResult =
  | { ok: true; betId: string; status: string; stake: number }
  | { ok: false; reason: string; retry: boolean; code?: string; maxStake?: number };

/** Mensagens da Altenar -> motivo curto. */
const ERRORS: Array<[RegExp, string, boolean]> = [
  [/insufficient_funds/, 'saldo insuficiente', false],
  [/boosted_bets_count_exceeded/, 'aumentada esgotada ou já usada nesta conta', false],
  [/repeated_bet/, 'aposta repetida (já feita)', false],
  [/odds_changed|incorrect_odds/, 'a odd mudou', true],
  [/min_stake/, 'abaixo da aposta mínima', false],
  [/limits|limit_exceeded|pot_win_was_adjusted/, 'acima do limite da promoção', false],
  [/max_odds/, 'odd acima do máximo da casa', false],
  [/geo_ip|country_blocked/, 'bloqueado pelo país do IP (use proxy do Brasil)', false],
  [/disabled_prelive|disabled_live|events_error|selection_error/, 'jogo ou seleção fechado para apostas', true],
  [/bonus/, 'conflito com bônus ativo na conta', false],
  [/daily_bets_limit/, 'limite diário de apostas da conta', false],
];

/** Resposta do `placeWidget`: aposta aceita, ou o motivo (e o máximo permitido, quando vier). */
export function parsePlaceResponse(body: unknown, stake: number): PlaceResult {
  const r = (body ?? {}) as Record<string, unknown>;
  const err = (r.error && typeof r.error === 'object' ? { ...r, ...(r.error as object) } : r) as Record<string, unknown>;
  const bets = Array.isArray(r.bets) ? (r.bets as Array<Record<string, unknown>>) : [];
  if (!('errorStringCode' in err) && !('errorType' in err) && bets.length) {
    const b = bets[0];
    const status = Number(b.status);
    if (ACCEPTED.has(status)) return { ok: true, betId: String(b.id ?? ''), status: BET_STATUS[status] ?? String(status), stake: num(b.totalStake) ?? stake };
    return { ok: false, reason: `aposta ${BET_STATUS[status] ?? `com status ${status}`} pela casa`, retry: false, code: `status:${status}` };
  }
  const code = String(err.errorStringCode ?? err.errorType ?? '');
  const max = Array.isArray(err.stakesFormatted) ? num(err.stakesFormatted[0]) : undefined;
  if (code === '59' || /BoostRequirementsNotMet/i.test(code)) return { ok: false, reason: 'a conta não cumpre as regras da aumentada (ex.: só contas novas)', retry: false, code };
  for (const [re, reason, retry] of ERRORS) if (re.test(code)) return { ok: false, reason, retry, code, maxStake: max };
  const msg = typeof err.errorMessage === 'string' ? err.errorMessage : typeof err.message === 'string' ? err.message : '';
  return { ok: false, reason: msg || code || 'a casa recusou sem motivo', retry: !code, code, maxStake: max };
}

/** Valor em reais da resposta de saldo do site (`data.balance`, `data.real_balance`...). */
/**
 * Resultado de um bilhete pelo status da Altenar (WidgetReports/WidgetGetBetDetails):
 * 0 aberta, 1 ganhou, 2 perdeu, 3 pendente, 4 cashout, 5-7 recusada, 8 anulada, 9/10 em espera,
 * 11 meio green, 12 meio red, 14 cashout parcial, 17 aguardando regulador, 18 cashout anulado,
 * 19 green (each way), 20 aguardando cashout, 21 push (devolvida).
 */
export function parseBetResult(data: unknown): { result: BetResult; payout: number | null; score: string | null } | null {
  const bet = (data as { bet?: Record<string, unknown> } | null)?.bet;
  if (!bet || typeof bet.status !== 'number') return null;
  const stake = Number(bet.totalStake ?? bet.unitStake ?? 0);
  const win = Number(bet.totalWin ?? 0);
  const cash = Number(bet.cashOutValue ?? 0);
  const sel = Array.isArray(bet.selections) ? (bet.selections as Array<{ eventScore?: string }>) : [];
  const score = sel.length === 1 && sel[0].eventScore ? String(sel[0].eventScore) : null;
  switch (bet.status) {
    case 1:
    case 11:
    case 19:
      return { result: 'green', payout: win, score };
    case 2:
      return { result: 'red', payout: 0, score };
    case 12:
      return { result: 'red', payout: floorCents(stake / 2), score };
    case 8:
    case 18:
    case 21:
      return { result: 'void', payout: stake, score };
    case 4:
    case 14:
      return { result: 'cashout', payout: cash || null, score };
    case 5:
    case 6:
    case 7:
      return { result: 'rejected', payout: stake, score };
    default:
      return { result: 'open', payout: null, score };
  }
}

/** Status de bilhete já fechado (ganhou, perdeu, anulada, cashout): o filtro do histórico da conta. */
export const SETTLED_STATUSES = [1, 11, 19, 2, 12, 8, 18, 21, 4, 14];
/** A casa só devolve 10 bilhetes por página (mais que isso volta vazio). */
export const HISTORY_PAGE = 10;

/** Uma página do histórico (`WidgetReports/widgetBetHistory`): os ids dos bilhetes e se é a última. */
export function parseHistoryPage(data: unknown): { ids: string[]; last: boolean } {
  const d = (data ?? {}) as { bets?: unknown; isLastPage?: unknown };
  const bets = Array.isArray(d.bets) ? (d.bets as Array<{ id?: unknown }>) : [];
  const ids = bets.map((b) => String(b.id ?? '')).filter((id) => /^\d+$/.test(id));
  return { ids, last: d.isLastPage !== false || !bets.length };
}

/** Bilhete da conta lido no detalhe (`WidgetGetBetDetails`), para listar nos Resultados mesmo sem o bot. */
export interface HistoryBet {
  eventName: string;
  market: string;
  selection: string;
  odds: number;
  stake: number;
  /** início do jogo mais cedo do bilhete (ms) */
  startTime: number | null;
  /** quando o bilhete foi feito (ms) */
  at: number;
  result: BetResult;
  payout: number | null;
  score: string | null;
}

/** Bilhete do detalhe da casa (null se faltar o que a lista precisa). Múltiplas viram uma linha só. */
export function parseHistoryBet(data: unknown): HistoryBet | null {
  const bet = (data as { bet?: Record<string, unknown> } | null)?.bet;
  const res = parseBetResult(data);
  if (!bet || !res) return null;
  const sels = (Array.isArray(bet.selections) ? bet.selections : []) as Array<Record<string, unknown>>;
  if (!sels.length) return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const times = sels.map((s) => Date.parse(str(s.eventDate))).filter(Number.isFinite);
  const at = Date.parse(str(bet.createdDate));
  const stake = Number(bet.totalStake ?? bet.unitStake ?? 0);
  const odds = Number(bet.totalOdds ?? sels[0].price ?? 0);
  if (!Number.isFinite(at) || !(stake > 0) || !(odds > 0)) return null;
  const one = sels.length === 1;
  return {
    eventName: one ? str(sels[0].eventName) : [...new Set(sels.map((s) => str(s.eventName)))].join(' / '),
    market: one ? str(sels[0].marketName) : `Múltipla (${sels.length})`,
    selection: one ? str(sels[0].name) : sels.map((s) => str(s.name)).join(' + '),
    odds,
    stake,
    startTime: times.length ? Math.min(...times) : null,
    at,
    result: res.result,
    payout: res.payout,
    score: res.score,
  };
}

export function parseBalance(data: unknown): number | undefined {
  if (data == null) return undefined;
  const direct = num(data);
  if (direct != null) return direct;
  if (typeof data !== 'object') return undefined;
  const o = data as Record<string, unknown>;
  for (const k of ['balance', 'real_balance', 'realBalance', 'cash', 'amount', 'total']) {
    const v = num(o[k]);
    if (v != null) return v;
  }
  return undefined;
}

/** Corta para centavos para baixo (nunca aposta mais do que pode). */
export const floorCents = (v: number) => Math.floor(v * 100 + 1e-6) / 100;

/** Odd e jogo de uma aumentada da lista (`<casa>:<promo>:<odd>`, link com `/event/<id>`). */
export function listingTarget(l: { id: string; url: string }): { eventId: number; oddId: number } | null {
  const oddId = Number(l.id.split(':').pop());
  const eventId = Number(/\/event\/(\d+)/.exec(l.url)?.[1]);
  return Number.isInteger(oddId) && oddId > 0 && Number.isInteger(eventId) && eventId > 0 ? { eventId, oddId } : null;
}

const jwtExp = (token: string): number | undefined => {
  try {
    const p = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: number };
    return p.exp ? p.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

export type DepositResult = { ok: true; pix: string; txId: string; expiresAt: number } | { ok: false; message: string; needsDocument: boolean };

/** Mensagem de erro do site (evoxgames responde `user_message` em português). */
function siteMessage(r: { status: number; json: Record<string, unknown> }): string {
  const body = (r.json.body ?? {}) as { message?: string };
  return String(r.json.user_message ?? body.message ?? r.json.message ?? `o site respondeu HTTP ${r.status}`);
}

interface Session {
  siteToken: string;
  widgetToken: string;
  /** O token da Altenar vence antes do do site */
  expiresAt: number;
}

/** Uma conta logada num site da Altenar. */
export class AltenarAccount {
  private session?: Session;

  constructor(
    readonly site: BotSite,
    private readonly login: string,
    private readonly password: () => string,
    private readonly http: HttpClient,
  ) {}

  private siteHeaders(token?: string): Record<string, string> {
    return {
      origin: this.site.siteUrl,
      referer: `${this.site.siteUrl}/`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
  }

  private async sitePost(path: string, body: unknown, token?: string): Promise<{ status: number; json: Record<string, unknown> }> {
    const r = await this.http.post(`${this.site.apiBase}${path}`, JSON.stringify(body), this.siteHeaders(token));
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(r.text) as Record<string, unknown>;
    } catch {
      /* corpo não-JSON (bloqueio, HTML) */
    }
    return { status: r.status, json };
  }

  /** Faz login (ou reaproveita a sessão) e devolve o token da Altenar. */
  async ensureSession(force = false): Promise<Session> {
    if (!force && this.session && this.session.expiresAt - Date.now() > 120_000) return this.session;
    const login = await this.sitePost('/auth/login', { email: this.login, password: this.password() });
    const data = (login.json.data ?? {}) as { accessToken?: string };
    if (login.status !== 200 || !data.accessToken) {
      const msg = String(login.json.user_message ?? login.json.message ?? `HTTP ${login.status}`);
      throw new BetError(`login recusado: ${msg}`, login.status === 0 || login.status >= 500 || login.status === 429, 'login');
    }
    const sess = await this.sitePost('/sportsbook/altenar/session', {}, data.accessToken);
    const altToken = (sess.json.data as { token?: string } | undefined)?.token;
    if (sess.status !== 200 || !altToken) {
      const msg = String(sess.json.user_message ?? sess.json.message ?? `HTTP ${sess.status}`);
      throw new BetError(`o site não liberou o sportsbook: ${msg}`, sess.status === 0 || sess.status >= 500, 'session');
    }
    const r = await this.http.post(`${ALTENAR_AUTH}WidgetAuth/SignIn`, JSON.stringify({ ...commonParams(this.site.integration), token: altToken }), {
      origin: this.site.siteUrl,
      referer: `${this.site.siteUrl}/`,
    });
    let widgetToken: string | undefined;
    try {
      widgetToken = (JSON.parse(r.text) as { accessToken?: string }).accessToken;
    } catch {
      /* resposta inválida */
    }
    if (r.status !== 200 || !widgetToken) throw new BetError(`a Altenar recusou o login (HTTP ${r.status})`, true, 'signin');
    this.session = { siteToken: data.accessToken, widgetToken, expiresAt: jwtExp(widgetToken) ?? Date.now() + 30 * 60_000 };
    return this.session;
  }

  /**
   * Depósito por PIX (`POST /balance/deposit {value, document?}`): devolve o copia-e-cola e o id
   * para consultar. Alguns sites pedem o CPF no primeiro depósito (`document_required`).
   */
  async deposit(value: number, document?: string): Promise<DepositResult> {
    const s = await this.ensureSession();
    const r = await this.sitePost('/balance/deposit', { value, ...(document ? { document: document.replace(/\D/g, '') } : {}) }, s.siteToken);
    const d = (r.json.data ?? {}) as { key?: string; tx_id?: string; qr_code?: string };
    if (r.status === 200 && d.key && d.tx_id) return { ok: true, pix: d.key, txId: String(d.tx_id), expiresAt: Date.now() + 10 * 60_000 };
    const body = (r.json.body ?? {}) as { error?: string };
    const code = String(r.json.error ?? body.error ?? '');
    const needsDocument = /document/.test(code);
    const msg = code === 'document_required' ? 'o site pede o CPF para gerar o PIX' : code === 'document_invalid' ? 'CPF inválido' : siteMessage(r);
    return { ok: false, message: msg, needsDocument };
  }

  /** Situação do depósito: Pending, Approved, Expired, Refused, Removed. */
  async depositStatus(txId: string): Promise<string> {
    const s = await this.ensureSession();
    const r = await this.http.get(`${this.site.apiBase}/balance/deposit/${encodeURIComponent(txId)}`, this.siteHeaders(s.siteToken));
    if (r.status !== 200) throw new BetError(`consulta do depósito falhou (HTTP ${r.status})`, true);
    const j = JSON.parse(r.text) as { data?: unknown };
    return String(typeof j.data === 'object' && j.data ? ((j.data as { status?: string }).status ?? '') : (j.data ?? ''));
  }

  /**
   * Saque por PIX para o CPF do titular da conta (o padrão do site: sem chave informada). O bot
   * nunca manda para outra chave, então quem acessa o painel não consegue desviar o dinheiro.
   */
  async withdraw(value: number): Promise<{ ok: boolean; message: string }> {
    const s = await this.ensureSession();
    const r = await this.sitePost('/withdraw/request', { gateway_id: 1, money_type_id: 1, value }, s.siteToken);
    if (r.status === 200 || r.status === 201) return { ok: true, message: String(r.json.user_message ?? 'saque solicitado') };
    return { ok: false, message: siteMessage(r) };
  }

  /** Saldo da conta em reais (undefined se o site não informar). */
  async balance(): Promise<number | undefined> {
    const s = await this.ensureSession();
    const r = await this.http.get(`${this.site.apiBase}/bonus/balance`, this.siteHeaders(s.siteToken));
    if (r.status !== 200) return undefined;
    try {
      const j = JSON.parse(r.text) as { data?: unknown };
      return parseBalance(j.data ?? j);
    } catch {
      return undefined;
    }
  }

  async eventDetails(eventId: number): Promise<EventDetails> {
    const q = new URLSearchParams({ ...Object.fromEntries(Object.entries(commonParams(this.site.integration)).map(([k, v]) => [k, String(v)])), eventId: String(eventId) });
    const r = await this.http.get(`${this.site.widgetBase}GetEventDetails?${q}`, { origin: this.site.siteUrl, referer: `${this.site.siteUrl}/` });
    if (r.status !== 200) throw new BetError(`jogo indisponível (HTTP ${r.status})`, true, 'details');
    return JSON.parse(r.text) as EventDetails;
  }

  /** POST no histórico da Altenar com o token do widget (refaz o login uma vez se vencer). */
  private async historyPost(path: string, body: Record<string, unknown>): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const s = await this.ensureSession(attempt > 0);
      const r = await this.http.post(`${ALTENAR_HISTORY}${path}`, JSON.stringify({ ...commonParams(this.site.integration), ...body }), {
        origin: this.site.siteUrl,
        referer: `${this.site.siteUrl}/`,
        authorization: `Bearer ${s.widgetToken}`,
      });
      if ((r.status === 401 || r.status === 403) && attempt === 0) continue;
      if (r.status !== 200) throw new BetError(`histórico da casa respondeu HTTP ${r.status}`, true);
      try {
        return JSON.parse(r.text);
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Detalhe do bilhete na casa (null se a casa não respondeu direito). */
  private betDetails(betId: string): Promise<unknown> {
    return this.historyPost('WidgetReports/WidgetGetBetDetails', { id: Number(betId) });
  }

  /** Resultado do bilhete na casa (null se a casa não respondeu direito). */
  async betResult(betId: string): Promise<ReturnType<typeof parseBetResult>> {
    return parseBetResult(await this.betDetails(betId));
  }

  /** Bilhete da conta lido na casa, com jogo, mercado, odd, valor e resultado. */
  async historyBet(betId: string): Promise<HistoryBet | null> {
    return parseHistoryBet(await this.betDetails(betId));
  }

  /**
   * Ids dos bilhetes já fechados da conta feitos entre `fromMs` e `toMs` (os mais novos primeiro), a
   * mesma lista da aba Apostas do site: inclui o que o usuário apostou à mão. Para em `maxPages`.
   */
  async historyIds(fromMs: number, toMs: number, maxPages = 10): Promise<string[]> {
    const ids: string[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const data = await this.historyPost('WidgetReports/widgetBetHistory', {
        dateFrom: new Date(fromMs).toISOString(),
        dateTo: new Date(toMs).toISOString(),
        liveOnly: false,
        pageNumber: page,
        pageSize: HISTORY_PAGE,
        statuses: SETTLED_STATUSES,
      });
      const p = parseHistoryPage(data);
      ids.push(...p.ids);
      if (p.last) break;
    }
    return ids;
  }

  /** Manda o bilhete. Token vencido (401/403): refaz o login uma vez. */
  async place(body: ReturnType<typeof buildPlaceBody>): Promise<PlaceResult> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const s = await this.ensureSession(attempt > 0);
      const r = await this.http.post(`${ALTENAR_BETTING}widget/placeWidget`, JSON.stringify(body), {
        origin: this.site.siteUrl,
        referer: `${this.site.siteUrl}/`,
        authorization: `Bearer ${s.widgetToken}`,
      });
      if ((r.status === 401 || r.status === 403) && attempt === 0) continue;
      let json: unknown;
      try {
        json = JSON.parse(r.text);
      } catch {
        return { ok: false, reason: `resposta inválida da casa (HTTP ${r.status})`, retry: true };
      }
      if (r.status !== 200 && !(json && typeof json === 'object' && ('errorStringCode' in json || 'error' in json))) {
        return { ok: false, reason: `a casa respondeu HTTP ${r.status}`, retry: true };
      }
      return parsePlaceResponse(json, body.stakes[0]);
    }
    return { ok: false, reason: 'sessão recusada pela casa', retry: true };
  }
}
