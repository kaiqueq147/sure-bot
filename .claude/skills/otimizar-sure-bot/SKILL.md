---
name: otimizar-sure-bot
description: Padrão de performance do sure-bot (Hero Sures). Mostra como medir em produção sem travar o processo e como escrever fonte, motor e rota sem segurar o event loop. Obrigatório ao adicionar ou alterar uma casa ou fonte (junto com a importar-casa), um motor, uma varredura ou uma rota. Use também quando o painel, a API, o bot ou o alerta do Discord estiverem lentos, e antes de subir mudança que acrescente trabalho pesado (laço grande, JSON grande, WebSocket com muitas mensagens).
---

# Performance do sure-bot

O servidor é um processo Node só. Painel, API, bot e alerta do Discord esperam o que estiver
rodando no event loop. Em 2026-12-18, com o bot entrando, ele vivia ocupado e as rotas levavam de
4 a 17 s. Depois da rodada de otimização (commits `8cf3abd` a `511f9e6`), levam 4 a 50 ms.

**A regra:** nenhum trecho síncrono passa de ~8–10 ms, e nada é refeito se não mudou.

Scripts em `.claude/skills/otimizar-sure-bot/scripts/` (abaixo, `S=` esse caminho). Para perfil
de CPU e alocação, use a skill global `otimizar-node`.

## 1. Medir antes de mexer

| Pergunta | Ferramenta |
|---|---|
| O event loop está travando? O que ocupa a fila? | `$S/no-railway.sh $S/perf.js SECS=90` (lê `/internal/perf`) |
| Quanto o usuário espera, por rota? | `npx railway logs --service hero-sures --http --since <ISO> --until <ISO> -n 5000 --json > http.jsonl` e `node $S/http-latencia.mjs http.jsonl` |
| Alguma tarefa passou de 250 ms? | `npx railway logs --service hero-sures -n 5000 --filter "tarefa lenta"` |
| Onde está o tempo fora da fila? | Perfil de CPU da `otimizar-node` (último recurso, veja Armadilhas) |

O `/internal/perf` traz o atraso do event loop (p50, p90, p99, p99.9, máx), as pausas de GC por
tipo, o tempo da fila por rótulo (`repareamento a×b`, `EV (grupos)`, `avaliação 3 vias`…) e, em
`requests`, todas as rotas (`api <nome>`, `internal <nome>`, `painel: …`) com a parte síncrona
delas.

**Referência** (2026-12-19, janela de 90 s, já otimizado):

- event loop: p50 0,2–0,3 ms · p99 20–25 · p99.9 85–160 · máx 215–375;
- fila ocupada 29–35 s; GC ~4–5% do tempo;
- maiores rótulos: `EV (grupos)` 4–5 s, `EV` 3,5–4,4 s, `grupos 3 vias` 2,6–3,5 s, `varredura 3 vias` ~3 s;
- rotas: `/api/bot` 43–46 ms, `/api/bot-results` 20 ms, `/internal/promos` p50 ~46 ms;
- fonte da 99play sozinha (2026-12-19), com a lista de cada jogo:
  - 1ª varredura: 129 consultas em ~74 s;
  - seguintes: +67 consultas em ~38 s, tudo em espera assíncrona;
  - event loop com máx de 14–18 ms;
- thread principal em ~58% de um núcleo (processo inteiro ~75–85%) e `/health` de dentro do
  container com p50 ~1,5 ms e p99 23–34 ms (`sonda.js` da `otimizar-node`, via
  `~/.claude/skills/otimizar-node/scripts/no-railway.sh hero-sures …/sonda.js SECS=15`).

Mudança que piore esses números não sobe.

## 2. O padrão para código novo

Vale para fonte (casa), motor, varredura e rota. Os moldes são código que já está em produção.

