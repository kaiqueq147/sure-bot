import http from 'node:http';
import path from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createLogger, setLogSink } from './logger.js';
import { ROOT, saveTokenFile } from './config.js';
import { DiscordApi, fetchBuildNumber } from './discord.js';
import { detectLocalTokens } from './tokengrab.js';
import { Farmer } from './runner.js';
import {
  isActionable, isClaimed, isCompleted, isEnrolled,
  questName, questOrbs, secondsDone, secondsNeeded, taskType,
} from './quests.js';

const log = createLogger('server');
const TASK_LABEL = {
  WATCH_VIDEO: 'vídeo', WATCH_VIDEO_ON_MOBILE: 'vídeo', PLAY_ON_DESKTOP: 'jogar',
  PLAY_ON_DESKTOP_V2: 'jogar', STREAM_ON_DESKTOP: 'transmitir', PLAY_ACTIVITY: 'atividade',
};

class Model {
  constructor() {
    this.connected = false;
    this.username = '';
    this.id = '';
    this.build = 0;
    this.phase = 'aguardando token';
    this.quests = [];
    this.blockedUntil = null;
    this.progress = new Map();
    this.orbsSession = 0;
    this.nextAt = 0;
    this.activity = [];
    this.startedAt = Date.now();
    this.error = '';
    setLogSink((e) => {
      this.activity.push({ at: e.at, level: e.level, scope: e.scope, msg: e.msg });
      if (this.activity.length > 300) this.activity.shift();
    });
  }

  emit(ev, p) {
    if (ev === 'snapshot') { this.quests = p.quests; this.blockedUntil = p.blockedUntil; this.phase = 'varrendo missões'; }
    else if (ev === 'progress') { this.progress.set(p.id, { ...p, at: Date.now() }); this.phase = `trabalhando: ${p.name}`; }
    else if (ev === 'claimed') { this.orbsSession += p.orbs || 0; }
    else if (ev === 'cycle') { this.nextAt = p.nextAt; this.phase = 'aguardando próximo ciclo'; }
  }

  snapshot() {
    const now = Date.now();
    const act = this.quests.filter((q) => isActionable(q, now));
    let available = 0, claimedOrbs = 0;
    const quests = act.map((q) => {
      const orbs = questOrbs(q);
      const claimed = isClaimed(q), completed = isCompleted(q);
      if (claimed) claimedOrbs += orbs; else available += orbs;
      const live = this.progress.get(q.id);
      const need = secondsNeeded(q);
      const done = claimed || completed ? need : live ? live.done : secondsDone(q);
      const status = claimed ? 'resgatada' : completed ? 'concluída' : isEnrolled(q) ? 'trabalhando' : 'na fila';
      const pct = claimed || completed ? 100 : need > 0 ? Math.min(100, Math.round((100 * done) / need)) : 0;
      return { id: q.id, name: questName(q), type: TASK_LABEL[taskType(q)] ?? '—', orbs, status, done, need, pct };
    });
    return {
      connected: this.connected, username: this.username, id: this.id, build: this.build,
      phase: this.phase, error: this.error, hasToken: this._hasToken || false,
      orbsSession: this.orbsSession, available, claimedOrbs,
      counts: { total: act.length, completed: act.filter(isCompleted).length, remaining: act.filter((q) => !isCompleted(q)).length },
      quests, blockedUntil: this.blockedUntil, nextAt: this.nextAt, startedAt: this.startedAt,
      activity: this.activity.slice(-40).map((e) => ({ t: new Date(e.at).toISOString().slice(11, 19), level: e.level, msg: e.msg })),
    };
  }
}

class FarmController {
  constructor(config, model) {
    this.config = config;
    this.model = model;
    this.controller = null;
    this.running = false;
  }

