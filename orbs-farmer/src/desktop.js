import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { short } from './discord.js';
import { createLogger } from './logger.js';
import { ROOT } from './config.js';
import { applicationId, isCompleted, questName, secondsDone, secondsNeeded, taskType } from './quests.js';

const log = createLogger('desktop');
const exec = promisify(execFile);
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

const isPlayTask = (type) => type === 'PLAY_ON_DESKTOP' || type === 'PLAY_ON_DESKTOP_V2';

function discordDir() {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Discord');
}

function findDiscordExe() {
  const dir = discordDir();
  if (!fs.existsSync(dir)) return null;
  const appDir = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith('app-'))
    .sort()
    .pop();
  const exe = appDir ? path.join(dir, appDir, 'Discord.exe') : path.join(dir, 'Discord.exe');
  return fs.existsSync(exe) ? exe : null;
}

export async function portAlive(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitPort(port, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portAlive(port)) return true;
    await sleep(1000);
  }
  return false;
}

export async function discordRunning() {  try {
    const { stdout } = await exec('tasklist', ['/FI', 'IMAGENAME eq Discord.exe', '/NH']);
    return stdout.includes('Discord.exe');
  } catch {
    return false;
  }
}

let realSuperProperties = null;

/** Lê o X-Super-Properties real do cliente (via hook no Request interno). */
async function captureSuperProperties(client) {
  if (realSuperProperties) return realSuperProperties;
  const expr = `(async () => {
    const w = webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
    webpackChunkdiscord_app.pop();
    const has = (o, ns) => o && ns.every((n) => typeof o[n] === 'function');
    for (const m of Object.values(w.c)) {
      let e; try { e = m && m.exports; } catch (_) { continue; }
      if (!e) continue;
      for (const v of [e, ...Object.values(e)]) {
        if (!has(v, ['get', 'post', 'Request'])) continue;
        const R = v.Request;
        const orig = R.prototype.set;
        let sp = null;
        R.prototype.set = function (k, val) {
          try { if (String(k).toLowerCase() === 'x-super-properties') sp = val; } catch (_) {}
          return orig.call(this, k, val);
        };
        try { await v.get({ url: '/users/@me' }); } finally { R.prototype.set = orig; }
        if (sp) return sp;
      }
    }
    return null;
  })()`;
  try {
    const raw = await client.evaluate(`(async () => JSON.stringify(await (${expr})))()`, 30_000);
    realSuperProperties = JSON.parse(raw);
  } catch {
    realSuperProperties = null;
  }
  return realSuperProperties;
}

