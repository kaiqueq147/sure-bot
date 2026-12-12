import { EventEmitter } from 'node:events';
import { setLogSink } from './logger.js';
import { isActionable, isClaimed, isCompleted, isEnrolled, questName, questOrbs, secondsDone, secondsNeeded, taskType } from './quests.js';

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m',
  magenta: '\x1b[35m', gray: '\x1b[90m', white: '\x1b[97m',
};
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const TASK_LABEL = {
  WATCH_VIDEO: 'vídeo', WATCH_VIDEO_ON_MOBILE: 'vídeo', PLAY_ON_DESKTOP: 'jogar',
  PLAY_ON_DESKTOP_V2: 'jogar', STREAM_ON_DESKTOP: 'transmitir', PLAY_ACTIVITY: 'atividade',
};

const pad = (s, n) => {
  const len = visibleLen(s);
  return len >= n ? s : s + ' '.repeat(n - len);
};
// Comprimento ignorando códigos de cor ANSI.
const visibleLen = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`);
const mmss = (ms) => {
  if (ms <= 0) return '00:00';
  const t = Math.round(ms / 1000);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

function bar(done, need, width) {
  const ratio = need > 0 ? Math.max(0, Math.min(1, done / need)) : 0;
  const fill = Math.round(width * ratio);
  const color = ratio >= 1 ? C.green : ratio > 0 ? C.cyan : C.gray;
  return `${color}${'█'.repeat(fill)}${C.gray}${'░'.repeat(width - fill)}${C.reset}`;
}

export class Dashboard extends EventEmitter {
  constructor() {
    super();
    this.meta = { username: '…', id: '', build: 0, dryRun: false };
    this.quests = [];
    this.blockedUntil = null;
    this.progress = new Map(); // id -> { done, need, type, name, at }
    this.claimedSession = []; // { name, orbs, at }
    this.orbsSession = 0;
    this.phase = 'iniciando';
    this.nextAt = 0;
    this.activity = []; // { level, scope, msg, at }
    this.startedAt = Date.now();
    this.frame = 0;
    this.timer = null;
  }

  setMeta(meta) {
    this.meta = { ...this.meta, ...meta };
  }

  start() {
    setLogSink((entry) => {
      this.activity.push(entry);
      if (this.activity.length > 200) this.activity.shift();
    });
    this.on('snapshot', ({ quests, blockedUntil }) => {
      this.quests = quests;
      this.blockedUntil = blockedUntil;
      this.phase = 'varrendo missões';
    });
    this.on('progress', (p) => {
      this.progress.set(p.id, { ...p, at: Date.now() });
      this.phase = `trabalhando: ${clip(p.name, 28)}`;
    });
    this.on('claimed', ({ name, orbs }) => {
      this.claimedSession.push({ name, orbs, at: Date.now() });
      this.orbsSession += orbs || 0;
    });
    this.on('cycle', ({ nextAt }) => {
      this.nextAt = nextAt;
      this.phase = 'aguardando próximo ciclo';
    });
    process.stdout.write('\x1b[?25l'); // esconde o cursor
    this.render();
    this.timer = setInterval(() => this.render(), 200);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    setLogSink(null);
    process.stdout.write('\x1b[?25h\n'); // mostra o cursor
  }

  #metrics() {
    const now = Date.now();
    const act = this.quests.filter((q) => isActionable(q, now));
    let available = 0;
    let claimedOrbs = 0;
    for (const q of act) {
      const orbs = questOrbs(q);
      if (isClaimed(q)) claimedOrbs += orbs;
      else available += orbs;
    }
    return {
      act,
      total: act.length,
      completed: act.filter(isCompleted).length,
      remaining: act.filter((q) => !isCompleted(q)).length,
      available,
      claimedOrbs,
    };
  }

  #questRow(q, width) {
    const live = this.progress.get(q.id);
    const need = secondsNeeded(q);
    const done = live ? live.done : secondsDone(q);
    let status;
    if (isClaimed(q)) status = `${C.green}resgatada${C.reset}`;
    else if (isCompleted(q)) status = `${C.yellow}concluída${C.reset}`;
    else if (isEnrolled(q)) status = `${C.cyan}${Math.round(done)}/${need}s${C.reset}`;
    else status = `${C.gray}na fila${C.reset}`;
    const label = TASK_LABEL[taskType(q)] ?? '—';
    const orbs = questOrbs(q);
    const name = clip(questName(q), 22);
    const progress = isClaimed(q) || isCompleted(q) ? bar(1, 1, 10) : bar(done, need, 10);
    return `  ${pad(name, 22)} ${C.dim}${pad(label, 10)}${C.reset} ${progress} ${pad(status, 18)} ${C.magenta}${orbs || '·'}◆${C.reset}`;
  }

  render() {
    if (!process.stdout.isTTY) return;
    this.frame++;
    const width = Math.max(64, Math.min(100, process.stdout.columns || 80));
    const inner = width - 2;
    const m = this.#metrics();
    const spin = `${C.cyan}${SPIN[this.frame % SPIN.length]}${C.reset}`;
    const line = (s = '') => `${C.gray}│${C.reset}${pad(s, inner)}${C.gray}│${C.reset}`;
    const rule = (l, r) => `${C.gray}${l}${'─'.repeat(inner)}${r}${C.reset}`;
    const center = (s) => {
      const len = visibleLen(s);
      const left = Math.max(0, Math.floor((inner - len) / 2));
      return ' '.repeat(left) + s;
    };

    const out = [];
    out.push(rule('┌', '┐'));
    out.push(line(center(`${C.bold}${C.magenta}◆ DISCORD ORBS FARMER ◆${C.reset}`)));
    out.push(rule('├', '┤'));
    out.push(line(` ${spin} ${C.white}${clip(this.meta.username, 24)}${C.reset} ${C.dim}#${this.meta.id}${C.reset}   ${C.dim}build ${this.meta.build}${C.reset}${this.meta.dryRun ? `  ${C.yellow}[dry-run]${C.reset}` : ''}`));
    out.push(line(` ${C.dim}ativo há${C.reset} ${mmss(Date.now() - this.startedAt)}   ${C.dim}status:${C.reset} ${C.white}${clip(this.phase, 34)}${C.reset}`));
    out.push(rule('├', '┤'));

    // Placar de orbs
    out.push(line(` ${C.magenta}${C.bold}${String(this.orbsSession).padStart(4)}◆${C.reset} ${C.dim}farmadas nesta sessão${C.reset}    ${C.cyan}${C.bold}${String(m.available).padStart(4)}◆${C.reset} ${C.dim}disponíveis p/ farmar${C.reset}`));
    out.push(line(` ${C.green}${C.bold}${String(m.claimedOrbs).padStart(4)}◆${C.reset} ${C.dim}já resgatadas (visíveis)${C.reset}`));
    out.push(rule('├', '┤'));

    // Missões
    out.push(line(` ${C.dim}missões:${C.reset} ${C.white}${m.total}${C.reset} ${C.dim}·${C.reset} ${C.green}${m.completed} concluídas${C.reset} ${C.dim}·${C.reset} ${C.cyan}${m.remaining} restantes${C.reset}${this.nextAt && this.phase.startsWith('aguard') ? `   ${C.dim}próx. ciclo em${C.reset} ${mmss(this.nextAt - Date.now())}` : ''}`));
    if (this.blockedUntil && Date.parse(this.blockedUntil) > Date.now()) {
      out.push(line(` ${C.yellow}inscrições bloqueadas até ${new Date(this.blockedUntil).toLocaleString('pt-BR')}${C.reset}`));
    }
    out.push(rule('├', '┤'));
    const rows = m.act.slice(0, 8);
    if (!rows.length) out.push(line(` ${C.dim}(nenhuma missão ativa no momento)${C.reset}`));
    for (const q of rows) out.push(line(this.#questRow(q, inner)));
    if (m.act.length > rows.length) out.push(line(` ${C.dim}… e mais ${m.act.length - rows.length}${C.reset}`));
    out.push(rule('├', '┤'));

    // Atividade recente
    out.push(line(` ${C.dim}${C.bold}atividade${C.reset}`));
    const lvlColor = { ok: C.green, warn: C.yellow, error: C.red, info: C.cyan, debug: C.gray };
    for (const e of this.activity.slice(-6)) {
      const t = new Date(e.at).toISOString().slice(11, 19);
      const tag = (lvlColor[e.level] || C.white) + e.level + C.reset;
      out.push(line(` ${C.dim}${t}${C.reset} ${tag} ${clip(e.msg, inner - 16)}`));
    }
    out.push(rule('└', '┘'));
    out.push(`${C.dim} Ctrl+C para sair${C.reset}`);

    process.stdout.write('\x1b[H\x1b[0J' + out.join('\n') + '\n');
  }
}
