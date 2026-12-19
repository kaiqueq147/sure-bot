---
name: importar-casa
description: Integra uma casa de apostas nova ao sure-bot (Hero Sures). Identifica a plataforma do site (Betby, evoxgames, Altenar, LSports, Solutiplay, 4casters ou plataforma própria), acha a API pública de odds, liga a casa no motor de sure, nas promoções e nas Super Odds, e coloca ícone, cor e config. Use sempre que o usuário mandar o link de uma casa ou site de apostas e pedir para "analisar", "implementar a API", "adicionar", "colocar no painel" ou "integrar", mesmo sem dizer "casa" ou "API".
---

# Importar casa nova

O objetivo é ter odds reais da casa no store, cruzando com as outras casas no motor de sure,
com o mínimo de código novo. A maioria das casas brasileiras é white-label de uma plataforma
que já integramos. O caminho mais rápido quase sempre é descobrir qual é e entrar só com config.

## 1. Reconhecer a plataforma

Rode o detector. Ele baixa a home e a página de esportes, procura as impressões digitais das
plataformas conhecidas e lista os hosts que parecem API. Se a casa for Betby, ele também busca
o brand_id e testa o feed, a Múltipla do dia e as Super Odds.

```bash
node .claude/skills/importar-casa/scripts/detectar.mjs https://casa.com [/rota-de-esportes]
```

Leia a saída junto com [references/plataformas.md](references/plataformas.md), que traz cada
plataforma, os endpoints, as armadilhas e a fonte que serve de molde.

Agregadores de cassino como invisiblesport, metagrator e evoxgames aparecem em quase todo site.
O que importa é o sportsbook que a página de esportes **de fato mostra**. Um preconnect no HTML
ou um endpoint que responde 200 não provam isso: um cassino evoxgames responde por vários
sportsbooks ao mesmo tempo, e só o `/api/site-config` diz qual deles aparece. O detector lê esse
endpoint e mostra a linha "SPORTSBOOK DA /sports". Confie nela.

Antes de criar uma casa nova, compare as odds com as casas que já temos. Plataformas
white-label costumam servir as mesmas odds em vários sites; o Altenar, por exemplo, é idêntico
em todos. Nesse caso o site novo é só mais um link de uma casa existente, não uma casa nova:
uma casa duplicada repete a mesma sure em vários cards e nunca forma sure consigo mesma.

Se o site responder 403 ou 503, ou mostrar "Um momento…", isso vem da fingerprint TLS do
`fetch`/`curl` e não prova que o site bloqueia. Siga a skill `cloudflare-access` com impit antes
de concluir qualquer coisa. Captcha ou Turnstile se resolvem com `captcha-2captcha`. Em
produção não há navegador; Playwright é o último recurso.