  async start(token) {
    if (this.running) await this.stop();
    this.model.error = '';
    this.model.phase = 'conectando…';
    this.model._hasToken = true;
    const controller = new AbortController();
    this.controller = controller;
    this.running = true;
    const emit = (ev, p) => this.model.emit(ev, p);
    (async () => {
      try {
        const buildNumber = await fetchBuildNumber();
        const api = new DiscordApi({ token, buildNumber, releaseChannel: this.config.releaseChannel, timeoutMs: this.config.httpTimeoutMs, proxyUrl: this.config.proxyUrl, requestGapMs: this.config.requestGapMs });
        const me = await api.me();
        this.model.connected = true;
        this.model.username = me.username;
        this.model.id = me.id;
        this.model.build = buildNumber;
        log.ok(`conectado como ${me.username} (${me.id})`);
        const farmer = new Farmer(api, { ...this.config, token }, controller.signal, emit);
        await farmer.runLoop();
      } catch (err) {
        this.model.connected = false;
        this.model.error = err.message;
        this.model.phase = err.name === 'VerificationRequired' ? 'pausado para verificação manual' : 'erro';
        this.model.nextAt = 0;
        log.error(err.message);
      } finally {
        this.running = false;
      }
    })();
  }

  async stop() {
    this.controller?.abort();
    this.running = false;
    this.model.connected = false;
  }

  /** Lê tokens do Discord local, valida na API e começa com o primeiro que funcionar. */
  async detectAndStart() {
    this.model.phase = 'procurando o Discord na máquina…';
    let tokens;
    try {
      tokens = detectLocalTokens();
    } catch (err) {
      log.warn(`detecção falhou: ${err.message}`);
      tokens = [];
    }
    if (!tokens.length) {
      this.model.phase = 'aguardando token';
      log.warn('nenhum token encontrado no Discord local; cole manualmente');
      return { ok: false, found: 0 };
    }
    const buildNumber = await fetchBuildNumber();
    for (const token of tokens) {
      try {
        const api = new DiscordApi({ token, buildNumber, releaseChannel: this.config.releaseChannel, timeoutMs: this.config.httpTimeoutMs, proxyUrl: this.config.proxyUrl, requestGapMs: this.config.requestGapMs });
        const me = await api.me();
        log.ok(`token detectado: @${me.username}`);
        saveTokenFile(token);
        await this.start(token);
        return { ok: true, username: me.username };
      } catch {
        /* token velho/expirado: tenta o próximo */
      }
    }
    this.model.phase = 'aguardando token';
    log.warn(`${tokens.length} token(s) encontrados, mas nenhum válido; cole manualmente`);
    return { ok: false, found: tokens.length };
  }
}

function send(res, code, type, body) {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

async function isOurPanel(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return false;
    const body = await res.json();
    return typeof body?.phase === 'string' && 'connected' in body;
  } catch {
    return false;
  }
}

/** Sobe em `startPort`; se ocupado pelo próprio painel, abre o que já está rodando. */
async function listenPanel(server, startPort) {
  for (let port = startPort; port < startPort + 10; port++) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off('listening', onOk);
          reject(err);
        };
        const onOk = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onOk);
        server.listen(port, '127.0.0.1');
      });
      return port;
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
      if (await isOurPanel(port)) {
        const url = `http://127.0.0.1:${port}`;
        log.ok(`painel já aberto em ${url}`);
        openBrowser(url);
        notifyBox('Orbs Farmer já está aberto', `O painel está em:\n${url}\n\nSe o navegador não abrir, cole esse endereço na barra.`);
        await new Promise((r) => setTimeout(r, 2500));
        return null;
      }
    }
  }
  throw new Error('nenhuma porta livre entre 7373 e 7382');
}

