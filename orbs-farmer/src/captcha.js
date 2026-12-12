import { createLogger } from './logger.js';
import { ensureCdp, focusDiscord } from './desktop.js';

const log = createLogger('captcha');
/** Clica no checkbox do hCaptcha no iframe (necessário para o cookie de acessibilidade valer). */
async function clickCheckbox(port) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const frames = list.filter(
      (t) => t.type === 'iframe' && t.url.includes('hcaptcha') && t.url.includes('frame=checkbox')
    );
    const frame = frames[frames.length - 1];
    if (!frame) return false;
    const ws = new WebSocket(frame.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res);
      ws.addEventListener('error', rej);
    });
    ws.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression:
            "(()=>{const e=document.querySelector('#checkbox')||document.querySelector('[role=checkbox]');if(!e)return 'no';e.click();return 'ok'})()",
          returnByValue: true,
        },
      })
    );
    const out = await new Promise((res) => {
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.id === 1) res(msg.result?.result?.value);
      });
    });
    ws.close();
    return out === 'ok';
  } catch {
    return false;
  }
}

/**
 * Resolve o hCaptcha DENTRO da página do cliente Discord (via CDP): mesma origem,
 * mesma sessão, sem Chromium extra. Devolve o token ou null.
 *
 * O widget aparece flutuando no canto da janela do Discord. Se o hCaptcha passar
 * sozinho (cookie de acessibilidade/risco baixo), o token cai no callback sem clique;
 * senão o usuário resolve a caixa e o bot continua.
 */
