import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createLogger } from './logger.js';

/**
 * Lê o token da SUA conta do cliente Discord instalado NESTA máquina (conveniência local: evita
 * colar o token na mão). Nada sai do PC — os tokens achados são só validados na API do Discord,
 * como o próprio app já faz, e o escolhido é salvo em `.token` localmente.
 *
 * Discord recente cifra o token no LevelDB com AES-256-GCM; a chave fica no `Local State`
 * protegida por DPAPI (CryptUnprotectData, usuário atual). Só funciona no Windows e para o
 * usuário logado que instalou o Discord.
 */

const log = createLogger('token');
const TOKEN_RE = /^[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}$/;

function clientBases() {
  const appdata = process.env.APPDATA;
  if (!appdata) return [];
  return [
    ['Discord', path.join(appdata, 'discord')],
    ['Discord Canary', path.join(appdata, 'discordcanary')],
    ['Discord PTB', path.join(appdata, 'discordptb')],
    ['Lightcord', path.join(appdata, 'Lightcord')],
  ].filter(([, p]) => safeExists(p));
}

function safeExists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

/** Decifra a chave AES do `Local State` chamando o DPAPI do Windows via PowerShell. */
function dpapiUnprotect(blob) {
  const b64 = blob.toString('base64');
  const ps =
    'Add-Type -AssemblyName System.Security;' +
    `$b=[Convert]::FromBase64String('${b64}');` +
    '$d=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,' +
    '[System.Security.Cryptography.DataProtectionScope]::CurrentUser);' +
    '[Convert]::ToBase64String($d)';
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    windowsHide: true,
    timeout: 15_000,
  });
  return Buffer.from(out.toString().trim(), 'base64');
}

function masterKey(base) {
  const j = JSON.parse(fs.readFileSync(path.join(base, 'Local State'), 'utf8'));
  const enc = Buffer.from(j?.os_crypt?.encrypted_key ?? '', 'base64');
  if (enc.length <= 5) throw new Error('Local State sem chave');
  return dpapiUnprotect(enc.subarray(5)); // tira o prefixo "DPAPI"
}

function decryptToken(key, buf) {
  const iv = buf.subarray(3, 15);
  const tag = buf.subarray(buf.length - 16);
  const data = buf.subarray(15, buf.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

function scanBase(base) {
  const dir = path.join(base, 'Local Storage', 'leveldb');
  if (!safeExists(dir)) return [];
  let key;
  try {
    key = masterKey(base);
  } catch (err) {
    log.debug(`sem chave em ${base}: ${err.message}`);
    return [];
  }
  const found = new Set();
  let files = [];
  try { files = fs.readdirSync(dir); } catch { return []; }
  for (const f of files) {
    if (!/\.(ldb|log)$/.test(f)) continue;
    let txt;
    try { txt = fs.readFileSync(path.join(dir, f)).toString('latin1'); } catch { continue; } // arquivo em uso
    for (const m of txt.matchAll(/dQw4w9WgXcQ:([A-Za-z0-9+/=]+)/g)) {
      try {
        const token = decryptToken(key, Buffer.from(m[1], 'base64'));
        if (TOKEN_RE.test(token)) found.add(token);
      } catch { /* entrada que não é token */ }
    }
  }
  return [...found];
}

/** Procura tokens em todos os clientes Discord locais. Retorna lista única (sem validar). */
export function detectLocalTokens() {
  if (process.platform !== 'win32') return [];
  const all = new Set();
  for (const [name, base] of clientBases()) {
    const tokens = scanBase(base);
    if (tokens.length) log.info(`${tokens.length} token(s) em ${name}`);
    for (const t of tokens) all.add(t);
  }
  return [...all];
}
