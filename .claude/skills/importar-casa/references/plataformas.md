# Plataformas que o sure-bot já integra

Antes de escrever uma fonte nova, confira se a casa é mais uma cópia de uma destas. Os sites de
apostas brasileiros são quase todos white-label: muda o domínio, a marca e um id, mas a API é a mesma.

| Plataforma | Como reconhecer | Fonte | Casas | Esforço |
|---|---|---|---|---|
| Betby | `sptpub.com`, `bt-renderer.min.js`, `?bt-path=` | `src/sources/betby.ts` | Duel, Bingo em Casa | só config |
| evoxgames (cassino Next.js) | `api.evoxgames.com`, `api.koraigaming.com` | depende do `site-config` (abaixo) | BR365, Trunfo, Velvet Spin, Betarobet | ver abaixo |
| Altenar | `biahosted.com`, `integration=…` | `src/sources/altenar.ts` (odds) e `play99Boosts.ts` (aumentadas) | BR365, Trunfo, 99play, Velvet Spin, Betarobet, Betou | só acrescentar o site |
| Bluestuff/LSports | iframe `bluestufftech.com` | `src/sources/spartans.ts` | Spartans | config, se for outra marca |
| 4casters | `api.4casters.io` | `src/sources/golazo.ts` | Golazo | config |
| Solutiplay (Next.js) | `/api/esportes`, `/api/aovivo`, `/api/esportes/superodds` | `src/sources/oddsturbo.ts` | OddsTurbo | quase só config |
| Apexium (broker) | `/config.js` com `__APEXIUM_CONFIG__`, API `user-api.<domínio>/public/trade/*` | `src/sources/apexium.ts` | Apexium | config, se for outra marca |
| Kalshi (bolsa EUA) | `api.elections.kalshi.com/trade-api/v2`, pública sem chave; o site barra robô (Vercel 429), a API não | `src/sources/kalshi.ts` | Kalshi | config (séries por `SERIES_RE`) |
| iolite / EVA (própria, Cloudflare) | `/static/iolite/`, imagens `evaplatform.tech`, API `/api/v1/lineup/events/<Esporte>/ordered?SegmentFilterId=live\|all` (impit passa) | `src/sources/jugabet.ts` | Jugabet | config, se for outra marca. Só o mercado principal tem preço por HTTP; o resto vem pelo websocket Centrifugo |
| Pimba (própria, Vue + CloudFront) | `/api/sportsbook/public/v2/`, `/api/cms/api/v1/`, tema em `cloudfront.net/theme/ver/…/partners/<marca>/`; páginas com 202 do AWS WAF | `src/sources/pimba.ts` | Pimba | config, se for outra marca (`siteUrl`) |
| Própria | nenhuma das acima | fonte nova | Chute da Sorte, fut365, Cloudbet, Stake, Thunderpick, Polymarket | fonte nova + teste |

## evoxgames: pergunte ao site qual sportsbook ele mostra

Os cassinos evoxgames têm config de vários sportsbooks ao mesmo tempo, e quase todos os
endpoints respondem 200. **Só o `site-config` diz qual deles a `/sports` mostra.**

```
GET https://api.evoxgames.com/api/site-config     (com Origin: https://<site>)
```

O frontend usa o primeiro preenchido nesta ordem: `api365`, `altenar`, `gr8`,
`sportsbook.provider === "betconstruct"` e, por último, o padrão (o widget da Metagrator, que
embute a Betby). O detector já faz essa leitura.

**Armadilha (14/12/2026):** a Velvet Spin entrou pela Betby porque `GET /sportsbook/betby`
respondia com um brand, e o preconnect `sptpub.com` aparecia no HTML. Mas o `site-config`
apontava para o Altenar, e o site não mostrava a Betby. Nem o preconnect nem um endpoint
respondendo provam o que o site exibe: o `site-config` prova.

Quando a resposta é Metagrator/Betby, o brand sai de
`POST https://bo.metagrator.com/api/v1/sportsbook/init` (cabeçalho `x-token` e body
`{platformId}` vindos de `GET /sportsbook/config`). A resposta traz um HTML com
`brand_id:'…'`.

## Altenar: uma casa para todos os sites

As odds do Altenar são **idênticas em todas as integrações**. Comparamos 7.600 odds entre
`24games1` (99play), `24games2` (BR365, Trunfo), `apuesterapido4` (Velvet Spin, Betarobet) e
`apuesterapido5` (Betou), e nenhuma diferia. Por isso o Altenar é uma casa só (`altenar`), e o card mostra o botão
"Abrir em" com o jogo em cada site, porque o caminho `/sports#/sport/../event/<id>` é o mesmo
em todos.

