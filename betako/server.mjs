import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { Betako, validCpf, onlyDigits, normalizePhone } from "./client.mjs";
import XLSX from "xlsx";
import { resolveActions } from "./actions.mjs";
import QRCode from "qrcode";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve("data", "betako");
fs.mkdirSync(DATA, { recursive: true });
const STATUS_FILE = path.join(DATA, "status.jsonl");
const SETTINGS_FILE = path.join(DATA, "settings.json");
const CSV_PATH = process.env.AUGE_CSV || "C:\\Users\\kaiqu\\Pictures\\auge.csv";
let sourceFile = "";
const PORT = Number(process.env.PORT || process.env.BETA_UI_PORT || 8787);
const HOST = process.env.BETA_UI_HOST || "127.0.0.1";
const TOKEN = process.env.BETA_UI_TOKEN || "";

const settings = loadSettings();
const boostCache = { at: 0, items: [], pending: null };
const qrCache = new Map();
const QR_CACHE_LIMIT = 150;
function loadSettings() {
  const def = { depositCents: 3000, stakeCents: 100, pixType: "email", pixKey: "", delayMs: 2500, minWithdrawCents: 3000, targetBoost: null, pixTtlMin: 15 };
  try {
    return { ...def, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) };
  } catch {
    return def;
  }
}
function saveSettings() {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

// ---------- base de contas (carregada do CSV) ----------
const accounts = new Map();
const sessionCpfs = new Set();

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function titleName(raw, cpf) {
  const base = String(raw || "").replace(/[_\d]+/g, " ").trim().replace(/\s+/g, " ");
  const parts = base.split(" ").filter(Boolean);
  if (!parts.length) return "Cliente Teste";
  const fixed = parts.slice(0, 3).map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase());
  if (fixed.length === 1) fixed.push("Silva");
  return fixed.join(" ");
}

function birthFor(digits) {
  const h = Number(digits.slice(0, 7));
  const y = 1980 + (h % 20);
  const m = 1 + (h % 12);
  const d = 1 + (h % 27);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function buildFromRows(header, rows) {
  const col = (n) => header.indexOf(n);
  const find = (...names) => {
    for (const n of names) { const i = col(n); if (i >= 0) return i; }
    return -1;
  };
  const iCpf = find("cpf");
  if (iCpf < 0) throw new Error("arquivo sem coluna cpf");
  const iName = find("name", "nome");
  const iEmail = find("email", "e-mail");
  const phoneColumns = ["telefone", "celular", "whatsapp", "phone"].map(col).filter((i) => i >= 0);
  const iDdd = col("ddd");
  for (const cells of rows) {
    if (!cells) continue;
    const cpf = onlyDigits(cells[iCpf]);
    if (!validCpf(cpf) || accounts.has(cpf)) continue;
    accounts.set(cpf, {
      cpf,
      name: titleName(iName >= 0 ? cells[iName] : "", cpf),
      email: iEmail >= 0 ? String(cells[iEmail] || "").trim() : "",
      phone: normalizePhone(
        ...phoneColumns.map((i) => cells[i]),
        iDdd >= 0 && phoneColumns.length ? `${cells[iDdd] ?? ""}${cells[phoneColumns[0]] ?? ""}` : "",
      ),
      password: "Bk" + cpf.slice(-6) + "x9",
      birthDate: birthFor(cpf),
      status: "pending",
      depositId: null,
      emv: null,
      betId: null,
      balanceCents: null,
      lastError: null,
      updatedAt: null,
    });
  }
}

function applyStatus() {
  if (!fs.existsSync(STATUS_FILE)) return;
  for (const line of fs.readFileSync(STATUS_FILE, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      const a = accounts.get(rec.cpf);
      if (a) Object.assign(a, rec);
    } catch {}
  }
}

function readRows(file) {
  if (/\.(xlsx|xls)$/i.test(file)) {
    const wb = XLSX.readFile(file);
    for (const sn of wb.SheetNames) {
      const aoa = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: false });
      if (!aoa.length) continue;
      const header = aoa[0].map((h) => String(h ?? "").trim().toLowerCase());
      if (!header.includes("cpf")) continue;
      return { header, rows: aoa.slice(1) };
    }
    throw new Error("planilha sem coluna cpf");
  }
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/);
  const header = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  return { header, rows: lines.slice(1).filter(Boolean).map(parseCsvLine) };
}

