import { createHash, createDecipheriv } from "node:crypto";
import { EventEmitter } from "node:events";
import { decode } from "@msgpack/msgpack";
import { backoffDelay, createLogger, sleep } from "../core/logger.js";

/**
 * CyberScore (cyberscore.live) — placar ao vivo de eSports (Dota 2, CS2...).
 *
 * - REST: `https://api.cyberscore.live/api/v1/...`
 * - Live: Socket.IO v4 em `https://ws.cyberscore.live` (salas + eventos abaixo)
 *
 * Tudo atrás de Cloudflare. O site (HTML) tem JS challenge, mas a API e o socket só exigem
 * fingerprint de navegador (impit) + `Origin`/`Referer` do site; sem eles = "Sorry, you have
 * been blocked". Os corpos REST e os anexos binários do socket vêm em
 * `AES-256-GCM(iv[12] | ciphertext | tag[16])` com chave = SHA-256 de uma string fixa do bundle,
 * e o texto claro é MessagePack.
 *
 * O socket é usado por long-polling HTTP (o mesmo transporte que o navegador usa antes do
 * upgrade), então tudo passa pelo impit sem precisar de WebSocket com fingerprint.
 */

const API = "https://api.cyberscore.live/api/v1";
const WS = "https://ws.cyberscore.live/socket.io/";
/** Segredo embutido no bundle Next.js do site; se o site trocar, decrypt falha com "Unsupported state". */
const SECRET = "XUzL6iBNudOym/VpkheC6w2Re52+0TMlZgeL4tMQIEU=";
const KEY = createHash("sha256").update(SECRET).digest();

const SITE_HEADERS = {
  origin: "https://cyberscore.live",
  referer: "https://cyberscore.live/",
  "accept-language": "en-US,en;q=0.9",
};

export const CYBERSCORE_ROOMS = {
  chat: "room__chat",
  liveList: "room__matches_live_list",
  pastList: "room__matches_past_list",
  /** `room__matches_single_<id numérico>` */
  single: (id: number | string) => `room__matches_single_${id}`,
} as const;

export const CYBERSCORE_EVENTS = {
  liveUpdate: "matches__update-live-item",
  liveAdd: "matches__add-live-new-item",
  liveDelete: "matches__delete-live-item",
  pastAdd: "matches__add-past-new-item",
  singleUpdate: "matches__update-single-item",
  singleAdd: "matches__add-single-new-item",
  draftLive: "draft_bot__update-live",
  draftPrematch: "draft_bot__update-prematch",
  chatAdd: "chat__new-item",
  chatDelete: "chat__delete-item",
} as const;

/** Status vistos na API. Ao vivo = draft | pause | online. */
export type CyberscoreStatus = "waiting" | "draft" | "pause" | "online" | "ended" | "ended_series" | (string & {});
export const LIVE_STATUSES: readonly CyberscoreStatus[] = ["draft", "pause", "online"];

export type ReturnLevel = "single__overview" | "single__statistics" | (string & {});

/** Campos principais de uma partida (o objeto real tem bem mais). */
export interface CyberscoreMatch {
  id: number;
  slug: string;
  status: CyberscoreStatus;
  game_time?: number;
  score_team_radiant?: number;
  score_team_dire?: number;
  best_of_score?: [number, number];
  winner?: string;
  team_radiant_id?: number;
  team_dire_id?: number;
  team_radiant?: { id: number; name?: string; [k: string]: unknown };
  team_dire?: { id: number; name?: string; [k: string]: unknown };
  tournament?: { id: number; name?: string; [k: string]: unknown };
  [k: string]: unknown;
}

export interface CyberscoreList<T> {
  count: number;
  rows: T[];
}

/** Decifra um corpo/anexo do CyberScore e devolve o objeto MessagePack decodificado. */
export function decodeCyberscore(buf: Uint8Array): unknown {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 28) throw new Error(`payload pequeno demais (${b.length} bytes)`);
  const d = createDecipheriv("aes-256-gcm", KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return decode(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]));
}

// ---------------------------------------------------------------------------------------------
// impit (binário — o HttpClient do projeto só devolve texto)

type RawRes = { status: number; headers: { get(n: string): string | null }; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> };
type RawImpit = { fetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }): Promise<RawRes> };

async function newImpit(proxyUrl?: string, timeoutMs = 30_000): Promise<RawImpit> {
  const { Impit } = (await import("impit")) as unknown as { Impit: new (o: Record<string, unknown>) => RawImpit };
  return new Impit({ browser: "chrome", timeout: timeoutMs, ...(proxyUrl ? { proxyUrl } : {}) });
}

