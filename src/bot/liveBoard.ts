/**
 * Ao vivo em tempo real das apostas pegas (aba Resultados): enquanto algum painel olha, acha o jogo
 * de cada aposta em andamento no Sofascore, acompanha as mudanças pelo websocket dele e manda ao
 * painel cada andamento novo na hora (placar, estatística do jogador, cronômetro).
 *
 *  - A cada `refreshMs`: lista as apostas em andamento de quem olha, acha o jogo na lista ao vivo do
 *    Sofascore (REST) e semeia o estado no websocket.
 *  - Mudança no websocket: recalcula as apostas daquele jogo. Aposta de jogador pede as estatísticas
 *    do jogo (lineups), no máximo a cada `lineupsMs` por jogo.
 *  - Só manda o que mudou (texto, placar, cronômetro parado/andando).
 */
import { createLogger } from '../core/logger.js';
import type { Sofascore, SofaEvent } from '../sources/sofascore.js';
import type { LiveEvent, SofaLive } from '../sources/sofaLive.js';
import { sofaSport, splitTeams, type Pick } from './boostModel.js';
import { findLiveEvent, lineupValue, playerProgress, sofaClock, sofaTimer, teamProgress, type LiveProgress, type SofaLineups } from './liveProgress.js';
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

interface Watched {
  bet: LiveBet;
  player: PlayerPick | null;
  slug: string | null;
  eventId?: number;
  users: Set<number>;
  /** Assinatura do último enviado (para mandar só o que mudou) */
  sent?: string;
  live: LiveProgress | null;
}

export interface LiveBoardOptions {
  refreshMs?: number;
  lineupsMs?: number;
}

export class LiveBoard {
  private users = new Set<number>();
  private watched = new Map<string, Watched>();
  private lineups = new Map<number, { at: number; value: SofaLineups | null; pending?: Promise<void> }>();
  private refreshTimer?: NodeJS.Timeout;
  private refreshing = false;
  private readonly refreshMs: number;
  private readonly lineupsMs: number;

  constructor(
    private readonly bets: (userId: number) => LiveBet[],
    private readonly sofa: Sofascore,
    private readonly feed: SofaLive,
    /** Manda ao painel do usuário os andamentos que mudaram */
    private readonly push: (userId: number, items: LiveItem[]) => void,
    opts: LiveBoardOptions = {},
  ) {
    this.refreshMs = opts.refreshMs ?? 30_000;
    this.lineupsMs = opts.lineupsMs ?? 6_000;
    feed.onChange((id) => void this.changed(id));
  }