function loadData(file) {
  if (!file || !fs.existsSync(file)) return false;
  const { header, rows } = readRows(file);
  accounts.clear();
  buildFromRows(header, rows);
  sourceFile = file;
  applyStatus();
  log(`base carregada: ${accounts.size} CPFs de ${path.basename(file)}`);
  for (const d of fs.readdirSync(DATA, { withFileTypes: true })) {
    if (d.isDirectory() && hasSession(d.name)) sessionCpfs.add(d.name);
  }
  return true;
}

function pickFile() {
  if (process.env.AUGE_CSV && fs.existsSync(process.env.AUGE_CSV)) return process.env.AUGE_CSV;
  try {
    const cands = fs.readdirSync(process.cwd()).filter((f) => /^contas.*\.(xlsx|xls|csv)$/i.test(f));
    if (cands.length) {
      cands.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      return path.resolve(cands[0]);
    }
  } catch {}
  return fs.existsSync(CSV_PATH) ? CSV_PATH : "";
}

function saveAccount(a) {
  a.updatedAt = new Date().toISOString();
  if (hasSession(a.cpf)) sessionCpfs.add(a.cpf);
  fs.appendFileSync(STATUS_FILE, JSON.stringify(a) + "\n");
}

/** A conta tem sessão salva em disco (dá para consultar saldo sem relogar)? */
function hasSession(cpf) {
  return fs.existsSync(path.join(DATA, cpf, "session.json"));
}

/** Saldos de todas as contas com sessão (para o painel). */
function balancesSummary() {
  let total = 0;
  let n = 0;
  for (const cpf of sessionCpfs) {
    total += accounts.get(cpf)?.balanceCents ?? 0;
    n++;
  }
  return { totalCents: total, accounts: n };
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((_, rej) => (t = setTimeout(() => rej(new Error("timeout")), ms))),
  ]);
}

/**
 * Lista de aumentadas com cache curto e requisição única: várias abas/refreshes não disparam
 * várias visitas ao site. Se a leitura falhar, devolve a última lista (stale) em vez de vazio.
 */
function boostsCached(force = false) {
  if (boostCache.pending) return boostCache.pending;
  if (!force && Date.now() - boostCache.at < 15_000) {
    return Promise.resolve({ items: boostCache.items, target: settings.targetBoost, stale: false, at: boostCache.at });
  }
  boostCache.pending = (async () => {
    try {
      const b = new Betako({ account: "anon-boosts" });
      const items = await withTimeout(b.boosts({ force }), 15_000);
      boostCache.items = items;
      boostCache.at = Date.now();
    } catch {
      // mantém a lista anterior; tenta de novo no próximo acesso
    } finally {
      boostCache.pending = null;
    }
    const age = boostCache.at ? Date.now() - boostCache.at : Infinity;
    return { items: boostCache.items, target: settings.targetBoost, stale: age > 45_000, at: boostCache.at };
  })();
  return boostCache.pending;
}

// ---------- fila ----------
const queue = [];
let running = false;
let paused = false;
let activeJob = null;
let logSequence = 0;
const logs = [];
function log(msg) {
  const entry = { id: ++logSequence, at: new Date().toISOString(), msg };
  logs.push(entry);
  if (logs.length > 500) logs.shift();
  console.log(msg);
}

function enqueue(cpf, action, extra = {}) {
  const a = accounts.get(cpf);
  if (!a) return false;
  if (queue.some((j) => j.cpf === cpf && j.action === action)) return false;
  queue.push({ cpf, action, ...extra });
  return true;
}

