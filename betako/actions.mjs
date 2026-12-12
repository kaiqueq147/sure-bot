import { Impit } from "impit";

const BASE = "https://betako.io";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch com timeout e backoff para falhas transitórias. Respostas 4xx e ações com
 * efeitos financeiros não são repetidas cegamente; 409/429 continuam no fluxo do cliente.
 */
export async function fetchRetry(client, url, init = {}, tries = 3) {
  let lastError;
  const { timeoutMs = 30_000, signal: outerSignal, ...requestInit } = init;
  for (let i = 0; i < tries; i++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error(`timeout após ${timeoutMs}ms`)), timeoutMs);
    const abort = () => ctl.abort(outerSignal.reason);
    outerSignal?.addEventListener("abort", abort, { once: true });
    try {
      const response = await client.fetch(url, { ...requestInit, signal: ctl.signal });
      const transient = [502, 503, 504].includes(response.status);
      if (!transient || i === tries - 1) return response;
      await response.body?.cancel().catch(() => {});
      lastError = new Error(`serviço indisponível (${response.status})`);
    } catch (error) {
      if (outerSignal?.aborted) throw error;
      lastError = error;
    } finally {
      clearTimeout(timer);
      outerSignal?.removeEventListener("abort", abort);
    }
    if (i < tries - 1) await sleep(Math.min(4000, 400 * 2 ** i) + Math.random() * 300);
  }
  throw lastError ?? new Error("fetch falhou: " + url);
}

let cached = null;
let cachedAt = 0;
let inflight = null;
const TTL = 5 * 60 * 1000;

/** fallback com os IDs de um build conhecido (renovados pelo resolver) */
const FALLBACK = {
  registerAction: "6024c50fb8ff90ea89bc767863d188f984ebb81511",
  loginAction: "60d5e300589a0da176a0d1c3491370d44e94f376ca",
  completeProfileAction: "6010a7aefb0a30e20830ecf39ef004c8fa18c6c2d2",
  createDepositAction: "60915fef3f2ba64ca075ae7ca576348cd106630ad6",
  createWithdrawalAction: "602b9f1e7572487d1e9f9a105b8a251b3239c21648",
  claimPromotionAction: "60e4c603ea3adc425777bf4675755eff7da91a67b4",
  claimPromotionFreebetAction: "40907454012cd9247237f80087c43c5041538747bc",
  redeemPromotionCouponAction: "40b2706835d371b2e82e8832bebd1867c2eea707cf",
  simulatePaymentAction: "60a76cb46b9870b9ca12662c7c22a6a5316a24613c",
  savePhoneAction: "60f0b8250eb5c892848b082608e1cabdb8660f5070",
  cancelWithdrawalAction: "402985ee51ada9fdfefd89d096838defbac73ee2ba",
};

const RE = /createServerReference\)\("([0-9a-f]+)"[^)]*?"([A-Za-z0-9_]+)"\)/g;

/** resolve os IDs pelo RSC (text/x-component) + chunks — 100% HTTP */
async function viaHttp(c) {
  const map = {};
  for (const pg of ["/cadastro", "/entrar", "/carteira/depositar", "/carteira/sacar"]) {
    const r = await fetchRetry(c, BASE + pg, {
      headers: { accept: "text/x-component", rsc: "1", "next-url": pg },
    }).catch(() => null);
    if (!r) continue;
    const t = await r.text();
    const chunks = [...new Set(t.match(/\/_next\/static\/chunks\/[A-Za-z0-9_\-]+\.js/g) || [])];
    const bodies = await Promise.allSettled(chunks.map((u) => fetchRetry(c, BASE + u).then((x) => x.text())));
    for (const b of bodies) {
      if (b.status !== "fulfilled") continue;
      let m;
      while ((m = RE.exec(b.value))) map[m[2]] = m[1];
    }
  }
  return map;
}

/** fallback definitivo: abre a página num Chrome headless e captura os chunks carregados */
async function viaBrowser() {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  const map = {};
  try {
    const page = await browser.newPage();
    page.on("response", async (res) => {
      const u = res.url();
      if (!u.includes("/_next/static/chunks/") || !u.endsWith(".js")) return;
      try {
        const js = await res.text();
        let m;
        while ((m = RE.exec(js))) map[m[2]] = m[1];
      } catch {}
    });
    for (const pg of ["/cadastro", "/carteira/depositar", "/carteira/sacar"]) {
      await page.goto(BASE + pg, { waitUntil: "domcontentloaded" }).catch(() => {});
      await page.waitForTimeout(3500);
    }
  } finally {
    await browser.close();
  }
  return map;
}

/**
 * Descobre os IDs das server actions do build atual.
 * Os IDs mudam a cada deploy; tenta HTTP e, se faltar o essencial, cai para o navegador.
 */
export async function resolveActions(client) {
  if (cached && Date.now() - cachedAt < TTL) return cached;
  if (inflight) return inflight;
  inflight = (async () => {
    let map = {};
    try {
      map = await viaHttp(client ?? new Impit({ browser: "chrome", ignoreTlsErrors: true }));
    } catch {}
    if (!map.registerAction || !map.createDepositAction) {
      try {
        map = { ...map, ...(await viaBrowser()) };
      } catch {}
    }
    const merged = { ...FALLBACK, ...map };
    cached = merged;
    cachedAt = Date.now();
    inflight = null;
    return merged;
  })();
  return inflight;
}

export function invalidateActions() {
  cached = null;
}

/** árvore de rotas que o Next exige no header next-router-state-tree */
export function routerTree(pathname) {
  const segs = pathname.split("/").filter(Boolean);
  const inner = (i) =>
    i >= segs.length
      ? { children: ["__PAGE__", {}, null, null, 0] }
      : { children: [segs[i], inner(i + 1), null, null, 0] };
  const site = inner(0);
  const restSeg = segs.join("/");
  site.modal = [
    "(__SLOT__)",
    {
      children: [
        ["rest", restSeg, "c", null],
        { children: ["__PAGE__", {}, null, null, 0] },
        null,
        null,
        0,
      ],
    },
    null,
    null,
    0,
  ];
  const tree = ["", { children: ["(site)", site, null, null, 16] }];
  return encodeURIComponent(JSON.stringify(tree));
}

/** monta multipart de server action (useActionState: args `_1_` e o estado "0" por último) */
export function actionBody(fields) {
  const b = "----WebKitFormBoundary" + Math.random().toString(36).slice(2);
  let body = "";
  for (const [k, v] of Object.entries(fields)) {
    body += `--${b}\r\nContent-Disposition: form-data; name="_1_${k}"\r\n\r\n${v}\r\n`;
  }
  body += `--${b}\r\nContent-Disposition: form-data; name="0"\r\n\r\n[{},"$K1"]\r\n--${b}--\r\n`;
  return { boundary: b, body };
}
