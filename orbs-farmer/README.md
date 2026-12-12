# Discord Orbs Farmer

Automação das **Missões do Discord** (as que pagam *orbs*) direto na API interna
(`discord.com/api/v10/quests/*`), sem navegador, sem DevTools e sem instalar os jogos.

- não abre navegador, não usa Playwright; no modo `api` nem precisa do cliente aberto;
- **aceita** as missões elegíveis sozinho;
- no exe, **coleta o token do Discord local** ao abrir (painel local, sem colar nada);
- **"assiste" vídeos** postando `video-progress` com timestamp (o mesmo truque do console);
- manda `heartbeat` nas missões de jogar/transmitir/atividade;
- **resgata as recompensas** automaticamente;
- imita os headers de um cliente desktop real (inclusive o `X-Super-Properties` com o
  build number atual), trata `429`, repete o que falha e guarda cooldowns.

> Uso de conta (token de usuário) é self-bot: a Discord pode detectar e restringir.
> Use por sua conta e risco.

## Executável (`orbs-farmer.exe`)

O `orbs-farmer.exe` é **um arquivo só**, sem console e sem a pasta do projeto. Pode copiar para
qualquer lugar (Área de Trabalho, pen drive) e abrir com duplo clique:

1. ele procura o token do Discord instalado nesta máquina (LevelDB + DPAPI do usuário atual) e
   valida na API; o token encontrado fica em `.token`, ao lado do exe, para os próximos boots;
2. abre o painel numa **janela própria** (Edge em modo `--app`: sem abas nem barra de endereço,
   motor WebView2/Chromium); fechar a janela encerra o programa. Sem o Edge, cai no navegador padrão;
3. se já houver uma instância rodando, o segundo duplo clique só reabre a janela existente.

O painel mostra as orbs (sessão/disponíveis/resgatadas), as missões com **% de progresso por
tarefa** (e os segundos feitos/necessários) e a atividade ao vivo.

Precisa do **Discord desktop instalado e aberto** para a coleta automática. Se a detecção falhar
(Discord fechado, token de outro usuário do Windows), o painel mostra o campo para colar o token
manualmente. `data/` e `.token` são criados ao lado do exe.

O exe abre o painel numa janela própria do Edge (modo `--app`, sem abas). Se o Edge não estiver
disponível ou a janela falhar, ele cai no navegador padrão e mostra uma caixa com o endereço.
Um segundo duplo clique **foca a janela que já está aberta** em vez de abrir outra instância.

### Enviar para outra pessoa

Pode mandar **só o `orbs-farmer.exe`** (Windows x64). Não precisa da pasta nem de Node instalado.
Ele usa a conta Discord logada **naquele PC** e salva o token ali, não o seu. Evite pastas protegidas
(Program Files); Área de Trabalho serve. A pessoa precisa ter o Discord desktop instalado e logado —
na primeira vez o bot reinicia o Discord com a porta de depuração sozinho.

Para o captcha passar sem clique no PC dela, envie junto o `hc_accessibility.txt` (ao lado do exe):
ele é aplicado automaticamente ao conectar. Sem esse arquivo, o widget pede o clique.

Se nada aparecer: abra o atalho `painel.url` que fica ao lado do exe, ou digite
`http://127.0.0.1:7373` no navegador. O painel também responde em `http://127.0.0.1:7373/api/state`
para conferir que está vivo.

O Windows pode mostrar "SmartScreen" por ser um executável sem assinatura: **Mais informações →
Executar assim mesmo**.

Para gerar o exe a partir do código (Node 22+):

```bash
npm install
npm run build:exe      # -> orbs-farmer.exe (subsistema GUI)
```

## Como pegar o token (modo Node)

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

### Modos

- `npm start` (ou `orbs-farmer.exe`): **modo janela** — sobe um painel local e abre no navegador
  (orbs farmadas/disponíveis, missões com barra de progresso, atividade ao vivo e um campo para
  colar o token). Roda em segundo plano; fechar a aba não para o farming.
- `npm run tui`: o mesmo painel, porém dentro do terminal (TUI). `--plain` volta aos logs.
- `once` / `doctor`: uma passada / diagnóstico.

