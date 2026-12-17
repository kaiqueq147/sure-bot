/**
 * Alerta de promoções no Discord: serviço próprio no Railway (`fn()` em railway.ts), separado do
 * site. O site pode ser reimplantado à vontade: este serviço não reinicia com ele e lembra o que
 * já avisou (volume), então o mesmo sinal não volta a tocar.
 *
 * A cada `POLL_MS` lê `GET <SURE_URL>/internal/promos` (cabeçalho `x-internal-token`) e avisa no
 * webhook as promoções com a odd aumentada exata (2 casas) de `DISCORD_PROMO_ODDS`, mais as odds
 * extras de cada casa em `DISCORD_BOOK_ODDS` ("br365:1.55,fut365:1.55": essas casas às vezes pagam 1,55).
 * Chave de "já avisado": casa + jogo + seleção + odd (o id interno muda quando o site reinicia).
 * Na primeira vez, sem memória salva, só registra o que já existe, sem avisar.
 *
 * Quando o site diz que a aumentada ainda está sendo analisada (`analyzing`), espera até
 * `ANALYSIS_WAIT_MS` pela análise do modelo (chance, valor e últimos jogos dos times) e avisa
 * sem ela se não chegar.
 *
 * Arquivo único, sem dependências: o `fn()` embute este código no comando de início (Bun).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Promo {
  id: string;
  book: string;
  bookName?: string;
  eventName: string;
  league?: string;
  market: string;
  selection: string;
  baseOdds?: number;
  odds: number;
  boostPct?: number;
  maxStake?: number;
  currency?: string;
  startTime?: number;
  endsAt?: number;
  url: string;
  /** Análise do modelo do site (null = sem análise) */
  analysis?: Analysis | null;
  /** O site ainda vai analisar esta aumentada */
  analyzing?: boolean;
}

export interface PastGame {
  for: number;
  against: number;
  home: boolean;
  at: number;
  opp?: string;
}

export interface PlayerHistory {
  name: string;
  label: string;
  line: number;
  over: boolean;
  hits: number;
  n: number;
  avg: number;
  games: Array<{ at: number; opp: string; home: boolean; value: number }>;
}

export interface Analysis {
  verdict: 'boa' | 'neutra' | 'fraca' | null;
  p: number | null;
  pMarket: number | null;
  pHist: number | null;
  histGames: number;
  ev: number | null;
  notes: string[];
  form: { home: string; away: string; homeName?: string; awayName?: string; last?: { home: PastGame[]; away: PastGame[] }; player?: PlayerHistory } | null;
}

export interface AlertConfig {
  promoOdds: number[];
  /** Odds a mais por casa: { br365: [1.55] } */
  bookOdds?: Record<string, number[]>;
  mentionHere: boolean;
  publicUrl: string;
}

const SEEN_TTL_MS = 3 * 24 * 3_600_000;
export const ANALYSIS_WAIT_MS = 4 * 60_000;
const COLOR = 0x8fd7ff;
const cents = (n: number) => Math.round(n * 100);
const fmtOdd = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Mesmo sinal = mesma casa, jogo, seleção e odd. */
export const promoKey = (p: Promo) => [p.book, norm(p.eventName), norm(p.selection), cents(p.odds)].join('|');
export const matches = (p: Promo, cfg: Pick<AlertConfig, 'promoOdds' | 'bookOdds'>) =>
  [...cfg.promoOdds, ...(cfg.bookOdds?.[p.book] ?? [])].some((t) => cents(t) === cents(p.odds));

/** "br365:1.55,fut365:1.55" -> { br365: [1.55], fut365: [1.55] } */
export function parseBookOdds(raw: string): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const part of raw.split(',')) {
    const [book, odd] = part.split(':').map((s) => s.trim());
    const v = Number(odd?.replace(',', '.'));
    if (book && v > 1) (out[book] ??= []).push(v);
  }
  return out;
}

const VERDICT = { boa: '✅ Boa', neutra: '➖ Neutra', fraca: '❌ Fraca' } as const;
const pct = (n: number) => `${Math.round(n * 100)}%`;
const day = (at: number) => new Date(at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });

