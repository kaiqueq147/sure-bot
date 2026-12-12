import { DEFAULT_UA, fmtWait, short } from './discord.js';
import { routeKey } from './ratelimit.js';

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

/** Soma de orbs que a missão paga. O formato varia, então procuramos de forma tolerante. */
export function questOrbs(quest) {
  const cfg = quest?.config ?? {};
  const rc = get(cfg, 'rewardsConfig', 'rewards_config') ?? {};
  const rewards = Array.isArray(rc.rewards) ? rc.rewards : Array.isArray(cfg.rewards) ? cfg.rewards : [];
  let total = 0;
  for (const r of rewards) {
    const q = Number(get(r ?? {}, 'orbQuantity', 'orb_quantity', 'quantity', 'amount'));
    const name = String(get(r?.messages ?? {}, 'name', 'name_with_article') ?? r?.name ?? '').toLowerCase();
    const isOrb = get(r ?? {}, 'orbQuantity', 'orb_quantity') !== undefined || /orb/.test(name) || r?.type === 3;
    if (Number.isFinite(q) && q > 0 && isOrb) total += q;
  }
  if (total) return total;
  // Fallback: varre o config atrás de qualquer chave *orb* com quantidade numérica.
  return deepOrbs(cfg);
}

function deepOrbs(node, depth = 0, seen = new Set()) {
  if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return 0;
  seen.add(node);
  let total = 0;
  for (const [key, value] of Object.entries(node)) {
    if (/orb/i.test(key)) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) total += n;
    }
    if (value && typeof value === 'object') total += deepOrbs(value, depth + 1, seen);
  }
  return total;
}

export function applicationId(quest) {
  const type = taskType(quest);
  return (
    quest?.config?.application?.id ||
    taskConfig(quest)?.tasks?.[type]?.applications?.[0]?.id ||
    undefined
  );
}

function claimPlatform(quest) {
  const platform = quest?.config?.rewardsConfig?.platforms?.[0];
  return Number.isFinite(platform) ? platform : 4;
}