1. **Trabalho pesado vai pela fila.** Motor, varredura e montagem usam `queueWork(tarefa, 'rótulo')`
   (`src/core/workQueue.ts`). A fila roda fatias de `SLICE_MS` (8 ms) e atende a rede entre uma e
   outra. O rótulo aparece no `/internal/perf` e no aviso de tarefa lenta. Timers que vencem juntos
   rodam na mesma volta: nada pesado direto num `setInterval`.
2. **Montagem grande em etapas.** Para milhares de itens, use um gerador com `yield` a cada ~1000
   itens, dirigido em fatias pela fila. Enquanto monta, vale o resultado anterior; no fim, troca
   tudo de uma vez. Moldes: `groupSteps`/`groupsUntil` (ValueScanner), `rematchStep`/`rematchSteps`
   e `derivedSteps` (ArbitrageEngine), `buildInSlices`/`sweepStep` (ThreeWayEngine).
3. **Laço longo em função async de fonte.** Normalizar milhares de eventos ou sincronizar um
   snapshot usa `const breathe = breather();` e `await breathe();` dentro do laço. Custa zero até
   passar de 8 ms. Moldes: `discover` (polymarket.ts), `loadSnapshot` (betby.ts). Snapshot é
   montado num `Map` local e trocado de uma vez.
4. **JSON grande (≥ ~1 MB) por `fetch` comum.** Use `JsonFetchWorker` com `keep` só nos campos
   usados (`src/core/jsonFetch.ts`; molde: `fetchPage` e `GAMMA_FIELDS` em polymarket.ts). O parse
   de 10–17 MB levava ~250 ms no thread principal. Fonte que precisa de impit faz o parse no
   thread principal: tire o que não usa logo e normalize com `breathe()`.
5. **WebSocket com muitas mensagens.** Junte o que chegou na mesma volta: marque o mercado como
   pendente e gere um quote por mercado num `setImmediate` (molde: `onMessage` e `pendingMarkets`
   em polymarket.ts, ~1.900 mensagens/s). Assine em pedaços com ritmo e recue no 1013
   (`subscribe` e `pumpSubscriptions`).
6. **Sem busca linear dentro de laço.** `find`, `filter` ou `some` numa lista grande para cada item
   viram um índice em `Map` montado antes do laço. O `/internal/promos` era quadrático e custava
   0,1–0,3 s a cada 20 s.
7. **Não refazer o que não mudou.**
   - Use versões (`anchorVersion`/`keysVersion` da OddsStore) e cache por identidade.
   - Mantenha o mesmo array se o resultado é igual (`samePairsSteps`).
   - Reaproveite o objeto igual (`samePair`). Objeto recriado a cada ciclo e mantido por segundos
     é lixo de vida média, o tipo mais caro para o GC.
8. **Upsert só do que mudou.** Cada `store.upsert` acorda os motores das casas envolvidas, o 3
   vias, o boost, o histórico e a saúde; o EV varre por relógio. A fonte manda o mercado que mudou,
   não a lista inteira a cada volta.
9. **Rotas.**
   - A API já é medida (`timed` em server.ts) e a resposta sai comprimida (`sendBody`, brotli fora
     do thread).
   - Rota síncrona pesada usa cache por versão ou é fatiada.
   - Nada de montar envio por cliente quando não há cliente: o envio de 2 s sai cedo sem painel.

## 3. Provar que o resultado não mudou

- `npx tsc --noEmit -p .` e os testes: `npm test`, ou a lista do `package.json` (outros agentes
  deixam o `package.json` modificado: use `git show :package.json`).
- **Pareamento, grupos ou motores:** compare com dados reais de produção. Os 91 motores, os grupos
  do EV e os de 3 vias têm de sair iguais.

  ```bash
  $S/baixar-dump.sh "$TEMP/quotes.json.gz"     # rota /internal/quotes (~0,2 s de event loop: uso manual)
  git worktree add _tmp-antes HEAD             # versão de antes; _tmp* está no .gitignore
  npx tsx $S/comparar-motores.mts "$(cygpath -m "$TEMP")/quotes.json.gz" _tmp-antes .
  git worktree remove --force _tmp-antes
  ```

