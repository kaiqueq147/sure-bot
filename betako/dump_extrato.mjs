import { Betako } from "./client.mjs";
const b = new Betako({ account: "02224723830" });
const r = await b.get("/api/extrato");
console.log(await r.text());
