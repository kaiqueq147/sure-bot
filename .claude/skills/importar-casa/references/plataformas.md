# Plataformas que o sure-bot já integra

Antes de escrever uma fonte nova, confira se a casa é mais uma cópia de uma destas. Os sites de
apostas brasileiros são quase todos white-label: muda o domínio, a marca e um id, mas a API é a mesma.

| Plataforma | Como reconhecer | Fonte | Casas | Esforço |
|---|---|---|---|---|
| Betby | `sptpub.com`, `bt-renderer.min.js`, `?bt-path=` | `src/sources/betby.ts` | Duel, Bingo em Casa, Betarobet, Velvet Spin | só config |
| evoxgames + Betby | `api.evoxgames.com`, `api.koraigaming.com` (cassino Next.js) | Betby | Betarobet, Velvet Spin | só config |
| Altenar | `biahosted.com`, `integration=24games…` | `src/sources/play99Boosts.ts` | 99play, BR365 | config, precisa da aba no navegador |
| Bluestuff/LSports | iframe `bluestufftech.com` | `src/sources/spartans.ts` | Spartans | config, se for outra marca |
| 4casters | `api.4casters.io` | `src/sources/golazo.ts` | Golazo | config |
| Solutiplay (Next.js) | `/api/esportes`, `/api/aovivo`, `/api/esportes/superodds` | `src/sources/oddsturbo.ts` | OddsTurbo | quase só config |
| Própria | nenhuma das acima | fonte nova | Chute da Sorte, fut365, Cloudbet, Stake, Thunderpick, Polymarket | fonte nova + teste |

## Betby

Um cassino que embute o sportsbook da Betby entra **só com config**. A `BetbySource` já faz o
resto: snapshot e deltas, mercados Sportradar, links `?bt-path=` e a Múltipla do dia. Para as Super
Odds, `BetbyBoostSource` lê os banners.

- **brand_id**
  - Nas casas evoxgames: `GET https://api.evoxgames.com/sportsbook/betby` com
    `Origin: https://<site>`. A resposta traz `data.brand_id` e `library_url`.
  - Nas outras: procure `brand_id` no HTML ou no bundle, ou o parâmetro `brand_id` nas
    chamadas do `bt-renderer`.
- **Feed de odds:** `https://api-a-c7818b61-600.sptpub.com/api/v4/{live|prematch}/brand/<brand>/en/0`.
  O host é o mesmo para todas as marcas vistas até hoje. Se der 404, procure o `api-a-…`
  certo dentro do `library_url`.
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
