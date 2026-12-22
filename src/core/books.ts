import type { BookId } from '../types.js';

/** Nome de cada casa nos avisos das oportunidades. */
export const BOOK_NAMES: Record<BookId, string> = {
  polymarket: 'Polymarket',
  thunderpick: 'Thunderpick',
  duel: 'Duel',
  cloudbet: 'Cloudbet',
  stake: 'Stake',
  golazo: 'Golazo',
  play99: '99play',
  br365: 'BR365',
  fut365: 'fut365',
  chute: 'Chute da Sorte',
  oddsturbo: 'OddsTurbo',
  bingoemcasa: 'Bingo em Casa',
  altenar: 'Altenar',
  trunfo: 'Trunfo',
  velvetspin: 'Velvet Spin',
  betarobet: 'Betarobet',
  betou: 'Betou',
  spartans: 'Spartans',
  apexium: 'Apexium',
  kalshi: 'Kalshi',
  jugabet: 'Jugabet',
  pimba: 'Pimba',
};

export const bookName = (book: BookId): string => BOOK_NAMES[book] ?? book;
