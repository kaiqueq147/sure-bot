# Checklist de arquivos de uma casa nova

Use `<id>` em minúsculas e sem espaço (`velvetspin`), e `<ID>` para as variáveis de ambiente
(`VELVETSPIN`). Para ver um exemplo completo e recente, rode `git log --oneline -S"velvetspin"`
e depois `git show <hash>`.

## Servidor

| Arquivo | O que muda |
|---|---|
| `src/types.ts` | Acrescente `'<id>'` em `BookId`. Se a casa tiver Super Odds por fonte própria, acrescente também `'<id>_boost'` em `SourceStatus.book`. |
| `src/core/books.ts` | Nome de exibição em `BOOK_NAMES`. Essa lista também alimenta a validação das Casas exclusivas do admin. |
| `src/config.ts` | Bloco `<id>: { enabled: bool("<ID>_ENABLED", true), book: "<id>" as const, … commissionPct }`, com comentário dizendo de onde vem cada id. |
| `src/index.ts` | Seis pontos, procure pela casa mais recente (`grep -n kalshi src/index.ts`): (1) `import` da fonte; (2) `store.setTtl('<id>', config.<id>.staleMs)` se o ao vivo não atualiza a cada segundo; (3) `books.push('<id>')`; (4) `commissionPct`, que é um `Record<BookId>`, então o `tsc` acusa se faltar; (5) `case '<id>':` em `sourcesFor`, com `new HttpClient({ browser, proxyUrl, minGapMs }, '<id>')` quando é impit; (6) `ids.add('<id>')` em `configuredBooks`. Aumentadas, se houver: `betbyBoostBooks` na Betby ou `boostEngine.setOffers` mais `setPromos` numa fonte própria. |
| `.env.example` | Bloco comentado com as variáveis e de onde tirar o id, caso ele mude. |
| `src/sources/<id>.ts` | Só em plataforma nova. |
| `test/<id>.test.ts` | Só em plataforma nova. Teste o parser com um JSON real e reduzido, e acrescente o arquivo ao script `test` do `package.json`. |

## Painel

| Arquivo | O que muda |
|---|---|
| `public/app.js` | `BOOKS` (label e cor), mais `<id>_boost` se houver aumentadas; `BOOK_LOGOS`; `BOOK_CURRENCY` (`'BRL'` se a casa opera em reais); `PROMO_BOOKS`, se a casa tiver promoções. |
| `public/admin.js` | `BOOK_COLOR`. |
| `public/icons/books/<id>.png` | Ícone de 64×64, feito do `apple-touch-icon` ou do favicon. Se não houver nenhum, use o recorte da marca num fundo escuro. |

Ícone: `curl -sL` na home (o `-L` segue o redirecionamento do domínio) e
`grep -oiE '<link[^>]+(icon|apple-touch)[^>]*>'`. A cor da casa vem do ícone. Pegue a cor viva que mais se repete:

```python
from PIL import Image; from collections import Counter
im = Image.open('apple.png').convert('RGB')
print(Counter(p for p in im.getdata() if max(p) > 150).most_common(3))
im.resize((64, 64), Image.LANCZOS).save('public/icons/books/<id>.png')
```

## Validação

Faça todos estes passos antes de dizer que a casa está pronta.

1. `npx tsc --noEmit` passa limpo.
2. `node --check public/app.js public/admin.js` não acusa erro.
3. `npm test` passa inteiro. Anote quantos testes, para comparar com a rodada anterior.
4. Rode a fonte de verdade por cerca de 25 s, num script descartável fora de `src/`. Ela deve
   ficar `connected`, encher o store e não ser bloqueada. Exemplo:

   ```ts
   import { OddsStore } from './src/core/OddsStore.js';
   import { BetbySource } from './src/sources/betby.js';
   import { config } from './src/config.js';
   const store = new OddsStore();
   const src = new BetbySource(store, { ...config.<id>, onPromos: (l) => console.log('promos', l.length) });
   src.start();
   setTimeout(() => { console.log(src.status(), store.byBook('<id>').length); process.exit(0); }, 25_000);
   ```

   Rode com `npx tsx scratch.ts` e apague o arquivo depois. Para fonte com impit, passe
   `http: new HttpClient({ browser: config.http.browser, minGapMs: 150 }, '<id>')` e limite as
   páginas do pré-jogo (`maxPages: 5`) para o teste caber nos 25 s. Imprima a contagem por
   `game/market.type` e por liga: liga estranha no topo (replays, virtuais, "E-…") é sinal de
   filtro faltando.
