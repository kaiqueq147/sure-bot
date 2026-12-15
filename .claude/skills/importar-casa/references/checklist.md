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
| `src/index.ts` | Três pontos: (1) `sources.push(...)` e `books.push('<id>')`; (2) `commissionPct`, que é um `Record<BookId>`, então o `tsc` acusa se faltar; (3) aumentadas, se houver: `betbyBoostBooks` na Betby ou `boostEngine.setOffers` mais `setPromos` numa fonte própria. |
| `.env.example` | Bloco comentado com as variáveis e de onde tirar o id, caso ele mude. |
| `src/sources/<id>.ts` | Só em plataforma nova. |
| `test/<id>.test.ts` | Só em plataforma nova. Teste o parser com um JSON real e reduzido, e acrescente o arquivo ao script `test` do `package.json`. |

## Painel

| Arquivo | O que muda |
|---|---|
| `public/app.js` | `BOOKS` (label e cor), mais `<id>_boost` se houver aumentadas; `BOOK_LOGOS`; `BOOK_CURRENCY` (`'BRL'` se a casa opera em reais); `PROMO_BOOKS`, se a casa tiver promoções. |
| `public/admin.js` | `BOOK_COLOR`. |
| `public/icons/books/<id>.png` | Ícone de 64×64, feito do `apple-touch-icon` ou do favicon. Se não houver nenhum, use o recorte da marca num fundo escuro. |

A cor da casa vem do ícone. Pegue a cor viva que mais se repete:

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

   Rode com `npx tsx scratch.ts` e apague o arquivo depois.
5. Confira um `url` de quote, que deve abrir o jogo no site da casa, e algumas odds contra o
   site.
6. Relate no fim: quantas odds entraram, quais modalidades, a latência e o que ficou vazio (por
   exemplo, a Múltipla do dia sem nenhuma oferta).

## Subir

Só suba quando o usuário pedir ("pode subir"). Faça `git add` arquivo por arquivo, nunca `-A`:
as deleções de `betako/` e `orbs-farmer/` são de outro agente. Depois faça o commit, rode
`git push railway-origin main` e acompanhe o deploy no Railway até `SUCCESS`. Por fim, confira
`curl https://herosures.app/health`.
