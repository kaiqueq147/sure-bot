import { loadConfig } from './config.js';
import { DiscordApi, fetchBuildNumber } from './discord.js';
import { createLogger, maskToken } from './logger.js';
import { isActionable, questName, taskType } from './quests.js';
import { Farmer, listQuestsTable, runOnce } from './runner.js';

const log = createLogger('main');

async function main() {
  const config = loadConfig();
  log.info(`token: ${maskToken(config.token)} | modo: ${config.command}${config.dryRun ? ' (dry-run)' : ''}`);

  const buildNumber = await fetchBuildNumber();
  const api = new DiscordApi({
    token: config.token,
    buildNumber,
    releaseChannel: config.releaseChannel,
    timeoutMs: config.httpTimeoutMs,
    proxyUrl: config.proxyUrl,
  });

  const me = await api.me();
  log.ok(`conectado como ${me.username} (${me.id})`);

  if (config.command === 'doctor') {
    const { quests, blockedUntil } = await api.listQuests();
    const active = quests.filter((q) => isActionable(q));
    console.log(`\n${active.length} missão(ões) ativa(s) na conta:`);
    if (!active.length) console.log('  (nenhuma)');
    listQuestsTable(active);
    if (blockedUntil) console.log(`\nInscrições bloqueadas até: ${blockedUntil}`);
    console.log('');
    return;
  }

  if (config.command === 'once') {
    await runOnce(api, config);
    return;
  }

  const controller = new AbortController();
  const stop = () => {
    log.warn('parando…');
    controller.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  const farmer = new Farmer(api, config, controller.signal);
  await farmer.runLoop();
}

main().catch((err) => {
  if (err.name === 'AuthError') log.error(err.message);
  else log.error(err.message);
  if (process.env.DEBUG && err.stack) console.error(err.stack);
  process.exitCode = 1;
});