### Executável (Windows) — dois cliques, sem terminal

`npm run build:exe` gera `orbs-farmer.exe` (Node SEA, marcado como app de janela — **não abre
console**). Dois cliques: abre o painel numa janela própria (Edge `--app`, sem abas/barra). A
porta interna é `WEB_PORT` (padrão 7373).

**Token automático:** no primeiro boot (sem `.token`), ele tenta ler o token da SUA conta do
cliente Discord instalado nesta máquina (Discord/Canary/PTB), decifrando com o DPAPI do Windows
— nada sai do PC, o token só é validado na API do Discord e salvo em `.token` local. Também há o
botão **"Detectar do Discord instalado"** na tela. Se não achar (ou o token estiver velho), é só
colar manualmente. Funciona apenas no Windows, para o usuário logado que instalou o Discord.

## O que ele faz com cada tipo de missão

| Tipo | Como é resolvido |
| --- | --- |
| `WATCH_VIDEO`, `WATCH_VIDEO_ON_MOBILE` | POST `/quests/{id}/video-progress` em passos de `VIDEO_SPEED` s |
| `PLAY_ON_DESKTOP`, `PLAY_ON_DESKTOP_V2`, `STREAM_ON_DESKTOP` | conforme `DESKTOP_MODE` (ver abaixo) |
| `PLAY_ACTIVITY` | heartbeat com `stream_key` de canal de voz |
| Concluída e não resgatada | POST `/quests/{id}/claim-reward` |

Os vídeos **não** são pulados instantaneamente: a Discord recusa timestamp mais de ~10 s à
frente do tempo real desde a inscrição (`VIDEO_MAX_FUTURE`). Um vídeo de 15 min leva 15 min,
mas sem você assistir. Se você quer ver a barra andando, rode `npm start` e deixe quieto.

Missões de jogar/transmitir têm três caminhos, escolhidos em `DESKTOP_MODE`:

| Modo | Como burla | Exige |
| --- | --- | --- |
| `api` (padrão) | manda `heartbeat` pela API como se o jogo estivesse aberto | nada |
| `fake` | cria um processo falso com o nome do executável do jogo; o **cliente Discord detecta** e manda os heartbeats reais | Windows + Discord aberto/logado |
| `cdp` | injeta no próprio cliente um `RunningGameStore`/`ApplicationStreamingStore` falso, então o **próprio Discord** reporta o jogo e transmite os heartbeats | cliente aberto/logado |

Como usar o modo confiável (o `npm start` abre o painel; para terminal use `npm run tui`):

```bash
npm start -- --desktop=cdp --relaunch-discord
# ou
npm run tui -- --desktop=cdp --relaunch-discord
# ou ainda, sem flags:
# DESKTOP_MODE=cdp e RELAUNCH_DISCORD=true no .env
```

`--relaunch-discord` fecha e reabre o Discord com `--remote-debugging-port=9222` (o token não
é afetado). Depois disso o bot injeta e retira o spoof sozinho por missão. Sem esse flag, abra
o Discord manualmente com a porta ligada:

```powershell
& "$env:LOCALAPPDATA\Discord\Update.exe" --processStart Discord.exe `
  --process-start-args "--remote-debugging-port=9222"
