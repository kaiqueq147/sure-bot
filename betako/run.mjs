import fs from "fs";
import XLSX from "xlsx";
import { Betako, validCpf, onlyDigits } from "./client.mjs";
import * as state from "./state.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = {
  delayMs: Number(process.env.BETA_DELAY_MS ?? 2500),
  depositCents: Number(process.env.BETA_DEPOSIT_CENTS ?? 3000),
  stakeCents: Number(process.env.BETA_STAKE_CENTS ?? 100),
  minWithdrawCents: Number(process.env.BETA_MIN_WITHDRAW_CENTS ?? 3000),
  payTimeoutMs: Number(process.env.BETA_PAY_TIMEOUT_MS ?? 15 * 60 * 1000),
};

function readCpfs(file) {
  const wb = XLSX.readFile(file);
  const rows = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const json = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false });
    for (const row of json) {
      for (const cell of row) {
        if (cell == null) continue;
        const d = onlyDigits(cell);
        if (validCpf(d)) {
          rows.push(d);
          break;
        }
      }
    }
    if (rows.length) break;
  }
  return [...new Set(rows)];
}

function nameFor(digits) {
  const first = ["Lucas", "Mateus", "Gabriel", "Rafael", "Bruno", "Felipe", "Thiago", "Andre", "Pedro", "Vitor"];
  const last = ["Silva", "Souza", "Oliveira", "Santos", "Costa", "Pereira", "Almeida", "Lima", "Rocha", "Martins"];
  const h = [...digits].reduce((a, c) => a + Number(c), 0);
  return `${first[h % first.length]} ${last[(h * 7) % last.length]}`;
}