const nextTick = (ms) => new Promise((r) => setTimeout(r, ms));

async function processJob(job) {
  const a = accounts.get(job.cpf);
  if (!a) return;
  const b = new Betako({ account: a.cpf });
  try {
    if (job.action === "balance") {
      try {
        const bal = await b.balance();
        if (bal) {
          a.balanceCents = bal.totalCents ?? null;
          a.balanceAt = Date.now();
          a.lastError = null;
        } else {
          a.lastError = "sem sessão válida";
        }
      } catch (e) {
        a.lastError = e.message;
      }
      saveAccount(a);
      return;
    }
    if (job.action === "register") {
      if (!["pending", "error", "cpf_exists"].includes(a.status)) return;
      a.status = "registering"; saveAccount(a);
      let r;
      for (let i = 0; i < 12; i++) {
        const email = a.email || `bk${a.cpf.slice(-8)}${Date.now().toString(36)}@gmail.com`;
        const phone = a.phone || "11" + String(900000000 + (Number(a.cpf.slice(-8)) * 7) % 99999999).padStart(9, "0");
        r = await b.register({ cpf: a.cpf, email, password: a.password, phone });
        if (r.ok) break;
        if (r.status === 429) { await nextTick(8000); continue; }
        if (r.status === 409) { await nextTick(2500); continue; }
        const fe = r.fieldErrors || {};
        if (fe.cpf) { a.status = "cpf_exists"; a.lastError = fe.cpf; saveAccount(a); log(`= ${a.cpf} já cadastrado`); return; }
        if (Object.keys(fe).length) { a.status = "error"; a.lastError = JSON.stringify(fe); saveAccount(a); log(`x ${a.cpf} ${a.lastError}`); return; }
        await nextTick(2000);
      }
      if (!r?.ok) throw new Error("cadastro não confirmado");
      const p = await b.completeProfile({ name: a.name, birthDate: a.birthDate, cpf: a.cpf });
      a.status = "registered"; a.lastError = p.ok ? null : "perfil incompleto";
      saveAccount(a);
      log(`+ ${a.cpf} cadastrado`);
      return;
    }
    if (job.action === "deposit" || job.action === "renew") {
      const depositavel = ["registered", "paid", "no_balance", "settled", "below_min", "deposit_expired", "deposit_failed", "withdraw_error", "withdraw_pending", "error"];
      if (job.action === "deposit" && !depositavel.includes(a.status)) return;
      if (job.action === "renew" && (!hasSession(a.cpf) || a.status === "withdraw_requested")) return;
      const amountCents = job.amountCents ?? settings.depositCents;
      const d = await b.createDeposit(amountCents);
      if (!d.ok) throw new Error(JSON.stringify(d.fieldErrors || d.error || d));
      const pix = await b.depositPix(d.id);
      Object.assign(a, { status: "awaiting_payment", depositId: d.id, emv: pix.emv, depositCreatedAt: Date.now(), lastError: null });
      saveAccount(a);
      log(`$ ${a.cpf} pix R$ ${amountCents / 100}${job.action === "renew" ? " (renovado)" : ""}`);
      return;
    }
    if (job.action === "checkpay") {
      if (a.status !== "awaiting_payment" || !a.depositId) return;
      const s = await b.depositStatus(a.depositId);
      if (s === "paid") {
        Object.assign(a, { status: "paid", emv: null, depositCreatedAt: null, lastError: null });
        saveAccount(a);
        log(`v ${a.cpf} pago · QR Pix fechado`);
      }
      else if (["expired", "failed"].includes(s)) { a.status = "deposit_" + s; saveAccount(a); log(`x ${a.cpf} pix ${s}`); }
      return;
    }
    if (job.action === "bet") {
      if (!["paid", "error", "no_balance"].includes(a.status)) return;
      if (a.betId) return;
      const bal = await b.balance();
      a.balanceCents = bal?.totalCents ?? 0;
      if (a.balanceCents < settings.stakeCents) { a.status = "no_balance"; a.lastError = `saldo ${a.balanceCents} < aposta`; saveAccount(a); log(`x ${a.cpf} saldo insuficiente`); return; }
      const boosts = await b.boosts();
      const candidates = settings.targetBoost?.selectionId
        ? [settings.targetBoost, ...boosts.filter((x) => x.selectionId !== settings.targetBoost.selectionId)]
        : boosts;
      let last;
      for (const p of candidates.slice(0, 8)) {
        last = await b.bet(p.selectionId, p.odds, settings.stakeCents);
        if (last.ok) {
          if (p.event) a.boost = `${p.event} · ${p.market}`;
          break;
        }
        const reason = last.ticket?.reason || last.status;
        a.lastError = `aposta: ${reason}`;
        if (reason === "insufficient_funds" || reason === 401) break;
      }
      if (!last?.ok) throw new Error(a.lastError || "aposta recusada");
      a.status = "bet_placed"; a.betId = last.ticket.id; a.lastError = null;
      saveAccount(a);
      log(`^ ${a.cpf} aposta ${last.ticket.id} @${last.ticket.odds}`);
      return;
    }
    if (job.action === "settle") {
      if (a.status !== "bet_placed") return;
      const bets = await b.bets().catch(() => []);
      const t = bets.find((x) => x.id === a.betId);
      if (!t) return;
      if (["won", "lost", "void", "cashed_out"].includes(t.status)) {
        a.betResult = t.status;
        const bal = await b.balance().catch(() => null);
        a.balanceCents = bal?.totalCents ?? a.balanceCents ?? 0;
        // sem saldo para o mínimo: já marca, não fica tentando saque à toa
        a.status = a.balanceCents < settings.minWithdrawCents ? "below_min" : "settled";
        saveAccount(a);
        log(`~ ${a.cpf} aposta ${t.status}${a.status === "below_min" ? " (sem saldo p/ saque)" : ""}`);
      }
      return;
    }
    if (job.action === "withdraw") {
      if (!hasSession(a.cpf) || ["withdraw_pending", "pending", "registering", "cpf_exists"].includes(a.status)) return;
      const bal = await b.balance();
      const amount = bal?.withdrawableCents ?? 0;
      a.balanceCents = bal?.totalCents ?? 0;
      if (amount < settings.minWithdrawCents) { if (["settled", "paid"].includes(a.status)) a.status = "below_min"; a.lastError = `saldo ${amount}`; saveAccount(a); log(`= ${a.cpf} abaixo do mínimo (${amount})`); return; }
      const w = await b.withdraw(amount, { type: settings.pixType, key: settings.pixKey });
      if (w.ok) {
        Object.assign(a, {
          status: "withdraw_pending",
          withdrawal: w.withdrawal,
          withdrawalTxId: w.withdrawal?.txId ?? w.withdrawal?.id ?? null,
          withdrawalCents: amount,
          withdrawalRequestedAt: new Date().toISOString(),
          balanceCents: 0,
          lastError: null,
        });
        saveAccount(a);
        log(`< ${a.cpf} saque solicitado: R$ ${(amount / 100).toFixed(2)} (pendente)`);
      }
      else { a.status = "withdraw_error"; a.lastError = JSON.stringify(w.fieldErrors || w.error); saveAccount(a); log(`x ${a.cpf} ${a.lastError}`); }
      return;
    }
    if (job.action === "checkwithdraw") {
      if (a.status !== "withdraw_pending") return;
      const ex = await b.api("/api/extrato").catch(() => null);
      const items = ex?.data?.items ?? [];
      const since = a.withdrawalRequestedAt ? Date.parse(a.withdrawalRequestedAt) - 5000 : 0;
      const mine = items.filter(
        (it) => String(it.kind).startsWith("withdrawal_") && (a.withdrawalTxId ? it.txId === a.withdrawalTxId : Date.parse(it.createdAt) >= since),
      );
      const paid = mine.find((it) => it.kind === "withdrawal_paid");
      if (paid) {
        Object.assign(a, { status: "withdraw_completed", withdrawalAt: paid.createdAt, balanceCents: 0, lastError: null });
        saveAccount(a);
        log(`< ${a.cpf} saque efetuado (caiu): R$ ${((a.withdrawalCents ?? 0) / 100).toFixed(2)}`);
        return;
      }
      const bad = mine.find((it) => ["withdrawal_rejected", "withdrawal_failed", "withdrawal_cancelled"].includes(it.kind));
      if (bad) {
        a.status = "withdraw_error";
        a.lastError = bad.kind;
        saveAccount(a);
        log(`x ${a.cpf} saque ${bad.kind}`);
      }
      // sem evento: continua pendente
      return;
    }
  } catch (e) {
    a.status = "error"; a.lastError = e.message; saveAccount(a);
    log(`x ${a.cpf} ${e.message}`);
  }
}

