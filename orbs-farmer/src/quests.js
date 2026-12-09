import { short } from './discord.js';

export const SUPPORTED_TASKS = [
  'WATCH_VIDEO',
  'WATCH_VIDEO_ON_MOBILE',
  'PLAY_ON_DESKTOP',
  'PLAY_ON_DESKTOP_V2',
  'STREAM_ON_DESKTOP',
  'PLAY_ACTIVITY',
];

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

const progressFrom = (data, type) => Number(data?.progress?.[type]?.value) || 0;

const get = (obj, ...keys) => {
  for (const key of keys) if (obj && obj[key] !== undefined) return obj[key];
  return undefined;
};

export function taskConfig(quest) {
  const cfg = quest?.config ?? {};
  return get(cfg, 'taskConfig', 'taskConfigV2', 'task_config', 'task_config_v2');
}

export function taskType(quest) {
  const tasks = taskConfig(quest)?.tasks;
  if (!tasks) return null;
  return SUPPORTED_TASKS.find((t) => tasks[t] != null) ?? null;
}

export function questName(quest) {
  const msgs = quest?.config?.messages ?? {};
  return (
    get(msgs, 'questName', 'quest_name')?.trim() ||
    get(msgs, 'gameTitle', 'game_title')?.trim() ||
    quest?.config?.application?.name ||
    `Missão ${quest?.id ?? '?'}`
  );
}

export function secondsNeeded(quest) {
  const type = taskType(quest);
  return Number(taskConfig(quest)?.tasks?.[type]?.target) || 0;
}

export function secondsDone(quest) {
  const type = taskType(quest);
  return Number(quest?.userStatus?.progress?.[type]?.value) || 0;
}

export function isEnrolled(quest) {
  return Boolean(get(quest?.userStatus ?? {}, 'enrolledAt', 'enrolled_at'));
}

export function isCompleted(quest) {
  return Boolean(get(quest?.userStatus ?? {}, 'completedAt', 'completed_at'));
}

export function isClaimed(quest) {
  return Boolean(get(quest?.userStatus ?? {}, 'claimedAt', 'claimed_at'));
}

export function isExpired(quest, now = Date.now()) {
  const raw = get(quest?.config ?? {}, 'expiresAt', 'expires_at');
  const ts = Date.parse(raw);
  return Number.isFinite(ts) && ts <= now;
}

export function isActionable(quest, now = Date.now()) {
  return !isExpired(quest, now) && Boolean(taskType(quest));
}

export function applicationId(quest) {
  const type = taskType(quest);
  return (
    quest?.config?.application?.id ||
    taskConfig(quest)?.tasks?.[type]?.applications?.[0]?.id ||
    undefined
  );
}

/** Resgata a recompensa, com poucas tentativas. */
export async function claimReward(api, quest, ctx) {
  const name = questName(quest);
  if (ctx.dryRun) {
    ctx.log.info(`[dry-run] resgataria: ${name}`);
    return false;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await api.claim(quest.id);
    const errors = res.data?.errors;
    if (res.ok && (!errors || errors.length === 0)) {
      ctx.log.ok(`recompensa resgatada: ${name}`);
      return true;
    }
    ctx.log.warn(`resgate de "${name}" falhou (tentativa ${attempt}/3): ${short(res.data)}`);
    if (attempt < 3) await sleep(5000, ctx.signal);
  }
  return false;
}

async function enrollQuest(api, quest, ctx) {
  const name = questName(quest);
  if (ctx.dryRun) {
    ctx.log.info(`[dry-run] aceitaria: ${name}`);
    return quest;
  }
  const res = await api.enroll(quest.id);
  const type = res.data?.type;
  const ok = res.ok && (!type || type === 'success' || type === 'previous_in_flight_request');
  if (!ok) {
    ctx.log.warn(`aceite de "${name}" falhou: HTTP ${res.status} ${short(res.data)}`);
    return null;
  }
  ctx.log.ok(`missão aceita: ${name}`);
  await sleep(2000, ctx.signal);

  // A API devolve só o resultado; recarrega a missão para pegar o userStatus atual.
  const { quests } = await api.listQuests();
  return quests.find((q) => q.id === quest.id) ?? quest;
}

