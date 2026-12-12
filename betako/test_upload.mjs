import fs from "fs";
const b64 = fs.readFileSync("C:/Users/kaiqu/orca/sure-bot/contas_200.xlsx").toString("base64");
const r = await fetch("http://127.0.0.1:8791/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "contas_200.xlsx", base64: b64 }) });
console.log(r.status, await r.text());
const s = await (await fetch("http://127.0.0.1:8791/api/stats")).json();
console.log("total", s.total, "file", s.file);