export async function startWebServer(config) {
  const model = new Model();
  model._hasToken = !!config.token;
  const farm = new FarmController(config, model);

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) return send(res, 200, 'text/html; charset=utf-8', PAGE);
      if (req.method === 'GET' && req.url === '/api/state') return send(res, 200, 'application/json', JSON.stringify(model.snapshot()));
      if (req.method === 'POST' && req.url === '/api/token') {
        const { token } = await readBody(req);
        if (!token || typeof token !== 'string' || token.length < 10) return send(res, 400, 'application/json', JSON.stringify({ error: 'token inválido' }));
        saveTokenFile(token.trim());
        await farm.start(token.trim());
        return send(res, 200, 'application/json', JSON.stringify({ ok: true }));
      }
      if (req.method === 'POST' && req.url === '/api/detect') { const r = await farm.detectAndStart(); return send(res, 200, 'application/json', JSON.stringify(r)); }
      if (req.method === 'POST' && req.url === '/api/stop') { await farm.stop(); return send(res, 200, 'application/json', JSON.stringify({ ok: true })); }
      if (req.method === 'GET' && req.url === '/api/ping') { model._lastPing = Date.now(); model._everPinged = true; return send(res, 200, 'application/json', '{"ok":true}'); }
      send(res, 404, 'text/plain', 'not found');
    } catch (err) {
      send(res, 500, 'application/json', JSON.stringify({ error: err.message }));
    }
  });

  const port = await listenPanel(server, config.webPort);
  if (port === null) return; // já havia uma instância: o painel dela foi aberto
  const url = `http://127.0.0.1:${port}`;
  log.ok(`painel em ${url}`);
  try {
    writeFileSync(
      path.join(ROOT, 'painel.url'),
      `[InternetShortcut]\r\nURL=${url}\r\nIconFile=%SystemRoot%\\System32\\SHELL32.dll\r\nIconIndex=14\r\n`
    );
  } catch {
    /* sem atalho */
  }

  const shutdown = async () => { await farm.stop(); server.close(); process.exit(0); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  if (config.autoOpen) {
    const profile = path.join(path.dirname(config.stateFile), 'window');
    openAppWindow(url, profile);
    // Fechar a janela encerra o app: a página manda ping a cada 2s. O limite é folgado (75s)
    // porque navegador em segundo plano estrangula timers.
    setInterval(() => {
      if (model._everPinged && Date.now() - (model._lastPing || 0) > 75_000) shutdown();
    }, 5_000).unref?.();
  }

  if (config.token) await farm.start(config.token);
  else farm.detectAndStart().catch(() => {}); // tenta pegar do Discord local sozinho

  // Mantém o processo vivo mesmo sem console (subsistema GUI).
  await new Promise(() => {});
}

/** Caminho do msedge.exe (motor WebView2/Chromium), se instalado. */
function edgePath() {
  const dirs = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA];
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    if (existsSync(p)) return p;
  }
  return null;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('rundll32', ['url.dll,FileProtocolHandler', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    /* o usuário abre na mão */
  }
}

