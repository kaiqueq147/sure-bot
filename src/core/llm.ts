/**
 * Cliente mínimo de uma API compatível com a Messages API da Anthropic (`POST /v1/messages`).
 * Sem SDK: um `fetch` com timeout. Usado para confirmar pareamentos incertos (matching/pairJudge.ts).
 */
export interface LlmOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

export interface LlmRequest {
  system?: string;
  prompt: string;
  maxTokens?: number;
}

export interface Llm {
  complete(req: LlmRequest): Promise<string>;
}

export class LlmClient implements Llm {
  constructor(private readonly opts: LlmOptions) {}

  async complete({ system, prompt, maxTokens = 300 }: LlmRequest): Promise<string> {
    const res = await fetch(`${this.opts.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.opts.model,
        max_tokens: maxTokens,
        temperature: 0,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`LLM ${res.status}: ${text.slice(0, 200)}`);
    const data = JSON.parse(text) as { content?: Array<{ type: string; text?: string }> };
    return (data.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
  }
}
