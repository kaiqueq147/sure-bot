import fs from "fs";
import XLSX from "xlsx";
import { validCpf, onlyDigits } from "./client.mjs";

const csv = process.argv[2] || "C:\\Users\\kaiqu\\Pictures\\auge.csv";
const count = Number(process.argv[3] || 200);
const out = process.argv[4] || "contas_200.xlsx";

function parseLine(line) {
  const o = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { o.push(cur); cur = ""; }
    else cur += ch;
  }
  o.push(cur);
  return o;
}

const lines = fs.readFileSync(csv, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
const head = parseLine(lines[0]).map((h) => h.trim().toLowerCase());
const col = (n) => head.indexOf(n);
const iId = col("_id"), iCpf = col("cpf"), iName = col("name"), iEmail = col("email"), iPhone = col("telefone");

const seen = new Set();
const rows = [];
for (let i = 1; i < lines.length; i++) {
  if (!lines[i]) continue;
  const c = parseLine(lines[i]);
  const cpf = onlyDigits(c[iCpf]);
  if (!validCpf(cpf) || seen.has(cpf)) continue;
  seen.add(cpf);
  const ts = iId >= 0 ? parseInt(String(c[iId]).slice(0, 8), 16) * 1000 : 0;
  rows.push({ ts, cpf, name: c[iName] || "", email: c[iEmail] || "", phone: c[iPhone] || "" });
}

// do mais novo para o mais antigo (ObjectId carrega o timestamp de criacao)
rows.sort((a, b) => b.ts - a.ts);
const picked = rows.slice(0, count);

const ws = XLSX.utils.aoa_to_sheet([
  ["cpf", "nome", "email", "telefone", "criado_em"],
  ...picked.map((r) => [r.cpf, r.name, r.email, r.phone, new Date(r.ts).toISOString()]),
]);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, "contas");
XLSX.writeFile(wb, out);

console.log(`${picked.length} contas -> ${out}`);
console.log("mais novo:", new Date(picked[0].ts).toISOString(), picked[0].cpf);
console.log("mais antigo do lote:", new Date(picked.at(-1).ts).toISOString(), picked.at(-1).cpf);
