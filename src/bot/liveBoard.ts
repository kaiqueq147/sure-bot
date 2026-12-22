/**
 * Ao vivo em tempo real das apostas pegas (aba Resultados): enquanto algum painel olha, acha o jogo
 * de cada aposta em andamento no Sofascore, acompanha as mudanças pelo websocket dele e manda ao
 * painel cada andamento novo na hora (placar, estatística do jogador, cronômetro).
 *
 *  - A cada `refreshMs`: lista as apostas em andamento de quem olha, acha o jogo na lista ao vivo do
 *    Sofascore (REST) e semeia o estado no websocket.
 *  - Mudança no websocket: recalcula as apostas daquele jogo e manda na hora. Aposta de jogador
 *    busca em seguida as estatísticas do jogo (lineups), uma por vez e no máximo a cada `lineupsMs`.
 *  - Só manda o que mudou (texto, placar, cronômetro parado/andando).
 *  - Aposta decidida (bateu, estourou ou o jogo acabou): avisa `onDecided` para conferir na casa.
 */
import { createLogger } from '../core/logger.js';
import type { Sofascore, SofaEvent, SofaEventStats } from '../sources/sofascore.js';
import type { SofaLive } from '../sources/sofaLive.js';
import { sofaSport, splitTeams, type Pick } from './boostModel.js';
import { condProgress, findLiveEvent, lineupValue, playerProgress, sofaClock, sofaTimer, teamProgress, type LiveProgress, type SofaLineups } from './liveProgress.js';
import { condValue, gameRec, isWin, parseQuery, perLabel, sidesSwapped, STAT_NAME, timelineNeeds, winOf, type Cond, type SofaComment, type SofaIncident } from './marketHistory.js';
import { parsePlayerPick, type PlayerPick } from './playerStats.js';

const log = createLogger('ao-vivo');

export interface LiveBet {
  listingId: string;
  eventName: string;
  market: string;
  selection: string;
  score: string | null;
  sport: string | null;
  pick: Pick | null;
}

export interface LiveItem {
  listingId: string;
  live: LiveProgress | null;
}

type CmpCond = Extract<Cond, { k: 'cmp' }>;

/** Números do jogo além do placar (estatísticas, narração, lances), buscados no ritmo de `statsMs`. */
interface Extra {
  at: number;
  busy?: boolean;
  again?: boolean;
  timer?: NodeJS.Timeout;
  stats?: SofaEventStats | null;
  comments?: SofaComment[] | null;
  incidents?: SofaIncident[] | null;
}

interface Watched {
  bet: LiveBet;
  player: PlayerPick | null;
  /** Aposta de time num número do jogo (escanteios, cartões, gols numa janela de minutos...) */
  cond?: CmpCond;
  teams?: [string, string];
  slug: string | null;
  eventId?: number;
  users: Set<number>;
  /** Assinatura do último enviado (para mandar só o que mudou) */
  sent?: string;
  /** Etapas já avisadas em `onDecided` ("won"/"lost" e "ended") */
  stages?: Set<string>;
  live: LiveProgress | null;
}

export interface LiveBoardOptions {
  refreshMs?: number;
  lineupsMs?: number;
  /** Estatísticas, narração e lances do jogo (mercados de escanteio, cartão, janela de minutos) (ms) */
  statsMs?: number;
  /** De quanto em quanto tempo relê a lista ao vivo inteira para corrigir o estado (ms) */
  reseedMs?: number;
  /** Aposta decidida no jogo (bateu, estourou) ou o jogo acabou: hora de pedir o resultado à casa */
  onDecided?: (items: LiveItem[]) => void;
}

export class LiveBoard {
  private users = new Set<number>();
  private watched = new Map<string, Watched>();
  private lineups = new Map<number, { at: number; value: SofaLineups | null; busy?: boolean; again?: boolean; timer?: NodeJS.Timeout }>();
  private refreshTimer?: NodeJS.Timeout;
  private refreshing = false;
  private seededAt = 0;
  private mustReseed = false;
  private readonly reseedMs: number;
  private pullTimer?: NodeJS.Timeout;
  private readonly refreshMs: number;
  private readonly lineupsMs: number;
  private readonly statsMs: number;
  private extras = new Map<number, Extra>();
  private readonly onDecided?: (items: LiveItem[]) => void;

