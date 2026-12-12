import XLSX from "xlsx";
import { randomCpf } from "./client.mjs";

const cpf = randomCpf();
const digits = cpf;
const email = `zz${Date.now()}@gmail.com`;
const phone = "119" + String(10000000 + Math.floor(Math.random() * 89999999));
const ws = XLSX.utils.aoa_to_sheet([["cpf", "nome", "email", "telefone"], [cpf, "Teste Deposito", email, phone]]);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, "contas");
const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

let r = await fetch("http://127.0.0.1:8792/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "teste.xlsx", base64: buf.toString("base64") }) });
console.log("import", await r.text());
await fetch(`http://127.0.0.1:8792/api/account/${cpf}/register`, { method: "POST" });
await new Promise((x) => setTimeout(x, 14000));
let s = await (await fetch(`http://127.0.0.1:8792/api/accounts?q=${cpf}`)).json();
console.log("apos register", s.items[0]?.status, s.items[0]?.lastError);
if (s.items[0]?.status === "registered") {
  await fetch(`http://127.0.0.1:8792/api/account/${cpf}/deposit`, { method: "POST" });
  await new Promise((x) => setTimeout(x, 12000));
  s = await (await fetch(`http://127.0.0.1:8792/api/accounts?q=${cpf}`)).json();
  console.log("apos deposit", s.items[0]?.status, "emv?", !!s.items[0]?.emv, s.items[0]?.lastError);
}
console.log("cpf", cpf);