export async function solveCaptchaInClient(ctx, { sitekey, rqdata }) {
  let client;
  try {
    client = await ensureCdp(ctx);
  } catch (err) {
    log.warn(`CDP indisponível para o captcha: ${err.message}`);
    return null;
  }

  const boot = `(() => {
    const opts = { sitekey: ${JSON.stringify(sitekey)}, rqdata: ${JSON.stringify(rqdata || null)} };
    window.__ORBCAP = { status: 'loading', token: null, err: null };
    try { document.getElementById('orb-cap-box')?.remove(); } catch (_) {}
    (async () => {
      try {
        if (typeof hcaptcha === 'undefined') {
          await new Promise((res, rej) => {
            const s = document.createElement('script');
            s.src = 'https://js.hcaptcha.com/1/api.js?render=explicit';
            s.onload = res; s.onerror = rej; document.head.append(s);
          });
        }
        const box = document.createElement('div');
        box.id = 'orb-cap-box';
        box.style = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;background:#111;' +
          'padding:10px;border-radius:10px;box-shadow:0 8px 30px #000a';
        const holder = document.createElement('div');
        box.append(holder);
        document.body.append(box);
        window.__ORBCAP.box = box;
        const H = hcaptcha.enterprise || hcaptcha;
        let tries = 0;
        const fire = () => {
          try { H.execute(window.__ORBCAP.widget, { rqdata: opts.rqdata || undefined }); } catch (_) {}
        };
        window.__ORBCAP.widget = H.render(holder, {
          sitekey: opts.sitekey,
          rqdata: opts.rqdata || undefined,
          pstissuer: 'https://pst-issuer.hcaptcha.com',
          size: 'normal',
          theme: 'light',
          callback: (token) => { window.__ORBCAP.status = 'ok'; window.__ORBCAP.token = token; },
          'error-callback': (e) => {
            tries++;
            if (tries < 3) {
              window.__ORBCAP.status = 'retry';
              setTimeout(fire, 1200);
            } else {
              window.__ORBCAP.status = 'error';
              window.__ORBCAP.err = String(e);
            }
          },
          'expired-callback': () => { window.__ORBCAP.status = 'expired'; },
        });
        if (window.__ORBCAP.status === 'loading') window.__ORBCAP.status = 'waiting';
      } catch (e) {
        window.__ORBCAP.status = 'error';
        window.__ORBCAP.err = String(e);
      }
    })();
    return 'started';
  })()`;

  try {
    const started = await client.evaluate(boot);
    if (started !== 'started' && started !== 'ok') throw new Error(String(started));
  } catch (err) {
    log.warn(`não consegui iniciar o captcha no cliente: ${err.message}`);
    return null;
  }

  const deadline = Date.now() + 180_000;
  let humanFocused = false;
  let clicks = 0;
  let lastClick = 0;
  const startedAt = Date.now();
  try {
    await sleep(2500, ctx.signal);
    while (Date.now() < deadline && !ctx.signal?.aborted) {
      await sleep(1500, ctx.signal);
      let state;
      try {
        state = JSON.parse(
          await client.evaluate(
            `JSON.stringify({ status: window.__ORBCAP?.status, token: window.__ORBCAP?.token, err: window.__ORBCAP?.err })`
          )
        );
      } catch {
        continue;
      }
      if (state.status === 'ok' && state.token) {
        log.ok('captcha resolvido no cliente');
        return state.token;
      }
      if (state.status === 'error') {
        log.warn(`captcha do cliente falhou: ${state.err}`);
        return null;
      }
      // Com o cookie de acessibilidade, o checkbox passa na hora: clica nele.
      if (state.status === 'waiting' && clicks < 3 && Date.now() - lastClick > 2500) {
        clicks++;
        lastClick = Date.now();
        const clicked = await clickCheckbox(ctx.config.cdpPort);
        if (clicked) log.info('checkbox do hCaptcha clicado');
        else if (clicks === 3) {
          // Sem iframe de checkbox (invisível): dispara o execute.
          await client
            .evaluate(`(()=>{try{hcaptcha.execute(window.__ORBCAP.widget,{rqdata:${JSON.stringify(rqdata || null)}})}catch(_){}})()`)
            .catch(() => {});
        }
      }
      if (!humanFocused && Date.now() - startedAt > 25_000) {
        humanFocused = true;
        log.warn('captcha pediu imagem: resolva a caixa na janela (o bot espera)');
        await focusDiscord();
      }
    }
    log.warn('captcha não resolvido a tempo');
    return null;
  } finally {
    client
      .evaluate(
        `(() => { try { hcaptcha.reset(window.__ORBCAP?.widget); } catch (_) {} window.__ORBCAP?.box?.remove(); })()`
      )
      .catch(() => {});
  }
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

/**
 * Resolve hCaptcha pela API v2 do 2Captcha (createTask/getTaskResult).
 * Devolve o token ou null.
 */
export async function solveCaptcha({ key, provider = '2captcha', sitekey, pageurl, rqdata, userAgent, domain, invisible, signal }) {
  if (!key) return null;
  const base =
    provider === 'anticaptcha' ? 'https://api.anti-captcha.com' : 'https://api.2captcha.com';
  const task = { type: 'HCaptchaTaskProxyless', websiteURL: pageurl, websiteKey: sitekey };
  if (rqdata) {
    task.data = rqdata;
    task.enterprisePayload = { rqdata, pstissuer: 'https://pst-issuer.hcaptcha.com' };
  }
  if (domain) task.domain = domain;
  if (invisible) task.invisible = true;
  if (userAgent) task.userAgent = userAgent;
  task.enterprise = 1;

  const post = async (method, body) => {
    const res = await fetch(`${base}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      // Cloudflare/erro HTML: sinaliza para tentar de novo.
      return { errorId: -1, errorCode: `HTTP_${res.status}`, errorDescription: text.slice(0, 80) };
    }
  };

  for (let attempt = 1; attempt <= 3 && !signal?.aborted; attempt++) {
    const created = await post('createTask', { clientKey: key, task });
    if (created.errorId) {
      const code = created.errorCode ?? created.errorId;
      log.warn(`captcha não aceito: [${code}] ${created.errorDescription ?? ''}`);
      if (/NO_SLOT|INTERNAL|HTTP_/i.test(String(code)) && attempt < 3) {
        await sleep(15_000 * attempt, signal);
        continue;
      }
      return null;
    }
    const taskId = created.taskId;
    log.info(`captcha enviado ao provedor (task ${taskId}); aguardando`);

    let restart = false;
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline && !signal?.aborted) {
      await sleep(5000, signal);
      const result = await post('getTaskResult', { clientKey: key, taskId });
      if (result.errorId) {
        const code = String(result.errorCode ?? result.errorId);
        log.warn(`captcha falhou: [${code}] ${result.errorDescription ?? ''}`);
        if (/UNSOLVABLE|INTERNAL|HTTP_/i.test(code) && attempt < 3) {
          restart = true;
          break;
        }
        return null;
      }
      if (result.status === 'ready') {
        const token =
          result.solution?.gRecaptchaResponse ?? result.solution?.token ?? result.solution?.data;
        if (!token) {
          log.warn('provedor respondeu pronto, mas sem token');
          return null;
        }
        log.ok('captcha resolvido');
        return typeof token === 'string' ? token : JSON.stringify(token);
      }
    }
    if (restart) {
      await sleep(8000, signal);
      continue;
    }
    log.warn('captcha não resolvido a tempo');
    return null;
  }
  return null;
}

/** Saldo do provedor (usado pelo doctor). */
export async function captchaBalance({ key, provider = '2captcha' }) {
  if (!key) return null;
  const base =
    provider === 'anticaptcha' ? 'https://api.anti-captcha.com' : 'https://api.2captcha.com';
  try {
    const res = await fetch(`${base}/getBalance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientKey: key }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json();
    if (body.errorId) return { error: body.errorDescription ?? body.errorCode };
    return { balance: body.balance };
  } catch (err) {
    return { error: err.message };
  }
}
