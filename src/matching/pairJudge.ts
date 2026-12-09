import type { Llm } from '../core/llm.js';
import { createLogger } from '../core/logger.js';
import type { Quote } from '../types.js';

const log = createLogger('pair-judge');

export interface JudgeVerdict {
  same: boolean;
  reason: string;
}

/** Evento como vai para a IA: só o necessário para dizer se é o mesmo jogo. */
const describe = (q: Quote) =>
  JSON.stringify({
    casa: q.book,
    esporte: q.game,
    liga: q.league ?? null,
    evento: q.eventName,
    timeA: q.teamA,
    timeB: q.teamB,
    inicio: q.startTime ? new Date(q.startTime).toISOString() : null,
  });

const SYSTEM =
  'Você confere pareamentos de um comparador de odds. Recebe dois eventos de casas de apostas ' +
  'diferentes e diz se são o MESMO jogo (mesmos dois times/jogadores, mesma partida). Nomes podem ' +
  'vir abreviados, traduzidos, com sufixos (FC, eSports, Gaming) ou com os times em ordem invertida: ' +
  'isso continua sendo o mesmo jogo. Times diferentes, categoria diferente (feminino x masculino, ' +
  'sub-20, reservas, academy) ou jogos em dias diferentes NÃO são o mesmo jogo. ' +
  'Responda só com JSON: {"same": true|false, "reason": "<motivo curto em português>"}';

export function judgePrompt(a: Quote, b: Quote): string {
  return `Evento 1: ${describe(a)}\nEvento 2: ${describe(b)}\nSão o mesmo jogo?`;
}

/** Lê o veredito da resposta (tolera texto em volta do JSON). null = resposta ilegível. */
export function parseVerdict(text: string): JudgeVerdict | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const j = JSON.parse(m[0]) as { same?: unknown; reason?: unknown };
      if (typeof j.same === 'boolean') return { same: j.same, reason: typeof j.reason === 'string' ? j.reason.slice(0, 200) : '' };
    } catch {
      // cai no fallback abaixo
    }
  }
  const t = text.toLowerCase();
  if (/"same"\s*:\s*true/.test(t)) return { same: true, reason: '' };
  if (/"same"\s*:\s*false/.test(t)) return { same: false, reason: '' };
  return null;
}

export interface PairCandidate {
  a: Quote;
  b: Quote;
  score: number;
}

/**
 * Pergunta à IA se pares incertos são o mesmo jogo. Guarda o veredito por par (não pergunta de
 * novo) e chama `onDifferent` quando a IA diz que não são. Um par por vez, no máximo
 * `maxPerCycle` por rodada; falha na API deixa o par para a próxima rodada.
 */
export class PairJudge {
  private readonly verdicts = new Map<string, JudgeVerdict>();
  private readonly failures = new Map<string, number>();
  private running = false;

  constructor(
    private readonly llm: Llm,
    private readonly opts: { maxPerCycle: number },
    private readonly onDifferent: (a: Quote, b: Quote, verdict: JudgeVerdict) => void,
  ) {}

  static keyOf(a: string, b: string): string {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  verdict(a: string, b: string): JudgeVerdict | undefined {
    return this.verdicts.get(PairJudge.keyOf(a, b));
  }

  get size(): number {
    return this.verdicts.size;
  }

  /** Uma rodada: os pares de menor score primeiro. Ignora a chamada se a anterior ainda roda. */
  async run(candidates: PairCandidate[]): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const todo = candidates
        .filter((c) => !this.verdicts.has(PairJudge.keyOf(c.a.eventKey, c.b.eventKey)))
        .filter((c) => (this.failures.get(PairJudge.keyOf(c.a.eventKey, c.b.eventKey)) ?? 0) < 3)
        .sort((x, y) => x.score - y.score)
        .slice(0, this.opts.maxPerCycle);
      for (const c of todo) await this.judge(c);
    } finally {
      this.running = false;
    }
  }

  private async judge({ a, b, score }: PairCandidate): Promise<void> {
    const key = PairJudge.keyOf(a.eventKey, b.eventKey);
    let text: string;
    try {
      text = await this.llm.complete({ system: SYSTEM, prompt: judgePrompt(a, b), maxTokens: 200 });
    } catch (err) {
      this.failures.set(key, (this.failures.get(key) ?? 0) + 1);
      log.warn(`IA indisponível ao conferir ${a.eventName} × ${b.eventName}`, err);
      return;
    }
    const v = parseVerdict(text);
    if (!v) {
      this.failures.set(key, (this.failures.get(key) ?? 0) + 1);
      log.warn(`resposta ilegível da IA para ${a.eventName} × ${b.eventName}: ${text.slice(0, 120)}`);
      return;
    }
    this.verdicts.set(key, v);
    log.info(`${v.same ? 'mesmo jogo' : 'jogos diferentes'} (score ${score.toFixed(2)}): ${a.book} "${a.eventName}" × ${b.book} "${b.eventName}"${v.reason ? ` — ${v.reason}` : ''}`);
    if (!v.same) this.onDifferent(a, b, v);
  }
}