4b. <a id="sonda-no-railway"></a>**Sonda no Railway.** Prova que o IP do servidor passa. Antes do
   deploy, teste só a rota com impit; depois do deploy, rode a fonte de `dist/`:

   ```bash
   B=$(printf '%s' "import {Impit} from 'impit';const c=new Impit({browser:'chrome'});const ip=await (await c.fetch('https://api.ipify.org')).text();const r=await c.fetch('<URL da API>',{headers:{origin:'<site>',referer:'<site>/'}});console.log(ip,r.status,r.url,r.headers.get('cf-ray'),(await r.text()).slice(0,200));process.exit(0)" | base64 -w0)
   npx railway ssh -- sh -c "cd /app; echo $B | base64 -d > ./x.mjs; node ./x.mjs; rm -f ./x.mjs"
   ```

   Para a fonte inteira, troque o script por `import {X} from './dist/sources/<id>.js'` com o
   mesmo padrão do passo 4. Lembre que `dist/` é o código do último deploy: para testar uma
   mudança ainda não publicada, sobrescreva a opção no objeto (`{...config.<id>, siteUrl: …}`).
4c. <a id="performance"></a>**Performance da fonte** (obrigatório). No mesmo script do passo 4,
   meça o atraso do event loop com a fonte rodando sozinha:

   ```ts
   import { monitorEventLoopDelay } from 'node:perf_hooks';
   const h = monitorEventLoopDelay({ resolution: 10 });
   h.enable();
   setTimeout(() => h.reset(), 3_000); // ignora a partida (carga dos módulos, JIT)
   // no fim, junto com a contagem (o histograma inclui os 10 ms da resolução):
   console.log('event loop ms: p99', h.percentile(99) / 1e6 - 10, 'máx', h.max / 1e6 - 10);
   ```

   - O máximo fica abaixo de ~50 ms.
   - Acima disso, ache o trecho: rode o script com
     `node --cpu-prof --cpu-prof-dir=_tmp-prof --import tsx scratch.ts` e depois
     `node ~/.claude/skills/otimizar-node/scripts/analisar-perfil.js _tmp-prof/<arquivo>`. Com tsx,
     arrow functions aparecem como `(anon)` e tudo cai na linha 1: guie-se pelos nomes de método
     e de função na linha `app`. Apague `_tmp-prof` depois.
   - Conserte pelo padrão da `otimizar-sure-bot` (seção 2) e meça de novo.
   - Anote o tamanho das respostas da API. A partir de ~1 MB por `fetch` comum, use o
     `JsonFetchWorker`.
5. Confira um `url` de quote, que deve abrir o jogo no site da casa, e algumas odds contra o
   site.
6. Relate no fim: quantas odds entraram, quais modalidades, a latência e o que ficou vazio (por
   exemplo, a Múltipla do dia sem nenhuma oferta).

## Subir

`.env.example` e `package.json` costumam ter mudanças de outra aba. Para levar só as suas linhas, aplique a
edição no arquivo e também na versão do `HEAD`, e ponha esta no índice com `git hash-object -w --stdin` e
`git update-index --cacheinfo 100644,<sha>,<arquivo>`.

Suba sem perguntar depois de validar (regra do usuário, salvo se ele mandar esperar). Faça
`git add` arquivo por arquivo, nunca `-A`: outros agentes deixam arquivos soltos no repo
(`test-out.txt`, `.unslop-anything/`). Commit, depois
`git push -q railway-origin main && git push -q origin main`, e espere o deploy novo:

```bash
for i in $(seq 1 40); do s=$(npx railway deployment list | sed -n 2p); echo "$s" | grep -qE "SUCCESS|FAILED|CRASHED" && break; sleep 15; done; echo "$s"; curl -s https://herosures.app/health
```

Confirme que a linha do topo é o deploy novo (pela hora). Um minuto depois, `npx railway logs |
grep -i <id>` deve mostrar `eventos pareados entre … e <id>` e nenhum `consulta falhou`. O
`/api/*` exige login, então os logs e a sonda por ssh são a forma de conferir.

Depois, a performance em produção (skill `otimizar-sure-bot`, seção 4). Espere ~3 min e rode:

```bash
S=.claude/skills/otimizar-sure-bot/scripts
$S/no-railway.sh $S/perf.js SECS=90                                  # compare com a referência da skill
npx railway logs --service hero-sures -n 5000 --filter "tarefa lenta"  # não pode aparecer rótulo da casa
```

Veja os rótulos `repareamento <id>×…`: o `max` deles fica abaixo de ~20 ms. Se a casa piorou a
referência, conserte antes de dar por pronta.