export async function claimReward(api, quest, ctx) {
  const name = questName(quest);
  if (ctx.dryRun) {
    ctx.log.info(`[dry-run] resgataria: ${name}`);
    return false;
  }
  const platform = claimPlatform(quest);
  let captcha = null;

  const confirm = async () => {
    try {
      const { quests } = await api.listQuests({ invalidate: true });
      return isClaimed(quests.find((q) => q.id === quest.id) ?? {});
    } catch {
      return false;
    }
  };

  for (let attempt = 1; attempt <= (ctx.config.claimAttempts || 3); attempt++) {
    if (ctx.signal.aborted) return false;
    api.resume?.();
    let res;
    if (captcha) {
      // Claim dentro do cliente: headers/fingerprint reais (SP real capturado no CDP).
      const { claimInClient } = await import('./desktop.js');
      const auth = api.clientHeaders?.() ?? {};
      try {
        res = await claimInClient(
          ctx,
          quest.id,
          {
            location: 11,
            platform,
            captcha_key: captcha.key,
            captcha_session_id: captcha.sessionId,
            captcha_rqdata: captcha.rqdata,
            captcha_rqtoken: captcha.rqtoken,
          },
          auth.token,
          auth.superProperties
        );
      } catch (err) {
        ctx.log.warn(`claim no cliente falhou (${err.message}); tentando HTTP`);
        res = await api.claim(quest.id, platform, captcha);
      }
    } else {
      res = await api.claim(quest.id, platform);
    }
    const errors = res.data?.errors;
    if (res.ok && (!errors || errors.length === 0)) {
      ctx.log.ok(`recompensa resgatada: ${name}`);
      ctx.emit?.('claimed', { id: quest.id, name, orbs: questOrbs(quest) });
      api.invalidateQuests?.();
      return true;
    }

    const needsCaptcha =
      res.data?.captcha_sitekey || res.data?.captcha_service || res.data?.captcha_key;
    if (!needsCaptcha) {
      ctx.log.warn(`resgate de "${name}" falhou (tentativa ${attempt}/3): ${short(res.data)}`);
      if (await confirm()) return true;
      if (attempt < 3) await sleep(5000, ctx.signal);
      continue;
    }

    // Captcha: resolve no backend (2captcha) e repete até a Discord aceitar.
    api.resume?.();
    captcha = null;
    const sitekey = res.data.captcha_sitekey;
    const rqdata = res.data.captcha_rqdata;
    let token = null;
    const { clientUserAgent } = await import('./desktop.js');
    const ua = (await clientUserAgent(ctx)) || DEFAULT_UA;

    if (ctx.config.captchaKey) {
      const { solveCaptcha } = await import('./captcha.js');
      token = await solveCaptcha({
        key: ctx.config.captchaKey,
        provider: ctx.config.captchaProvider,
        sitekey,
        pageurl: 'https://discord.com/channels/@me',
        rqdata,
        userAgent: ua,
        domain: 'discord.com',
        invisible: true,
        signal: ctx.signal,
      });
    }
    if (!token && ctx.config.captchaMcpUrl) {
      const { solveCaptchaViaMcp } = await import('./mcpCaptcha.js');
      token =
        (await solveCaptchaViaMcp({
          mcpUrl: ctx.config.captchaMcpUrl,
          sitekey,
          pageurl: 'https://discord.com/channels/@me',
          rqdata,
          userAgent: ua,
          invisible: true,
          domain: 'discord.com',
        }))?.token ?? null;
    }
    if (!token && (ctx.config.captchaMode || 'auto') !== 'service') {
      const { solveCaptchaInClient } = await import('./captcha.js');
      token = await solveCaptchaInClient(ctx, { sitekey, rqdata });
    }

    if (!token) {
      ctx.log.warn(`resgate de "${name}" adiado: captcha não resolvido`);
      return false;
    }
    captcha = {
      key: token,
      sessionId: res.data.captcha_session_id,
      rqdata,
      rqtoken: res.data.captcha_rqtoken,
    };
    await sleep(300, ctx.signal);
  }

  if (await confirm()) {
    ctx.log.ok(`recompensa resgatada: ${name}`);
    ctx.emit?.('claimed', { id: quest.id, name, orbs: questOrbs(quest) });
    return true;
  }
  return false;
}