  constructor(
    private readonly bets: (userId: number) => LiveBet[],
    private readonly sofa: Sofascore,
    private readonly feed: SofaLive,
    /** Manda ao painel do usuário os andamentos que mudaram */
    private readonly push: (userId: number, items: LiveItem[]) => void,
    opts: LiveBoardOptions = {},
  ) {
    this.refreshMs = opts.refreshMs ?? 15_000;
    this.lineupsMs = opts.lineupsMs ?? 2_000;
    this.statsMs = opts.statsMs ?? 4_000;
    this.onDecided = opts.onDecided;
    this.reseedMs = opts.reseedMs ?? 120_000;
    feed.onChange((id) => this.changed(id));
    // Reconectou: o que mudou durante a queda se perdeu; relê o estado completo.
    feed.onOpen((n) => {
      if (n < 2 || !this.users.size) return;
      this.mustReseed = true;
      void this.refresh();
    });
  }

  /** Usuários com a aba Resultados aberta agora. Sem ninguém, para tudo. */
  watch(users: Set<number>): void {
    const added = [...users].some((u) => !this.users.has(u));
    this.users = new Set(users);
    if (!this.users.size) {
      clearInterval(this.refreshTimer);
      clearInterval(this.pullTimer);
      this.refreshTimer = undefined;
      this.pullTimer = undefined;
      this.watched.clear();
      this.feed.watchSports([]);
      this.feed.prune(new Set());
      return;
    }
    if (!this.refreshTimer) {
      this.refreshTimer = setInterval(() => void this.refresh(), this.refreshMs);
      this.refreshTimer.unref?.();
    }
    // Estatística de jogador não vem pelo websocket (no futebol nem o relógio dá sinal): busca no ritmo de `lineupsMs`.
    if (!this.pullTimer && this.lineupsMs > 0) {
      this.pullTimer = setInterval(() => this.pullPlaying(), this.lineupsMs);
      this.pullTimer.unref?.();
    }
    if (added) void this.refresh();
  }

  /** Andamentos atuais do usuário (quando o painel acabou de abrir a aba). */
  board(userId: number): LiveItem[] {
    return [...this.watched.values()].filter((w) => w.users.has(userId)).map((w) => ({ listingId: w.bet.listingId, live: w.live }));
  }

