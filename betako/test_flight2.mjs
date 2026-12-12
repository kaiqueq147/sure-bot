import { Impit } from "impit";
const c = new Impit({ browser: "chrome", ignoreTlsErrors: true });
const re = /createServerReference\)\("([0-9a-f]+)"[^)]*?"([A-Za-z0-9_]+)"\)/g;
const map = {};
for (const pg of ["/cadastro", "/entrar", "/carteira/depositar", "/carteira/sacar"]) {
  const r = await c.fetch("https://betako.io" + pg, { headers: { accept: "text/x-component", rsc: "1", "next-url": pg } });
  const t = await r.text();
  const chunks = [...new Set(t.match(/\/_next\/static\/chunks\/[A-Za-z0-9_\-]+\.js/g) || [])];
  const bodies = await Promise.allSettled(chunks.map((u) => c.fetch("https://betako.io" + u).then((x) => x.text())));
  for (const b of bodies) {
    if (b.status !== "fulfilled") continue;
    let m;
    while ((m = re.exec(b.value))) map[m[2]] = m[1];
  }
}
console.log(Object.keys(map).length, map.registerAction, map.createWithdrawalAction);
