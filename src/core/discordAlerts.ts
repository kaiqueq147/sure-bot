import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bookName } from './books.js';
import { createLogger, sleep } from './logger.js';
import type { BookId, PromoListing } from '../types.js';

/**
 * Alerta no Discord quando aparece uma promoção (odd aumentada ou Super Odd) com a odd exata de
 * `promoOdds` (comparada em 2 casas: 1,50 casa com 1,50, não com 1,55).
 *
 * Uma mensagem por promoção e odd: a mesma promoção só volta a avisar se a odd mudar e voltar a
 * bater. As já avisadas ficam em `seenPath` (volume), para um restart/deploy não repetir tudo.
 * Envio em fila, um por vez, respeitando o `retry_after` do 429 do Discord.
 */
export interface DiscordAlertOptions {
  webhookUrl: string;
  promoOdds: number[];
  mentionHere: boolean;
  publicUrl: string;
  seenPath: string;
}

const log = createLogger('discord');
const SEEN_TTL_MS = 3 * 24 * 3_600_000;
const COLOR = 0x8fd7ff;

const cents = (n: number) => Math.round(n * 100);
const fmtOdd = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
/** Casa sem o sufixo das fontes de aumentadas ("stake_boost" → "stake"). */
const baseBook = (b: string) => b.replace(/_boost$/, '') as BookId;

export function promoMessage(p: PromoListing, o: Pick<DiscordAlertOptions, 'mentionHere' | 'publicUrl'>) {
  const book = baseBook(p.book);
  const name = bookName(book);
  const odd = p.baseOdds ? `~~${fmtOdd(p.baseOdds)}~~ → **${fmtOdd(p.odds)}**` : `**${fmtOdd(p.odds)}**`;
  const fields = [
    { name: 'Odd', value: odd, inline: true },
    ...(p.boostPct != null ? [{ name: 'Aumento', value: `+${p.boostPct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`, inline: true }] : []),
    ...(p.maxStake ? [{ name: 'Aposta máx.', value: `${p.currency === 'USD' ? '$' : 'R$'} ${p.maxStake.toLocaleString('pt-BR')}`, inline: true }] : []),
    ...(p.startTime ? [{ name: 'Início', value: `<t:${Math.floor(p.startTime / 1000)}:f>`, inline: true }] : []),
    ...(p.endsAt ? [{ name: 'Expira', value: `<t:${Math.floor(p.endsAt / 1000)}:R>`, inline: true }] : []),
  ];
  return {
    content: `${o.mentionHere ? '@here ' : ''}Odd ${fmtOdd(p.odds)} aumentada na **${name}**`,
    allowed_mentions: { parse: o.mentionHere ? ['everyone'] : [] },
    embeds: [
      {
        author: { name, icon_url: `${o.publicUrl}/icons/books/${book}.png` },
        thumbnail: { url: `${o.publicUrl}/icons/books/${book}.png` },
        title: p.eventName.slice(0, 256),
        url: p.url,
        description: [`**${p.selection}**`, p.market, p.league, `\n[Abrir na ${name}](${p.url})`].filter(Boolean).join('\n').slice(0, 4000),
        fields,
        color: COLOR,
        footer: { text: 'Hero Sures · Promoções' },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export class DiscordPromoAlerts {
  private readonly seen = new Map<string, number>();
  private readonly queue: PromoListing[] = [];
  private sending = false;

  constructor(private readonly opts: DiscordAlertOptions) {
    try {
      const saved = JSON.parse(readFileSync(opts.seenPath, 'utf8')) as Record<string, number>;
      for (const [k, at] of Object.entries(saved)) this.seen.set(k, at);
    } catch {
      /* primeira vez: nada salvo */
    }
    log.info(`alerta de promoções ligado (odds ${opts.promoOdds.map(fmtOdd).join(', ')})`);
  }

  /** Recebe a lista inteira de promoções válidas a cada mudança. */
  check(list: PromoListing[]): void {
    const now = Date.now();
    let added = false;
    for (const p of list) {
      if (!this.opts.promoOdds.some((t) => cents(t) === cents(p.odds))) continue;
      const key = `${p.id}@${cents(p.odds)}`;
      if (this.seen.has(key)) continue;
      this.seen.set(key, now);
      this.queue.push(p);
      added = true;
    }
    if (!added) return;
    for (const [k, at] of this.seen) if (now - at > SEEN_TTL_MS) this.seen.delete(k);
    this.save();
    void this.drain();
  }

  private save(): void {
    try {
      mkdirSync(path.dirname(this.opts.seenPath), { recursive: true });
      writeFileSync(this.opts.seenPath, JSON.stringify(Object.fromEntries(this.seen)));
    } catch (err) {
      log.warn(`não salvou as promoções avisadas: ${(err as Error).message}`);
    }
  }

  private async drain(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length) {
        const p = this.queue[0];
        const wait = await this.send(p);
        if (wait > 0) {
          await sleep(wait);
          continue;
        }
        this.queue.shift();
        await sleep(1_000);
      }
    } finally {
      this.sending = false;
    }
  }

  /** Envia uma promoção; devolve quanto esperar antes de tentar de novo (0 = pronto). */
  private async send(p: PromoListing): Promise<number> {
    try {
      const r = await fetch(this.opts.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(promoMessage(p, this.opts)),
        signal: AbortSignal.timeout(15_000),
      });
      if (r.status === 429) {
        const body = (await r.json().catch(() => ({}))) as { retry_after?: number };
        return Math.ceil((body.retry_after ?? 2) * 1000) + 250;
      }
      if (!r.ok) log.warn(`webhook respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
      else log.info(`avisou ${bookName(baseBook(p.book))}: ${p.eventName} · ${p.selection} @ ${fmtOdd(p.odds)}`);
    } catch (err) {
      log.warn(`webhook falhou: ${(err as Error).message}`);
    }
    return 0;
  }
}
