import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.dirname(HERE);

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

export function loadConfig(argv = process.argv.slice(2)) {
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--token') {
      i++; // pula o valor do token
      continue;
    }
    if (arg.startsWith('--')) continue;
    positional.push(arg);
  }
  const command = positional[0] ?? 'run';
  if (!['run', 'once', 'doctor'].includes(command)) {
    throw new Error(`Comando desconhecido: ${command} (use run, once ou doctor)`);
  }

  const token = argValue(argv, 'token') ?? process.env.DISCORD_TOKEN ?? readTokenFile();
  if (!token) {
    throw new Error(
      'Falta o token. Defina DISCORD_TOKEN em orbs-farmer/.env, crie .token ou passe --token.'
    );
  }

  const stateFile = path.resolve(ROOT, process.env.STATE_FILE || 'data/state.json');

  return {
    command,
    token: token.trim(),
    releaseChannel: process.env.RELEASE_CHANNEL || 'stable',
    pollMs: parseIntIn('POLL_MS', 60_000, 10_000, 3_600_000),
    heartbeatMs: parseIntIn('HEARTBEAT_MS', 20_000, 5_000, 120_000),
    videoSpeed: parseIntIn('VIDEO_SPEED', 7, 1, 60),
    videoMaxFuture: parseIntIn('VIDEO_MAX_FUTURE', 10, 1, 120),
    claim: parseBool('CLAIM', true) && !argv.includes('--no-claim'),
    concurrency: parseIntIn('CONCURRENCY', 2, 1, 10),
    dryRun: parseBool('DRY_RUN', false) || argv.includes('--dry-run'),
    httpTimeoutMs: parseIntIn('HTTP_TIMEOUT_MS', 30_000, 5_000, 120_000),
    proxyUrl: process.env.PROXY_URL || '',
    stateFile,
    maxVideoQuestMs: 90 * 60 * 1000,
    stallTimeoutMs: 3 * 60 * 1000,
  };
}