/** Clica no checkbox do hCaptcha mais recente (iframe). */
export async function clickCheckbox(port) {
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

/** Dispara o claim sem token; o Discord abre o próprio modal de captcha, clicamos e ele conclui. */
export async function claimWithModal(ctx, questId, platform) {
  const client = await ensureCdp(ctx);
  const fire = await client.evaluate(
    `(async () => {
      const w = webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
      webpackChunkdiscord_app.pop();
      const has = (o, ns) => o && ns.every((n) => typeof o[n] === 'function');
      const race = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
      let tried = 0;
      let api = window.__ORBAPI__ || null;
      if (api) {
        try {
          const r = await race(api.get({ url: '/users/@me' }), 3000);
          if (!r || r.status !== 200) api = null;
        } catch (_) { api = null; }
      }
      for (const m of api ? [] : Object.values(w.c)) {
        if (tried++ > 300) break;
        let e; try { e = m && m.exports; } catch (_) { continue; }
        if (!e) continue;
        for (const v of [e, ...Object.values(e)]) {
          if (!has(v, ['get', 'post'])) continue;
          let r = null;
          try { r = await race(v.get({ url: '/users/@me' }), 1200); } catch (_) { continue; }
          if (!r || r.status !== 200 || !r.body || typeof r.body.id !== 'string') continue;
          api = v; break;
        }
        if (api) break;
      }
      if (!api) return 'no-api';
      window.__ORBAPI__ = api;
      window.__ORBCLAIM__ = api;
      Promise.resolve(
        api.post({ url: '/quests/${questId}/claim-reward', body: { location: 11, platform: ${platform} } })
      ).catch(() => {});
      return 'fired';
    })()`,
    30_000
  );
  if (fire !== 'fired') return { ok: false, status: 0, data: 'sem api' };

  const deadline = Date.now() + 45_000;
  let lastClick = 0;
  let clicks = 0;
  while (Date.now() < deadline && !ctx.signal?.aborted) {
    await new Promise((r) => setTimeout(r, 1500));
    // clica no checkbox do modal do Discord (o iframe mais recente)
    if (clicks < 4 && Date.now() - lastClick > 2500) {
      clicks++;
      lastClick = Date.now();
      if (await clickCheckbox(ctx.config.cdpPort)) log.info('checkbox do modal clicado');
    }
    try {
      const state = JSON.parse(
        await client.evaluate(
          `JSON.stringify((() => { const a = window.__ORBCLAIM__; return { ready: !!a }; })())`,
          15_000
        )
      );
      if (state.ready) {
        const raw = await client.evaluate(
          `(async () => { const l = await window.__ORBCLAIM__.get({ url: '/quests/@me' }); const q = l && l.body && (l.body.quests || []).find((x) => x.id === '${questId}'); return JSON.stringify(!!(q && (q.user_status?.claimed_at || q.userStatus?.claimedAt))); })()`,
          20_000
        );
        if (raw === 'true') {
          log.ok('resgate confirmado pelo cliente');
          return { ok: true, status: 200, data: { claimed: true } };
        }
      }
    } catch {
      /* segue */
    }
  }
  return { ok: false, status: 0, data: 'modal não concluiu' };
}

/** Executa o claim pelo cliente HTTP interno do Discord e confirma no servidor. */
export async function claimInClient(ctx, questId, body) {
  const client = await ensureCdp(ctx);
  const expr = `(async () => {
    const w = webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
    webpackChunkdiscord_app.pop();
    const has = (o, ns) => o && ns.every((n) => typeof o[n] === 'function');
    const race = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
    let api = window.__ORBAPI__ || null;
    if (api) {
      try {
        const r = await race(api.get({ url: '/users/@me' }), 3000);
        if (!r || r.status !== 200) api = null;
      } catch (_) { api = null; }
    }
    let tried = 0;
    outer: for (const m of api ? [] : Object.values(w.c)) {
      if (tried++ > 25) break;
      let e; try { e = m && m.exports; } catch (_) { continue; }
      if (!e) continue;
      for (const v of [e, ...Object.values(e)]) {
        if (!has(v, ['get', 'post', 'Request'])) continue;
        let r = null;
        try { r = await race(v.get({ url: '/users/@me' }), 1200); } catch (_) { continue; }
        if (r && r.status === 200 && r.body && typeof r.body.id === 'string') { api = v; break outer; }
      }
    }
    if (api) window.__ORBAPI__ = api;
    if (!api) return { status: 0, data: 'sem api' };
    try {
      await race(
        Promise.resolve(api.post({ url: '/quests/${questId}/claim-reward', body: ${JSON.stringify(body)} })),
        30000
      );
    } catch (_) {}
    for (let i = 0; i < 14; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const l = await race(api.get({ url: '/quests/@me' }), 8000);
        const q = l && l.body && (l.body.quests || []).find((x) => x.id === '${questId}');
        if (q && (q.user_status?.claimed_at || q.userStatus?.claimedAt)) return { status: 200, data: { claimed: true } };
      } catch (_) {}
    }
    return { status: 0, data: 'claim não confirmou' };
  })()`;
  let parsed = { status: 0, data: 'timeout' };
  try {
    const raw = await client.evaluate(`(async () => JSON.stringify(await (${expr})))()`, 150_000);
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw || { status: 0 };
  } catch (err) {
    parsed = { status: 0, data: 'cdp: ' + String(err.message || err).slice(0, 80) };
  }
  return { ok: parsed.status >= 200 && parsed.status < 300, status: parsed.status, data: parsed.data };
}

/** UA real do cliente (para o solver casar com o claim). */
export async function clientUserAgent(ctx) {
  try {
    const client = await ensureCdp(ctx);
    const ua = await client.evaluate('navigator.userAgent', 10_000);
    return typeof ua === 'string' ? ua : null;
  } catch {
    return null;
  }
}

/** Traz a janela do Discord para frente (para o usuário resolver o captcha). */
export async function focusDiscord() {
  if (process.platform !== 'win32') return;
  try {
    await exec('powershell', [
      '-NoProfile',
      '-Command',
      "(New-Object -ComObject WScript.Shell).AppActivate('Discord') | Out-Null",
    ]);
  } catch {
    /* sem foco */
  }
}

/** Fecha o Discord e reabre com a porta de depuração ligada. */
export async function relaunchDiscord(port) {
  const updater = path.join(discordDir(), 'Update.exe');
  const exe = findDiscordExe();
  const args = [`--remote-debugging-port=${port}`];

  if (process.platform === 'win32') {
    await exec('taskkill', ['/IM', 'Discord.exe', '/F']).catch(() => {});
    await sleep(2500);
  }

  if (fs.existsSync(updater)) {
    spawn(updater, ['--processStart', 'Discord.exe', '--process-start-args', args.join(' ')], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  } else if (exe) {
    spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
  } else {
    throw new Error('Discord não encontrado (instale o cliente desktop)');
  }

  if (!(await waitPort(port))) {
    throw new Error(`Discord reabriu sem a porta ${port}; abra manualmente com --remote-debugging-port=${port}`);
  }
  log.ok(`Discord reiniciado com CDP na porta ${port}`);
}

class Cdp {
  #ws;
  #id = 0;
  #pending = new Map();

  constructor(url) {
    this.#ws = new WebSocket(url);
  }

  connect() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout conectando no CDP')), 15_000);
      this.#ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      this.#ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('falha ao conectar no CDP'));
      });
      this.#ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        const pending = this.#pending.get(msg.id);
        if (!pending) return;
        this.#pending.delete(msg.id);
        pending(msg);
      });
    });
  }

  evaluate(expression, timeoutMs = 20_000) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error('timeout no CDP'));
      }, timeoutMs);
      this.#pending.set(id, (msg) => {
        clearTimeout(timer);
        const result = msg.result?.result;
        if (msg.error) reject(new Error(msg.error.message));
        else if (result?.subtype === 'error') reject(new Error(result.description));
        else resolve(result?.value);
      });
      this.#ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        })
      );
    });
  }

  command(method, params = {}) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`timeout no CDP (${method})`));
      }, 20_000);
      this.#pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.#ws.close();
    } catch {
      /* já fechado */
    }
  }
}async function pageSocket(port) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2000),
      });
      const pages = await res.json();
      const page =
        pages.find((p) => p.type === 'page' && String(p.url).startsWith('https://discord.com/')) ||
        pages.find((p) => p.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* tenta de novo */
    }
    await sleep(1000);
  }
  throw new Error('nenhuma página do Discord encontrada no CDP (cliente logado/aberto?)');
}