  /** Usuários com a aba Resultados aberta agora. Sem ninguém, para tudo. */
  watch(users: Set<number>): void {
    const added = [...users].some((u) => !this.users.has(u));
    this.users = new Set(users);
    if (!this.users.size) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
      this.watched.clear();
      this.feed.watchSports([]);
      this.feed.prune(new Set());
      return;
    }
    if (!this.refreshTimer) {
      this.refreshTimer = setInterval(() => void this.refresh(), this.refreshMs);
      this.refreshTimer.unref?.();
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
          const item: Watched = w ? { ...w, bet, users: next.has(bet.listingId) ? w.users : new Set() } : { bet, player, slug, users: new Set(), live: null };
          item.users.add(u);
          next.set(bet.listingId, item);
        }
      this.watched = next;
      // Jogo de cada aposta na lista ao vivo do Sofascore (uma busca por esporte).
      const slugs = new Set([...next.values()].map((w) => w.slug).filter((s): s is string => !!s));
      for (const slug of slugs) {
        const list = await this.sofa.get<{ events?: SofaEvent[] }>(`sport/${slug}/events/live`, 15_000).catch(() => null);
        for (const w of next.values()) {
          if (w.slug !== slug || w.eventId) continue;
          const teams = splitTeams(w.bet.eventName);
          const e = teams ? findLiveEvent(list?.events ?? [], teams[0], teams[1]) : undefined;
          if (e) w.eventId = e.id;
        }
        // Estado novo do REST para todos os jogos acompanhados (corrige o que o websocket perdeu).
        for (const e of list?.events ?? []) if ([...next.values()].some((w) => w.eventId === e.id)) this.feed.seed(e);
      }
      this.feed.prune(new Set([...next.values()].map((w) => w.eventId).filter((x): x is number => x != null)));
      this.feed.watchSports(slugs);
      for (const w of next.values()) await this.recompute(w, now, true);
      this.flush();
    } catch (err) {
      log.warn('não consegui atualizar o ao vivo', err);
    } finally {
      this.refreshing = false;
    }
  }

  private async changed(eventId: number): Promise<void> {
    const list = [...this.watched.values()].filter((w) => w.eventId === eventId);
    if (!list.length) return;
    for (const w of list) await this.recompute(w, Date.now(), false);
    this.flush();
  }

  /** Recalcula o andamento de uma aposta com o estado atual do jogo. */
  private async recompute(w: Watched, now: number, fetchLineups: boolean): Promise<void> {
    const e = w.eventId ? this.feed.event(w.eventId) : undefined;
    if (!e) {
      w.live = null;
      return;
    }
    const hs = e.homeScore?.current;
    const as = e.awayScore?.current;
    const score = hs != null && as != null ? `${hs}:${as}` : (w.bet.score ?? undefined);
    const base = { clock: sofaClock(e as never, now), score, timer: sofaTimer(e as never, now), at: now };
    if (w.player) {
      const lu = await this.lineupsOf(e, now, fetchLineups);
      const hit = lu ? lineupValue(lu, e, w.player) : undefined;
      w.live = hit ? { ...playerProgress(hit.value, w.player), ...base } : (w.live ? { ...w.live, ...base } : { state: 'even', text: '', ...base });
      return;
    }
    if (w.bet.pick && hs != null && as != null) {
      w.live = { ...teamProgress(w.bet.pick, hs, as, w.slug === 'football' ? 'gols' : 'pontos'), ...base };
      return;
    }
    // Mercado sem andamento calculado: só placar e cronômetro.
    w.live = { state: 'even', text: '', ...base };
  }

  /** Estatísticas dos jogadores no jogo, no máximo a cada `lineupsMs` (a mudança seguinte usa o guardado). */
  private async lineupsOf(e: LiveEvent, now: number, force: boolean): Promise<SofaLineups | null> {
    const c = this.lineups.get(e.id);
    if (c && !force && now - c.at < this.lineupsMs) {
      // Mudança no meio da janela: pede de novo quando ela fechar (a jogada pode ter mexido na estatística).
      if (!c.pending) {
        c.pending = new Promise<void>((r) => setTimeout(r, this.lineupsMs - (now - c.at))).then(async () => {
          c.pending = undefined;
          await this.changed(e.id);
        });
      }
      return c.value;
    }
    const value = await this.sofa.get<SofaLineups>(`event/${e.id}/lineups`, 2_000).catch(() => null);
    this.lineups.set(e.id, { at: now, value: value ?? c?.value ?? null });
    if (this.lineups.size > 200) for (const k of [...this.lineups.keys()].slice(0, 100)) this.lineups.delete(k);
    return value ?? c?.value ?? null;
  }

  /** Manda a cada usuário só os andamentos que mudaram. */
  private flush(): void {
    const byUser = new Map<number, LiveItem[]>();
    for (const w of this.watched.values()) {
      const l = w.live;
      const sig = l ? JSON.stringify([l.state, l.text, l.current, l.target, l.clock, l.score, l.timer?.running, l.timer?.mode]) : 'null';
      if (sig === w.sent) continue;
      w.sent = sig;
      for (const u of w.users) {
        const list = byUser.get(u) ?? [];
        list.push({ listingId: w.bet.listingId, live: l });
        byUser.set(u, list);
      }
    }
    for (const [u, items] of byUser) this.push(u, items);
  }
}