**Teste do servidor logo no começo.** O deploy sai por Amsterdã (Railway), não do Brasil. Um
site que abre na sua máquina pode devolver 403 lá. Antes de escrever a fonte, rode a sonda de
[references/checklist.md](references/checklist.md#sonda-no-railway) contra a rota da API.
Uma página "Restriction / not available in your country" (`/static/restricted.html`) é bloqueio
por país, não WAF. Nesse caso, procure um domínio irmão da marca (o site de outro país, o
`.cl`, o `.com`) que sirva as mesmas odds e abra de qualquer lugar, e compare os ids e os preços.
Veja "Bloqueio por país" em plataformas.md.

## 2. Escolher o caminho

- **Plataforma conhecida:** reaproveite a fonte dela com uma config nova. Não copie a fonte. Se
  algo da plataforma está preso a uma casa (por exemplo, o bloco de Super Odds só do Bingo em
  Casa), generalize para uma lista, como `betbyBoostBooks` em `src/index.ts`.
- **Plataforma nova:** escreva `src/sources/<id>.ts` usando como molde a fonte mais parecida
  (veja a tabela em plataformas.md) e um teste do parser com um JSON real reduzido. Mantenha o
  formato das outras fontes: um docblock com os endpoints no topo, uma requisição por vez,
  `retryAfter` no 429 e `reset()` no 403.

**Performance (obrigatório, regra do usuário).** Toda casa nova ou alterada segue o padrão da
skill `otimizar-sure-bot` (seção 2). O servidor é um processo só: uma fonte que segura o event
loop atrasa o painel, a API, o bot e o alerta do Discord. Na fonte, isso quer dizer:

- **JSON grande:** resposta de ~1 MB ou mais por `fetch` comum vai pelo `JsonFetchWorker`, com
  `keep` só nos campos usados. Com impit, o parse fica no thread principal: tire o que não usa
  logo depois.
- **Laço longo:** normalizar milhares de eventos leva `await breathe()` (`breather()` de
  `src/core/workQueue.ts`). Moldes: `discover` (polymarket.ts) e `loadSnapshot` (betby.ts).
- **Snapshot:** monte num `Map` local e troque de uma vez.
- **Preço igual não vira upsert:** renove só o `updatedAt` do quote que já está no store (molde:
  `touch` em betby.ts). Cada `upsert` acorda os motores das casas envolvidas, o 3 vias, o boost, o
  histórico e a saúde.
- **WebSocket:** junte as mensagens da mesma volta e gere um quote por mercado (`pendingMarkets`
  em polymarket.ts).
- **Busca dentro de laço:** sem `find` ou `filter` numa lista grande; monte um índice em `Map`
  antes do laço.
- **Trabalho de motor ou varredura nova:** vai pela fila, com rótulo (`queueWork`).

Antes de editar, rode `git status`. Outros agentes mexem neste repo em outras abas.

## 3. Ligar a casa

Siga [references/checklist.md](references/checklist.md). Ali estão todos os arquivos que
mudam (servidor, painel, ícone e cor) e o script de verificação. O `tsc` acusa o `BookId` novo
que faltar nos `Record<BookId,…>`; as listas do painel (`public/app.js` e `public/admin.js`)
precisam ser lembradas à mão.

Ligue tudo o que a casa oferece sem login: odds ao vivo e pré-jogo, promoções e Super Odds.
Se uma parte estiver vazia hoje (a marca não publica nenhuma oferta), deixe-a ligada e diga isso
no relatório. Ela começa a aparecer quando a casa publicar.

## 4. Provar que funciona

A casa só está pronta quando a fonte real rodou contra o site e encheu o store, além de
`tsc`, `node --check` e `npm test` limpos. Use números para isso: quantas odds, quais
modalidades, a latência e se houve bloqueio. Teste de unidade sozinho não prova que a API
responde a partir do servidor. Rode a fonte também **dentro do Railway** (sonda do checklist,
com `dist/`), porque o IP de lá é outro.

A performance também entra na prova:

- **Antes de subir:** o teste local da fonte mede o atraso do event loop (passo 4c do checklist).
  Com a fonte rodando sozinha, o máximo fica abaixo de ~50 ms. Acima disso, ache o trecho e
  fatie.
- **Depois do deploy:** rode o `perf.js` da `otimizar-sure-bot` por 90 s e compare com a
  referência de lá. Filtre `tarefa lenta` no log e veja os rótulos `repareamento <id>×…`. Se piorou
  a referência, conserte antes de dar a casa por pronta.

## 5. Relatar e subir

Conte ao usuário, em português e em poucas linhas:

- que plataforma é;
- de onde vêm as odds;
- o que entrou e com quantas odds;
- o que ficou vazio e por quê;
- o custo no servidor: o máximo do event loop no teste local e o `perf.js` depois do deploy.

Suba sem perguntar depois de tudo validado (regra do usuário, salvo se ele mandar esperar):
siga o final do checklist, com add arquivo por arquivo, push em `railway-origin main` e
`origin main`, acompanhamento do deploy e conferência nos logs.

## 6. Melhorar esta skill (obrigatório)

Ao terminar, sempre acrescente aqui o que esta casa ensinou, para a próxima sair mais rápida:
plataforma nova (linha na tabela e seção em plataformas.md com endpoints, ids de mercado e
armadilhas), impressão digital nova em `scripts/detectar.mjs`, passo do checklist que faltou,
comando que você teve de descobrir na hora. Suba a skill junto com a casa.
