import { Betako } from "./client.mjs";
const b = new Betako({ account: "02224723830" });
const paths = ["/api/saques", "/api/withdrawals", "/api/saques/x", "/api/extrato", "/api/saldo", "/api/withdrawals/x"];
for (const p of paths) {
  const r = await b.get(p).catch(() => null);
  const txt = r ? await r.text() : "";
  console.log(p, r?.status, txt.slice(0, 180).replace(/\n/g, " "));
}
