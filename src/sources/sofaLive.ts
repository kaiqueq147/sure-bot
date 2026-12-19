/**
 * Ao vivo do Sofascore pelo websocket dele (`wss://ws.sofascore.com:9222`, protocolo NATS, sem login
 * nem captcha). Em `sport.<slug>` chega cada mudança dos jogos daquele esporte, na hora, em campos
 * achatados: `{"homeScore.current":95,"time.played":2635,"id":16822551}`.
 *
 * Só guarda o estado dos jogos que alguém semeou (`seed`, com o jogo completo do REST) e avisa
 * (`onChange`) quando um deles muda. Conecta só quando há esporte assinado e reconecta sozinho.
 */
import { WebSocket } from 'ws';
import { createLogger } from '../core/logger.js';
import type { SofaEvent } from './sofascore.js';

const log = createLogger('sofascore-ao-vivo');

export const SOFA_WS = 'wss://ws.sofascore.com:9222/';

/** Jogo do Sofascore com os campos que o websocket atualiza. */
export type LiveEvent = SofaEvent & Record<string, unknown>;

/** Põe `value` no caminho "a.b.c" do objeto (criando os níveis que faltam). */
export function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys.at(-1)!] = value;
}

/**
 * Lê as mensagens NATS de um pedaço de texto (`MSG <assunto> <sid> <bytes>\r\n<corpo>\r\n`, `PING`).
 * Devolve o que sobrou incompleto para juntar com o próximo pedaço.
 */
export function parseNats(buf: string, onMsg: (subject: string, body: string) => void, onPing: () => void): string {
  for (;;) {
    const i = buf.indexOf('\r\n');
    if (i < 0) return buf;
    const line = buf.slice(0, i);
    if (line.startsWith('MSG ')) {
      const parts = line.split(' ');
      const bytes = Number(parts.at(-1));
      // O tamanho é em bytes; o corpo é JSON em ASCII na prática, mas confere pelo Buffer.
      const rest = buf.slice(i + 2);
      const raw = Buffer.from(rest);
      if (raw.length < bytes + 2) return buf;
      const body = raw.subarray(0, bytes).toString();
      onMsg(parts[1]!, body);
      buf = raw.subarray(bytes + 2).toString();
      continue;
    }
    if (line === 'PING') onPing();
    buf = buf.slice(i + 2);
  }
}

export class SofaLive {
  private ws?: WebSocket;
  private buf = '';
  private retry = 0;
  private timer?: NodeJS.Timeout;
  private sid = 0;
  /** assunto -> sid assinado na conexão atual */
  private subs = new Map<string, number>();
  private wanted = new Set<string>();
  private readonly events = new Map<number, LiveEvent>();
  private opens = 0;
  private openListeners: Array<(n: number) => void> = [];
  private listeners: Array<(id: number, e: LiveEvent, patch: Record<string, unknown>) => void> = [];

  constructor(private readonly url = SOFA_WS) {}

  /** Esportes a acompanhar ("basketball", "football"...). Vazio = desconecta. */
  watchSports(slugs: Iterable<string>): void {
    this.wanted = new Set([...slugs].map((s) => `sport.${s}`));
    if (!this.wanted.size) return this.disconnect();
    if (!this.ws) return this.connect();
    if (this.ws.readyState === WebSocket.OPEN) this.syncSubs();
  }

  /**
   * Começa a guardar o estado deste jogo (o completo, do REST). `replace` troca o já guardado (depois
   * de uma queda do websocket, para corrigir o que se perdeu).
   */
  seed(e: SofaEvent, replace = false): void {
    if (replace || !this.events.has(e.id)) this.events.set(e.id, structuredClone(e) as LiveEvent);
  }

  /** Avisado a cada conexão nova (`n` = quantas já houve; de 2 em diante é reconexão). */
  onOpen(fn: (n: number) => void): void {
    this.openListeners.push(fn);
  }

  /** Para de guardar os jogos fora de `keep`. */
  prune(keep: Set<number>): void {
    for (const id of this.events.keys()) if (!keep.has(id)) this.events.delete(id);
  }

  event(id: number): LiveEvent | undefined {
    return this.events.get(id);
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  onChange(fn: (id: number, e: LiveEvent, patch: Record<string, unknown>) => void): void {
    this.listeners.push(fn);
  }

  /** Aplica uma mudança (também usado nos testes). */
  apply(patch: Record<string, unknown>): void {
    const id = Number(patch.id);
    const e = this.events.get(id);
    if (!e) return;
    for (const [k, v] of Object.entries(patch)) if (k !== 'id') setPath(e, k, v);
    for (const fn of this.listeners) fn(id, e, patch);
  }

  close(): void {
    this.wanted.clear();
    this.disconnect();
  }

  private connect(): void {
    clearTimeout(this.timer);
    const ws = new WebSocket(this.url, { headers: { origin: 'https://www.sofascore.com' } });
    this.ws = ws;
    this.buf = '';
    this.subs.clear();
    ws.on('open', () => {
      this.retry = 0;
      ws.send('CONNECT {"protocol":1,"verbose":false,"pedantic":false,"user":"none","pass":"none","lang":"nats.ws","version":"1.29.2"}\r\nPING\r\n');
      this.syncSubs();
      log.info(`conectado (${[...this.wanted].join(', ')})`);
      const n = ++this.opens;
      for (const fn of this.openListeners) fn(n);
    });
    ws.on('message', (d) => {
      this.buf = parseNats(
        this.buf + String(d),
        (_subject, body) => {
          try {
            this.apply(JSON.parse(body) as Record<string, unknown>);
          } catch {
            /* corpo que não é JSON: ignora */
          }
        },
        () => ws.send('PONG\r\n'),
      );
    });
    ws.on('error', (err) => log.debug('erro no websocket', err));
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (!this.wanted.size) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      log.warn(`caiu; reconectando em ${Math.round(delay / 1000)}s`);
      this.timer = setTimeout(() => this.connect(), delay);
    });
  }

  private syncSubs(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    let out = '';
    for (const [subject, sid] of this.subs)
      if (!this.wanted.has(subject)) {
        out += `UNSUB ${sid}\r\n`;
        this.subs.delete(subject);
      }
    for (const subject of this.wanted)
      if (!this.subs.has(subject)) {
        const sid = ++this.sid;
        this.subs.set(subject, sid);
        out += `SUB ${subject} ${sid}\r\n`;
      }
    if (out) ws.send(out);
  }

  private disconnect(): void {
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
  }
}