export class CyberscoreError extends Error {
  constructor(message: string, readonly status: number, readonly cfRay: string | null, readonly retryAfter: string | null) {
    super(message);
  }
}

export interface CyberscoreOptions {
  /** Proxy residencial/móvel (padrão: env HTTP_PROXY_URL) */
  proxyUrl?: string;
  /** Intervalo mínimo entre chamadas REST (ms) */
  minGapMs?: number;
  /** Fuso em minutos que o site manda em `tz` (ex.: -180 = BRT) */
  tz?: number;
}

// ---------------------------------------------------------------------------------------------
// REST

export class CyberscoreApi {
  private client?: Promise<RawImpit>;
  private lastAt = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly logger = createLogger("cyberscore");

  constructor(private readonly opts: CyberscoreOptions = {}) {}

  private impit(): Promise<RawImpit> {
    return (this.client ??= newImpit(this.opts.proxyUrl ?? process.env.HTTP_PROXY_URL));
  }

  /** Descarta a sessão (após 403); a próxima chamada recria. */
  reset(): void {
    this.client = undefined;
  }

  /** GET decifrado. `path` relativo a /api/v1 (ex.: "matches/123/"). */
  get<T = unknown>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    const run = async (): Promise<T> => {
      const wait = this.lastAt + (this.opts.minGapMs ?? 500) - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastAt = Date.now();
      const url = new URL(`${API}/${path.replace(/^\//, "")}`);
      for (const [k, v] of Object.entries({ tz: this.opts.tz ?? -180, ...query })) if (v !== undefined) url.searchParams.set(k, String(v));
      const res = await (await this.impit()).fetch(url.toString(), {
        headers: { accept: "application/json, text/plain, */*", ...SITE_HEADERS },
      });
      const body = Buffer.from(await res.arrayBuffer());
      const ct = res.headers.get("content-type") ?? "";
      if (res.status !== 200 || !ct.includes("octet-stream")) {
        if (res.status === 403) this.reset();
        const err = new CyberscoreError(
          `cyberscore ${res.status} ${url.pathname}: ${body.subarray(0, 160).toString().replace(/\s+/g, " ")}`,
          res.status,
          res.headers.get("cf-ray"),
          res.headers.get("retry-after"),
        );
        this.logger.warn(err.message, { cfRay: err.cfRay });
        throw err;
      }
      return decodeCyberscore(body) as T;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** Partida por id numérico ou slug (ex.: "natus-vincere-vs-team-liquid-195293"). */
  match(idOrSlug: number | string, returnLevel: ReturnLevel = "single__overview"): Promise<CyberscoreMatch> {
    return this.get(`matches/${idOrSlug}/`, { return_level: returnLevel });
  }

  /** Lista paginada (mais recentes primeiro). `status` filtra por um único status. */
  matches(q: { status?: CyberscoreStatus; limit?: number; page?: number } = {}): Promise<CyberscoreList<CyberscoreMatch>> {
    return this.get("matches/", { limit: q.limit ?? 50, page: q.page, status: q.status });
  }

  /** Partidas ao vivo agora (draft + pause + online). */
  async live(): Promise<CyberscoreMatch[]> {
    const out: CyberscoreMatch[] = [];
    for (const status of LIVE_STATUSES) out.push(...(await this.matches({ status, limit: 100 })).rows);
    return out;
  }

  teamMatches(teamId: number, limit = 8, page = 1): Promise<CyberscoreList<CyberscoreMatch>> {
    return this.get(`teams/${teamId}/matches`, { limit, page });
  }
}

// ---------------------------------------------------------------------------------------------
// Live (Socket.IO v4 por long-polling)

export interface CyberscoreLiveEvents {
  /** Todo evento do servidor: nome + payload já decifrado */
  event: [name: string, data: unknown];
  connect: [];
  disconnect: [reason: string];
}

/**
 * Cliente Socket.IO mínimo sobre HTTP long-polling via impit.
 *
 * ```ts
 * const live = new CyberscoreLive();
 * live.join(CYBERSCORE_ROOMS.liveList, CYBERSCORE_ROOMS.single(195293));
 * live.on("event", (name, data) => console.log(name, data));
 * live.start();
 * ```
 */
export class CyberscoreLive extends EventEmitter<CyberscoreLiveEvents> {
  private readonly rooms = new Set<string>();
  private running = false;
  private sid?: string;
  private http?: RawImpit;
  private readonly logger = createLogger("cyberscore-live");

  constructor(private readonly opts: { proxyUrl?: string } = {}) {
    super();
  }

