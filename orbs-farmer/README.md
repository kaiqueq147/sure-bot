# Discord Orbs Farmer

Automação das **Missões do Discord** (as que pagam *orbs*) direto na API interna
(`discord.com/api/v10/quests/*`), sem navegador, sem DevTools e sem instalar os jogos.

- não abre janela, não usa Playwright, não precisa do cliente desktop;
- **aceita** as missões elegíveis sozinho;
- **"assiste" vídeos** postando `video-progress` com timestamp (o mesmo truque do console);
- manda `heartbeat` nas missões de jogar/transmitir/atividade;
- **resgata as recompensas** automaticamente;
- imita os headers de um cliente desktop real (inclusive o `X-Super-Properties` com o
  build number atual), trata `429`, repete o que falha e guarda cooldowns.

> Uso de conta (token de usuário) é self-bot: a Discord pode detectar e restringir.
> Use por sua conta e risco.

## Como pegar o token

No navegador, logado em `discord.com`:

1. `F12` → aba **Network** → recarregue a página.
2. Clique em qualquer requisição para `discord.com/api/...`.
3. Em **Headers → Request Headers**, copie o valor de `authorization`
   (só o token, sem `Bearer`).
4. Alternativa: console → `(webpackChunkdiscord_app.push([[''],{},e=>{m=[];for(const c in e.c)m.push(e.c[c])}]),m).find(m=>m?.exports?.default?.getToken!==void 0)?.exports?.default?.getToken()`.

O token é pessoal: quem tiver ele entra na sua conta. Nunca comite.

## Instalar e rodar

Requer Node 22+. Dentro de `orbs-farmer/`:

```bash
cp .env.example .env      # cole o token em DISCORD_TOKEN
npm run doctor            # valida o token e lista as missões ativas
npm run once              # uma passada: aceita, completa e resgata
npm start                 # fica rodando (varre a cada POLL_MS)
```

Também aceita `--token`, `.token` na pasta e `--dry-run` (mostra sem postar).
`npm run doctor` não altera nada.

## O que ele faz com cada tipo de missão

| Tipo | Como é resolvido |
| --- | --- |
| `WATCH_VIDEO`, `WATCH_VIDEO_ON_MOBILE` | POST `/quests/{id}/video-progress` em passos de `VIDEO_SPEED` s |
| `PLAY_ON_DESKTOP`, `PLAY_ON_DESKTOP_V2`, `STREAM_ON_DESKTOP` | POST `/quests/{id}/heartbeat` a cada `HEARTBEAT_MS` |
| `PLAY_ACTIVITY` | Igual, com `stream_key` de canal de voz |
| Concluída e não resgatada | POST `/quests/{id}/claim-reward` |

Os vídeos **não** são pulados instantaneamente: a Discord recusa timestamp mais de ~10 s à
frente do tempo real desde a inscrição (`VIDEO_MAX_FUTURE`). Um vídeo de 15 min leva 15 min,
mas sem você assistir. Se você quer ver a barra andando, rode `npm start` e deixe quieto.

Missões de jogar/transmitir por API pura dependem de a Discord aceitar os heartbeats sem um
cliente rodando; na prática funciona, mas se alguma não subir, o bot tenta mais 3 vezes e
desiste (a conclusão pelo cliente desktop continua valendo).

## Configuração (`orbs-farmer/.env`)

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `DISCORD_TOKEN` | — | token da conta (**obrigatório**) |
| `POLL_MS` | `60000` | intervalo entre varreduras |
| `HEARTBEAT_MS` | `20000` | intervalo dos heartbeats |
| `VIDEO_SPEED` | `7` | passo do relógio do vídeo, em segundos |
| `VIDEO_MAX_FUTURE` | `10` | folga máxima aceita pela Discord |
| `CLAIM` | `true` | resgatar recompensas sozinho |
| `CONCURRENCY` | `2` | missões em paralelo |
| `DRY_RUN` | `false` | não posta nada |
| `HTTP_TIMEOUT_MS` | `30000` | timeout por requisição |
| `PROXY_URL` | — | proxy opcional (`npm i undici` para habilitar) |
| `STATE_FILE` | `data/state.json` | cooldowns/IDs já tratados |

## Rodar sempre

Windows (Agendador de Tarefas) ou no servidor:

```bash
# pm2
npm i -g pm2
pm2 start src/index.js --name orbs-farmer -- run
pm2 logs orbs-farmer

# ou systemd
systemctl --user start orbs-farmer
```

Como o token fica em `.env`, reinícios não pedem nada. `data/` e `.env` já estão no
`.gitignore` da raiz.

## Endpoints usados

```
GET  /api/v10/users/@me
GET  /api/v10/quests/@me
POST /api/v10/quests/{id}/enroll          { location: 11 }
POST /api/v10/quests/{id}/video-progress  { timestamp }
POST /api/v10/quests/{id}/heartbeat       { stream_key, application_id?, terminal }
POST /api/v10/quests/{id}/claim-reward    { location: 11, platform: 4 }
```

## Diagnóstico

- `401` → token errado/expirado, pegue outro.
- `429` → o bot espera e repete; se persistir, aumente `POLL_MS`/`HEARTBEAT_MS`.
- "inscrições bloqueadas até" → a conta estourou o limite de aceites; o bot espera.
- Missão não aparece → pode não estar elegível para a conta/região ou já foi resgatada.