function birthFor(digits) {
  const h = Number(digits.slice(0, 6));
  const y = 1980 + (h % 22);
  const m = 1 + (h % 12);
  const d = 1 + (h % 27);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function passwordFor(digits) {
  return "Bk" + digits.slice(-6) + "x9";
}

async function registerAccount(cpf) {
  const known = state.loadState()[cpf];
  if (known?.registered && known.email) return known;
  const b = new Betako({ account: cpf });
  const email = `bk${cpf.slice(-8)}${Date.now().toString(36)}@gmail.com`;
  const phone = "11" + String(900000000 + (Number(cpf.slice(-8)) * 7) % 99999999).padStart(9, "0");
  let r;
  for (let i = 0; i < 20; i++) {
    r = await b.register({ cpf, email, password: passwordFor(cpf), phone });
    if (r.ok) break;
    const conflict = r.fieldErrors && Object.keys(r.fieldErrors).length;
    if (conflict && !r.fieldErrors.phone) {
      // cpf/email já usados: tenta novo e-mail
    }
    if (r.status === 429) await sleep(8000);
    else if (r.status === 409) await sleep(2500);
    else if (conflict) throw new Error(`cadastro recusado: ${JSON.stringify(r.fieldErrors)}`);
    else await sleep(2000);
  }
  if (!r?.ok) throw new Error("cadastro falhou");
  await b.completeProfile({ name: nameFor(cpf), birthDate: birthFor(cpf), cpf });
  state.update(cpf, { status: "registered", registered: true, email, phone, name: nameFor(cpf), birthDate: birthFor(cpf), depositId: null, betId: null });
  return state.loadState()[cpf];
}

async function createDeposit(cpf, amountCents) {
  const b = new Betako({ account: cpf });
  const dep = await b.createDeposit(amountCents);
  if (!dep.ok) {
    const err = JSON.stringify(dep.fieldErrors ?? dep.error ?? dep);
    state.update(cpf, { status: "deposit_error", lastError: err });
    throw new Error(`depósito falhou: ${err}`);
  }
  const pix = await b.depositPix(dep.id);
  state.update(cpf, { status: "awaiting_payment", depositId: dep.id, emv: pix.emv });
  return { id: dep.id, emv: pix.emv };
}

async function waitPayment(cpf) {
  const st = state.loadState()[cpf];
  if (!st?.depositId) throw new Error("sem depósito pendente");
  const b = new Betako({ account: cpf });
  const deadline = Date.now() + cfg.payTimeoutMs;
  while (Date.now() < deadline) {
    const s = await b.depositStatus(st.depositId);
    if (s === "paid") {
      state.update(cpf, { status: "paid", emv: null });
      return true;
    }
    if (["expired", "failed"].includes(s)) {
      state.update(cpf, { status: "deposit_" + s });
      return false;
    }
    await sleep(4000);
  }
  state.update(cpf, { status: "payment_timeout" });
  return false;
}

async function betOne(cpf, stakeCents) {
  const b = new Betako({ account: cpf });
  const bal = await b.balance();
  if (!bal || bal.totalCents < stakeCents) throw new Error(`saldo insuficiente: ${bal?.totalCents ?? 0}`);
  const boosts = await b.boosts();
  if (!boosts.length) throw new Error("nenhuma odd aumentada disponível");
  let last;
  for (const pick of boosts) {
    last = await b.bet(pick.selectionId, pick.odds, stakeCents);
    if (last.ok) {
      state.update(cpf, { status: "bet_placed", betId: last.ticket.id, boost: pick });
      return last.ticket;
    }
    if (!["odds_changed", "selection_unavailable"].includes(last.ticket?.reason)) break;
  }
  state.update(cpf, { status: "bet_error", lastError: JSON.stringify(last?.ticket?.reason ?? last?.data) });
  throw new Error(`aposta falhou: ${last?.ticket?.reason ?? last?.status}`);
}

async function waitSettle(cpf) {
  const st = state.loadState()[cpf];
  const b = new Betako({ account: cpf });
  if (!st?.betId) return null;
  for (let i = 0; i < 240; i++) {
    const bets = await b.bets();
    const t = bets.find((x) => x.id === st.betId);
    if (!t) return null;
    if (["won", "lost", "void", "cashed_out"].includes(t.status)) {
      state.update(cpf, { status: "settled", betStatus: t.status });
      return t.status;
    }
    await sleep(10000);
  }
  return null;
}

async function withdrawAll(cpf, amountCents, type, key) {
  const b = new Betako({ account: cpf });
  const bal = await b.balance();
  const available = bal?.withdrawableCents ?? 0;
  const amount = amountCents ?? available;
  if (amount < cfg.minWithdrawCents) {
    state.update(cpf, { status: "below_withdraw_min", withdrawable: available });
    return { ok: false, reason: `abaixo do mínimo (${available})` };
  }
  const w = await b.withdraw(amount, { type, key });
  state.update(cpf, w.ok ? { status: "withdraw_completed", withdrawal: w.withdrawal, withdrawalCents: amount, withdrawalAt: new Date().toISOString() } : { status: "withdraw_error", lastError: JSON.stringify(w.fieldErrors ?? w.error) });
  return w;
}

function targetCpfs(arg) {
  const st = state.all();
  if (!arg || arg === "all") return st.map((x) => x.cpf);
  const d = onlyDigits(arg);
  return st.filter((x) => x.cpf === d).map((x) => x.cpf);
}

async function main() {
  const [cmd, a1, a2, a3] = process.argv.slice(2);
  if (cmd === "register") {
    const list = readCpfs(a1);
    console.log(`${list.length} CPFs válidos em ${a1}`);
    for (const cpf of list.slice(0, Number(process.env.BETA_LIMIT ?? list.length))) {
      try {
        await registerAccount(cpf);
        console.log("ok", cpf);
      } catch (e) {
        console.log("erro", cpf, e.message);
      }
      await sleep(cfg.delayMs);
    }
    return;
  }
  if (cmd === "deposit") {
    for (const cpf of targetCpfs(a1)) {
      try {
        const d = await createDeposit(cpf, cfg.depositCents);
        console.log(cpf, d.emv ?? d);
      } catch (e) {
        console.log("erro", cpf, e.message);
      }
      await sleep(cfg.delayMs);
    }
    return;
  }
  if (cmd === "pay") {
    for (const cpf of targetCpfs(a1)) {
      const ok = await waitPayment(cpf);
      console.log(ok ? "pago" : "nao pago", cpf);
    }
    return;
  }
  if (cmd === "bet") {
    for (const cpf of targetCpfs(a1)) {
      try {
        const t = await betOne(cpf, cfg.stakeCents);
        console.log("apostado", cpf, t.id, t.odds);
      } catch (e) {
        console.log("erro", cpf, e.message);
      }
      await sleep(cfg.delayMs);
    }
    return;
  }
  if (cmd === "settle") {
    for (const cpf of targetCpfs(a1)) console.log(cpf, await waitSettle(cpf));
    return;
  }
  if (cmd === "withdraw") {
    for (const cpf of targetCpfs(a1)) {
      const w = await withdrawAll(cpf, null, a2 ?? "email", a3 ?? "");
      console.log(cpf, w.ok ? "saque efetuado" : w.reason ?? w.error ?? JSON.stringify(w.fieldErrors));
      await sleep(cfg.delayMs);
    }
    return;
  }
  if (cmd === "balances") {
    for (const cpf of targetCpfs(a1)) {
      const b = new Betako({ account: cpf });
      console.log(cpf, JSON.stringify(await b.balance()));
    }
    return;
  }
  if (cmd === "boosts") {
    const b = new Betako({ account: targetCpfs("all")[0] ?? "anon" });
    console.log(JSON.stringify(await b.boosts(), null, 2));
    return;
  }
  if (cmd === "pipeline") {
    const list = readCpfs(a1).slice(0, Number(process.env.BETA_LIMIT ?? 1e9));
    const type = a2 ?? "email";
    const key = a3 ?? "";
    for (const cpf of list) {
      const st0 = state.loadState()[cpf];
      if (["withdraw_requested", "withdraw_completed"].includes(st0?.status)) continue;
      try {
        console.log("== conta", cpf);
        await registerAccount(cpf);
        const dep = st0?.depositId && st0?.status === "awaiting_payment" ? { id: st0.depositId, emv: st0.emv } : await createDeposit(cpf, cfg.depositCents);
        console.log("PIX:", dep.emv);
        if (!(await waitPayment(cpf))) {
          console.log("pagamento não confirmado, pulando");
          continue;
        }
        const t = await betOne(cpf, cfg.stakeCents);
        console.log("aposta", t.id, t.odds);
        console.log("resultado:", await waitSettle(cpf));
        const w = await withdrawAll(cpf, null, type, key);
        console.log("saque", w.ok ? "efetuado" : w.reason ?? w.error);
      } catch (e) {
        console.log("erro", cpf, e.message);
      }
      await sleep(cfg.delayMs);
    }
    return;
  }
  console.log(`uso:
  register <arquivo.xlsx>        cadastra as contas (CPFs da 1ª coluna)
  deposit [cpf|all]              cria PIX de R$ ${cfg.depositCents / 100} e mostra o copia-e-cola
  pay [cpf|all]                  aguarda o PIX ser pago (polling)
  bet [cpf|all]                  aposta R$ ${cfg.stakeCents / 100} na 1ª odd aumentada disponível
  settle [cpf|all]               aguarda a aposta ser resolvida
  withdraw [cpf|all] <tipo> <chave>  saca tudo para a chave pix (email|phone|evp|cpf)
  balances [cpf|all]             consulta saldos
  boosts                         lista as odds aumentadas agora`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