async function worker() {
  if (running) return;
  running = true;
  while (queue.length && !paused) {
    const job = queue.shift();
    activeJob = { cpf: job.cpf, action: job.action, startedAt: Date.now() };
    try { await processJob(job); } catch {}
    finally { activeJob = null; }
    await nextTick(settings.delayMs);
  }
  activeJob = null;
  running = false;
}

// ---------- HTTP ----------
function json(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((resolve) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (TOKEN) {
      const cookies = Object.fromEntries((req.headers.cookie || "").split("; ").filter(Boolean).map((c) => c.split("=")));
      let ok = cookies.betoken === TOKEN;
      if (!ok && url.searchParams.get("t") === TOKEN) {
        res.setHeader("set-cookie", `betoken=${TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
        ok = true;
      }
      if (!ok) {
        res.writeHead(401, { "content-type": "text/html; charset=utf-8" });
        res.end("<h1>401</h1><p>Informe ?t=SEU_TOKEN na URL.</p>");
        return;
      }
    }
    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(fs.readFileSync(path.join(__dirname, "ui.html")));
      return;
    }
    if (p.startsWith("/api/qr/")) {
      const cpf = onlyDigits(p.slice("/api/qr/".length));
      const a = accounts.get(cpf);
      if (!a?.emv) { res.writeHead(404); res.end(); return; }
      const cacheKey = `${cpf}:${a.depositId ?? "pix"}`;
      let png = qrCache.get(cacheKey);
      if (!png) {
        png = await QRCode.toBuffer(a.emv, { type: "png", margin: 2, width: 420, errorCorrectionLevel: "M" });
        if (qrCache.size >= QR_CACHE_LIMIT) qrCache.delete(qrCache.keys().next().value);
        qrCache.set(cacheKey, png);
      }
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=900, immutable" });
      res.end(png);
      return;
    }
    if (p === "/api/boosts") {
      const d = await boostsCached(url.searchParams.has("force"));
      return json(res, 200, d);
    }
    if (p === "/api/boost" && req.method === "POST") {
      const s = await body(req);
      settings.targetBoost = s.selectionId ? s : null;
      saveSettings();
      return json(res, 200, { target: settings.targetBoost });
    }
    if (p.startsWith("/api/deposit-status/")) {
      const cpf = onlyDigits(p.slice("/api/deposit-status/".length));
      const a = accounts.get(cpf);
      if (!a?.depositId) return json(res, 200, { status: a?.status ?? null });
      const b = new Betako({ account: cpf });
      const s = await b.depositStatus(a.depositId).catch(() => null);
      if (s === "paid" && a.status !== "paid") {
        Object.assign(a, { status: "paid", emv: null, depositCreatedAt: null, lastError: null });
        saveAccount(a);
      }
      if (["expired", "failed"].includes(s) && a.status === "awaiting_payment") { a.status = "deposit_" + s; saveAccount(a); }
      const ttlMs = settings.pixTtlMin * 60000;
      const expiresAt = a.depositCreatedAt ? a.depositCreatedAt + ttlMs : null;
      return json(res, 200, { status: a.status, depositStatus: s, expiresAt, depositCreatedAt: a.depositCreatedAt ?? null });
    }
    if (p === "/api/health") {
      let impit = false, actions = 0, reg = false, err = null;
      try { await import("impit"); impit = true; } catch (e) { err = "impit: " + e.message; }
      try { const m = await resolveActions(); actions = Object.keys(m).length; reg = !!m.registerAction; } catch (e) { err = err || "actions: " + e.message; }
      return json(res, 200, { impit, actions, reg, err });
    }
    if (p === "/api/stats") {
      const counts = {};
      for (const a of accounts.values()) counts[a.status] = (counts[a.status] || 0) + 1;
      return json(res, 200, { total: accounts.size, counts, queue: queue.length, running, paused, activeJob, settings, balances: balancesSummary(), file: sourceFile ? path.basename(sourceFile) : null });
    }
    if (p === "/api/import" && req.method === "POST") {
      const { name = "contas.xlsx", base64 } = await body(req);
      if (!base64) return json(res, 400, { error: "arquivo vazio" });
      const safe = String(name).replace(/[^\w.\-]+/g, "_");
      const dir = path.join(DATA, "imports");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, safe);
      fs.writeFileSync(file, Buffer.from(base64, "base64"));
      loadData(file);
      return json(res, 200, { ok: true, total: accounts.size, file: safe });
    }
    if (p === "/api/settings" && req.method === "POST") {
      const s = await body(req);
      for (const k of ["depositCents", "stakeCents", "pixType", "pixKey", "delayMs", "minWithdrawCents", "pixTtlMin"]) if (s[k] != null) settings[k] = s[k];
      saveSettings();
      return json(res, 200, settings);
    }
    if (p === "/api/accounts") {
      const status = url.searchParams.get("status") || "";
      const rawQuery = (url.searchParams.get("q") || "").trim();
      const q = onlyDigits(rawQuery);
      const textQuery = rawQuery.toLocaleLowerCase("pt-BR");
      const offset = Math.max(0, Number(url.searchParams.get("offset") || 0) || 0);
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 50) || 50));
      const out = [];
      let skipped = 0;
      for (const a of accounts.values()) {
        if (status && a.status !== status) continue;
        if (rawQuery && !(q && a.cpf.includes(q)) && !a.email.toLocaleLowerCase("pt-BR").includes(textQuery) && !a.name.toLocaleLowerCase("pt-BR").includes(textQuery)) continue;
        if (skipped++ < offset) continue;
        out.push({ ...a, hasSession: sessionCpfs.has(a.cpf) });
        if (out.length >= limit) break;
      }
      return json(res, 200, { items: out, offset, limit });
    }
    if (p === "/api/balances" && req.method === "POST") {
      const { limit = 50 } = await body(req);
      let n = 0;
      for (const a of accounts.values()) {
        if (n >= limit) break;
        if (!hasSession(a.cpf)) continue;
        if (enqueue(a.cpf, "balance")) n++;
      }
      log(`lote: ${n} x saldo`);
      worker();
      return json(res, 200, { enqueued: n });
    }
    if (p === "/api/batch" && req.method === "POST") {
      const { status = "pending", limit = 50 } = await body(req);
      const map = { pending: "register", registered: "deposit", awaiting_payment: "checkpay", deposit_expired: "renew", deposit_failed: "renew", paid: "bet", no_balance: "bet", bet_placed: "settle", settled: "withdraw", withdraw_pending: "checkwithdraw" };
      const action = map[status];
      if (!action) return json(res, 400, { error: "status sem ação" });
      let n = 0, skipped = 0;
      if (action === "bet") {
        // só quem tem saldo conhecido >= aposta, maior saldo primeiro
        const cands = [...accounts.values()].filter(
          (a) =>
            (a.status === "paid" || a.status === "no_balance" || (a.status === "error" && hasSession(a.cpf))) &&
            !a.betId &&
            typeof a.balanceCents === "number" &&
            a.balanceCents >= settings.stakeCents,
        );
        cands.sort((x, y) => y.balanceCents - x.balanceCents);
        for (const a of cands) {
          if (n >= limit) break;
          if (enqueue(a.cpf, "bet")) n++;
        }
        skipped = [...accounts.values()].filter((a) => a.status === "paid" && (typeof a.balanceCents !== "number" || a.balanceCents < settings.stakeCents)).length;
      } else {
        for (const a of accounts.values()) {
          if (n >= limit) break;
          if (a.status !== status) continue;
          if (enqueue(a.cpf, action)) n++;
        }
      }
      log(`lote: ${n} x ${action}${skipped ? ` (${skipped} sem saldo)` : ""}`);
      worker();
      return json(res, 200, { enqueued: n, skipped });
    }
    if (p === "/api/withdraw-all" && req.method === "POST") {
      const { limit = 50 } = await body(req);
      const WITHDRAWABLE = new Set(["registered", "paid", "bet_placed", "settled", "below_min", "deposit_expired", "deposit_failed", "awaiting_payment", "withdraw_error"]);
      let n = 0;
      for (const cpf of sessionCpfs) {
        if (n >= limit) break;
        const a = accounts.get(cpf);
        if (!a || !WITHDRAWABLE.has(a.status)) continue;
        if (enqueue(cpf, "withdraw")) n++;
      }
      log(`lote: ${n} x saque (saldo atual)`);
      worker();
      return json(res, 200, { enqueued: n });
    }
    if (p === "/api/withdraw-settled" && req.method === "POST") {
      const { limit = 50 } = await body(req);
      let n = 0, skipped = 0;
      for (const a of accounts.values()) {
        if (n >= limit) break;
        if (a.status !== "settled" && a.status !== "paid") continue;
        // pula quem já se sabe sem saldo para o mínimo (evita fila/loop à toa)
        if (typeof a.balanceCents === "number" && a.balanceCents < settings.minWithdrawCents) { skipped++; continue; }
        if (enqueue(a.cpf, "withdraw")) n++;
      }
      log(`lote: ${n} x withdraw${skipped ? ` (${skipped} sem saldo)` : ""}`);
      worker();
      return json(res, 200, { enqueued: n, skipped });
    }
    if (p.startsWith("/api/account/") && req.method === "POST") {
      const [, , , cpf, action] = p.split("/");
      const b = await body(req);
      const extra = Number(b.amountCents) > 0 ? { amountCents: Number(b.amountCents) } : {};
      const ok = enqueue(cpf, action, extra);
      worker();
      return json(res, 200, { ok });
    }
    if (p === "/api/control" && req.method === "POST") {
      const { cmd } = await body(req);
      if (cmd === "pause") paused = true;
      if (cmd === "resume") { paused = false; worker(); }
      if (cmd === "clear") queue.length = 0;
      return json(res, 200, { paused, queue: queue.length });
    }
    if (p === "/api/logs") {
      const since = Number(url.searchParams.get("since") || 0);
      return json(res, 200, { logs: logs.filter((entry) => entry.id > since), total: logSequence });
    }
    json(res, 404, { error: "not found" });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

const initialFile = pickFile();
if (initialFile) loadData(initialFile);
server.listen(PORT, HOST, () => console.log(`betako UI em http://${HOST}:${PORT}`));
resolveActions().then((m) => log(`ids de action prontos (${Object.keys(m).length})`)).catch(() => {});
// revisa saques pendentes periodicamente (sem repetir os já na fila)
setInterval(() => {
  if (paused) return;
  let n = 0;
  for (const a of accounts.values()) {
    if (n >= 20) break;
    if (a.status === "withdraw_pending" && !queue.some((j) => j.cpf === a.cpf && j.action === "checkwithdraw")) {
      queue.push({ cpf: a.cpf, action: "checkwithdraw" });
      n++;
    }
  }
  if (n) worker();
}, 60000);