  join(...rooms: string[]): void {
    for (const r of rooms) {
      if (this.rooms.has(r)) continue;
      this.rooms.add(r);
      if (this.sid) void this.send(`42${JSON.stringify(["join", r])}`);
    }
  }

  leave(...rooms: string[]): void {
    for (const r of rooms) {
      if (!this.rooms.delete(r)) continue;
      if (this.sid) void this.send(`42${JSON.stringify(["leave", r])}`);
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    if (this.sid) void this.send("41");
    this.sid = undefined;
  }

  private url(): string {
    return `${WS}?EIO=4&transport=polling&t=${Date.now().toString(36)}${this.sid ? `&sid=${this.sid}` : ""}`;
  }

  private async poll(): Promise<string> {
    const res = await this.http!.fetch(this.url(), { headers: { accept: "*/*", ...SITE_HEADERS } });
    const text = await res.text();
    if (res.status !== 200) throw new CyberscoreError(`poll ${res.status}: ${text.slice(0, 160)}`, res.status, res.headers.get("cf-ray"), null);
    return text;
  }

  private async send(packet: string): Promise<void> {
    if (!this.http || !this.sid) return;
    try {
      await this.http.fetch(this.url(), {
        method: "POST",
        headers: { accept: "*/*", "content-type": "text/plain;charset=UTF-8", ...SITE_HEADERS },
        body: packet,
      });
    } catch (err) {
      this.logger.warn("envio falhou", err);
    }
  }

  private async loop(): Promise<void> {
    let attempt = 0;
    while (this.running) {
      try {
        this.http = await newImpit(this.opts.proxyUrl ?? process.env.HTTP_PROXY_URL, 60_000);
        this.sid = undefined;
        const open = await this.poll(); // 0{"sid":...}
        this.sid = (JSON.parse(open.slice(1)) as { sid: string }).sid;
        await this.send("40");
        await this.handle(await this.poll()); // 40{"sid":...}
        for (const r of this.rooms) await this.send(`42${JSON.stringify(["join", r])}`);
        attempt = 0;
        this.emit("connect");
        while (this.running && this.sid) await this.handle(await this.poll());
      } catch (err) {
        if (!this.running) break;
        this.sid = undefined;
        this.emit("disconnect", err instanceof Error ? err.message : String(err));
        const delay = backoffDelay(attempt++, 2_000, 60_000);
        this.logger.warn(`socket caiu; reconecta em ${delay}ms`, err);
        await sleep(delay);
      }
    }
  }

  /** Evento binário aguardando anexos: [nome, args com placeholders, anexos recebidos, total]. */
  private pending?: { args: unknown[]; atts: Buffer[]; need: number };

  private async handle(payload: string): Promise<void> {
    for (const pkt of payload.split("\x1e")) {
      if (!pkt) continue;
      if (pkt[0] === "b") {
        // anexo binário (base64) de um evento 45x-
        if (!this.pending) continue;
        this.pending.atts.push(Buffer.from(pkt.slice(1), "base64"));
        if (this.pending.atts.length === this.pending.need) {
          const { args, atts } = this.pending;
          this.pending = undefined;
          this.dispatch(fill(args, atts) as unknown[]);
        }
        continue;
      }
      const type = pkt[0];
      if (type === "2") await this.send("3"); // ping → pong
      else if (type === "1") throw new Error("servidor fechou a sessão");
      else if (type === "4") this.onSocketIo(pkt.slice(1));
    }
  }

  private onSocketIo(p: string): void {
    const t = p[0];
    if (t === "1") throw new Error("namespace desconectado");
    if (t === "4") throw new Error(`connect_error: ${p.slice(1)}`);
    if (t === "2") return this.dispatch(JSON.parse(p.slice(1)) as unknown[]);
    if (t === "5") {
      const m = /^5(\d+)-(.*)$/s.exec(p);
      if (!m) return;
      this.pending = { args: JSON.parse(m[2]) as unknown[], atts: [], need: Number(m[1]) };
    }
  }

  private dispatch(args: unknown[]): void {
    const [name, ...rest] = args as [string, ...unknown[]];
    const data = rest.length <= 1 ? rest[0] : rest;
    this.emit("event", name, data);
  }
}

/** Troca `{_placeholder:true,num:n}` pelo anexo n decifrado. */
function fill(v: unknown, atts: Buffer[]): unknown {
  if (Array.isArray(v)) return v.map((x) => fill(x, atts));
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o._placeholder === true && typeof o.num === "number") {
      const b = atts[o.num];
      try {
        return decodeCyberscore(b);
      } catch {
        return b;
      }
    }
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, fill(x, atts)]));
  }
  return v;
}
