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
  betarobet: 'Betarobet',
  velvetspin: 'Velvet Spin',
  spartans: 'Spartans',
};

export const bookName = (book: BookId): string => BOOK_NAMES[book] ?? book;
