import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// No executável (SEA) ORBS_ROOT aponta para a pasta do .exe, onde ficam .env/.token/data; aí o
// import.meta.url não existe (bundle CJS), por isso o fallback é protegido.
const HERE = import.meta.url ? path.dirname(fileURLToPath(import.meta.url)) : '';
export const ROOT = process.env.ORBS_ROOT || path.dirname(HERE);

/** Carrega KEY=VALUE de um .env local sem sobrescrever variáveis já definidas. */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT, '.env'));

function parseIntIn(name, fallback, min, max) {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseBool(name, fallback) {
  const v = (process.env[name] ?? '').trim().toLowerCase();
  if (!v) return fallback;
  return ['1', 'true', 'yes', 'y', 'on'].includes(v);
}

function argValue(argv, name) {
  const withEq = argv.find((a) => a.startsWith(`--${name}=`));
  if (withEq) return withEq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return undefined;
}

function readTokenFile() {
  const file = path.join(ROOT, '.token');
  if (!fs.existsSync(file)) return undefined;
  return fs.readFileSync(file, 'utf8').trim() || undefined;
}

/** Guarda o token em .token ao lado do programa (usado quando é colado na tela). */
export function saveTokenFile(token) {
  fs.writeFileSync(path.join(ROOT, '.token'), String(token).trim(), 'utf8');
}

export function loadConfig(argv = process.argv.slice(2)) {
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--token' || arg === '--desktop') {
      i++; // pula o valor
      continue;
    }
    if (arg.startsWith('--')) continue;
    positional.push(arg);
  }
  const command = positional[0] ?? 'server';
  if (!['run', 'once', 'doctor', 'server'].includes(command)) {
    throw new Error(`Comando desconhecido: ${command} (use server, run, once ou doctor)`);
  }

  // Valor vazio no .env não pode bloquear o fallback para o token salvo.
  const token = argValue(argv, 'token') || process.env.DISCORD_TOKEN || readTokenFile();
  // No modo server o token pode ser colado na tela depois; nos outros é obrigatório no boot.
  if (!token && command !== 'server') {
    throw new Error(
      'Falta o token. Defina DISCORD_TOKEN em orbs-farmer/.env, crie .token ou passe --token.'
    );
  }

  const stateFile = path.resolve(ROOT, process.env.STATE_FILE || 'data/state.json');
  const desktopMode = (argValue(argv, 'desktop') ?? process.env.DESKTOP_MODE ?? 'api').toLowerCase();
  if (!['api', 'fake', 'cdp', 'off'].includes(desktopMode)) {
    throw new Error(`DESKTOP_MODE inválido: ${desktopMode} (use api, fake, cdp ou off)`);
  }
  const captchaMode = (process.env.CAPTCHA_MODE || 'auto').toLowerCase();
  if (!['auto', 'client', 'mcp', 'service', 'off'].includes(captchaMode)) {
    throw new Error(`CAPTCHA_MODE inválido: ${captchaMode} (use auto, client, mcp, service ou off)`);
  }
  return {
    command,
    token: token ? token.trim() : '',
    webPort: parseIntIn('WEB_PORT', 7373, 1, 65535),
    autoOpen: !argv.includes('--no-open'),
    releaseChannel: process.env.RELEASE_CHANNEL || 'stable',
    pollMs: parseIntIn('POLL_MS', 10_000, 10_000, 3_600_000),
    heartbeatMs: parseIntIn('HEARTBEAT_MS', 20_000, 5_000, 120_000),
    videoSpeed: parseIntIn('VIDEO_SPEED', 7, 1, 60),
    videoMaxFuture: parseIntIn('VIDEO_MAX_FUTURE', 10, 1, 120),
    claim: parseBool('CLAIM', true) && !argv.includes('--no-claim'),
    captchaKey: process.env.CAPTCHA_API_KEY || '',
    captchaProvider: (process.env.CAPTCHA_PROVIDER || '2captcha').toLowerCase(),
    captchaMode,
    captchaMcpUrl: process.env.CAPTCHA_MCP_URL || '',
    claimGapMs: parseIntIn('CLAIM_GAP_MS', 15_000, 0, 300_000),
    claimAttempts: parseIntIn('CLAIM_ATTEMPTS', 3, 1, 10),
    concurrency: parseIntIn('CONCURRENCY', 0, 0, 100), // 0 = todas as missões ao mesmo tempo
    dryRun: parseBool('DRY_RUN', false) || argv.includes('--dry-run'),
    httpTimeoutMs: parseIntIn('HTTP_TIMEOUT_MS', 30_000, 5_000, 120_000),
    requestGapMs: parseIntIn('REQUEST_GAP_MS', 350, 50, 5000),
    proxyUrl: process.env.PROXY_URL || '',
    stateFile,
    // api = só heartbeat pela API; fake = processo falso de jogo; cdp = injeta no cliente
    desktopMode,
    cdpPort: parseIntIn('CDP_PORT', 9222, 1024, 65535),
    relaunchDiscord: parseBool('RELAUNCH_DISCORD', false) || argv.includes('--relaunch-discord'),
    fakeDir: path.resolve(ROOT, process.env.FAKE_DIR || 'data/fake'),
    maxVideoQuestMs: 90 * 60 * 1000,
    stallTimeoutMs: 3 * 60 * 1000,
  };
}
