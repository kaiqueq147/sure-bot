// Roda no container (via no-railway.sh): baixa /internal/quotes e imprime em base64 (gzip) entre
// marcadores, para o baixar-dump.sh trazer para a máquina local. A rota segura o event loop do
// servidor por ~0,2 s (uso manual); este processo é outro e faz o gzip sem atrapalhar o servidor.
const zlib = require('node:zlib');
(async () => {
  const port = process.env.PORT || 3000;
  const token = process.env.INTERNAL_TOKEN;
  if (!token) return console.log('sem INTERNAL_TOKEN no ambiente');
  const t = performance.now();
  const r = await fetch(`http://127.0.0.1:${port}/internal/quotes`, { headers: { 'x-internal-token': token } });
  if (!r.ok) return console.log('HTTP', r.status);
  const text = await r.text();
  const ms = performance.now() - t;
  const gz = zlib.gzipSync(text, { level: 6 });
  console.error(`dump: ${(text.length / 1e6).toFixed(1)} MB de JSON (${(gz.length / 1e6).toFixed(1)} MB gzip) em ${ms.toFixed(0)} ms`);
  console.log('-----BEGIN DUMP-----');
  console.log(gz.toString('base64').replace(/.{1,76}/g, '$&\n').trimEnd());
  console.log('-----END DUMP-----');
})();
