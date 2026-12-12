import { Betako } from "./client.mjs";
const b = new Betako({ account: "62020317192" });
const t = await (await b.get("/carteira/depositar")).text();
const i = t.indexOf("withdrawalPixKeyTypes");
console.log(t.slice(i - 80, i + 400).replace(/\\"/g, '"'));
const w = await (await b.get("/carteira/sacar")).text();
const j = w.indexOf("withdrawalPixKeyTypes");
console.log("\nSACAR:", w.slice(j - 80, j + 400).replace(/\\"/g, '"'));
