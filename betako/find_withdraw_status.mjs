import { Betako } from "./client.mjs";
const b = new Betako({ account: "02224723830" });
const t = await (await b.get("/historico?aba=saques")).text();
for (const k of ['\\"withdrawals\\"', '\\"withdrawal\\"', 'pixKeyType', 'autoApproved', 'withdrawals', 'status\\":\\"pending', 'status\\":\\"paid', 'ultimos', 'history']) {
  const i = t.indexOf(k);
  if (i >= 0) console.log("\n##", k, i, "\n", t.slice(Math.max(0, i - 250), i + 400).replace(/\s+/g, " "));
}
