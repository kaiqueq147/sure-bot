# API live do CyberScore

> Levantado e testado em 10/12/2026.

## Visão geral

O CyberScore (cyberscore.live) expõe placar ao vivo de eSports por uma API REST e um socket Socket.IO. Os dois funcionam por HTTP puro, sem navegador. Os testes rodaram a partir de um IP de datacenter, sem proxy.

| Peça | Host | Formato da resposta |
| --- | --- | --- |
| REST | `https://api.cyberscore.live/api/v1/` | binário cifrado (AES-256-GCM) com MessagePack dentro |
| Live | `https://ws.cyberscore.live/socket.io/` (Socket.IO v4, Engine.IO 4) | frames de texto + anexos binários cifrados do mesmo jeito |
| Imagens | `https://media.cyberscore.live/static/...` | arquivos públicos (webp) |
| Site (HTML) | `https://cyberscore.live/` | não usar: tem JS challenge do Cloudflare |

Para consumir a API há três requisitos, nesta ordem:

1. Fingerprint TLS/HTTP2 de navegador real: no Node, a lib `impit`; em Python, `curl_cffi`.
2. Cabeçalhos `Origin: https://cyberscore.live` e `Referer: https://cyberscore.live/` em toda requisição.
3. Decifrar o corpo com AES-256-GCM e decodificar o resultado como MessagePack.

Não há autenticação, token nem cookie. O jogo principal coberto é Dota 2 (campos `radiant`/`dire`, `roshan_phase`, `networth`).

## Acesso pelo Cloudflare

O bloqueio da API depende do fingerprint e dos cabeçalhos, não do IP. Resultado de cada combinação testada:

| Cliente | Origin/Referer | Resultado |
| --- | --- | --- |
| `curl` / `fetch` do Node | qualquer | 403 "Just a moment..." (fingerprint TLS/JA3) |
| `impit` (perfil chrome) | ausentes | 403 "Sorry, you have been blocked" (regra WAF) |
| `impit` (perfil chrome) | presentes | 200 `application/octet-stream` |

Mande estes cabeçalhos em toda chamada REST e no socket:

```
Origin: https://cyberscore.live
Referer: https://cyberscore.live/
Accept: application/json, text/plain, */*   (REST)  |  */*  (socket)
Accept-Language: en-US,en;q=0.9
```

O User-Agent e os `sec-ch-ua` vêm do perfil do impit. Não os sobrescreva com valores de outro navegador, senão o fingerprint fica incoerente.

Para criar o cliente no Node:

```ts
import { Impit } from "impit";
const http = new Impit({ browser: "chrome", timeout: 30_000, proxyUrl: process.env.HTTP_PROXY_URL });
```

Em Python, o equivalente é `curl_cffi.requests.Session(impersonate="chrome")`.

Regras de produção:

- Mantenha uma sessão por processo e espace as chamadas REST em pelo menos 500 ms.
- Em 403, descarte a sessão e crie outra. Em 429, respeite `Retry-After`.
- Se o IP do servidor for barrado, configure em `HTTP_PROXY_URL` um proxy residencial ou móvel, sticky.
- Ao relatar uma falha, anexe status, `cf-ray`, o trecho inicial do corpo e o IP de saída.
- Não tente abrir o HTML do site: a API não precisa do desafio JS.

## Decifragem do payload

Todo corpo REST e todo anexo binário do socket usam AES-256-GCM com chave fixa, e o texto claro é MessagePack. Como o IV é aleatório, o tamanho e os bytes mudam a cada chamada, mesmo para o mesmo recurso.

| Item | Valor |
| --- | --- |
| Algoritmo | AES-256-GCM, sem AAD |
| Chave | SHA-256 (32 bytes) da string UTF-8 `XUzL6iBNudOym/VpkheC6w2Re52+0TMlZgeL4tMQIEU=` |
| Layout | `IV (12 bytes)` + `ciphertext` + `tag (16 bytes)` |
| Tamanho mínimo | 28 bytes |
| Texto claro | MessagePack (mapas com chave string) |
| Onde a chave mora | bundle Next.js do site, em `_next/static/chunks/*.js`, junto de `crypto.subtle.digest("SHA-256"` |