  /** Relista as apostas, acha os jogos no Sofascore e recalcula tudo. */
  async refresh(now = Date.now()): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const next = new Map<string, Watched>();
      for (const u of this.users)
        for (const bet of this.bets(u)) {
          const w = next.get(bet.listingId) ?? this.watched.get(bet.listingId);
          const player = parsePlayerPick(bet.market, bet.selection, bet.sport);
          const slug = player ? (player.sport === 'soccer' ? 'football' : 'basketball') : sofaSport(bet.sport);
          const item: Watched = w ? { ...w, bet, users: next.has(bet.listingId) ? w.users : new Set() } : { bet, player, slug, users: new Set(), live: null, ...condOf(bet, player, slug) };
          item.users.add(u);
          next.set(bet.listingId, item);
        }
      this.watched = next;
      // Lista ao vivo do Sofascore (pesada, ~100 KB por esporte) só quando falta achar o jogo de
      // alguma aposta, depois de uma queda do websocket ou a cada `reseedMs` (corrige o que se perdeu).
      const slugs = new Set([...next.values()].map((w) => w.slug).filter((s): s is string => !!s));
      const reseed = this.mustReseed || now - this.seededAt >= this.reseedMs;
      const need = new Set([...next.values()].filter((w) => w.slug && (!w.eventId || reseed)).map((w) => w.slug!));
      if (reseed) {
        this.mustReseed = false;
        this.seededAt = now;
      }
      const lists = await Promise.all(
        [...need].map(async (slug) => [slug, await this.sofa.get<{ events?: SofaEvent[] }>(`sport/${slug}/events/live`, 5_000).catch(() => null)] as const),
      );
      for (const [slug, list] of lists) {
        for (const w of next.values()) {
          if (w.slug !== slug || w.eventId) continue;
          const teams = splitTeams(w.bet.eventName);
          const e = teams ? findLiveEvent(list?.events ?? [], teams[0], teams[1]) : undefined;
          if (e) w.eventId = e.id;
        }
        const ids = new Set([...next.values()].map((w) => w.eventId));
        for (const e of list?.events ?? []) if (ids.has(e.id)) this.feed.seed(e, reseed);
      }
      this.feed.prune(new Set([...next.values()].map((w) => w.eventId).filter((x): x is number => x != null)));
      this.feed.watchSports(slugs);
      for (const w of next.values()) this.recompute(w, now);
      this.flush();
      for (const id of new Set([...next.values()].filter((w) => w.player && w.eventId).map((w) => w.eventId!))) this.pullLineups(id);
      for (const id of new Set([...next.values()].filter((w) => w.cond && w.eventId).map((w) => w.eventId!))) this.pullExtra(id);
      for (const id of this.extras.keys()) if (![...next.values()].some((w) => w.eventId === id)) this.extras.delete(id);
    } catch (err) {
      log.warn('não consegui atualizar o ao vivo', err);
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * Mudança no websocket: manda na hora o placar e o cronômetro (com a estatística de jogador que
   * já temos) e, se tiver aposta de jogador nesse jogo, busca as estatísticas novas logo em seguida.
   */
  private changed(eventId: number): void {
    const list = [...this.watched.values()].filter((w) => w.eventId === eventId);
    if (!list.length) return;
    const now = Date.now();
    for (const w of list) this.recompute(w, now);
    this.flush();
    if (list.some((w) => w.player)) this.pullLineups(eventId);
    if (list.some((w) => w.cond && !decided(w))) this.pullExtra(eventId);
  }

  /** Recalcula o andamento de uma aposta com o estado atual do jogo (estatísticas do último lineups). */
  private recompute(w: Watched, now: number): void {
    const e = w.eventId ? this.feed.event(w.eventId) : undefined;
    if (!e) {
      w.live = null;
      return;
    }
    // Placar na ordem dos times do evento da casa (o Sofascore pode ter mandante e visitante trocados).
    const teams = splitTeams(w.bet.eventName);
    const swap = !!teams && sidesSwapped(e, teams);
    const hs = (swap ? e.awayScore : e.homeScore)?.current;
    const as = (swap ? e.homeScore : e.awayScore)?.current;
    const score = hs != null && as != null ? `${hs}:${as}` : (w.bet.score ?? undefined);
    const base = { clock: sofaClock(e as never, now), score, timer: sofaTimer(e as never, now), at: now };
    if (w.player) {
      const lu = this.lineups.get(e.id)?.value;
      const hit = lu ? lineupValue(lu, e, w.player) : undefined;
      if (hit?.out) {
        w.live = { state: 'even', text: `${hit.name} está fora do jogo (desfalque) · a casa costuma anular a aposta`, ...base };
        return;
      }
      // Em quadra ou no banco: só no basquete, com a bola rolando (no intervalo e depois do jogo a informação não vale).
      const playing = w.slug === 'basketball' && e.status?.type === 'inprogress' && !/half|pause|break|interval/i.test(e.status.description ?? '');
      const court = playing ? (hit ? hit.court : w.live?.court) : undefined;
      w.live = hit ? { ...playerProgress(hit.value, w.player), ...base } : (w.live ? { ...w.live, ...base } : { state: 'even', text: '', ...base });
      if (court) w.live.court = court;
      else delete w.live.court;
      return;
    }
    if (w.cond) {
      const p = this.condLive(w, w.cond, e as unknown as SofaEvent, now);
      if (p) {
        w.live = { ...p, ...base };
        return;
      }
    }
    if (w.bet.pick && hs != null && as != null) {
      w.live = { ...teamProgress(w.bet.pick, hs, as, w.slug === 'football' ? 'gols' : 'pontos'), ...base };
      return;
    }
    // Mercado sem andamento calculado: só placar e cronômetro.
    w.live = { state: 'even', text: '', ...base };
  }

  /** Jogos com aposta de jogador ou de número do jogo rolando agora (fora do intervalo): pede os números. */
  private pullPlaying(): void {
    const lineups = new Set<number>();
    const extra = new Set<number>();
    for (const w of this.watched.values()) {
      if ((!w.player && !w.cond) || !w.eventId) continue;
      const e = this.feed.event(w.eventId);
      if (!e || e.status?.type !== 'inprogress' || /half|pause|break|interval/i.test(e.status.description ?? '')) continue;
      if (w.player) lineups.add(w.eventId);
      if (w.cond && !decided(w)) extra.add(w.eventId);
    }
    for (const id of lineups) this.pullLineups(id);
    for (const id of extra) this.pullExtra(id);
  }

  /**
   * Andamento da aposta num número do jogo: monta o jogo como no histórico (estatísticas, narração,
   * lances) e confere a condição. undefined = os números ainda não chegaram.
   */
  private condLive(w: Watched, c: CmpCond, e: SofaEvent, now: number) {
    const x = this.extras.get(e.id);
    if (!x || !w.teams) return undefined;
    const need = timelineNeeds(c);
    const g = gameRec(e, e.homeTeam.id, 'football', x.stats ?? null, need.comments || need.incidents ? { comments: x.comments, incidents: x.incidents } : null);
    if (!g) return undefined;
    // Ordem da casa trocada no Sofascore: o "casa" da aposta é o visitante lá.
    const flip = sidesSwapped(e, w.teams);
    const value = condValue(c, g, flip);
    if (value === undefined) return undefined;
    const whose = c.who === 'sum' ? 'no jogo' : `do ${c.who === 'h' ? w.teams[0] : w.teams[1]}`;
    const when = isWin(c.per) ? (winOf(c.per)[0] === 0 ? `até ${winOf(c.per)[1] - 1}:59` : perLabel(c.per)) : c.per === 'ft' ? '' : perLabel(c.per);
    return condProgress(c, value, STAT_NAME[c.stat], whose, when, perEnded(c, e, now, x));
  }

  /** Estatísticas, narração e lances do jogo: uma busca por vez, no máximo a cada `statsMs`. */
  private pullExtra(eventId: number): void {
    const x = this.extras.get(eventId) ?? { at: 0 };
    this.extras.set(eventId, x);
    if (x.busy) return void (x.again = true);
    const wait = this.statsMs - (Date.now() - x.at);
    if (wait > 0) {
      if (!x.timer) x.timer = setTimeout(() => ((x.timer = undefined), this.pullExtra(eventId)), wait);
      return;
    }
    const conds = [...this.watched.values()].filter((w) => w.eventId === eventId && w.cond).map((w) => w.cond!);
    if (!conds.length) return;
    const stats = conds.some((c) => !isWin(c.per) && c.stat !== 'score');
    const need = conds.map(timelineNeeds).reduce((a, b) => ({ comments: a.comments || b.comments, incidents: a.incidents || b.incidents }), { comments: false, incidents: false });
    x.busy = true;
    x.at = Date.now();
    const ttl = Math.max(500, this.statsMs - 200);
    void Promise.all([
      stats ? this.sofa.get<SofaEventStats>(`event/${eventId}/statistics`, ttl).catch(() => null) : undefined,
      need.comments ? this.sofa.eventComments<SofaComment>(eventId, ttl).catch(() => null) : undefined,
      need.incidents ? this.sofa.eventIncidents<SofaIncident>(eventId, ttl).catch(() => null) : undefined,
    ]).then(([st, comments, incidents]) => {
      x.busy = false;
      if (st) x.stats = st;
      if (comments) x.comments = comments;
      if (incidents) x.incidents = incidents;
      const list = [...this.watched.values()].filter((w) => w.eventId === eventId && w.cond);
      if (list.length) {
        const now = Date.now();
        for (const w of list) this.recompute(w, now);
        this.flush();
      }
      if (x.again) {
        x.again = false;
        this.pullExtra(eventId);
      }
    });
  }

  /**
   * Estatísticas dos jogadores no jogo: uma busca por vez e no máximo a cada `lineupsMs`. Mudança
   * no meio da janela agenda mais uma busca quando ela fechar (a jogada pode ter mexido no número).
   */
  private pullLineups(eventId: number): void {
    const c = this.lineups.get(eventId) ?? { at: 0, value: null };
    this.lineups.set(eventId, c);
    if (c.busy) return void (c.again = true);
    const wait = this.lineupsMs - (Date.now() - c.at);
    if (wait > 0) {
      if (!c.timer) c.timer = setTimeout(() => ((c.timer = undefined), this.pullLineups(eventId)), wait);
      return;
    }
    c.busy = true;
    c.at = Date.now();
    void this.sofa
      .get<SofaLineups>(`event/${eventId}/lineups`, Math.max(500, this.lineupsMs - 200))
      .catch(() => null)
      .then((value) => {
        c.busy = false;
        if (value) c.value = value;
        const list = [...this.watched.values()].filter((w) => w.eventId === eventId && w.player);
        if (list.length) {
          const now = Date.now();
          for (const w of list) this.recompute(w, now);
          this.flush();
        }
        if (c.again) {
          c.again = false;
          this.pullLineups(eventId);
        }
        if (this.lineups.size > 200) for (const k of [...this.lineups.keys()].slice(0, 100)) if (!this.lineups.get(k)?.busy) this.lineups.delete(k);
      });
  }

  /** Manda a cada usuário só os andamentos que mudaram. */
  private flush(): void {
    const byUser = new Map<number, LiveItem[]>();
    for (const w of this.watched.values()) {
      const l = w.live;
      const sig = l ? JSON.stringify([l.state, l.text, l.current, l.target, l.clock, l.score, l.timer?.running, l.timer?.mode, l.court]) : 'null';
      if (sig === w.sent) continue;
      w.sent = sig;
      for (const u of w.users) {
        const list = byUser.get(u) ?? [];
        list.push({ listingId: w.bet.listingId, live: l });
        byUser.set(u, list);
      }
    }
    for (const [u, items] of byUser) this.push(u, items);
    // Bateu/estourou e, depois, o jogo acabou: cada etapa avisa uma vez (a casa costuma pagar no fim).
    const decided: LiveItem[] = [];
    for (const w of this.watched.values()) {
      const l = w.live;
      if (!l) continue;
      const stage = l.state === 'won' || l.state === 'lost' ? l.state : null;
      const ended = l.clock === 'Encerrado';
      w.stages ??= new Set();
      const fresh = (stage && !w.stages.has(stage)) || (ended && !w.stages.has('ended'));
      if (stage) w.stages.add(stage);
      if (ended) w.stages.add('ended');
      if (fresh) decided.push({ listingId: w.bet.listingId, live: l });
    }
    if (decided.length) this.onDecided?.(decided);
  }
}