let cdp = null;
let cdpConnecting = null;

export async function ensureCdp(ctx) {
  if (cdp) return cdp;
  if (cdpConnecting) return cdpConnecting;
  cdpConnecting = (async () => {
    const { cdpPort } = ctx.config;
    if (!(await portAlive(cdpPort))) {
      log.warn('Discord sem porta de depuração; reabrindo o cliente com CDP…');
      try {
        await relaunchDiscord(cdpPort);
      } catch (err) {
        throw new Error(
          `não consegui abrir o Discord com CDP na porta ${cdpPort} (${err.message}). ` +
            `Abra o Discord com --remote-debugging-port=${cdpPort}.`
        );
      }
    }
    cdp = await connectCdp(cdpPort, false);
    return cdp;
  })().finally(() => {
    cdpConnecting = null;
  });
  return cdpConnecting;
}

/** Conecta no cliente (abrindo/relançando com CDP se pedido). */
export async function connectCdp(port, shouldRelaunch = false) {
  if (!(await portAlive(port))) {
    if (!shouldRelaunch) throw new Error(`CDP fechado na porta ${port}`);
    log.warn('reiniciando o Discord com porta de depuração…');
    await relaunchDiscord(port);
  }
  const client = new Cdp(await pageSocket(port));
  await client.connect();
  log.ok('conectado ao cliente Discord via CDP');
  // Cookie de acessibilidade opcional (hc_accessibility.txt ao lado do exe):
  // faz o hCaptcha passar sem imagem.
  try {
    const file = path.join(ROOT, 'hc_accessibility.txt');
    if (fs.existsSync(file)) {
      const value = fs.readFileSync(file, 'utf8').trim();
      if (value) {
        for (const domain of ['.hcaptcha.com', 'newassets.hcaptcha.com']) {
          await client
            .command('Network.setCookie', {
              name: 'hc_accessibility',
              value,
              domain,
              path: '/',
              secure: true,
              httpOnly: false,
              sameSite: 'None',
            })
            .catch(() => {});
        }
        log.info('cookie de acessibilidade do hCaptcha aplicado');
      }
    }
  } catch {
    /* cookie opcional */
  }
  return client;
}

