import fs from "fs";
const b64 = fs.readFileSync("C:/Users/kaiqu/orca/sure-bot/contas_lote2.xlsx").toString("base64");
const r = await fetch("http://127.0.0.1:8787/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "contas_lote2.xlsx", base64: b64 }) });
console.log(await r.text());