/** Missão de vídeo: só relatamos o timestamp, não assistimos nada. */
async function completeVideo(api, quest, ctx) {
  const name = questName(quest);
  const need = secondsNeeded(quest);
  let done = secondsDone(quest);
  const enrolledAt = Date.parse(get(quest.userStatus ?? {}, 'enrolledAt', 'enrolled_at')) || Date.now();
  const started = Date.now();
  let lastGain = Date.now();

  ctx.log.info(`vídeo: ${name} (${Math.round(done)}/${need}s) — avançando sem assistir`);

  while (!ctx.signal.aborted) {
    if (done >= need) break;
    if (Date.now() - started > ctx.config.maxVideoQuestMs) return 'stalled';
    if (Date.now() - lastGain > ctx.config.stallTimeoutMs) return 'stalled';

    const maxAllowed = Math.floor((Date.now() - enrolledAt) / 1000) + ctx.config.videoMaxFuture;
    const next = Math.min(need, done + ctx.config.videoSpeed);

    if (maxAllowed < next) {
      const wait = Math.min(5000, Math.max(500, (next - maxAllowed) * 1000));
      await sleep(wait, ctx.signal);
      continue;
    }

    if (ctx.dryRun) {
      done = next;
      ctx.log.info(`[dry-run] vídeo ${Math.round(done)}/${need}s`);
      await sleep(1000, ctx.signal);
      continue;
    }

    const res = await api.videoProgress(quest.id, Math.min(need, next + Math.random()));
    if (!res.ok) {
      ctx.log.warn(`video-progress falhou: HTTP ${res.status} ${short(res.data)}`);
      await sleep(5000, ctx.signal);
      continue;
    }
    const before = done;
    done = Math.min(need, Math.max(done, progressFrom(res.data, 'WATCH_VIDEO') || next));
    if (done > before) lastGain = Date.now();
    ctx.log.info(`vídeo ${Math.round(done)}/${need}s — ${name}`);
    if (get(res.data ?? {}, 'completed_at', 'completedAt')) break;
    await sleep(1000, ctx.signal);
  }

  if (!ctx.dryRun) {
    await api.videoProgress(quest.id, need).catch(() => {});
  }
  return 'done';
}

/** Missões de jogar/transmitir/atividade: heartbeats com stream_key/application_id. */
async function completeHeartbeat(api, quest, ctx) {
  const name = questName(quest);
  const type = taskType(quest);
  const need = secondsNeeded(quest);
  let done = secondsDone(quest);
  const appId = applicationId(quest);
  const pid = Math.floor(Math.random() * 30_000) + 1000;
  const streamKey = type === 'PLAY_ACTIVITY' ? 'call:0:1' : `call:0:${pid}`;
  const started = Date.now();
  let lastGain = Date.now();

  ctx.log.info(`${type}: ${name} (~${Math.ceil((need - done) / 60)} min restantes)`);

  while (!ctx.signal.aborted && done < need) {
    if (Date.now() - started > (need - secondsDone(quest) + 600) * 1000) return 'stalled';
    if (Date.now() - lastGain > ctx.config.stallTimeoutMs) return 'stalled';

    if (ctx.dryRun) {
      done = need;
      ctx.log.info(`[dry-run] heartbeat ${name}`);
      break;
    }

    const payload = { stream_key: streamKey, terminal: false };
    if (appId && type !== 'PLAY_ACTIVITY') payload.application_id = appId;

    const res = await api.heartbeat(quest.id, payload);
    if (res.ok) {
      const before = done;
      done = Number(res.data?.progress?.[type]?.value) || done;
      if (done > before) lastGain = Date.now();
      ctx.log.info(`${type} ${Math.round(done)}/${need}s — ${name}`);
      if (get(res.data ?? {}, 'completed_at', 'completedAt') || done >= need) break;
    } else {
      ctx.log.warn(`heartbeat falhou: HTTP ${res.status} ${short(res.data)}`);
      await sleep(5000, ctx.signal);
      continue;
    }
    await sleep(ctx.config.heartbeatMs, ctx.signal);
  }

  if (!ctx.dryRun) {
    const terminal = { stream_key: streamKey, terminal: true };
    if (appId && type !== 'PLAY_ACTIVITY') terminal.application_id = appId;
    await api.heartbeat(quest.id, terminal).catch(() => {});
  }
  return 'done';
}

/** Executa uma missão e devolve o resultado. */
export async function processQuest(api, original, ctx) {
  let quest = original;
  if (isCompleted(quest)) {
    if (ctx.claim && !isClaimed(quest)) await claimReward(api, quest, ctx);
    return 'done';
  }
  if (!isEnrolled(quest)) {
    const enrolled = await enrollQuest(api, quest, ctx);
    if (!enrolled) return 'error';
    quest = enrolled;
  }

  const type = taskType(quest);
  let outcome = 'unsupported';
  if (type === 'WATCH_VIDEO' || type === 'WATCH_VIDEO_ON_MOBILE') {
    outcome = await completeVideo(api, quest, ctx);
  } else if (type) {
    outcome = await completeHeartbeat(api, quest, ctx);
  }
  if (outcome !== 'done') return outcome;

  if (ctx.claim) {
    if (!ctx.dryRun) {
      const { quests } = await api.listQuests();
      const fresh = quests.find((q) => q.id === quest.id);
      if (fresh?.userStatus?.completedAt && !fresh.userStatus?.claimedAt) {
        await claimReward(api, fresh, ctx);
      } else if (fresh && !fresh.userStatus?.completedAt) {
        ctx.log.warn(`"${questName(quest)}" chegou ao fim mas não consta como concluída`);
      }
    } else {
      ctx.log.info(`[dry-run] resgataria: ${questName(quest)}`);
    }
  }
  return 'done';
}
