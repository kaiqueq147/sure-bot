import test from 'node:test';
import assert from 'node:assert/strict';
import { processQuest } from '../src/quests.js';
import { RateLimiter, routeKey } from '../src/ratelimit.js';
import { DiscordApi } from '../src/discord.js';

const silentLog = { info() {}, ok() {}, warn() {}, error() {}, debug() {} };

function quest(type, target, done = 0) {
  return {
    id: `q-${type}`,
    config: {
      application: { id: 'app-1', name: 'Jogo' },
      messages: { questName: `Missão ${type}` },
      taskConfig: { tasks: { [type]: { target } } },
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
    userStatus: {
      enrolledAt: new Date(Date.now() - 120_000).toISOString(),
      progress: { [type]: { value: done } },
    },
  };
}

function makeApi(type, target) {
  const state = { timestamps: [], heartbeats: [], claims: 0 };
  let done = 0;
  const fresh = {
    ...quest(type, target),
    userStatus: {
      enrolledAt: new Date(Date.now() - 120_000).toISOString(),
      progress: { [type]: { value: 0 } },
      completedAt: new Date().toISOString(),
    },
  };
  return {
    state,
    enroll: async () => ({ ok: true, status: 200, data: { type: 'success' } }),
    listQuests: async () => {
      fresh.userStatus.progress[type].value = done;
      return { quests: [fresh] };
    },
    videoProgress: async (_id, timestamp) => {
      state.timestamps.push(timestamp);
      done = Math.max(done, Math.floor(timestamp));
      return { ok: true, status: 200, data: { progress: { [type]: { value: done } } } };
    },
    heartbeat: async (_id, payload) => {
      state.heartbeats.push(payload);
      done = Math.min(target, done + 5);
      return { ok: true, status: 200, data: { progress: { [type]: { value: done } } } };
    },
    claim: async () => {
      state.claims += 1;
      return { ok: true, status: 200, data: {} };
    },
  };
}

test('limitador bloqueia bucket após 429 e volta depois', async () => {
  const rl = new RateLimiter({ gapMs: 100 });
  const key = routeKey('GET', '/quests/123456789/@me');
  rl.observe(key, new Headers({ 'x-ratelimit-bucket': 'abc' }), 429, { retry_after: 1.2 });
  assert.ok(rl.waitMs(key) > 900);
  const start = Date.now();
  const release = await rl.acquire(key);
  release();
  assert.ok(Date.now() - start >= 900);
  assert.equal(rl.rateLimited, 1);
});

test('limitador espaça a mesma rota', async () => {
  const rl = new RateLimiter({ gapMs: 150 });
  const key = routeKey('POST', '/quests/123456789/video-progress');
  const start = Date.now();
  const a = await rl.acquire(key);
  const b = await rl.acquire(key);
  a();
  b();
  const c = await rl.acquire(key);
  c();
  assert.ok(Date.now() - start >= 120);
});
test('vídeo avança sem passar do alvo e resgata', async () => {
  const api = makeApi('WATCH_VIDEO', 12);
  const ctx = {
    config: { videoSpeed: 5, videoMaxFuture: 10, maxVideoQuestMs: 60_000, stallTimeoutMs: 30_000, heartbeatMs: 5 },
    dryRun: false,
    claim: true,
    signal: new AbortController().signal,
    log: silentLog,
  };
  const outcome = await processQuest(api, quest('WATCH_VIDEO', 12), ctx);
  assert.equal(outcome, 'done');
  assert.ok(api.state.timestamps.length > 0);
  assert.equal(Math.max(...api.state.timestamps), 12);
  for (let i = 1; i < api.state.timestamps.length; i++) {
    assert.ok(api.state.timestamps[i] >= api.state.timestamps[i - 1]);
  }
  assert.equal(api.state.claims, 1);
});

test('captcha do resgate não interrompe o farming global', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    captcha_sitekey: 'site-key',
    captcha_service: 'hcaptcha',
  }), { status: 400, headers: { 'content-type': 'application/json' } });
  try {
    const api = new DiscordApi({ token: 'test', buildNumber: 1, releaseChannel: 'stable' });
    const res = await api.claim('123456789', 4);
    assert.equal(res.status, 400);
    assert.equal(api.verificationSignal.aborted, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('vídeo sem progresso confirmado volta para tentativa em vez de concluir', async () => {
  const api = makeApi('WATCH_VIDEO', 12);
  api.videoProgress = async (_id, timestamp) => {
    api.state.timestamps.push(timestamp);
    return { ok: true, status: 200, data: { progress: { WATCH_VIDEO: { value: 0 } } } };
  };
  const ctx = {
    config: { videoSpeed: 5, videoMaxFuture: 10, maxVideoQuestMs: 60_000, stallTimeoutMs: 0, heartbeatMs: 5 },
    dryRun: false,
    claim: true,
    signal: new AbortController().signal,
    log: silentLog,
  };
  const outcome = await processQuest(api, quest('WATCH_VIDEO', 12), ctx);
  assert.equal(outcome, 'stalled');
  assert.equal(api.state.claims, 0);
});

test('heartbeat conclui e manda terminal', async () => {
  const api = makeApi('PLAY_ACTIVITY', 10);
  const ctx = {
    config: { videoSpeed: 5, videoMaxFuture: 10, maxVideoQuestMs: 60_000, stallTimeoutMs: 30_000, heartbeatMs: 5 },
    dryRun: false,
    claim: true,
    signal: new AbortController().signal,
    log: silentLog,
  };
  const outcome = await processQuest(api, quest('PLAY_ACTIVITY', 10), ctx);
  assert.equal(outcome, 'done');
  assert.ok(api.state.heartbeats.some((h) => h.terminal === true));
  assert.equal(api.state.claims, 1);
});

// ---- Farmer: varredura sem bloquear, aceite antecipado, resgate único -------------

import os from 'node:os';
import fsTest from 'node:fs';
import pathTest from 'node:path';
import { Farmer } from '../src/runner.js';

function farmerConfig(extra = {}) {
  const dir = fsTest.mkdtempSync(pathTest.join(os.tmpdir(), 'orbs-test-'));
  return {
    stateFile: pathTest.join(dir, 'state.json'),
    claim: true, claimGapMs: 0, concurrency: 0, dryRun: false, desktopMode: 'api',
    pollMs: 10_000, heartbeatMs: 5, videoSpeed: 5, videoMaxFuture: 10,
    maxVideoQuestMs: 60_000, stallTimeoutMs: 30_000,
    ...extra,
  };
}

test('varredura não espera a missão longa e aceita as outras mesmo sem vaga', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const long = { ...quest('PLAY_ACTIVITY', 10), id: '111111' };
  const fresh = { ...quest('WATCH_VIDEO', 30), id: '222222' };
  delete fresh.userStatus.enrolledAt;
  const enrolled = [];
  const api = {
    listQuests: async () => ({ quests: [long, fresh] }),
    enroll: async (id) => { enrolled.push(id); return { ok: true, status: 200, data: { type: 'success' } }; },
    heartbeat: async (_id, payload) => {
      if (!payload.terminal) await gate;
      return { ok: true, status: 200, data: { progress: { PLAY_ACTIVITY: { value: 10 } }, completed_at: 'x' } };
    },
    videoProgress: async () => ({ ok: true, status: 200, data: {} }),
    claim: async () => ({ ok: true, status: 200, data: {} }),
  };
  const farmer = new Farmer(api, farmerConfig({ concurrency: 1, claim: false }), new AbortController().signal);
  const t0 = Date.now();
  await farmer.scan();
  assert.ok(Date.now() - t0 < 5000, 'scan terminou sem esperar o heartbeat');
  assert.deepEqual(enrolled, ['222222'], 'aceitou a segunda missão mesmo com CONCURRENCY=1 ocupado');
  assert.ok(farmer.running.has('111111'));
  release();
  await farmer.drain();
  assert.equal(farmer.running.size, 0);
});

test('resgate pendente não é disparado em dobro por varreduras seguidas', async () => {
  const done = { ...quest('WATCH_VIDEO', 10), id: '333333' };
  done.userStatus.completedAt = new Date().toISOString();
  let claims = 0;
  const api = {
    listQuests: async () => ({ quests: [done] }),
    claim: async () => {
      claims++;
      await new Promise((r) => setTimeout(r, 200));
      return { ok: true, status: 200, data: {} };
    },
  };
  const farmer = new Farmer(api, farmerConfig(), new AbortController().signal);
  await farmer.scan();
  await farmer.scan();
  await farmer.drain();
  assert.equal(claims, 1);
});

test('vídeo atrasado salta até o limite e volta aos passos se o salto for recusado', async () => {
  const api = makeApi('WATCH_VIDEO', 20);
  let accepted = 0;
  api.videoProgress = async (_id, timestamp) => {
    api.state.timestamps.push(timestamp);
    if (timestamp - accepted <= 7) accepted = Math.max(accepted, Math.floor(timestamp));
    return { ok: true, status: 200, data: { progress: { WATCH_VIDEO: { value: accepted } } } };
  };
  api.listQuests = async () => ({ quests: [{ ...quest('WATCH_VIDEO', 20), userStatus: { completedAt: 'x', progress: {} } }] });
  const ctx = {
    config: { videoSpeed: 5, videoMaxFuture: 10, maxVideoQuestMs: 60_000, stallTimeoutMs: 30_000, heartbeatMs: 5 },
    dryRun: false, claim: false, signal: new AbortController().signal, log: silentLog,
  };
  const outcome = await processQuest(api, quest('WATCH_VIDEO', 20), ctx);
  assert.equal(outcome, 'done');
  assert.equal(api.state.timestamps[0], 20, 'primeiro post já vai ao alvo');
  assert.ok(api.state.timestamps.length > 2, 'depois da recusa voltou aos passos');
});