export const buildInjection = (questId, appId, kind, appName) => `(async () => {
  const w = webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
  webpackChunkdiscord_app.pop();
  const modules = Object.values(w.c);
  const has = (o, names) => o && names.every((n) => typeof o[n] === 'function');
  let R, A, F;
  for (const m of modules) {
    let e;
    try { e = m && m.exports; } catch (_) { continue; }
    if (!e) continue;
    const candidates = [e, ...Object.values(e)];
    for (const c of candidates) {
      if (!R && has(c, ['getRunningGames', 'getGameForPID'])) R = c;
      if (!A && has(c, ['getStreamerActiveStreamMetadata'])) A = c;
      if (!F && has(c, ['dispatch', 'subscribe', 'unsubscribe'])) F = c;
    }
    if (R && A && F) break;
  }
  if (!R || !A || !F) return 'modules_failed';
  const pid = Math.floor(Math.random() * 30000) + 1000;
  const fake = {
    cmdLine: 'C:\\\\Program Files\\\\' + ${JSON.stringify(appName)} + '\\\\game.exe',
    exeName: 'game.exe', exePath: 'c:/program files/game/game.exe',
    hidden: false, isLauncher: false, id: ${JSON.stringify(appId)}, name: ${JSON.stringify(appName)},
    pid, pidPath: [pid], processName: ${JSON.stringify(appName)}, start: Date.now()
  };
  window.__ORBFARM__ = window.__ORBFARM__ || {};
  if (window.__ORBFARM__[${JSON.stringify(questId)}]) return 'already';
  if (${JSON.stringify(kind)} === 'play') {
    const realGames = R.getRunningGames();
    const realGet = R.getRunningGames;
    const realPid = R.getGameForPID;
    R.getRunningGames = () => [fake];
    R.getGameForPID = (p) => [fake].find((g) => g.pid === p);
    F.dispatch({ type: 'RUNNING_GAMES_CHANGE', removed: realGames, added: [fake], games: [fake] });
    window.__ORBFARM__[${JSON.stringify(questId)}] = { stop() {
      R.getRunningGames = realGet;
      R.getGameForPID = realPid;
      try { F.dispatch({ type: 'RUNNING_GAMES_CHANGE', removed: [fake], added: [], games: [] }); } catch (_) {}
    } };
  } else {
    const real = A.getStreamerActiveStreamMetadata;
    A.getStreamerActiveStreamMetadata = () => ({ id: ${JSON.stringify(appId)}, pid, sourceName: null });
    window.__ORBFARM__[${JSON.stringify(questId)}] = { stop() { A.getStreamerActiveStreamMetadata = real; } };
  }
  return 'ok';
})()`;

async function startCdp(ctx, quest) {
  const client = await ensureCdp(ctx);
  const appId = applicationId(quest) ?? '0';
  const appName = quest.config?.application?.name ?? 'Game';
  const kind = isPlayTask(taskType(quest)) ? 'play' : 'stream';
  const script = buildInjection(quest.id, appId, kind, appName);
  const raw = await client.evaluate(
    `(async () => JSON.stringify(await (${script})))()`
  );
  const result = JSON.parse(raw);
  if (result !== 'ok' && result !== 'already') {
    throw new Error(`injeção falhou: ${short(result)}`);
  }
  if (result === 'already') throw new Error('já havia um spoof ativo para esta missão');
  log.ok(`cliente marcado como "${appName}" (${kind})`);

  return async () => {
    await client
      .evaluate(`window.__ORBFARM__?.[${JSON.stringify(quest.id)}]?.stop?.()`)
      .catch(() => {});
  };
}

