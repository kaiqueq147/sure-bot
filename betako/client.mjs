import { Impit } from "impit";
import fs from "fs";
import path from "path";
import { actionBody, invalidateActions, resolveActions, routerTree, fetchRetry } from "./actions.mjs";

const BASE = "https://betako.io";
const DATA_DIR = path.resolve("data", "betako");
const sharedBoostCache = { at: 0, items: [], pending: null };
const BOOST_CACHE_MS = 30_000;
fs.mkdirSync(DATA_DIR, { recursive: true });

export const onlyDigits = (s) => String(s ?? "").replace(/\D/g, "");
export const fmtCpf = (s) => {
  const d = onlyDigits(s).padStart(11, "0").slice(-11);
  return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
};
/** Normaliza telefones brasileiros para DDD + número (10 ou 11 dígitos). */
export function normalizePhone(...inputs) {
  for (const input of inputs) {
    const variants = String(input ?? "")
      .replace(/\b(?:ramal|ext(?:ensão)?)\.?\s*\d+.*$/i, "")
      .split(/\s*(?:[;,/|]|\bou\b)\s*/i);
    for (const variant of variants) {
      let d = onlyDigits(variant);
      if (d.startsWith("00")) d = d.slice(2);
      if (d.startsWith("55") && [12, 13].includes(d.length)) d = d.slice(2);
      if (d.startsWith("0") && [11, 12].includes(d.length)) d = d.slice(1);
      if (![10, 11].includes(d.length) || !/^[1-9]{2}/.test(d)) continue;
      return d;
    }
  }
  return "";
}
export const fmtPhone = (s) => {
  const d = normalizePhone(s);
  if (!d) throw new Error("Telefone inválido: informe um número com DDD");
  return d.length === 11
    ? d.replace(/(\d{2})(\d{5})(\d{4})/, "($1) $2-$3")
    : d.replace(/(\d{2})(\d{4})(\d{4})/, "($1) $2-$3");
};

