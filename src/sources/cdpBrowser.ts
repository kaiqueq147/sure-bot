import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { sleep } from '../core/logger.js';

/**
 * Navegador real controlado por CDP, compartilhado pelas fontes que precisam de uma página aberta
 * (aumentadas da Stake e do 99play). Se nada estiver ouvindo na porta, abre o navegador
 * minimizado com um perfil próprio; depois cada fonte conecta e usa a própria aba.
 */
export interface CdpBrowserOptions {
  /** Executável do navegador (Windows: Edge; vazio = o Chromium do Playwright, no Linux/Railway) */
  browserPath: string;
  cdpPort: number;
  profileDir: string;
  /** Página aberta junto com o navegador */
  startUrl: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Browser = any;
export type Page = any;

export async function loadPlaywright(): Promise<any> {
  const name = 'playwright';
  try {
    return await import(name);
  } catch {
    throw new Error('Playwright não instalado. Rode: npm i playwright');
  }
}

export async function cdpUp(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1_500) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Abre o navegador (se ainda não estiver aberto nessa porta) e conecta por CDP. */
export async function connectBrowser(opts: CdpBrowserOptions, onLaunchError?: (err: Error) => void): Promise<Browser> {
  if (!(await cdpUp(opts.cdpPort))) {
    // O Chromium ignora perfil com caminho relativo: sempre absoluto.
    const profileDir = path.resolve(opts.profileDir);
    mkdirSync(profileDir, { recursive: true });
    // No Linux, o perfil fica no volume: depois de um redeploy, as travas deixadas pelo container
    // antigo (outro hostname) fazem o Chromium recusar o perfil. Nesta porta não há navegador nosso
    // aberto (cdpUp falhou), então as travas são órfãs.
    if (process.platform === 'linux') for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) rmSync(path.join(profileDir, f), { force: true });
    const exe = opts.browserPath || (await loadPlaywright()).chromium.executablePath();
    // No container (Linux, usuário root, /dev/shm pequeno) o Chromium precisa destas opções.
    const linux = process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] : [];
    const child = spawn(
      exe,
      [
        `--remote-debugging-port=${opts.cdpPort}`,
        '--remote-debugging-address=127.0.0.1',
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--start-minimized',
        ...linux,
        opts.startUrl,
      ],
      { detached: true, stdio: 'ignore' },
    );
    child.on('error', (err) => onLaunchError?.(err));
    child.unref();
    for (let i = 0; i < 40 && !(await cdpUp(opts.cdpPort)); i++) await sleep(500);
    if (!(await cdpUp(opts.cdpPort))) throw new Error(`navegador não abriu a porta ${opts.cdpPort} (${exe})`);
  }
  const { chromium } = await loadPlaywright();
  return chromium.connectOverCDP(`http://127.0.0.1:${opts.cdpPort}`);
}

/** Aba do site (`host` no endereço); abre uma nova se não houver. Nunca reaproveita a aba de outro site. */
export async function pageFor(browser: Browser, host: RegExp, url: string): Promise<Page> {
  const ctx = browser.contexts()[0] ?? (await browser.newContext());
  let page = ctx.pages().find((p: Page) => host.test(p.url()));
  if (!page) {
    page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  }
  return page;
}