const sanitize = (name) => String(name).replace(/[\\/:*?"<>|]/g, '_');

export async function startFake(ctx, quest, api) {
  if (process.platform !== 'win32') {
    log.warn('modo fake só funciona no Windows; caindo para heartbeat da API');
    return null;
  }
  const appId = applicationId(quest) ?? quest.config?.application?.id;
  if (!appId) return null;

  const res = await api.get(`/applications/public?application_ids=${appId}`);
  const app = res.data?.[0];
  if (!app) throw new Error('não consegui obter os dados do jogo na API');

  const rawExe = app.executables?.find((x) => x.os === 'win32')?.name?.replace('>', '');
  const exeName = rawExe || `${sanitize(app.name || 'game')}.exe`;
  const relDir = path.dirname(exeName.replace(/\//g, '\\'));
  const dir = path.join(ctx.config.fakeDir, sanitize(app.name || 'game'));
  const exeDir = relDir === '.' ? dir : path.join(dir, relDir);
  const fakeExe = path.join(exeDir, path.basename(exeName));
  fs.mkdirSync(exeDir, { recursive: true });
  fs.copyFileSync(process.execPath, fakeExe);

  const title = JSON.stringify(app.name || 'Game');
  const child = spawn(
    fakeExe,
    ['-e', `process.title=${title};setInterval(()=>{},1e9)`],
    { detached: true, stdio: 'ignore', windowsHide: false }
  );
  child.on('error', (err) => log.warn(`processo falso: ${err.message}`));
  log.ok(`processo falso "${app.name}" (${fakeExe})`);

  return async () => {
    if (process.platform === 'win32' && child.pid) {
      await exec('taskkill', ['/PID', String(child.pid), '/T', '/F']).catch(() => {});
    } else {
      child.kill('SIGKILL');
    }
    await sleep(500);
    fs.rmSync(fakeExe, { force: true });
  };
}

async function waitCompleted(api, quest, ctx, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = secondsDone(quest);
  let lastGain = Date.now();

  while (!ctx.signal.aborted && Date.now() < deadline) {
    await sleep(5000, ctx.signal);
    try {
      const { quests } = await api.listQuests({ maxAge: 5000 });
      const fresh = quests.find((q) => q.id === quest.id);
      if (!fresh) continue;
      if (isCompleted(fresh)) return 'done';
      const value = secondsDone(fresh);
      if (value > last) {
        last = value;
        lastGain = Date.now();
        log.info(`${Math.round(value)}/${secondsNeeded(quest)}s — ${questName(quest)}`);
        ctx.emit?.('progress', {
          id: quest.id,
          name: questName(quest),
          type: taskType(quest),
          done: Math.round(value),
          need: secondsNeeded(quest),
        });
      } else if (Date.now() - lastGain > ctx.config.stallTimeoutMs) {
        return 'stalled';
      }
    } catch (err) {
      log.debug(`poll falhou: ${err.message}`);
    }
  }
  return 'stalled';
}

/** Executa a missão pelo método de desktop escolhido. */
export async function runDesktopQuest(api, quest, ctx) {
  if (ctx.dryRun) {
    ctx.log.info(`[dry-run] simularia desktop: ${questName(quest)}`);
    return 'done';
  }
  const type = taskType(quest);
  const timeout = (secondsNeeded(quest) - secondsDone(quest) + 900) * 1000;

  let stop = null;
  if (ctx.config.desktopMode === 'cdp') {
    stop = await startCdp(ctx, quest);
  } else {
    stop = await startFake(ctx, quest, api);
  }

  if (!stop) return 'unsupported';

  try {
    if (type === 'STREAM_ON_DESKTOP') {
      log.info('missão de transmissão: entre em um canal de voz (pode ser sozinho) para o cliente transmitir');
    }
    const outcome = await waitCompleted(api, quest, ctx, timeout);
    if (outcome !== 'done') log.warn(`desktop não concluiu "${questName(quest)}" (${outcome})`);
    return outcome;
  } finally {
    await stop();
  }
}

export function closeDesktop() {
  cdp?.close();
  cdp = null;
}