Um site Altenar novo entra em duas partes:

1. **Odds:** não vira uma casa nova. Acrescente o site em `ALTENAR_SITES`, em `public/app.js`, e
   confira que `<site>/sports#/event/<id>` abre o jogo.
2. **Super Odds:** ficam **separadas por site**, por decisão do usuário. Cada site tem a própria
   conta, então a mesma oferta pode ser pega em cada um. Crie uma casa só de aumentadas, como a
   99play, a BR365, a Trunfo, a Velvet Spin e a Betarobet. Para isso, acrescente uma linha
   `altenarBoostSite(...)` em `src/config.ts` e o id no laço de Super Odds de `src/index.ts`,
   além do id, nome, cor e ícone (checklist).
   - As ofertas são **por integração**: sites com a mesma integração têm as mesmas ofertas, mas
     cada um com o seu link.
   - A lista de promoções do site fica em `/sports-native-api/api/v2/promotions?integration=<x>`.
     Se o site der 404 nessa rota (a Trunfo dá), use a URL absoluta de outro site com a mesma
     integração.
   - Essa lista vem **cortada**. A da 99play traz 100 itens de ~20 jogos, quase tudo "Odds
     Turbinadas", e deixa de fora as Golden Boost dos outros jogos. Essas são as de odd 1,50 com
     limite de 2000 apostas, que esgotam em horas. O próprio site lê duas rotas para completar:
     - o mapa `…/promotions/boosts`, no formato { id do jogo: maior aumento em % };
     - a lista de cada jogo, `…/promotions?integration=<x>&eventId=<id>`.

     A opção `eventPromotions` (`<PREFIXO>_EVENT_PROMOTIONS`) faz a fonte ler essas listas e
     trazer só as especiais (Golden ou com limite). Está ligada só na 99play: a BR365 já põe as
     Golden primeiro e a Betou não tem nenhuma.
   - As Golden são **por integração**: a do Milan x Como existia só na `24games1`. Antes de dizer
     que a casa "não tem" uma aumentada, compare a lista principal com a lista do jogo.

- API: `https://sb2frontend-altenar2.biahosted.com/api/widget/<Método>`, com impit e sem login.
  Os métodos são `GetLiveOverview?sportId=0` (que esportes estão ao vivo), `GetLivenow?sportId=<n>`
  (com `sportId=0` volta vazio) e `GetUpcoming?sportId=<n>&eventCount=0`.
- Mercados: ids do Sportradar, iguais aos da Betby, com três diferenças: o vencedor de 2 vias
  e o empate anula usam as seleções 1/3; o vencedor de eSports é o 30001; e a linha vem em `sv`
  ("+15.5", sempre do time da casa).
- Esportes: 66 futebol, 67 basquete, 68 tênis, 75 NFL, 76 beisebol e 84 MMA. Os eSports são o
  145 (a categoria diz o jogo: 1534 CS, 1532 Valorant, 1533 Dota 2). O 146 é E-Football virtual
  e fica de fora.

## Betby

Um cassino que embute o sportsbook da Betby entra **só com config**. A `BetbySource` já faz o
resto: snapshot e deltas, mercados Sportradar, links `?bt-path=` e a Múltipla do dia. Para as Super
Odds, `BetbyBoostSource` lê os banners.

- **brand_id**
  - Nas casas evoxgames: `GET https://api.evoxgames.com/sportsbook/betby` com
    `Origin: https://<site>`. A resposta traz `data.brand_id` e `library_url`.
  - Nas outras: procure `brand_id` no HTML ou no bundle, ou o parâmetro `brand_id` nas
    chamadas do `bt-renderer`.
- **Feed de odds:** `https://api-a-c7818b61-600.sptpub.com/api/v5/{live|prematch}/brand/<brand>/en/0`.
  O host é o mesmo para todas as marcas vistas até hoje. Se der 404, procure o `api-a-…`
  certo dentro do `library_url`.
  - É uma corrente: cada resposta traz a `version` da próxima (`0` → snapshot → delta → delta…), e na
    ponta o servidor segura a resposta. Falhou, repita a mesma `version`; veio vazia, recomece do `0`.
  - **Armadilha (23/12/2026):** a v4 com `version + Date.now()` ainda dá 200, mas entrega deltas com mais
    de um minuto de atraso: ~60% das linhas ao vivo erradas contra a consulta do jogo. Status 200 e odds
    plausíveis não provam nada: compare com a consulta do jogo. O protocolo de verdade está no widget
    (`https://ui.invisiblesport.com/static/js/App.<hash>.chunk.js`, busque `start polling`).
