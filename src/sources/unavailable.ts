import type { Source, SourceStatus } from '../types.js';

/**
 * Fonte que não roda neste servidor (ex.: sem navegador e a casa recusa o IP). Não faz pedido
 * nenhum: só aparece no painel de fontes com o motivo e o que fazer para ligar.
 */
export class UnavailableSource implements Source {
  readonly name: string;

  constructor(
    private readonly book: SourceStatus['book'],
    private readonly reason: string,
  ) {
    this.name = String(book);
  }

  start(): void {}

  stop(): void {}

  status(): SourceStatus {
    return { book: this.book, state: 'disconnected', quotes: 0, detail: this.reason };
  }
}
