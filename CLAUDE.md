# instruções para agentes

Monitor de arbitragem eSports. Skills globais de WAF: `cloudflare-access` (escada e triagem),
`http-fingerprint` (impersonação em código), `cloudflare-endpoint-recon` (achar API por trás da
página), `captcha-2captcha` (solve e cookie). Leia a primeira antes de mexer em fonte protegida.

- Nunca conclua "site bloqueado" com `fetch`/`curl`: o fingerprint TLS/JA3 é o que leva 403.
- Use `impit` (`src/sources/impit.ts`) em produção e o probe da skill para investigar.
- Se a página é HTML/SPA, procure a API JSON antes de raspar documento.
- Captcha/Turnstile: `captcha-2captcha` (MCP já configurado). Resolver é o caminho normal.
- Produção: sessão aquecida, `minGapMs`, `reset()` em 403 e `retryAfter` no 429.
- Proxy: `HTTP_PROXY_URL` (residencial/móvel, sticky, geo do site). Datacenter barrado não cede.
- Ao relatar falha, anexe evidência: status, `cf-ray`/`x-kpsdk-*`, trecho do corpo, exit IP.
- Playwright é último recurso; o deploy é sem navegador por decisão.
