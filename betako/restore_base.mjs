import fs from "fs";
const b64 = fs.readFileSync("C:/Users/kaiqu/orca/sure-bot/betako-slim/contas.xlsx").toString("base64");
const r = await fetch("http://127.0.0.1:8792/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "contas.xlsx", base64: b64 }) });
console.log(await r.text());
const s = await (await fetch("http://127.0.0.1:8792/api/stats")).json();
console.log(s.counts);
