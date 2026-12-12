import { Betako } from "./client.mjs";
const b = new Betako({ account: "anon-boosts" });
const list = await b.boosts().catch((e) => ({ error: e.message }));
console.log(Array.isArray(list) ? list.length : list);
console.log(JSON.stringify(Array.isArray(list) ? list.slice(0, 2) : list, null, 1));
