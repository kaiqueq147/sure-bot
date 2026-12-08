import { createLogger } from './logger.js';

/**
 * Cotação do dólar em reais, para mostrar em R$ as apostas nas casas brasileiras (a banca do
 * painel é em dólar). Fonte: AwesomeAPI (`/json/last/USD-BRL`, pública e sem chave), a cada
 * `intervalMs`; enquanto não responde, usa o valor de reserva da configuração.
 */
export interface FxRate {
  usdBrl: number;
  /** epoch ms da cotação (ou do valor de reserva) */
  at: number;
  source: 'awesomeapi' | 'config';
}

export class FxRates {
  private rate: FxRate;
  private timer?: NodeJS.Timeout;
  private readonly log = createLogger('fx');

  constructor(private readonly opts: { url: string; fallbackUsdBrl: number; intervalMs: number }) {
    this.rate = { usdBrl: opts.fallbackUsdBrl, at: Date.now(), source: 'config' };
  }

  get(): FxRate {
    return this.rate;
  }

  start(): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.opts.intervalMs);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private async refresh(): Promise<void> {
    try {
      const res = await fetch(this.opts.url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { USDBRL?: { bid?: string; timestamp?: string } };
      const bid = Number(body.USDBRL?.bid);
      if (!(bid > 1 && bid < 50)) throw new Error('cotação inválida');
      const ts = Number(body.USDBRL?.timestamp) * 1000;
      this.rate = { usdBrl: bid, at: Number.isFinite(ts) && ts > 0 ? ts : Date.now(), source: 'awesomeapi' };
    } catch (err) {
      this.log.warn(`cotação USD-BRL indisponível, usando ${this.rate.usdBrl.toFixed(2)}`, err);
    }
  }
}
