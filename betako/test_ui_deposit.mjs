import { chromium } from "playwright";
import XLSX from "xlsx";
import { randomCpf } from "./client.mjs";

const cpf = randomCpf();
const ws = XLSX.utils.aoa_to_sheet([["cpf", "nome", "email", "telefone"], [cpf, "Teste UI", `ui${Date.now()}@gmail.com`, "11998887777"]]);
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "c");
const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
await fetch("http://127.0.0.1:8792/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "ui.xlsx", base64: buf.toString("base64") }) });

const b = await chromium.launch({ headless: true });
const p = await b.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(e.message));
await p.goto("http://127.0.0.1:8792/", { waitUntil: "domcontentloaded" });
await p.fill("#q", cpf);
await p.waitForTimeout(1500);
await p.locator('button[data-action="register"]').first().click();
await p.waitForTimeout(13000);
const st1 = await p.locator(".st").first().textContent().catch(() => "?");
const dep = await p.locator('button[data-action="deposit"]').count();
if (dep) {
  await p.locator('button[data-action="deposit"]').first().click();
  await p.waitForTimeout(12000);
}
const qr = await p.locator("img.qr").count();
const st2 = await p.locator(".st").first().textContent().catch(() => "?");
console.log({ cpf, st1, dep, qr, st2, errs });
await b.close();