/** Campos da análise: veredito, chance e valor, e os últimos jogos de cada time. */
export function analysisFields(a: Analysis | null | undefined) {
  if (!a) return [];
  // Sem nota (jogador, parcial, jogo fora da fonte de estatísticas): mostra a chance pelo mercado e a forma dos times.
  const noHist = /^(mercado sem histórico|sem histórico do jogo)/;
  const lines = [
    a.verdict
      ? `**${VERDICT[a.verdict]}** · bateu **${a.pHist != null ? pct(a.pHist) : '—'}** em ${a.histGames} jogos`
      : `**Sem nota** · ${a.notes.some((n) => n.startsWith('sem histórico do jogo')) ? 'jogo sem histórico na fonte de estatísticas' : 'sem histórico desse tipo de aposta (jogador, parcial ou handicap)'}`,
    !a.verdict && a.pMarket != null ? `Chance pelo mercado: **${pct(a.pMarket)}** (odd justa ${fmtOdd(1 / a.pMarket)})` : '',
    ...a.notes.filter((n) => !noHist.test(n)).map((n) => `• ${n}`),
  ].filter(Boolean);
  const out = [{ name: 'Análise do modelo', value: lines.join('\n').slice(0, 1024), inline: false }];
  const team = (name: string | undefined, form: string, games: PastGame[] | undefined) => {
    if (!games?.length) return;
    const rows = games.map((g) => {
      const res = g.for > g.against ? 'V' : g.for < g.against ? 'D' : 'E';
      return `\`${res}\` ${g.for}-${g.against} ${g.home ? 'vs' : '@'} ${g.opp ?? '?'} · ${day(g.at)}`;
    });
    out.push({ name: `${name ?? 'Time'} · ${form}`.slice(0, 256), value: rows.join('\n').slice(0, 1024), inline: true });
  };
  const f = a.form;
  const pl = f?.player;
  if (pl?.games.length) {
    // Aposta de jogador: o jogo a jogo dele na estatística da aposta, no lugar dos times.
    const num = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    const hit = (v: number) => (pl.over ? v > pl.line : v < pl.line);
    const rows = pl.games.map((g) => `${hit(g.value) ? '✅' : '❌'} **${num(g.value)}** ${g.home ? 'vs' : '@'} ${g.opp} · ${day(g.at)}`);
    out.push({
      name: `${pl.name} · ${pl.label} (${pl.over ? 'mais' : 'menos'} de ${num(pl.line)})`.slice(0, 256),
      value: [`Bateu **${pl.hits} de ${pl.n}** · média ${num(pl.avg)}`, ...rows].join('\n').slice(0, 1024),
      inline: false,
    });
  } else if (f) {
    team(f.homeName, f.home, f.last?.home);
    team(f.awayName, f.away, f.last?.away);
  }
  return out;
}

export function promoMessage(p: Promo, cfg: AlertConfig) {
  const name = p.bookName || p.book;
  const icon = `${cfg.publicUrl}/icons/books/${p.book}.png`;
  const money = (v: number) => `${p.currency === 'BRL' ? 'R$' : '$'} ${v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}`;
  const fields = [
    { name: 'Odd', value: p.baseOdds ? `~~${fmtOdd(p.baseOdds)}~~ → **${fmtOdd(p.odds)}**` : `**${fmtOdd(p.odds)}**`, inline: true },
    ...(p.boostPct != null ? [{ name: 'Aumento', value: `+${p.boostPct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`, inline: true }] : []),
    ...(p.maxStake ? [{ name: 'Aposta máx.', value: money(p.maxStake), inline: true }] : []),
    ...(p.startTime ? [{ name: 'Início', value: `<t:${Math.floor(p.startTime / 1000)}:f>`, inline: true }] : []),
    ...(p.endsAt ? [{ name: 'Expira', value: `<t:${Math.floor(p.endsAt / 1000)}:R>`, inline: true }] : []),
  ];
  return {
    content: `${cfg.mentionHere ? '@here ' : ''}Odd ${fmtOdd(p.odds)} aumentada na **${name}**`,
    allowed_mentions: { parse: cfg.mentionHere ? ['everyone'] : [] },
    embeds: [
      {
        author: { name, icon_url: icon },
        thumbnail: { url: icon },
        title: p.eventName.slice(0, 256),
        url: p.url,
        description: [`**${p.selection}**`, p.market, p.league, `\n[Abrir na ${name}](${p.url})`].filter(Boolean).join('\n').slice(0, 4000),
        fields: [...fields, ...analysisFields(p.analysis)],
        color: COLOR,
        footer: { text: 'Hero Sures · Promoções' },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/** Memória do que já foi avisado (chave → quando), com o arquivo no volume. */
export class Seen {
  readonly map = new Map<string, number>();
  readonly existed: boolean;
  constructor(private readonly file: string) {
    let existed = false;
    try {
      for (const [k, at] of Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>)) this.map.set(k, at);
      existed = true;
    } catch {
      /* primeira vez */
    }
    this.existed = existed;
  }
  save(now = Date.now()): void {
    for (const [k, at] of this.map) if (now - at > SEEN_TTL_MS) this.map.delete(k);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.map)));
  }
}