const decided = (w: Watched) => w.live?.state === 'won' || w.live?.state === 'lost';

/** Aposta de time num número do jogo que o ao vivo sabe acompanhar (futebol, sem ser de jogador). */
function condOf(bet: LiveBet, player: PlayerPick | null, slug: string | null): { cond?: CmpCond; teams?: [string, string] } {
  if (player || slug !== 'football') return {};
  const teams = splitTeams(bet.eventName);
  const q = teams ? parseQuery(bet.market, bet.selection, bet.eventName, 'football') : null;
  const c = q && q.team.length === 1 && !q.players.length && !q.unknown.length ? q.team[0]!.cond : null;
  if (!c || c.k !== 'cmp' || c.who === 'diff' || c.op === 'eq') return {};
  // Gols no jogo/tempo: o andamento pelo placar (pick do modelo) já cobre.
  if (c.stat === 'score' && !isWin(c.per) && bet.pick) return {};
  return { cond: c, teams: teams! };
}

/**
 * A parte do jogo da aposta já acabou? Tempo: intervalo/fim de jogo. Janela: o tempo dela acabou, a
 * narração já passou do último minuto dela (chega em lotes, até ~1,5 min atrasada; antes disso um
 * escanteio aos 14:50 ainda pode aparecer) ou, sem narração, o relógio passou 3 min do fim.
 */
function perEnded(c: CmpCond, e: SofaEvent, now: number, x?: Extra): boolean {
  const d = e.status?.description ?? '';
  if (e.status?.type === 'finished') return true;
  const half = /halftime|half time|intervalo/i.test(d);
  const second = /2nd half|second half|2º tempo/i.test(d);
  if (c.per === 'ft' || c.per === 'h2') return false;
  if (c.per === 'h1') return half || second;
  const [, b] = winOf(c.per);
  if (b <= 45 && (half || second)) return true;
  if (timelineNeeds(c).comments && x?.comments?.some((m) => m.time != null && m.time > b && (b <= 45 || m.periodName === '2ND'))) return true;
  const t = sofaTimer(e as never, now);
  return !!t && t.secs >= b * 60 + (timelineNeeds(c).comments ? 180 : 90);
}