- **Todos os mercados de um jogo:** `…/api/v4/{live|prematch}/brand/<brand>/event/en/<id>` (na v5 dá 403). O
  snapshot só traz de 3 a 6 mercados por jogo; os deltas trazem qualquer mercado que mudou.
  - Limite por IP de ~150 consultas em ~5 min (503 com cabeçalho `bb-rsn: rl-oth`); o feed não é afetado. A
    fonte faz uma a cada 3 s, dividida entre as casas do mesmo host, então encher tudo leva ~25 min.
  - Nomes e seleções dos mercados: `…/api/v3/descriptions/brand/<brand>/markets/en`.
- **Múltipla do dia:** `https://api-j-c7818b61-624.sptpub.com/api/v1/promo/widget/<brand>/pt-BR`.
  A resposta `{}` significa que a marca não publica nenhuma.
- **Super Odds:** `…/api/v2/promo/banners/brand/<brand>/pt-BR`, nos itens com `view: "boosted_odds"`.
  Cada item traz `details.event_id/market_id/outcome_id/multiplier`, resolvidos contra o snapshot.
  Para ligar uma casa, inclua a config dela em `betbyBoostBooks` no `src/index.ts`.
- **Link do jogo:** `<site><sportsPath>?bt-path=/<sport>/<categoria>/<torneio>/<slug>`. O
  `sportsPath` é a rota onde o widget abre (`/sports`, `/pt-BR/sportsbook`...). Confirme que ela
  dá 200.
- Os ids de esporte da Betby ficam em `BETBY_SPORT_IDS` e `BETBY_TRADITIONAL_SPORT_IDS`.

## Altenar

O widget consome `sb2frontend-altenar2.biahosted.com/api/widget/<Método>?integration=<id>`. O
Cloudflare recusa chamadas feitas fora do navegador, por isso as consultas saem da aba da casa no
navegador compartilhado. Uma casa nova da Altenar precisa só do seu `integration`, que aparece
nas URLs do widget no DevTools.

**Histórico da conta (apostas feitas à mão):** o bot lê a aba Apostas da casa em
`<sb2bethistory-gateway>/WidgetReports/widgetBetHistory` (POST, token do widget): corpo com
`dateFrom`, `dateTo`, `liveOnly:false`, `pageNumber` (começa em 1), `pageSize` e `statuses`. A casa só aceita
`pageSize` 10 (acima disso volta vazio, sem erro) e sem `statuses` dá 400. Status fechados: 1, 11, 19 (green),
2, 12 (red), 8, 18, 21 (anulada), 4, 14 (cashout); 0 é aberta. O detalhe (`WidgetGetBetDetails`) traz mercado,
seleção, placar e horário. Os bilhetes novos entram em Resultados como `manual:<bilhete>` (`syncHistory`).

## Apexium (broker de bolsas)

Não tem odds próprias: roteia para Pinnacle, Betfair, Polymarket, sx.bet, sharp.ag e outras. A
fonte pega a melhor odd de cada seleção entre elas, só no nível do livro que cobre
`APEXIUM_MIN_STAKE` (um topo de US$ 1 na Betfair não vira sure). O catálogo `/public/trade/markets`
traduz `outcomeId` em tipo, período e linha, e o `handicap` é sempre a linha do time 1. O visitante
leva 429 depois de ~18 chamadas em rajada, e `/odds` aceita no máximo 100 `fixtureIds`.

**Armadilha do Git Bash:** um argumento como `/public/trade/x` vira `C:/Program Files/Git/public/...`
e o impit acusa "dns error". Rode as sondas com `MSYS_NO_PATHCONV=1`.

## Plataforma própria

1. Ache a API JSON antes de raspar HTML. Num site Next.js, procure `/api/` nos chunks
   `_next/static/chunks/app/**/page-*.js` e no payload RSC. Se nada aparecer, use a skill
   `cloudflare-endpoint-recon`.
2. Teste cada rota com impit, que imita a fingerprint de um navegador real. Um 403 no `fetch`
   não prova bloqueio.
3. Use `src/sources/oddsturbo.ts` como molde para casas Next.js com rotas `/api/*` simples, e
   `src/sources/spartans.ts` para casas cuja API exige cabeçalhos embutidos no bundle.
4. Nos mercados, guarde só os de 2 vias com linha conhecida, mais o 1X2 no futebol. A linha
   de handicap segue a convenção de `src/core/markets.ts` (`marketKey`), sempre vista pelo
   time A.

## iolite / EVA (Jugabet)

Plataforma própria, com Cloudflare na frente; o impit (`chrome131`) passa sem login, em 150 a 450 ms.
Fonte: `src/sources/jugabet.ts`. Outra marca da mesma plataforma entra só com `siteUrl`/`apiUrl`.

