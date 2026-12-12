import { appendFileSync, mkdirSync } from 'node:fs';
import nodePath from 'node:path';
import { loadConfig } from './config.js';
import { DiscordApi, fetchBuildNumber } from './discord.js';
import { closeDesktop, discordRunning, portAlive } from './desktop.js';
import { createLogger, maskToken } from './logger.js';
import { isActionable, questName, taskType } from './quests.js';
import { Farmer, listQuestsTable, runOnce } from './runner.js';
import { Dashboard } from './dashboard.js';
import { startWebServer } from './webserver.js';

const log = createLogger('main');

async function main() {
  const config = loadConfig();

  // Modo janela (padrão no duplo-clique): sobe o painel no navegador e farma em segundo plano.
  if (config.command === 'server') {
    await startWebServer(config);
    return;
  }

  log.info(
    `token: ${maskToken(config.token)} | modo: ${config.command}` +
      `${config.dryRun ? ' (dry-run)' : ''}` +
      `${['api', 'off'].includes(config.desktopMode) ? '' : ` | desktop: ${config.desktopMode}`}`
  );

  const buildNumber = await fetchBuildNumber();
  const api = new DiscordApi({
    token: config.token,
    buildNumber,
    releaseChannel: config.releaseChannel,
    timeoutMs: config.httpTimeoutMs,
    proxyUrl: config.proxyUrl,
    requestGapMs: config.requestGapMs,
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
    if (!['api', 'off'].includes(config.desktopMode)) {
      if (config.desktopMode === 'cdp') {
        const open = await portAlive(config.cdpPort);
        console.log(`\nCDP (${config.cdpPort}): ${open ? 'conectável' : 'fechado'}`);
        if (!open) console.log(`  abra com: npm start -- --relaunch-discord  (ou use --desktop=fake)`);
      } else {
        const open = await discordRunning();
        console.log(`\nDiscord desktop: ${open ? 'aberto' : 'FECHADO (modo fake precisa dele)'}`);
      }
    }
    if (config.captchaMcpUrl) {
      const { mcpBalance } = await import('./mcpCaptcha.js');
      const info = await mcpBalance(config.captchaMcpUrl);
      console.log(`\nMCP 2Captcha: ${info?.error ? `erro (${info.error})` : `saldo ${info?.balance_usd ?? '?'} / orçamento ${info?.budget_left ?? '?'}`}`);
    } else if (config.captchaKey) {
      const { captchaBalance } = await import('./captcha.js');
      const balance = await captchaBalance({
        key: config.captchaKey,
        provider: config.captchaProvider,
      });
      console.log(
        balance?.error
          ? `\n2Captcha: erro (${balance.error})`
          : `\n2Captcha: saldo ${balance?.balance ?? '?'}`
      );
    } else {
      console.log('\nCaptcha: sem MCP nem CAPTCHA_API_KEY (só modo cliente)');
    }
    console.log('');
    return;
  }

  if (config.command === 'once') {
    await runOnce(api, config);
    return;
  }

  const controller = new AbortController();

  // Painel ao vivo por padrão no terminal; --plain (ou sem TTY) volta aos logs em rolagem.
  const useDashboard = process.stdout.isTTY && !process.argv.includes('--plain');
  const dash = useDashboard ? new Dashboard() : null;
  const stop = () => {
    dash?.stop();
    log.warn('parando…');
    controller.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  if (dash) {
    dash.setMeta({ username: me.username, id: me.id, build: buildNumber, dryRun: config.dryRun });
    dash.start();
  }
  const farmer = new Farmer(api, config, controller.signal, dash ? (ev, payload) => dash.emit(ev, payload) : null);
  try {
    await farmer.runLoop();
  } finally {
    dash?.stop();
    closeDesktop();
  }
}

// Sem console (app em janela), grava falhas num arquivo ao lado do programa para dar pra depurar.
function logFatal(err) {
  try {
    const dir = process.env.ORBS_ROOT || nodePath.dirname(process.execPath);
    mkdirSync(dir, { recursive: true });
    appendFileSync(nodePath.join(dir, 'orbs-error.log'), `[${new Date().toISOString()}] ${err?.stack || err}\n`);
  } catch { /* nada a fazer */ }
}
process.on('uncaughtException', (e) => { logFatal(e); log.error(String(e?.message || e)); });
process.on('unhandledRejection', (e) => { logFatal(e); log.error(String(e?.message || e)); });

main().catch((err) => {
  logFatal(err);
  log.error(err.message);
  if (process.env.DEBUG && err.stack) console.error(err.stack);
  process.exitCode = 1;
});