/** Caixa de mensagem do Windows (para quando não há console). */
function notifyBox(title, text) {
  if (process.platform !== 'win32') return;
  const safe = (s) => String(s).replace(/'/g, "''");
  const ps =
    "Add-Type -AssemblyName PresentationFramework;" +
    `[System.Windows.MessageBox]::Show('${safe(text)}','${safe(title)}') | Out-Null`;
  try {
    spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  } catch {
    /* sem caixa */
  }
}

/**
 * Abre o painel numa JANELA embutida (Edge em modo --app: sem abas, sem barra de endereço),
 * com perfil próprio. Devolve o processo da janela (ou null se caiu no navegador padrão).
 */
function openAppWindow(url, profileDir) {
  try {
    if (process.platform === 'win32') {
      const edge = edgePath();
      if (edge) {
        mkdirSync(profileDir, { recursive: true });
        const child = spawn(
          edge,
          [`--app=${url}`, '--window-size=1180,860', '--window-position=120,60', `--user-data-dir=${profileDir}`, '--no-first-run'],
          { stdio: 'ignore' }
        );
        child.once('error', (err) => {
          log.warn(`janela embutida falhou (${err.message}); abrindo no navegador padrão`);
          openBrowser(url);
        });
        return child;
      }
      openBrowser(url);
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch { /* o usuário abre na mão */ }
  return null;
}

const PAGE = `<!doctype html><html lang="pt-br"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orbs Farmer</title>
<style>
:root{
  --bg0:#0a0b12;--bg1:#0e1020;--txt:#eef0f8;--dim:#9aa0b6;--line:rgba(255,255,255,.08);
  --glass:rgba(255,255,255,.055);--glass2:rgba(255,255,255,.09);
  --orb:#c084fc;--cyan:#55d3ff;--green:#4ade80;--yellow:#fbbf24;--red:#fb7185;
}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%}
body{
  background:var(--bg0);color:var(--txt);overflow:hidden;
  font:14px/1.45 ui-sans-serif,'Segoe UI',Inter,Roboto,Arial,sans-serif;
  -webkit-font-smoothing:antialiased;
}
/* fundo com blobs desfocados */
.bgwrap{position:fixed;inset:0;z-index:-1;background:linear-gradient(160deg,#0b0d18,#0a0b12 60%)}
.blob{position:absolute;border-radius:50%;filter:blur(100px);opacity:.28}
.b1{width:460px;height:460px;background:#7c3aed;top:-160px;right:-120px}
.b2{width:420px;height:420px;background:#0ea5e9;bottom:-180px;left:-140px}
.b3{width:300px;height:300px;background:#22d3ee;top:40%;left:55%;opacity:.12}
.bgwrap::after{content:'';position:absolute;inset:0;background:rgba(8,9,16,.45)}
.ic{width:1em;height:1em;display:inline-block;vertical-align:-.14em;flex:none}
.wrap{height:100%;display:flex;flex-direction:column;max-width:1080px;margin:0 auto;padding:20px 22px 16px;gap:15px}
.glass{background:var(--glass);border:1px solid var(--line);border-radius:18px;
  backdrop-filter:blur(18px) saturate(140%);-webkit-backdrop-filter:blur(18px) saturate(140%);
  box-shadow:0 8px 30px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.06)}
/* topo */
.top{display:flex;align-items:center;gap:12px;flex:none}
.brand{display:flex;align-items:center;gap:9px;font-weight:700;font-size:17px;letter-spacing:.2px}
.brand .ic{font-size:20px;color:var(--orb)}
.spacer{flex:1}
.who{display:flex;align-items:center;gap:8px;color:var(--dim);font-size:12.5px}
.dot{width:9px;height:9px;border-radius:50%;background:#555b70;position:relative}
.dot.on{background:var(--green)}
.dot.on::after{content:'';position:absolute;inset:-4px;border-radius:50%;border:2px solid var(--green);opacity:.5;animation:ring 1.8s ease-out infinite}
@keyframes ring{0%{transform:scale(.6);opacity:.6}100%{transform:scale(1.6);opacity:0}}
/* linha de status */
.status{display:flex;align-items:center;gap:10px;padding:11px 15px;flex:none;color:var(--txt);font-weight:500}
.status .ic{font-size:17px;color:var(--cyan)}
.spin{animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
.status .next{margin-left:auto;color:var(--dim);font-weight:400;font-variant-numeric:tabular-nums}
/* cards de orbs */
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;flex:none}
.stat{padding:15px 16px;display:flex;flex-direction:column;gap:3px;position:relative;overflow:hidden}
.stat .ic{font-size:18px}
.stat .cap{display:flex;align-items:center;gap:7px;color:var(--dim);font-size:12px}
.stat .num{font-size:30px;font-weight:750;line-height:1.1;font-variant-numeric:tabular-nums;display:flex;align-items:baseline;gap:4px}
.stat .num small{font-size:15px;color:var(--orb);font-weight:600}
.stat.sess .ic{color:var(--orb)} .stat.avail .ic{color:var(--cyan)} .stat.claim .ic{color:var(--green)}
.bump{animation:bump .5s ease}@keyframes bump{0%{transform:scale(1)}30%{transform:scale(1.18);color:var(--orb)}100%{transform:scale(1)}}
/* painel de missões */
.panel{flex:1;min-height:0;display:flex;flex-direction:column;padding:14px 16px;gap:10px}
.phead{display:flex;align-items:center;gap:9px;color:var(--dim);font-size:12.5px;flex:none}
.phead .ic{font-size:16px;color:var(--txt)}
.phead b{color:var(--txt);font-size:13.5px}
.phead .cnt{margin-left:auto;font-variant-numeric:tabular-nums}
.quests{flex:1;min-height:0;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:10px;align-content:start;padding:2px 6px 2px 2px;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.18) transparent}
.quests::-webkit-scrollbar{width:7px}.quests::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:4px}
/* card de missão */
.q{display:flex;align-items:center;gap:14px;
  padding:14px 16px;border-radius:14px;background:rgba(20,22,36,.8);border:1px solid rgba(255,255,255,.07);
  max-height:160px;
  transition:max-height .45s cubic-bezier(.4,0,.2,1),opacity .4s ease,transform .45s cubic-bezier(.4,0,.2,1),padding .45s,margin .45s,border-color .25s,background .2s}
.q:hover{border-color:rgba(255,255,255,.16);background:rgba(28,31,50,.86)}
.q.enter{opacity:0;transform:translateY(12px)}
.q.leaving{opacity:0;transform:translateX(34px);max-height:0;overflow:hidden;padding-top:0;padding-bottom:0;margin-top:-10px;border-color:transparent}
.q .qic{width:40px;height:40px;flex:none;border-radius:11px;display:grid;place-items:center;background:rgba(255,255,255,.07);color:var(--cyan)}
.q .qic .ic{font-size:19px}
.q .mid{flex:1;min-width:0;display:flex;flex-direction:column;gap:7px}
.q .nm{color:#fff;font-weight:600;font-size:14.5px;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.q .nm .ty{color:var(--dim);font-weight:400;font-size:11.5px;margin-left:7px}
.prog{display:flex;align-items:center;gap:9px}
.bar{height:7px;flex:1;background:rgba(255,255,255,.08);border-radius:5px;overflow:hidden}
.bar>i{display:block;height:100%;width:0;border-radius:5px;background:linear-gradient(90deg,var(--cyan),var(--orb));transition:width .5s cubic-bezier(.4,0,.2,1)}
.pct{font-size:11.5px;color:var(--dim);font-variant-numeric:tabular-nums;min-width:52px;text-align:right}
.q .right{display:flex;flex-direction:column;align-items:flex-end;gap:7px}
.chip{display:inline-flex;align-items:center;gap:5px;font-size:11px;padding:3px 9px;border-radius:999px;background:rgba(255,255,255,.07);color:var(--dim);border:1px solid var(--line);white-space:nowrap}
.chip .ic{font-size:13px}
.chip.trabalhando{color:var(--cyan)}.chip.trabalhando .ic{color:var(--cyan)}
.chip.concluída{color:var(--yellow)}.chip.concluída .ic{color:var(--yellow)}
.chip.resgatada{color:var(--green)}.chip.resgatada .ic{color:var(--green)}
.orbs{display:inline-flex;align-items:center;gap:4px;color:var(--orb);font-weight:650;font-size:13px}
.orbs .ic{font-size:14px}
.empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:var(--dim);text-align:center}
.empty .ic{font-size:34px;color:rgba(255,255,255,.22)}
/* atividade */
.log{flex:none;max-height:118px;overflow-y:auto;padding:10px 14px;font:12px/1.55 ui-monospace,'Cascadia Code',Consolas,monospace;color:var(--dim);scrollbar-width:thin}
.log .ln{display:flex;gap:8px}
.log .t{opacity:.55;flex:none}
.log .ok{color:var(--green)}.log .warn{color:var(--yellow)}.log .err{color:var(--red)}.log .info{color:var(--cyan)}
/* gate (token) */
.gate{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:14px;text-align:center;padding:34px}
.gate .big{width:62px;height:62px;border-radius:18px;display:grid;place-items:center;background:rgba(192,132,252,.14);color:var(--orb)}
.gate .big .ic{font-size:30px}
.gate h2{font-size:18px;font-weight:700}
.gate p{color:var(--dim);font-size:13px;max-width:380px}
.gate .row{display:flex;gap:9px;width:100%;max-width:420px}
input{flex:1;background:rgba(0,0,0,.3);border:1px solid var(--line);color:var(--txt);border-radius:12px;padding:12px 14px;font:inherit;outline:none}
input:focus{border-color:var(--orb)}
button{background:linear-gradient(135deg,var(--orb),#8b5cf6);color:#1a0b2e;border:0;border-radius:12px;padding:12px 18px;font:inherit;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:8px;transition:filter .15s,transform .1s}
button:hover{filter:brightness(1.08)}button:active{transform:translateY(1px)}
button.ghost{background:rgba(255,255,255,.08);color:var(--txt);border:1px solid var(--line)}
.gerr{color:var(--red);font-size:12.5px;min-height:16px}
.muted{color:var(--dim);font-size:12px}
.hidden{display:none!important}
</style></head><body>
<div class="bgwrap"><div class="blob b1"></div><div class="blob b2"></div><div class="blob b3"></div></div>
<div class="wrap">
  <div class="top">
    <div class="brand">__IC_gem__<span>Orbs Farmer</span></div>
    <div class="spacer"></div>
    <div class="who"><span class="dot" id="dot"></span><span id="who"></span></div>
  </div>

  <div id="gate" class="glass gate hidden">
    <div class="big">__IC_gem__</div>
    <h2>Conectar sua conta do Discord</h2>
    <p>Detecto o token do Discord instalado nesta máquina. Fica salvo em <code>.token</code>, só aqui no seu PC — nunca compartilhe.</p>
    <button id="detect">__IC_sparkles__ Detectar do Discord</button>
    <div id="dstat" class="muted"></div>
    <div class="muted">ou cole manualmente:</div>
    <div class="row"><input id="tok" type="password" placeholder="token…" autocomplete="off"><button id="go">Entrar</button></div>
    <div id="gerr" class="gerr"></div>
  </div>

  <div id="app" class="hidden" style="display:flex;flex-direction:column;gap:14px;flex:1;min-height:0">
    <div class="glass status"><span id="statusIc">__IC_loader__</span><span id="phase">—</span><span class="next" id="next"></span></div>
    <div class="stats">
      <div class="glass stat sess"><div class="cap">__IC_sparkles__ farmadas na sessão</div><div class="num"><span id="s_sess">0</span><small>__IC_gem__</small></div></div>
      <div class="glass stat avail"><div class="cap">__IC_coins__ disponíveis</div><div class="num"><span id="s_avail">0</span><small>__IC_gem__</small></div></div>
      <div class="glass stat claim"><div class="cap">__IC_badge__ resgatadas</div><div class="num"><span id="s_claim">0</span><small>__IC_gem__</small></div></div>
    </div>
    <div class="glass panel">
      <div class="phead">__IC_list__<b>Missões</b><span class="cnt" id="counts"></span></div>
      <div class="quests" id="rows"></div>
      <div class="empty hidden" id="empty">__IC_trophy__<div>Nenhuma missão ativa agora.<br><span class="muted">Deixo o radar ligado — aparece aqui quando houver.</span></div></div>
      <div class="muted hidden" id="blk" style="flex:none;color:var(--yellow)"></div>
    </div>
    <div class="glass log" id="log"></div>
  </div>
</div>
<script>
var ICONS={
 gem:'<path d="M10.5 3 8 9l4 13 4-13-2.5-6"/><path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z"/><path d="M2 9h20"/>',
 sparkles:'<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/>',
 coins:'<path d="M13.744 17.736a6 6 0 1 1-7.48-7.48"/><path d="M15 6h1v4"/><path d="m6.134 14.768.866-.5 2 3.464"/><circle cx="16" cy="8" r="6"/>',
 badge:'<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76"/><path d="m16 9-5.5 5.5L8 12"/>',
 check:'<circle cx="12" cy="12" r="10"/><path d="m16 9-5.5 5.5L8 12"/>',
 clock:'<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
 video:'<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
 gamepad:'<line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59l-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258q-.01-.075-.017-.151A4 4 0 0 0 17.32 5"/>',
 radio:'<path d="M16.247 7.761a6 6 0 0 1 0 8.478"/><path d="M19.075 4.933a10 10 0 0 1 0 14.134"/><path d="M4.925 19.067a10 10 0 0 1 0-14.134"/><path d="M7.753 16.239a6 6 0 0 1 0-8.478"/><circle cx="12" cy="12" r="2"/>',
 activity:'<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
 loader:'<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
 trophy:'<path d="M10 14.66V17a1 1 0 0 1-1 1 2 2 0 0 0-2 2v2"/><path d="M14 14.66V17a1 1 0 0 0 1 1 2 2 0 0 1 2 2v2"/><path d="M17.916 10H19.5A2.5 2.5 0 0 0 22 7.5V5a1 1 0 0 0-1-1h-3"/><path d="M4 22h16"/><path d="M6 9a6 6 0 0 0 12 0V3a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z"/><path d="M6.084 10H4.5A2.5 2.5 0 0 1 2 7.5V5a1 1 0 0 1 1-1h3"/>',
 list:'<path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/>'
};
function svg(n,cls){return '<svg class="ic '+(cls||'')+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'+(ICONS[n]||'')+'</svg>'}
document.body.innerHTML=document.body.innerHTML
 .split('__IC_gem__').join(svg('gem'))
 .split('__IC_sparkles__').join(svg('sparkles'))
 .split('__IC_coins__').join(svg('coins'))
 .split('__IC_badge__').join(svg('badge'))
 .split('__IC_list__').join(svg('list'))
 .split('__IC_trophy__').join(svg('trophy'))
 .split('__IC_loader__').join(svg('loader','spin'));
var $=function(id){return document.getElementById(id)};
var esc=function(s){return String(s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var TYIC={'vídeo':'video','jogar':'gamepad','transmitir':'radio','atividade':'activity'};
var STIC={trabalhando:'loader',concluída:'check',resgatada:'badge','na fila':'clock'};
var rowEls={};var lastSess=0;
function mmss(ms){ms=Math.max(0,Math.round(ms/1000));return String(Math.floor(ms/60)).padStart(2,'0')+':'+String(ms%60).padStart(2,'0')}
function rowHtml(q){
 var ty=TYIC[q.type]||'gem';var st=q.status;var sic=STIC[st]||'clock';
 var spin=st==='trabalhando'?' spin':'';
 var secs=q.need?(Math.round(q.done)+'/'+q.need+'s'):'';
 return '<div class="qic">'+svg(ty)+'</div>'
  +'<div class="mid"><div class="nm">'+esc(q.name)+' <span class="ty">'+esc(q.type)+'</span></div>'
  +'<div class="prog"><div class="bar"><i style="width:'+q.pct+'%"></i></div><span class="pct">'+q.pct+'%'+(secs?' · '+secs:'')+'</span></div></div>'
  +'<div class="right"><span class="chip '+esc(st)+'">'+svg(sic,spin)+esc(st)+'</span>'
  +'<span class="orbs">'+svg('gem')+(q.orbs||'·')+'</span></div>';
}
function renderQuests(list){
 var want={};var order=[];
 list.forEach(function(q){ if(q.status!=='resgatada'){ want[q.id]=q; order.push(q.id); }});
 // saída animada: linhas que não queremos mais
 Object.keys(rowEls).forEach(function(id){
   if(!want[id]){ var el=rowEls[id]; delete rowEls[id];
     el.classList.add('leaving');
     setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); },470);
   }
 });
 var cont=$('rows');
 order.forEach(function(id){
   var q=want[id];var el=rowEls[id];
   if(!el){ el=document.createElement('div'); el.className='q enter'; el.innerHTML=rowHtml(q); rowEls[id]=el; cont.appendChild(el);
     requestAnimationFrame(function(){ requestAnimationFrame(function(){ el.classList.remove('enter'); }); });
   } else { el.innerHTML=rowHtml(q); }
 });
 var any=order.length>0;
 $('empty').classList.toggle('hidden',any);
 $('rows').classList.toggle('hidden',!any);
}
async function tick(){
 var s; try{ s=await (await fetch('/api/state')).json(); }catch(e){ return; }
 var needTok=!s.hasToken || (!s.connected && !s.username && s.phase==='aguardando token');
 $('gate').classList.toggle('hidden',!needTok);
 $('app').classList.toggle('hidden',needTok);
 if(needTok) return;
 $('dot').className='dot'+(s.connected?' on':'');
 $('who').textContent=s.username?('@'+s.username+' · build '+s.build):'';
 var working=s.phase&&s.phase.indexOf('aguard')<0&&!s.error;
 $('statusIc').className=working?'spin':'';
 $('phase').textContent=s.error?('erro: '+s.error):s.phase;
 $('next').textContent=(s.nextAt&&s.phase&&s.phase.indexOf('aguard')>=0)?('próximo ciclo '+mmss(s.nextAt-Date.now())):'';
 if(s.orbsSession!==lastSess){ var e=$('s_sess'); e.textContent=s.orbsSession; e.classList.remove('bump'); void e.offsetWidth; e.classList.add('bump'); lastSess=s.orbsSession; }
 $('s_avail').textContent=s.available; $('s_claim').textContent=s.claimedOrbs;
 $('counts').textContent=s.counts.total+' ativas · '+s.counts.completed+' ok · '+s.counts.remaining+' restantes';
 var blocked=s.blockedUntil&&Date.parse(s.blockedUntil)>Date.now();
 $('blk').classList.toggle('hidden',!blocked);
 if(blocked) $('blk').textContent='inscrições bloqueadas até '+new Date(s.blockedUntil).toLocaleString('pt-BR');
 renderQuests(s.quests||[]);
 $('log').innerHTML=(s.activity||[]).slice(-7).reverse().map(function(e){return '<div class="ln"><span class="t">'+e.t+'</span><span class="'+e.level+'">'+esc(e.msg)+'</span></div>'}).join('');
}
$('go').onclick=async function(){
 var token=$('tok').value.trim();$('gerr').textContent='';
 if(token.length<10){$('gerr').textContent='token muito curto';return;}
 var r=await (await fetch('/api/token',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:token})})).json();
 if(r.error)$('gerr').textContent=r.error; else $('tok').value='';
};
$('tok').addEventListener('keydown',function(e){if(e.key==='Enter')$('go').click()});
$('detect').onclick=async function(){
 $('dstat').textContent='procurando no Discord…';$('gerr').textContent='';
 try{ var r=await (await fetch('/api/detect',{method:'POST'})).json();
   $('dstat').textContent=r.ok?('conectado como @'+r.username):(r.found?('achei '+r.found+' token(s), nenhum válido — cole manualmente'):'nenhum token encontrado — cole manualmente');
 }catch(e){ $('dstat').textContent='falha ao detectar'; }
};
var ping=function(){fetch('/api/ping').catch(function(){})};
setInterval(ping,2000);ping();
setInterval(tick,1000);tick();
</script></body></html>`;