export async function enrollQuest(api, quest, ctx) {
  const name = questName(quest);
  if (ctx.dryRun) {
    ctx.log.info(`[dry-run] aceitaria: ${name}`);
    return quest;
  }
  // Se o bucket de aceite está travado por muito tempo, não prende o worker: adia.
  const wait = api.limiter?.waitMs?.(routeKey('POST', `/quests/${quest.id}/enroll`)) ?? 0;
  if (wait > 15_000) {
    ctx.log.info(`aceite adiado por rate limit (${fmtWait(wait)}): ${name}`);
    return { deferred: true, waitMs: wait };
  }

  const res = await api.enroll(quest.id);
  const type = res.data?.type;
  const ok = res.ok && (!type || type === 'success' || type === 'previous_in_flight_request');
  if (!ok) {
    if (res.status === 429) {
      return { deferred: true, waitMs: (Number(res.data?.retry_after) || 5) * 1000 };
    }
    ctx.log.warn(`aceite de "${name}" falhou: HTTP ${res.status} ${short(res.data)}`);
    return null;
  }
  ctx.log.ok(`missão aceita: ${name}`);
  await sleep(2000, ctx.signal);

  // A API devolve só o resultado; recarrega a missão para pegar o userStatus atual.
  const { quests } = await api.listQuests({ invalidate: true });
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
  // Recuperação: se a missão foi aceita há tempo (bot reiniciado, aceite antecipado), o
  // timestamp permitido já está bem à frente do progresso. Em vez de subir de 7 em 7 s,
  // salta direto até o limite permitido. Se a Discord não confirmar um salto, volta aos passos.
  let allowJump = true;
  let jumped = false;

  ctx.log.info(`vídeo: ${name} (${Math.round(done)}/${need}s) — avançando sem assistir`);

  while (!ctx.signal.aborted) {
    if (done >= need) break;
    if (Date.now() - started > ctx.config.maxVideoQuestMs) return 'stalled';
    if (Date.now() - lastGain > ctx.config.stallTimeoutMs) return 'stalled';

    const maxAllowed = Math.floor((Date.now() - enrolledAt) / 1000) + ctx.config.videoMaxFuture;
    let next = Math.min(need, done + ctx.config.videoSpeed);
    // Margem de 1 s abaixo do limite, já que o post ainda soma até 1 s de jitter.
    const jumpTo = Math.min(need, maxAllowed - 1);
    jumped = allowJump && jumpTo > next;
    if (jumped) next = jumpTo;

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
    // Um HTTP 200 sem progresso não significa que o timestamp foi aceito.
    // Só o valor confirmado pela Discord pode fazer a missão avançar.
    done = Math.min(need, Math.max(done, progressFrom(res.data, taskType(quest))));
    if (done > before) lastGain = Date.now();
    if (jumped && done < next - 1) {
      allowJump = false;
      ctx.log.debug?.(`salto não confirmado em "${name}"; voltando aos passos de ${ctx.config.videoSpeed}s`);
    }
    ctx.log.info(`vídeo ${Math.round(done)}/${need}s — ${name}`);
    ctx.emit?.('progress', { id: quest.id, name, type: 'WATCH_VIDEO', done: Math.round(done), need });
    if (get(res.data ?? {}, 'completed_at', 'completedAt')) break;
    await sleep(1000, ctx.signal);
  }

  if (ctx.signal.aborted || done < need) return 'stalled';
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
      ctx.emit?.('progress', { id: quest.id, name, type, done: Math.round(done), need });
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
  // Com `ctx.onClaimable` o resgate vai para a fila do runner (serial, sem captcha em dobro).
  const claimNow = (q) => (ctx.onClaimable ? ctx.onClaimable(q) : claimReward(api, q, ctx));
  if (isCompleted(quest)) {
    if (ctx.claim && !isClaimed(quest)) await claimNow(quest);
    return 'done';
  }
  if (!isEnrolled(quest)) {
    const enrolled = await enrollQuest(api, quest, ctx);
    if (!enrolled) return 'error';
    if (enrolled.deferred) {
      ctx.deferWaitMs = enrolled.waitMs;
      return 'deferred';
    }
    quest = enrolled;
  }

  const type = taskType(quest);
  let outcome = 'unsupported';
  if (type === 'WATCH_VIDEO' || type === 'WATCH_VIDEO_ON_MOBILE') {
    outcome = await completeVideo(api, quest, ctx);
  } else if (type) {
    if (ctx.desktopRun && (type.startsWith('PLAY_ON_DESKTOP') || type === 'STREAM_ON_DESKTOP')) {
      outcome = await ctx.desktopRun(quest);
    } else {
      outcome = await completeHeartbeat(api, quest, ctx);
    }
  }
  if (outcome !== 'done') return outcome;

  if (ctx.claim) {
    if (!ctx.dryRun) {
      const { quests } = await api.listQuests({ invalidate: true });
      const fresh = quests.find((q) => q.id === quest.id);
      if (isCompleted(fresh ?? {}) && !isClaimed(fresh ?? {})) {
        await claimNow(fresh);
      } else if (fresh && !isCompleted(fresh)) {
        ctx.log.warn(`"${questName(quest)}" chegou ao fim mas não consta como concluída`);
        return 'stalled';
      }
    } else {
      ctx.log.info(`[dry-run] resgataria: ${questName(quest)}`);
    }
  }
  return 'done';
}
