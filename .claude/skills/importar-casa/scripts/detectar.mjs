#!/usr/bin/env node
/**
 * Reconhecimento de uma casa nova: baixa a home e a página de esportes, procura as impressões
 * digitais das plataformas que o sure-bot já integra e, quando dá, testa o feed público.
 *
 *   node .claude/skills/importar-casa/scripts/detectar.mjs https://casa.com [/rota-de-esportes]
 *
 * Um 403/503 aqui NÃO quer dizer "site bloqueado": fetch do Node tem fingerprint TLS de robô.
 * Nesse caso, siga a skill `cloudflare-access` (impit) antes de concluir qualquer coisa.
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const site = new URL(process.argv[2] ?? '').origin;
const extraPath = process.argv[3];

/** [plataforma, regex no HTML/JS, dica do que fazer] */
const FINGERPRINTS = [
  ['Betby (white-label)', /sptpub\.com|bt-renderer|betby/i, 'BetbySource: só config (brand_id + apiBase). Ver references/plataformas.md#betby'],
  ['evoxgames/koraigaming (cassino que embute Betby)', /evoxgames\.com|koraigaming\.com/i, 'GET api.evoxgames.com/sportsbook/betby com Origin do site devolve o brand_id'],
  ['Altenar', /biahosted\.com|altenar/i, 'Play99BoostSource (integration=...). Cloudflare recusa fora do navegador'],
  ['LSports / Bluestuff', /bluestufftech|lsports/i, 'SpartansSource: X-Client-Id/X-Api-Key embutidos no bundle'],
  ['4casters (exchange)', /4casters/i, 'GolazoSource: Authorization com a chave do site'],
  ['Solutiplay (Next.js)', /solutiplay/i, 'OddsTurboSource: /api/esportes, /api/aovivo, superodds'],
  ['Digitain', /digitain|sportsbook-frame/i, 'nova plataforma: procure a API JSON do iframe'],
  ['Kambi', /kambi/i, 'nova plataforma: offering API pública da Kambi'],
  ['SBTech/Sportradar UOF', /sbtech|sportradar/i, 'nova plataforma: ids Sportradar parecidos com os da Betby'],
  ['invisiblesport / metagrator', /invisiblesport|metagrator/i, 'agregador de cassino; o sportsbook costuma ser outro (ver as linhas acima)'],
  ['Next.js (plataforma própria?)', /\/_next\/static/i, 'procure rotas /api/* nos chunks (_next/static/chunks/app/...)'],
  ['Cloudflare', /cf-ray|__cf_bm|challenge-platform/i, 'use impit; Turnstile -> captcha-2captcha'],
  ['Kasada', /x-kpsdk|kpsdk/i, 'impit + sessão aquecida; ver cloudflare-access'],
];

async function get(url, headers = {}) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9', ...headers }, redirect: 'follow' });
    const text = await r.text();
    return { status: r.status, text, headers: Object.fromEntries(r.headers), url: r.url };
  } catch (err) {
    return { status: 0, text: '', headers: {}, url, error: String(err?.cause ?? err) };
  }
}

const pages = {};
for (const path of ['/', extraPath, '/sports', '/esportes', '/sportsbook', '/pt-BR/sportsbook'].filter(Boolean)) {
  if (Object.keys(pages).length >= 3 && path !== extraPath) break;
  const r = await get(site + path);
  console.log(`${String(r.status).padEnd(3)} ${site}${path}  ${r.text.length}B  server=${r.headers.server ?? '?'} cf-ray=${r.headers['cf-ray'] ?? '-'}${r.error ? ' ERRO ' + r.error : ''}`);
  if (r.status === 200 && r.text.length > 500) pages[path] = r;
}
const html = Object.values(pages).map((p) => p.text).join('\n');
const headerDump = Object.values(pages).map((p) => JSON.stringify(p.headers)).join('\n');
if (!html) {
  console.log('\nNenhuma página veio com 200. Isso é fingerprint, não bloqueio: rode o probe da skill cloudflare-access (impit).');
  process.exit(1);
}

console.log('\n== Plataformas reconhecidas');
let any = false;
for (const [name, re, tip] of FINGERPRINTS) {
  if (re.test(html) || re.test(headerDump)) { console.log(`  * ${name}\n      -> ${tip}`); any = true; }
}
if (!any) console.log('  (nenhuma conhecida: plataforma nova, procure a API JSON que o site consome)');

console.log('\n== Hosts externos citados (candidatos a API)');
const hosts = new Map();
for (const m of html.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
  const h = m[1].toLowerCase();
  if (/googleapis|gstatic|google|facebook|cloudflareinsights|w3\.org|schema\.org|youtube|twitter|tiktok|instagram/.test(h)) continue;
  hosts.set(h, (hosts.get(h) ?? 0) + 1);
}
for (const [h, n] of [...hosts].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${String(n).padStart(4)}  ${h}`);

console.log('\n== Rotas /api citadas no HTML');
const apis = new Set([...html.matchAll(/["'`](\/(?:api|sports-?api|sb|sportsbook)[a-z0-9/_-]{2,80})/gi)].map((m) => m[1]));
console.log(apis.size ? [...apis].slice(0, 30).map((a) => '  ' + a).join('\n') : '  (nenhuma no HTML: procure nos chunks JS)');

// Betby via evoxgames: o brand_id sai de um endpoint público, com o Origin do site.
if (/evoxgames|koraigaming|sptpub/i.test(html)) {
  const r = await get('https://api.evoxgames.com/sportsbook/betby', { origin: site, referer: site + '/' });
  let brand;
  try { brand = JSON.parse(r.text)?.data?.brand_id; } catch {}
  console.log(`\n== evoxgames /sportsbook/betby -> ${r.status} ${r.text.slice(0, 220)}`);
  const brandFromHtml = html.match(/brand[_-]?id["'\\:= ]+["']?(\d{15,22})/i)?.[1];
  brand ??= brandFromHtml;
  if (brand) {
    const api = 'https://api-a-c7818b61-600.sptpub.com/api/v4';
    for (const feed of ['live', 'prematch']) {
      const f = await get(`${api}/${feed}/brand/${brand}/en/0`, { origin: site });
      let version; try { version = JSON.parse(f.text).version; } catch {}
      console.log(`  feed ${feed}: HTTP ${f.status} version=${version ?? '?'}`);
    }
    const promo = await get(`https://api-j-c7818b61-624.sptpub.com/api/v1/promo/widget/${brand}/pt-BR`, { origin: site });
    const banners = await get(`https://api-j-c7818b61-624.sptpub.com/api/v2/promo/banners/brand/${brand}/pt-BR`, { origin: site });
    console.log(`  múltipla do dia: HTTP ${promo.status} ${promo.text.length > 2 ? promo.text.length + 'B' : 'vazia'}`);
    console.log(`  banners (Super Odds): HTTP ${banners.status} boosted_odds=${(banners.text.match(/boosted_odds/g) ?? []).length}`);
    console.log(`\n  BRAND_ID=${brand}  -> caminho Betby (só config). Ver references/checklist.md`);
  }
}