export function validCpf(input) {
  const c = onlyDigits(input);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dv = (base) => {
    let sum = 0;
    for (let i = 0; i < base.length; i++) sum += Number(base[i]) * (base.length + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(c.slice(0, 9)) === Number(c[9]) && dv(c.slice(0, 10)) === Number(c[10]);
}

export function randomCpf() {
  for (;;) {
    const base = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
    const c = base.join("");
    const dv = (b) => {
      let sum = 0;
      for (let i = 0; i < b.length; i++) sum += Number(b[i]) * (b.length + 1 - i);
      const r = (sum * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const full = base.join("") + dv(c) + dv(base.join("") + dv(c));
    if (validCpf(full)) return full;
  }
}

class Session {
  constructor(dir, phone, cookie) {
    this.dir = dir;
    this.file = path.join(dir, "session.json");
    this.state = { cookie, mustChangePassword: false, lastUsedAt: null, badActions: 0 };
  }
  static loadOrCreate(key) {
    const dir = path.join(DATA_DIR, onlyDigits(key));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "session.json");
    if (fs.existsSync(file)) {
      try {
        const st = JSON.parse(fs.readFileSync(file, "utf8"));
        const s = new Session(dir, st.phone, st.cookie);
        s.mustChangePassword = !!st.mustChangePassword;
        s.state = st;
        return s;
      } catch {}
    }
    return new Session(dir);
  }
  abs(dir) {
    return path.join(this.dir, dir);
  }
  save() {
    this.state.phone = this.state.phone ?? this.phone;
    fs.writeFileSync(path.join(this.dir, "session.json"), JSON.stringify(this.state, null, 2));
  }
}

export class Betako {
  constructor({ account, proxyUrl } = {}) {
    this.key = account ?? "anon";
    this.client = new Impit({
      browser: "chrome",
      ignoreTlsErrors: true,
      ...(proxyUrl ? { proxyUrl } : {}),
    });
    this.session = Session.loadOrCreate(this.key);
    this.phone = this.session.state.phone ?? null;
    this.actions = null;
  }

  get cookie() {
    return this.session.state.cookie ?? "";
  }

  async ensureActions() {
    if (!this.actions) this.actions = await resolveActions(this.client);
    return this.actions;
  }

  async refreshActions() {
    invalidateActions();
    this.actions = null;
    return this.ensureActions();
  }

  headers(extra = {}) {
    return {
      origin: BASE,
      referer: BASE + "/",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
      ...(this.cookie ? { cookie: this.cookie } : {}),
      ...extra,
    };
  }

  async get(pathName, extra = {}) {
    return fetchRetry(this.client, BASE + pathName, { headers: this.headers({ accept: "text/html", ...extra }) });
  }

  async api(pathName, { method = "GET", json, headers = {} } = {}) {
    const r = await fetchRetry(this.client, BASE + pathName, {
      method,
      headers: this.headers({
        accept: "application/json",
        ...(json ? { "content-type": "application/json" } : {}),
        ...headers,
      }),
      ...(json ? { body: JSON.stringify(json) } : {}),
    });
    const text = await r.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: r.status, data, text };
  }

  /** executa uma server action com retry em 409 (deploy/instância) e renova cookie */
  async action(name, pagePath, fields, { retries = 8 } = {}) {
    let attempts = 0;
    for (;;) {
      const actions = await this.ensureActions();
      const actionId = actions[name];
      if (!actionId) throw new Error(`server action desconhecida: ${name}`);
      const { boundary, body } = actionBody(fields);
      const r = await fetchRetry(this.client, BASE + pagePath, {
        method: "POST",
        headers: this.headers({
          accept: "text/x-component",
          "next-action": actionId,
          "next-router-state-tree": routerTree(pagePath),
          "content-type": `multipart/form-data; boundary=${boundary}`,
          referer: BASE + pagePath,
        }),
        body,
      });
      const status = r.status;
      const set = r.headers.getSetCookie?.() ?? [];
      if (set.length) {
        const jar = Object.fromEntries(
          this.cookie.split("; ").filter(Boolean).map((x) => x.split("=")),
        );
        for (const sc of set) {
          const [kv] = sc.split(";");
          const [k, v] = kv.split("=");
          jar[k] = v;
        }
        this.session.state.cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
        this.session.save();
      }
      const text = await r.text();
      if (status === 409) {
        await this.refreshActions();
        if (++attempts >= retries) throw new Error("server action indisponível (build mudando)");
        continue;
      }
      if (status === 429) {
        if (++attempts >= retries) throw new Error("rate limit (429)");
        await new Promise((res) => setTimeout(res, 4000 + Math.random() * 3000));
        continue;
      }
      return { status, text, rsc: parseRsc(text) };
    }
  }

  // ---------- fluxo ----------
  async register({ cpf, email, password, phone }) {
    const cpfDigits = onlyDigits(cpf);
    if (!validCpf(cpfDigits)) throw new Error(`CPF inválido: ${cpf}`);
    this.session.state.phone = normalizePhone(phone);
    if (!this.session.state.phone) throw new Error(`Telefone inválido para ${cpf}: informe DDD + número`);
    const page = await this.get("/cadastro");
    const cookies = page.headers.getSetCookie?.() ?? [];
    const jar = {};
    for (const sc of cookies) {
      const [kv] = sc.split(";");
      const [k, v] = kv.split("=");
      jar[k] = v;
    }
    this.session.state.cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const { text, status, rsc } = await this.action("registerAction", "/cadastro", {
      redirect: "/",
      email,
      cpf: fmtCpf(cpfDigits),
      phone: fmtPhone(this.session.state.phone),
      password,
      acceptTerms: "on",
    });
    const fieldErrors = rsc.fieldErrors ?? {};
    const ok = !!this.cookie.includes("ps=") && !Object.keys(fieldErrors).length;
    return { ok, status, fieldErrors, error: rsc.error, text };
  }

  async login({ login, password, redirect = "/" }) {
    const { rsc } = await this.action("loginAction", "/entrar", { login, password, redirect });
    return { ok: !!rsc.ok && !!this.cookie, error: rsc.error, rsc };
  }

  async logout() {
    this.session.state.cookie = "";
    this.session.save();
  }

  async balance() {
    const { status, data } = await this.api("/api/saldo");
    if (status !== 200 || !data) return null;
    return data;
  }

  async completeProfile({ name, birthDate, cpf, page = "/carteira/sacar" }) {
    const { rsc } = await this.action("completeProfileAction", page, {
      path: page,
      name,
      cpf: fmtCpf(cpf),
      birthDate,
    });
    return { ok: !rsc.error && !rsc.fieldErrors, ...rsc };
  }

  /** cria depósito e devolve id (o PIX copia-e-cola vem da página do depósito) */
  async createDeposit(amountCents) {
    const value = (amountCents / 100).toFixed(2).replace(".", ",");
    const { rsc, status } = await this.action("createDepositAction", "/carteira/depositar", { amount: value });
    if (rsc.error || rsc.fieldErrors) return { ok: false, ...rsc };
    const id = String(rsc.navigate ?? "").match(/id=([0-9a-f-]+)/)?.[1] ?? null;
    return { ok: !!id, id, status };
  }

  async depositPix(id) {
    const page = await this.get(`/carteira/depositar?id=${id}`);
    const html = await page.text();
    const emv = html.match(/value="(000201[^"]+)"/)?.[1] ?? null;
    const status = html.match(/"status":"(\w+)"/)?.[1] ?? null;
    return { emv, status };
  }

  async depositStatus(id) {
    const { data } = await this.api(`/api/depositos/${id}`);
    return data?.status ?? null;
  }

  async simulatePayment(id) {
    const { rsc } = await this.action("simulatePaymentAction", "/carteira/depositar", { depositId: id });
    return rsc;
  }

  /** apostas */
  async bets() {
    const { data } = await this.api("/api/esportes/bets");
    return Array.isArray(data) ? data : data?.tickets ?? [];
  }

  async bet(selectionId, odds, stakeCents = 100) {
    const { status, data } = await this.api("/api/esportes/bets", {
      method: "POST",
      json: {
        requestId: crypto.randomUUID(),
        mode: "single",
        odds,
        stakeCents,
        oddsChange: "any",
        selections: [{ id: selectionId, odds }],
      },
    });
    const ticket = data?.tickets?.[0];
    return { status, data, ticket, ok: status === 200 && !!ticket && ticket.status !== "rejected" };
  }

  /**
   * Lista boosts com cache compartilhado e requisição única. Várias contas no mesmo lote
   * reutilizam a mesma leitura pública em vez de baixar o SSR de /esportes por CPF.
   */
  async boosts({ force = false } = {}) {
    if (!force && Date.now() - sharedBoostCache.at < BOOST_CACHE_MS) return sharedBoostCache.items;
    if (sharedBoostCache.pending) return sharedBoostCache.pending;
    sharedBoostCache.pending = this.fetchBoosts()
      .then((items) => {
        sharedBoostCache.items = items;
        sharedBoostCache.at = Date.now();
        return items;
      })
      .catch((error) => {
        if (sharedBoostCache.at) return sharedBoostCache.items;
        throw error;
      })
      .finally(() => { sharedBoostCache.pending = null; });
    return sharedBoostCache.pending;
  }

  async fetchBoosts() {
    const page = await this.get("/esportes");
    const html = await page.text();
    const marker = '\\"boosts\\":[';
    const j = html.indexOf(marker) + marker.length - 1;
    if (j < marker.length) return [];
    let depth = 0, inStr = false, end = -1;
    for (let k = j; k < html.length; k++) {
      if (html[k] === "\\" && html[k + 1] === '"') { inStr = !inStr; k++; continue; }
      if (inStr) continue;
      if (html[k] === "[") depth++;
      else if (html[k] === "]" && --depth === 0) { end = k + 1; break; }
    }
    if (end < 0) return [];
    const raw = html.slice(j, end).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    const arr = JSON.parse(raw);
    return arr
      .filter((b) => Array.isArray(b.picks) && b.picks.length === 1 && b.picks[0]?.selection?.id)
      .map((b) => ({
        boostId: b.id,
        eventId: b.eventId,
        event: `${b.home?.name} x ${b.away?.name}`,
        market: b.picks[0].market,
        pick: b.picks[0].pick,
        selectionId: b.picks[0].selection.id,
        odds: b.picks[0].selection.odds,
        before: b.picks[0].before,
        startsAt: b.startsAt,
      }))
      .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  }

  async withdraw(amountCents, { type = "cpf", key = "" } = {}) {
    const value = (amountCents / 100).toFixed(2).replace(".", ",");
    const fields = { amount: value, pixKeyType: type };
    if (type !== "cpf") fields.pixKey = key;
    const { rsc } = await this.action("createWithdrawalAction", "/carteira/sacar", fields);
    return { ok: !!rsc.withdrawal, withdrawal: rsc.withdrawal, error: rsc.error, fieldErrors: rsc.fieldErrors };
  }
}

/** extrai o JSON da resposta RSC: cada linha "N:{...}" */
function parseRsc(text) {
  const out = {};
  for (const line of String(text).split("\n")) {
    const m = line.match(/^[0-9a-z]+:(\{.*\})\s*$/);
    if (!m) continue;
    try {
      Object.assign(out, JSON.parse(m[1]));
    } catch {}
  }
  return out;
}
