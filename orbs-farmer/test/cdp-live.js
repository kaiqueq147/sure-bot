// Teste ao vivo do CDP: reabre o Discord com depuração e injeta um spoof de teste.
// Uso: node test/cdp-live.js
import { buildInjection, connectCdp } from '../src/desktop.js';

const PORT = Number(process.env.CDP_PORT || 9222);
const client = await connectCdp(PORT, true);
try {
  const injected = await client.evaluate(buildInjection('test-quest', '123456789', 'play', 'Test Game'));
  console.log('inject:', injected);
  const streamed = await client.evaluate(buildInjection('test-stream', '123456789', 'stream', 'Test Game'));
  console.log('stream:', streamed);
  const stopped = await client.evaluate(
    `delete window.__ORBFARM__?.['test-quest']; delete window.__ORBFARM__?.['test-stream']; 'ok'`
  );
  console.log('cleanup:', stopped);
  if (injected !== 'ok' || streamed !== 'ok') process.exitCode = 1;
} finally {
  client.close();
}