A chave é o hash SHA-256 da string. Não use a string direto como chave, nem a decodifique como base64.

Node (`@msgpack/msgpack`):

```ts
import { createHash, createDecipheriv } from "node:crypto";
import { decode } from "@msgpack/msgpack";

const KEY = createHash("sha256").update("XUzL6iBNudOym/VpkheC6w2Re52+0TMlZgeL4tMQIEU=").digest();

export function decodeCyberscore(b: Buffer): unknown {
  const d = createDecipheriv("aes-256-gcm", KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return decode(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]));
}
```

Python (`cryptography` + `msgpack`), testado no mesmo payload:

```python
import hashlib, msgpack
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

KEY = hashlib.sha256(b"XUzL6iBNudOym/VpkheC6w2Re52+0TMlZgeL4tMQIEU=").digest()

def decode_cyberscore(buf: bytes):
    # AESGCM.decrypt espera ciphertext||tag, que é exatamente buf[12:]
    plain = AESGCM(KEY).decrypt(buf[:12], buf[12:], None)
    return msgpack.unpackb(plain, raw=False, strict_map_key=False)
```

Se a decifragem falhar com "Unsupported state or unable to authenticate data" (Node) ou `InvalidTag` (Python), o site trocou a chave. Veja [Erros e manutenção](#erros-e-manutenção).

## Endpoints REST

Todos são `GET` em `https://api.cyberscore.live/api/v1/` e respondem no formato cifrado acima. O site sempre manda `tz`, o fuso em minutos (`-180` = horário de Brasília).

| Endpoint | Parâmetros | Retorno |
| --- | --- | --- |
| `matches/` | `limit`, `status`, `tz` | `{ count, rows: Match[] }`, mais recentes primeiro |
| `matches/<id>/` ou `matches/<slug>/` | `return_level`, `tz` | `Match` completo |
| `teams/<teamId>/matches` | `limit`, `page`, `tz` | `{ count, rows: Match[] }` |
| `chat/` | `limit`, `tz` | mensagens do chat do site |

O site usa dois valores de `return_level`: `single__overview` (aba principal) e `single__statistics` (picks e estatísticas).

O filtro `status` aceita um único valor por chamada. Status observados:

| Status | Significado | Ao vivo? |
| --- | --- | --- |
| `waiting` | agendada, ainda não começou | não |
| `draft` | fase de picks e bans | sim |
| `online` | mapa em andamento | sim |
| `pause` | entre mapas ou pausada | sim |
| `ended` | mapa terminou | não |
| `ended_series` | série terminou | não |

Para listar o que está ao vivo, faça três chamadas (`status=draft`, `online` e `pause`) e junte os resultados. Valores como `live`, `finished` e `upcoming` não dão erro, mas devolvem `count: 0`.

Exemplos verificados:

```
GET /api/v1/matches/?status=online&limit=100&tz=-180
GET /api/v1/matches/natus-vincere-vs-team-liquid-195293/?return_level=single__overview&tz=-180
GET /api/v1/matches/195293/
GET /api/v1/teams/6779/matches?limit=8&page=1&tz=-180
```

Uma rota inexistente devolve 404, também cifrado, com `{ statusCode, code, error, message }`. O parâmetro `page` em `matches/` não foi testado.

## Socket ao vivo

O ao vivo é um servidor Socket.IO v4 em `https://ws.cyberscore.live/socket.io/`. Ele é consumido por long-polling HTTP com o mesmo cliente impit, sem precisar de WebSocket com fingerprint. O servidor oferece upgrade para websocket, mas o polling basta.

Base de todas as URLs: `https://ws.cyberscore.live/socket.io/?EIO=4&transport=polling&t=<aleatório>`. Depois do passo 1, acrescente `&sid=<sid>`. Pacotes no mesmo corpo vêm separados pelo caractere `\x1e`.

1. `GET` sem `sid` → `0{"sid":"...","pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}`. Guarde o `sid`.
2. `POST` com corpo `40` (conectar ao namespace `/`) e `Content-Type: text/plain;charset=UTF-8` → `ok`.
3. `GET` → `40{"sid":"..."}` confirma a conexão.
4. `POST` com `42["join","<sala>"]` para cada sala. Vários pacotes podem ir num corpo só, separados por `\x1e`.
5. Laço de `GET`: cada resposta fica pendurada até chegar um evento ou um ping.
    - `2` é ping: responda com um `POST` de corpo `3`.
    - `42["evento",{...}]` é evento em JSON puro.
    - `45N-["evento",{"_placeholder":true,"num":0}]` é evento com N anexos binários. Os próximos N pacotes chegam como `b<base64>`. Decodifique o base64, decifre como na seção anterior e troque cada placeholder pelo anexo de mesmo `num`.
    - `1` (fechar) ou `44` (erro de conexão) exigem reconectar a partir do passo 1.
6. Para sair de uma sala, mande `42["leave","<sala>"]`. Para desconectar, `41`.

Na prática, todos os eventos de partida chegam no formato `45N-`, com o payload cifrado.

| Sala | Conteúdo |
| --- | --- |
| `room__matches_live_list` | atualizações de todas as partidas ao vivo |
| `room__matches_single_<id>` | uma partida, pelo id numérico (ex.: `room__matches_single_195293`) |
| `room__matches_past_list` | partidas recém-encerradas |
| `room__chat` | chat do site |

| Evento | Sala | Quando |
| --- | --- | --- |
| `matches__update-live-item` | live_list | mudança numa partida ao vivo (visto em teste) |
| `matches__add-live-new-item` | live_list | partida entrou ao vivo |
| `matches__delete-live-item` | live_list | partida saiu do ao vivo |
| `matches__add-past-new-item` | past_list | partida encerrada |
| `matches__update-single-item` | single | mudança na partida aberta |
| `matches__add-single-new-item` | single | novo mapa da série |
| `draft_bot__update-live` / `draft_bot__update-prematch` | single | previsão do draft |
| `chat__new-item` / `chat__delete-item` | chat | mensagens |

Os nomes de salas e eventos vêm da configuração no bundle do site. Nos 45 segundos de teste só chegou `matches__update-live-item`; os outros eventos não foram vistos ao vivo.

Reconexão: o site faz até 10 tentativas, com 2 s de atraso base. Depois de reconectar, refaça o `join` de todas as salas, porque o servidor não guarda a sessão anterior.

## Modelo de dados

Cada partida (`Match`) é um mapa. Os mapas de uma série são agrupados por `id_series`, e `best_of_score` guarda o placar da série. Os campos abaixo foram lidos da API em 10/12/2026.

### Campos da lista (`matches/`)

| Campo | Tipo | Observação |
| --- | --- | --- |
| `id`, `slug` | number, string | slug = `time-a-vs-time-b-<id>` |
| `id_series` | string (UUID) | agrupa os mapas da série |
| `id_steam` | number | id da partida no Dota 2 |
| `status` | string | ver tabela de status |
| `best_of`, `best_of_score` | number, [number, number] | formato e placar da série (radiant, dire) |
| `game_map_number` | number | número do mapa na série |
| `game_time` | number (s) | negativo durante o pré-jogo (ex.: -59) |
| `date_start`, `date_end` | ISO string ou null | UTC |
| `score_team_radiant`, `score_team_dire` | number | kills do mapa |
| `winner` | `""`, `"radiant"` ou `"dire"` | vencedor do mapa |
| `is_tech_loss` | boolean | W.O. |
| `team_radiant`, `team_dire` | objeto | `id, name, slug, tag, image` |
| `tournament` | objeto | `id, slug, name, tier, status` |
| `tournament_stage` | string | ex.: `group_stage`, `playoffs` |
| `networth_last` | objeto | último ponto de networth (ver abaixo) |
| `odds` | array | odds das casas parceiras (ver abaixo) |
| `related_matches` | array | outros mapas da série, resumidos |
| `patch` | objeto | `id, name, timestamp` |

### Campos extras do detalhe (`matches/<id>/`)

O detalhe acrescenta `picks`, `bans`, `networth` (série completa), `roshan_phase`, `roshan_state`, `roshan_state_end_seconds`, `towers_state`, `barracks_state`, `ticks_team_radiant`, `ticks_team_dire`, `ticks_game_time`, `achievements`, `video_streams` e `prematch_analysis_match`. Traz também ids externos: `id_wl`, `id_oddin`, `id_fonbet`, `id_bb`.

Nele, `team_radiant`/`team_dire` trazem `win_count`, `lose_count`, `winrate` e `team_players` (jogadores com `role` e `image`). O `tournament` traz `prize`, `location` e `teams_count`.

### Odds

Cada item de `odds` é a cotação de uma casa:

```json
{ "id_source": "thpk:3157396", "partner": "thunderpick", "values": [2.11, 1.68],
  "type": "match_winner", "team_radiant_id": 6779, "link": "" }
```

- Casas vistas: `thunderpick` (`thpk`), `spinbet` (`spnb`), `megapari` (`mgpr`), `bcgame` (`bcgm`), `dexsport` (`dxsp`), `betking` (`btkg`).
- `values` às vezes vem como número e às vezes como string (`"1.68"`). Converta com `Number()`.
- `values[0]` parece ser a odd do time de `team_radiant_id`, mas isso não foi confirmado.
- A mesma casa pode aparecer mais de uma vez, com `id_source` diferentes (provavelmente mapa e série). `type` pode vir vazio.

### Networth

```json
{ "team": "dire", "time": 1537, "value": 17939, "xpm": 0,
  "radiant_score": 16, "dire_score": 36, "win_chance": 0 }
```

`team` é o lado em vantagem, `value` é a diferença de ouro e `time` é o tempo de jogo em segundos.

### Update ao vivo

O payload de `matches__update-live-item` é parcial: só traz os campos que mudaram. Mescle no estado obtido pelo REST, usando o `id`.

```json
{ "id": 195292, "data": { "game_time": 1537, "score_team_dire": 36,
  "networth": [ { "team": "dire", "time": 1537, "value": 17939 } ],
  "team_radiant_id": 43580, "team_dire_id": 43577, "roshan_phase": 1 } }
```

## Implementação de referência

O repositório `sure-bot` já tem um cliente pronto e testado em `src/sources/cyberscore.ts`. Ele depende de `impit` e `@msgpack/msgpack`.

| Export | Função |
| --- | --- |
| `CyberscoreApi` | cliente REST com fila, intervalo mínimo (`minGapMs`, padrão 500 ms), `reset()` automático em 403 e proxy por `HTTP_PROXY_URL` |
| `api.matches({ status, limit, page })` | lista paginada |
| `api.live()` | junta `draft`, `pause` e `online` |
| `api.match(idOuSlug, returnLevel)` | detalhe de uma partida |
| `api.teamMatches(teamId, limit, page)` | partidas de um time |
| `CyberscoreLive` | cliente Socket.IO por long-polling, com ping/pong, anexos binários, reconexão com backoff e re-join das salas |
| `CYBERSCORE_ROOMS`, `CYBERSCORE_EVENTS` | nomes de salas e eventos |
| `decodeCyberscore(buf)` | decifra e decodifica um payload |
| `CyberscoreError` | erro com `status`, `cfRay` e `retryAfter` |

Uso típico:

```ts
import { CyberscoreApi, CyberscoreLive, CYBERSCORE_ROOMS, CYBERSCORE_EVENTS } from "./sources/cyberscore.js";

const api = new CyberscoreApi({ tz: -180 });
const state = new Map((await api.live()).map((m) => [m.id, m]));

const live = new CyberscoreLive();
live.join(CYBERSCORE_ROOMS.liveList);
live.on("event", (name, data) => {
  if (name !== CYBERSCORE_EVENTS.liveUpdate) return;
  const { id, data: patch } = data as { id: number; data: Record<string, unknown> };
  state.set(id, { ...state.get(id)!, ...patch });
});
live.on("disconnect", (reason) => console.warn("socket caiu:", reason));
live.start();
```

Demo que lista as partidas ao vivo e escuta o socket por 45 s:

```
npx tsx scripts/cyberscore-live.ts natus-vincere-vs-team-liquid-195293
```

Saída real do teste (10/12/2026):

```
195292 online Prime Legion 16-33 Project Achilles bo=0,1
195293 pause Natus Vincere 0-0 Team Liquid bo=1,1
[socket conectado]
matches__update-live-item {"id":195292,"data":{"game_time":1537,"score_team_dire":36,...}}
```

## Erros e manutenção

Cada falha conhecida se reconhece pelo status e pelo corpo da resposta.

| Sintoma | Causa | O que fazer |
| --- | --- | --- |
| 403, título "Just a moment..." | cliente sem fingerprint de navegador (`fetch`, `curl`, `requests`) | usar `impit` ou `curl_cffi` |
| 403, "Sorry, you have been blocked" | faltam `Origin`/`Referer` | enviar os dois cabeçalhos |
| 403 mesmo com impit e cabeçalhos | IP barrado | `reset()` da sessão; se persistir, proxy residencial em `HTTP_PROXY_URL` |
| 429 | excesso de chamadas | esperar `Retry-After` e aumentar `minGapMs` |
| decifragem falha (`Unsupported state` / `InvalidTag`) | o site trocou a chave | achar a chave nova (abaixo) |
| 404 cifrado `{ statusCode, code, error, message }` | rota ou id inexistente | conferir o caminho |
| `connect_error` ou `1` no socket | a sessão do Engine.IO expirou | reconectar do passo 1 e refazer os `join` |

Se a chave mudar, para achar a nova:

1. Abra uma página de partida do site num navegador real. O HTML tem JS challenge, mas um Edge ou Chrome comum passa.
2. Nas DevTools, procure nos arquivos `_next/static/chunks/*.js` por `crypto.subtle.digest("SHA-256"`.
3. A string passada para `TextEncoder().encode(...)` nesse trecho é o novo segredo. Atualize a constante `SECRET` em `src/sources/cyberscore.ts`.
4. Na mesma função, confira se o layout continua `iv = slice(0,12)` e `tag = slice(-16)`.

Os nomes de salas e eventos ficam no mesmo bundle, num objeto com `host:"https://ws.cyberscore.live"`, `rooms` e `events`.

### Checklist para o agente

- [ ] Usar `impit` (Node) ou `curl_cffi` (Python); nunca concluir "bloqueado" testando com `curl`.
- [ ] Mandar `Origin` e `Referer` de `cyberscore.live` em toda chamada, REST e socket.
- [ ] Ler o corpo como binário (`arrayBuffer`), nunca como texto, antes de decifrar.
- [ ] Decifrar com AES-256-GCM (chave = SHA-256 do segredo) e decodificar com MessagePack.
- [ ] Considerar ao vivo os status `draft`, `pause` e `online`.
- [ ] Carregar o estado pelo REST e mesclar os updates parciais do socket pelo `id`.
- [ ] Responder `3` a cada ping `2` do socket e refazer os `join` após reconectar.
- [ ] Converter `odds[].values` com `Number()`.
- [ ] Ao relatar uma falha, anexar status, `cf-ray`, trecho do corpo e IP de saída.