/**
 * Promoções novas que batem com o alvo (e as marca como vistas). As que o site ainda está
 * analisando ficam em `waiting` até a análise chegar ou passar `ANALYSIS_WAIT_MS`.
 */
export function fresh(list: Promo[], seen: Seen, cfg: Pick<AlertConfig, 'promoOdds' | 'bookOdds'>, now = Date.now(), waiting = new Map<string, number>(), waitMs = ANALYSIS_WAIT_MS): Promo[] {
  const out: Promo[] = [];
  for (const p of list) {
    if (!matches(p, cfg)) continue;
    const key = promoKey(p);
    if (seen.map.has(key)) continue;
    if (p.analyzing && !p.analysis) {
      const since = waiting.get(key) ?? now;
      waiting.set(key, since);
      if (now - since < waitMs) continue;
    }
    waiting.delete(key);
    seen.map.set(key, now);
    out.push(p);
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`${new Date().toISOString()} [discord] ${msg}`);

async function post(webhook: string, body: unknown): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    if (r.status !== 429) {
      if (!r.ok) log(`webhook respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return;
    }
    const wait = ((await r.json().catch(() => ({}))) as { retry_after?: number }).retry_after ?? 2;
    await sleep(Math.ceil(wait * 1000) + 250);
  }
}

async function main(): Promise<void> {
  const env = (k: string, d = '') => process.env[k]?.trim() || d;
  const sureUrl = env('SURE_URL', 'https://herosures.app').replace(/\/+$/, '');
  const token = env('INTERNAL_TOKEN');
  const webhooks = [...new Set(env('DISCORD_WEBHOOK_URL').split(',').map(url => url.trim()).filter(Boolean))];
  const pollMs = Number(env('POLL_MS', '20000'));
  const cfg: AlertConfig = {
    promoOdds: env('DISCORD_PROMO_ODDS', '1.5').split(',').map(Number).filter((n) => n > 1),
    bookOdds: parseBookOdds(env('DISCORD_BOOK_ODDS', 'br365:1.55,fut365:1.55')),
    mentionHere: env('DISCORD_MENTION_HERE', 'true') !== 'false',
    publicUrl: env('PUBLIC_URL', sureUrl).replace(/\/+$/, ''),
  };
  if (!token || !webhooks.length) throw new Error('faltam INTERNAL_TOKEN e/ou DISCORD_WEBHOOK_URL');
  log(`destinos configurados: ${webhooks.length}`);
  const seen = new Seen(env('SEEN_PATH', '/data/discord-seen.json'));
  let silent = !seen.existed;
  const extra = Object.entries(cfg.bookOdds ?? {}).map(([b, o]) => `${b} ${o.map(fmtOdd).join('/')}`).join(', ');
  log(`ligado: odds ${cfg.promoOdds.map(fmtOdd).join(', ')}${extra ? ` (e ${extra})` : ''}, lendo ${sureUrl} a cada ${pollMs / 1000}s${silent ? ' (primeira vez: só registra o que já existe)' : ''}`);
  let failing = false;
  const waiting = new Map<string, number>();
  for (;;) {
    try {
      const r = await fetch(`${sureUrl}/internal/promos`, { headers: { 'x-internal-token': token }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`site respondeu ${r.status}`);
      const { promos } = (await r.json()) as { promos: Promo[] };
      if (failing) log('site voltou');
      failing = false;
      // Primeira vez: registra tudo, sem esperar análise.
      const news = fresh(promos, seen, cfg, Date.now(), waiting, silent ? 0 : ANALYSIS_WAIT_MS);
      for (const [k, at] of waiting) if (Date.now() - at > 3_600_000) waiting.delete(k);
      if (news.length || silent) seen.save();
      if (silent) {
        log(`registrou ${news.length} promoções que já existiam, sem avisar`);
        silent = false;
      } else {
        for (const p of news) {
          const body = promoMessage(p, cfg);
          await Promise.all(webhooks.map((url, i) => post(url, body).catch(() => log(`falha de conexão no destino ${i + 1}`))));
          log(`avisou ${p.bookName ?? p.book}: ${p.eventName} · ${p.selection} @ ${fmtOdd(p.odds)}`);
          await sleep(1_000);
        }
      }
    } catch (err) {
      // Site reiniciando (deploy): só espera; a memória continua aqui.
      if (!failing) log(`sem resposta do site: ${(err as Error).message}`);
      failing = true;
    }
    await sleep(pollMs);
  }
}

// No Railway roda sempre; nos testes (import) não.
if ((import.meta as { main?: boolean }).main || process.env.RAILWAY_SERVICE_ID) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