- **Fonte (casa):** rode a fonte real como na importar-casa (seção 4, passos 4 e 4c do
  checklist). Compare antes e depois as contagens (odds, modalidades, latência) e o atraso do
  event loop com a fonte sozinha: o máximo fica abaixo de ~50 ms. Para o "antes" de uma casa que
  já existe, rode o mesmo script no `_tmp-antes`.

## 4. Depois do deploy

1. Espere ~3 min. A Polymarket assina 31 mil tokens em ~35 s e os motores repareiam tudo.
2. Rode `perf.js` por 90 s e compare com a referência.
3. Filtre `tarefa lenta` no log e rode `http-latencia.mjs` no intervalo.
4. Relate com números de antes e depois.

## Armadilhas já vistas

- **Inspector em produção:**
  - Nunca use `Runtime.queryObjects`, heap snapshot, `import()` ou expressão que devolva promessa.
    Já congelaram o processo por 8 s e o derrubaram 3 vezes.
  - `Profiler.start` congela ~1,1 s (registra todo o código): ele aparece como
    `tarefa lenta: varredura 3 vias 1110 ms`.
  - A 1ª amostra do perfil é a partida do profiler.
  - O observer de GC não vê a varredura e a marcação pós-GC grande. Restam pausas de ~300 ms, ~2
    a cada 90 s, com heap de ~1,5 GB.
- **Container:** 8 vCPU sem estrangulamento (`/sys/fs/cgroup/cpu.stat`). `NODE_OPTIONS` do
  Dockerfile já tem `--max-semi-space-size=64`. O WS da Polymarket manda ~1.900 mensagens/s, a
  maior com 0,22 MB.
- **Ruído:** Cloudbet com 403 é bloqueio de região (o servidor sai por Amsterdã), esperado.
- **Custo escondido das Promoções:** toda aumentada aberta de um site do bot entra no modelo dele.
  São até 60 análises a cada 2 min, cada uma refeita a cada 20 min, com consultas ao Sofascore
  pelo captcha. Conte esse custo antes de pôr centenas de itens novos nas Promoções; por isso a
  99play traz das listas de cada jogo só as Golden, não as turbinadas. A lista em si é barata:
  ~500 itens dão 265 KB, e a assinatura do `onPromos` leva 0,95 ms (1,9 ms com 1000).
- **Fonte com espera longa:** o `stop()` precisa acordar a espera entre varreduras (`nap` na
  `Play99BoostSource`). Sem isso, o teste com servidor local fica preso o intervalo inteiro: o
  `play99.test.ts` levava 60 s, e a suíte nunca baixava de 1 min.
- **Betby (2026-12-23):** o feed v5 é uma corrente com resposta segurada pelo servidor; duas casas dão ~10
  upserts/s (eram ~21 com a v4) e event loop máx de 14 ms, com o snapshot de 2 MB só a cada 15 min.
- **Scripts pelo ssh:**
  - No Windows o `npx` passa pelo `cmd.exe`, que corta a linha em ~8 KB ("Linha de comando muito
    longa"). O `no-railway.sh` sobe em pedaços o que passa de ~6 KB de base64.
  - O ssh às vezes corta uma saída grande no meio. O `baixar-dump.sh` confere o gzip e tenta de
    novo.
  - Cada dump (`/internal/quotes`, ~24 MB de JSON) segura o event loop ~160 ms.
- **Próximos candidatos (não feitos):**
  - montar os grupos do EV e do 3 vias de forma incremental (hoje refazem tudo a cada ~2–3 s,
    ~9% do thread principal);
  - reduzir o heap para encurtar as pausas pós-GC.

Ao terminar uma tarefa com esta skill, acrescente aqui o que aprendeu (número novo de referência,
armadilha, molde) e suba junto com o trabalho.
