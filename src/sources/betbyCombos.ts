import type { BookId, Game, PromoListing } from '../types.js';

/**
 * "Múltipla do dia" das casas Betby (Bingo em Casa): o widget de promoções da Betby
 * (`{promoApi}/promo/widget/{brand}/{lang}`, público, sem login) lista múltiplas com multiplicador
 * (ex.: ×1,15) por ids de evento/mercado/seleção. As odds de cada perna vêm do feed de odds que a
 * fonte Betby já mantém; a odd final = produto das pernas × multiplicador.
 */

export interface BetbyWidgetLeg {
  event_id: string;
  market_id: string;
  specifier: string;
  outcome_id: string;
  is_bet_builder?: boolean;
}

export interface BetbyWidget {
  [section: string]: Array<{
    id: string;
    view: string;
    activate_from?: number;
    activate_to?: number;
    payload?: unknown;
  }>;
}

/** Perna resolvida pelo feed de odds */
export interface ResolvedLeg {
  odds: number;
  home: string;
  away: string;
  startTime: number;
  game?: Game;
  league?: string;
  url: string;
}

export type LegLookup = (leg: BetbyWidgetLeg) => ResolvedLeg | null;

const param = (specifier: string, name: string) => new RegExp(`(?:^|\\|)${name}=([^|]+)`).exec(specifier)?.[1];

/** Nome da seleção nos mercados Sportradar mais comuns da múltipla do dia. */
export function legLabel(leg: BetbyWidgetLeg, home: string, away: string): { market: string; selection: string } {
  const total = param(leg.specifier, 'total');
  const hcp = param(leg.specifier, 'hcp');
  switch (leg.market_id) {
    case '1':
      return { market: 'Resultado', selection: ({ '1': home, '2': 'Empate', '3': away } as Record<string, string>)[leg.outcome_id] ?? `#${leg.outcome_id}` };
    case '10':
      return { market: 'Dupla chance', selection: ({ '9': `${home} ou empate`, '10': `${home} ou ${away}`, '11': `Empate ou ${away}` } as Record<string, string>)[leg.outcome_id] ?? `#${leg.outcome_id}` };
    case '11':
      return { market: 'Empate anula', selection: leg.outcome_id === '4' ? home : leg.outcome_id === '5' ? away : `#${leg.outcome_id}` };
    // Totais e handicaps incluindo prorrogação/entradas extras (basquete 225/223, beisebol 258/256).
    case '225':
    case '258':
      return { market: `Total de pontos ${total}`, selection: leg.outcome_id === '12' ? `Mais de ${total}` : leg.outcome_id === '13' ? `Menos de ${total}` : `#${leg.outcome_id}` };
    case '223':
    case '256':
      return { market: `Handicap ${hcp}`, selection: leg.outcome_id === '1714' ? home : leg.outcome_id === '1715' ? away : `#${leg.outcome_id}` };
    case '18':
      return { market: `Total de gols ${total}`, selection: leg.outcome_id === '12' ? `Mais de ${total}` : leg.outcome_id === '13' ? `Menos de ${total}` : `#${leg.outcome_id}` };
    case '29':
      return { market: 'Ambas marcam', selection: leg.outcome_id === '74' ? 'Sim' : leg.outcome_id === '76' ? 'Não' : `#${leg.outcome_id}` };
    case '16':
      return { market: `Handicap ${hcp}`, selection: leg.outcome_id === '1714' ? home : leg.outcome_id === '1715' ? away : `#${leg.outcome_id}` };
    case '186':
    case '219':
    case '251':
      return { market: 'Vencedor', selection: leg.outcome_id === '4' ? home : leg.outcome_id === '5' ? away : `#${leg.outcome_id}` };
    default:
      return { market: `Mercado ${leg.market_id}${leg.specifier ? ` (${leg.specifier})` : ''}`, selection: `#${leg.outcome_id}` };
  }
}

/**
 * Múltiplas do dia com odd calculada. Fica de fora a múltipla com perna que o feed não tem (jogo
 * já encerrado, mercado suspenso) ou que já começou: a odd não seria a do site.
 */
export function parseBetbyCombos(widget: BetbyWidget, lookup: LegLookup, book: BookId, sportsUrl: string, now = Date.now()): PromoListing[] {
  const out: PromoListing[] = [];
  for (const block of Object.values(widget ?? {}).flat()) {
    if (block?.view !== 'combo_of_the_day' || !Array.isArray(block.payload)) continue;
    const nowSec = now / 1000;
    if ((block.activate_from && block.activate_from > nowSec) || (block.activate_to && block.activate_to < nowSec)) continue;
    for (const combo of block.payload as Array<{ multiplier?: string; bonus_id?: string; event_bet_data?: BetbyWidgetLeg[] }>) {
      const mult = Number(combo.multiplier);
      const legs = combo.event_bet_data ?? [];
      if (!(mult > 1) || legs.length < 2 || legs.some((l) => l.is_bet_builder)) continue;
      const resolved = legs.map((l) => ({ l, r: lookup(l) }));
      if (resolved.some(({ r }) => !r || r.startTime <= now)) continue;
      const base = resolved.reduce((p, { r }) => p * r!.odds, 1);
      const parts = resolved.map(({ l, r }) => {
        const { market, selection } = legLabel(l, r!.home, r!.away);
        return { event: `${r!.home} vs ${r!.away}`, market, selection };
      });
      const games = new Set(resolved.map(({ r }) => r!.game).filter(Boolean));
      out.push({
        id: `${book}:combo:${combo.bonus_id ?? legs.map((l) => `${l.event_id}/${l.market_id}/${l.specifier}/${l.outcome_id}`).join('+')}`,
        book,
        kind: 'special',
        game: games.size === 1 ? [...games][0] : undefined,
        eventName: `Múltipla do dia · ${legs.length} seleções`,
        league: parts.map((p) => p.event).join(' · '),
        startTime: Math.min(...resolved.map(({ r }) => r!.startTime)),
        market: `Múltipla ×${mult.toFixed(2).replace('.', ',')}`,
        selection: parts.map((p) => `${p.event}: ${p.selection}${p.market === 'Resultado' || p.market === 'Vencedor' ? '' : ` (${p.market})`}`).join(' + '),
        baseOdds: base,
        odds: base * mult,
        boostPct: (mult - 1) * 100,
        currency: 'BRL',
        coverable: false,
        url: sportsUrl,
        updatedAt: now,
      });
    }
  }
  return out;
}