- Lista: `GET /api/v1/lineup/events/<Esporte>/ordered?SegmentFilterId=live` (ao vivo) ou com
  qualquer outro valor, como `all` (pré-jogo, 60 por página, `count` e `nextPageToken`; a página
  seguinte vai em `&NextPageToken=`). Cabeçalhos: `origin`, `referer` e `accept: json`.
- Esportes: `Football`, `Basketball`, `Tennis`, `Baseball`, `AmericanFootball`, `MMA`, `Boxing`,
  `CyberSport` (o jogo vem em `category.name`, ex. "Counter-Strike").
- Cada jogo traz só o mercado principal. Id do mercado `<jogo>_<tipo>_<período>_…`: período `0` =
  jogo inteiro (ao vivo o principal às vezes é de um set ou mapa; no futebol americano, do 1º
  quarto). Tipos: 2 = 1X2 (resultados 0/1/3), 1 = vencedor (0/3), 145 = vencedor com prorrogação,
  5 = total (4 mais, 5 menos; linha em `outcomes[].marketValues`, como string).
- Os outros mercados não têm preço por HTTP: `/api/v3/markets/groups/...`, `/api/v2/markets/...`
  e `by-market-filter` trazem só a estrutura, e `by-market-items` usa GUIDs gerados no servidor.
  O preço vem pelo websocket Centrifugo (`/api/v1/reactive-outcomes/subscribe`). Não gaste tempo
  tentando por HTTP.
- Virtuais misturados no futebol: categoria "E-Futebol"/"E-Hóquei", torneios "ESportsBattle
  (2x6 mins)" e "Replays - …". Filtre por regex na categoria e no torneio.
- Link do jogo: `/events/<slugA>_<slugB>_<id>`.

## Pimba (API `/api/sportsbook/public/v2`)

Fonte: `src/sources/pimba.ts`. O `partners/<marca>` do tema sugere outras marcas na mesma plataforma.

- **202 com corpo pequeno e `challenge.js` de `token.awswaf.com` é desafio do AWS WAF, só nas páginas.**
  A API JSON responde 200 sem token, daqui e do Railway. Para achar a API, abra a página no navegador
  do Orca (`orca tab create`, depois `orca eval` com `performance.getEntriesByType('resource')`).
- `sports?sportService=LIVE`: esportes com jogo ao vivo. `listing/tournaments-with-events?sportId=&sportService=LIVE|PREMATCH&offset=&limit=`:
  jogos sem preço; `offset` e `limit` contam torneios, e a última página vem com menos que `limit`.
- `events/main-markets?marketTypeIds=&eventIds=`: a linha principal de cada tipo, em lote (99 jogos passaram).
  Aceita qualquer tipo do jogo, não só os de `filters/marketTypes`. As outras linhas só saem por jogo, em
  `event/<id>/markets?offset=&limit=20`.
- Mandante: `participants[].qualifier`, não a ordem. Linha do handicap: `specifiers` do **resultado**; no
  esporte 92 a do mercado vem com o sinal trocado. Seleção fechada: `status: CLOSED`, com odd 1 ou menor.
- eSports em dois esportes: 92 (provedor novo, ids 53028/53025/53034/52784/52840) e 26 (LSports, 48542…).
  O mesmo jogo pode vir nos dois, com odds e nomes um pouco diferentes: fica o do 92.
- MMA vem dentro do 17 (boxe): o torneio diz UFC, Oktagon, ACA; o boxe vem como "Fights".
- Virtuais: região "E-Football", torneios "(E)" e "8 mins play", e a "Berserk League" (CS a cada 7 minutos).
- Super Odds: `bet-cards?` (combinações em inglês, sem id do jogo; o jogo é achado pelos nomes).
- LSports não quer dizer odds iguais: contra a Spartans, 7 iguais em 316 jogos.

## Bloqueio por país

Se o site redireciona para `/static/restricted.html` ou mostra "not available in your
country/region", é geo, não fingerprint: nem impit nem captcha resolvem. O Railway sai pela
Holanda. Antes de pedir proxy residencial BR, teste do servidor os domínios irmãos da marca
(`<marca>.cl`, `.com`, `.mx`, `.pe`, o site de outro país): na Jugabet, `www.jugabet.cl` redireciona
para `juga-bet.com`, que abre de qualquer lugar e tem os mesmos jogos, ids e odds do brasileiro.
Compare uma página de cada esporte (ids e preços) antes de trocar. Leia a API do irmão e deixe o
link apontando para o site brasileiro.
