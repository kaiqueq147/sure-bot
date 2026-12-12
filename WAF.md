# Kit WAF do projeto

Guia do pacote de acesso a Cloudflare/Kasada/AWS WAF/DataDome e captcha usado pelas skills globais
`cloudflare-access`, `http-fingerprint`, `cloudflare-endpoint-recon` e `captcha-2captcha`.

## Onde fica

As skills ficam fora do repo, em `C:\Users\<voce>\.config\opencode\skills\`, e valem para qualquer
projeto. Cópia portátil: `C:\Users\kaiqu\Downloads\waf-kit.zip` (impit `0.14.10` vendorizado; em outro
SO rode `npm ci` em `cloudflare-access/` e `cloudflare-endpoint-recon/`).

## Uso

```bash
node ~/.config/opencode/skills/cloudflare-access/scripts/probe.mjs "https://site/api/x" --warm --header "referer: https://site/"
node ~/.config/opencode/skills/cloudflare-endpoint-recon/scripts/recon.mjs "https://site/pagina" --warm
```

- Exit `0` = dado, `2` = parede (veja `nextRungs`), `1` = erro de rede.
- `--proxy` ou `HTTPS_PROXY`/`HTTP_PROXY` para exit residencial.
- `--no-dump` evita gravar corpo; dumps vão para a temp por padrão.

## Regras no código do bot

- Fonte protegida usa `HttpClient` (`src/sources/impit.ts`), nunca `fetch` puro.
- Sessão aquecida uma vez, `minGapMs`, `reset()` em 403 e `retryAfter` no 429.
- Página HTML atrás de challenge: procurar a API JSON antes de raspar o documento.
- Captcha/Turnstile: MCP `captcha-2captcha`, com `proxy`/`user_agent` da mesma sessão.
- Falha relatada sempre com evidência: status, `cf-ray`/`x-kpsdk-*`, trecho do corpo, exit IP.

Regras resumidas para agentes: `CLAUDE.md`.
