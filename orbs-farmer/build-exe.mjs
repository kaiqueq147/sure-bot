// Gera orbs-farmer.exe (Node SEA) a partir do src ESM. Requer esbuild e postject.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Marca o PE como subsistema GUI (2) para o Windows não abrir console no duplo-clique.
function setGuiSubsystem(exePath) {
  const buf = readFileSync(exePath);
  const peOff = buf.readUInt32LE(0x3c);
  if (buf.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') throw new Error('PE inválido');
  const subsystemOff = peOff + 24 + 68; // COFF (20) + assinatura (4) + offset do Subsystem no Optional Header
  buf.writeUInt16LE(2, subsystemOff); // IMAGE_SUBSYSTEM_WINDOWS_GUI
  writeFileSync(exePath, buf);
}

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'build');
const EXE = path.join(ROOT, 'orbs-farmer.exe');
const BUNDLE = path.join(OUT, 'bundle.cjs');
const BLOB = path.join(OUT, 'sea.blob');

// No .exe SEA: ORBS_ROOT = pasta do exe; e injeta um placeholder em argv[1] (o SEA não tem
// caminho de script, então o slice(2) do config enxerga os argumentos certos).
const banner = [
  'const __s=(()=>{try{return require("node:sea").isSea()}catch{return false}})();',
  'if(__s){const p=require("path");process.env.ORBS_ROOT=process.env.ORBS_ROOT||p.dirname(process.execPath);',
  'let a=process.argv.slice(1);while(a[0]===process.execPath)a=a.slice(1);',
  'process.argv=[process.execPath,"__sea__",...a];}',
].join('');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

await build({
  entryPoints: [path.join(ROOT, 'src/index.js')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: BUNDLE,
  banner: { js: banner },
});

const seaConfig = path.join(OUT, 'sea-config.json');
writeFileSync(seaConfig, JSON.stringify({ main: BUNDLE, output: BLOB, disableExperimentalSEAWarning: true }));

execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });
try { execFileSync('taskkill', ['/IM', 'orbs-farmer.exe', '/F'], { stdio: 'ignore' }); } catch { /* não estava aberto */ }
for (let i = 0; i < 20; i++) {
  try {
    rmSync(EXE, { force: true });
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 250));
  }
}
copyFileSync(process.execPath, EXE);

const fuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
// postject local (instalado como devDependency) — sem depender de pacote global.
const postjectCli = path.join(ROOT, 'node_modules', 'postject', 'dist', 'cli.js');
if (!existsSync(postjectCli)) throw new Error('postject não instalado; rode: npm install');
execFileSync(process.execPath, [postjectCli, EXE, 'NODE_SEA_BLOB', BLOB, '--sentinel-fuse', fuse], { stdio: 'inherit' });

setGuiSubsystem(EXE);

console.log('\nOK ->', EXE, '(subsistema GUI, sem console)');