```

No modo `cdp`, missões de **transmitir** (`STREAM_ON_DESKTOP`) ainda pedem que você entre em um
canal de voz (pode ser sozinho) e inicie uma transmissão de qualquer janela — o spoof só informa
qual jogo está sendo transmitido. No modo `fake`, uma janelinha de console fica aberta enquanto
a missão roda e some no fim.

Se a injeção/heartbeat não render progresso em 3 min, a missão volta para a fila com espera
progressiva (limitada a 30 min). O bot não desiste permanentemente enquanto a missão estiver ativa.

## Configuração (`orbs-farmer/.env`)

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `DISCORD_TOKEN` | — | token da conta (**obrigatório**) |
| `POLL_MS` | `10000` | intervalo entre varreduras |
| `HEARTBEAT_MS` | `20000` | intervalo dos heartbeats |
| `VIDEO_SPEED` | `7` | passo do relógio do vídeo, em segundos |
| `VIDEO_MAX_FUTURE` | `10` | folga máxima aceita pela Discord |
| `CLAIM` | `true` | resgatar recompensas sozinho |
| `CAPTCHA_API_KEY` | — | chave 2Captcha para o hCaptcha do resgate |
| `CAPTCHA_PROVIDER` | `2captcha` | `2captcha` ou `anticaptcha` |
| `CONCURRENCY` | `0` | missões em paralelo (`0` = todas) |
| `DRY_RUN` | `false` | não posta nada |
| `HTTP_TIMEOUT_MS` | `30000` | timeout por requisição |
| `REQUEST_GAP_MS` | `350` | vão mínimo entre requisições da mesma rota |
| `PROXY_URL` | — | proxy opcional (`npm i undici` para habilitar) |
| `STATE_FILE` | `data/state.json` | cooldowns/IDs já tratados |
| `DESKTOP_MODE` | `api` | `api`, `fake`, `cdp` ou `off` |
| `CDP_PORT` | `9222` | porta de depuração usada no modo `cdp` |
| `RELAUNCH_DISCORD` | `false` | reabrir o Discord com CDP sozinho |
| `FAKE_DIR` | `data/fake` | executáveis falsos do modo `fake` |

## Rate limit

A API da Discord limita por rota/bucket e também globalmente. O bot não fica só reagindo ao 429:

- lê `x-ratelimit-limit`, `remaining`, `reset-after` e `bucket` de cada resposta e segura a rota
  até o reset, com um vão mínimo (`REQUEST_GAP_MS`) entre disparos;
- o 429 com `x-ratelimit-global` pausa **todas** as rotas pelo `retry_after`;
- `GET /quests/@me` tem cache curto + *single-flight*: 10 missões esperando a lista geram **uma**
  requisição (testado), com invalidação só quando algo muda de verdade;
- o ciclo de varredura recua sozinho a cada novo 429 (até 5x o `POLL_MS`) e volta ao normal quando
  o limite para;
- vídeos postam em passos de ~7s (não 1/s) e os heartbeats ficam em 20s.

Se ainda houver 429 persistente (conta com muitas missões ao vivo):

1. aumente `POLL_MS` (ex.: `120000`) e `REQUEST_GAP_MS` (ex.: `700`);
2. reduza `CONCURRENCY` para `1`;
3. IP bloqueado por região/proxy: defina `PROXY_URL` (com `npm i undici`);
4. várias contas: rode uma instância por conta (o painel sobe na próxima porta livre), cada uma com
   seu `.token`.

### Captcha no resgate

A Discord exige **hCaptcha** (enterprise/PAT) no `claim-reward`. O bot resolve **no backend**, sem
abrir widget para você:

1. `CAPTCHA_API_KEY` → API v2 do 2Captcha (`createTask`/`getTaskResult`, task
   `HCaptchaTaskProxyless` com `data=rqdata` e `domain=discord.com`);
2. se falhar, `CAPTCHA_MCP_URL` → MCP do 2Captcha (`solve_captcha` + `get_job`);
3. só como último recurso resolve no cliente (widget flutuante).

Modos: `auto` (padrão, nessa ordem), `service` (só API), `mcp`, `client`, `off`.

O `claim-reward` com captcha é executado **dentro do cliente**, com o `X-Super-Properties` real
capturado via CDP — é o formato que a Discord aceita. O servidor devolve `claimed_at` e os
entitlements.

**Limitação atual:** a fila de hCaptcha do 2Captcha para o sitekey da Discord está instável
(ora `ERROR_NO_SLOT_AVAILABLE`, ora `ERROR_CAPTCHA_UNSOLVABLE`, ora token recusado com
`invalid-response`). O bot repete cada etapa 3x e espaça os resgates por `CLAIM_GAP_MS` (15s)
para reduzir novos captchas. Quando o cliente está com o cookie de acessibilidade do hCaptcha,
o fallback local costuma passar sem imagem.

O `platform` do resgate é lido do próprio prêmio (`platforms`): vídeo no celular usa `0`, desktop
usa `4`. Os resgates são espaçados por `CLAIM_GAP_MS` (15s) para reduzir novos captchas.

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
