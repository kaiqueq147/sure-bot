# betako — API e bot de contas

Análise de `https://betako.io/` e automação do fluxo: cadastro por CPF → depósito Pix → aposta de R$ 1 em odd aumentada (Super Odds) → saque de tudo.

> Stack: Next.js (App Router, Turbopack) atrás de Cloudflare. O cadastro/login/perfil/depósito/saque não são REST: são **Server Actions** do Next. Só aposta, saldo, extrato e depósito (status) são REST.

## Como o site fala (levantado com captura real)

Todos os POSTs de server action seguem o mesmo contrato:

```
POST /<rota>
next-action: <id-do-build>
next-router-state-tree: <árvore de rotas URL-encoded>
content-type: multipart/form-data; boundary=...
accept: text/x-component
```

Campos do formulário vão com prefixo `_1_` e o estado `[{},"$K1"]` por último (isso porque os formulários usam `useActionState`). Exemplo de cadastro:

```
_1_redirect, _1_email, _1_cpf, _1_phone, _1_password, _1_acceptTerms
0 = [{},"$K1"]   (última parte)
```

A resposta é um stream RSC (`N:{...}`); erros de validação vêm em `fieldErrors`.

### IDs de server action (mudam a cada deploy)

| ação | rota | campo(s) |
|---|---|---|
| `registerAction` | `/cadastro` | email, cpf, phone, password, acceptTerms |
| `loginAction` | `/entrar` | login, password, redirect |
| `completeProfileAction` | `/carteira/sacar` | path, name, cpf, birthDate |
| `createDepositAction` | `/carteira/depositar` | amount |
| `createWithdrawalAction` | `/carteira/sacar` | amount, pixKeyType, pixKey |
| `simulatePaymentAction` | `/carteira/depositar` | depositId (sandbox) |

`betako/actions.mjs` descobre os IDs sozinhos: lê os chunks JS referenciados no HTML de `/cadastro` e extrai os `createServerReference`. Quando o servidor responde `409 Server Action unavailable` (deploy/instância velha), o cliente re-resolve os IDs e repete.

### REST

| método | rota | uso |
|---|---|---|
| GET | `/api/saldo` | saldo (`totalCents`, `withdrawableCents`, `cashCents`) |
| POST | `/api/esportes/bets` | apostar |
| GET | `/api/esportes/bets` | listar apostas |
| GET | `/api/depositos/{id}` | status do Pix (`pending`, `paid`, `expired`) |

Aposta (simples, 1×):

```json
{"requestId":"<uuid>","mode":"single","odds":3.16,"stakeCents":100,
 "oddsChange":"any","selections":[{"id":"<selectionId>","odds":3.16}]}
```

### Pix e saque

- `createDepositAction` responde `navigate: /carteira/depositar?id=<id>`. O **Pix copia-e-cola (EMV)** está no HTML dessa página, em `input value="000201..."`.
- Saque vai para chave Pix de **qualquer tipo** (`cpf`, `email`, `phone`, `evp`). O site tem `withdrawalPixKeyTypes: ["cpf","email","phone","evp"]` — por isso dá para sacar de qualquer CPF para uma chave só sua.

### Odds aumentadas (Super Odds)

Não existe endpoint dedicado: os boosts vêm no SSR de `/esportes`, no payload RSC (`\"boosts\":[...]`). Cada item traz `picks[].selection.{id,odds}`; `betako/client.mjs#boosts()` extrai os boosts de **uma perna** (`picks.length === 1`) e devolve `selectionId`/`odds` para apostar.

## Limites (confirmados)

- Depósito mínimo: **R$ 10,00** (a promoção de R$ 1 não passa na validação padrão; use 10+).
- Saque mínimo: **R$ 30,00**.
- CPF válido e ainda não usado; e-mail e telefone únicos por conta.
- Perfil (nome + nascimento) precisa ser preenchido antes do saque (`completeProfileAction`).

## Uso

### Interface web (recomendado)

```powershell
npm run betako:ui     # abre em http://127.0.0.1:8787
```

A interface carrega o CSV `C:\Users\kaiqu\Pictures\auge.csv` (ou `AUGE_CSV`), valida os CPFs e mostra a lista paginada. Na tela:

1. Ajuste depósito, valor da aposta, saque mínimo, **tipo e chave Pix de destino** e o intervalo entre contas.
2. `Cadastrar pendentes` → roda em lote (usa nome/e-mail/telefone do CSV).
3. `Gerar depósitos` → cria os PIX; cada linha mostra o **QR Code** (clique abre em tamanho real), o **tempo restante** e o botão **renovar QR**.
   - O tempo usa `Validade Pix (min)` (padrão 15). Ao expirar, o status vira `deposit_expired` e o QR pode ser renovado individualmente ou pelo botão `Renovar expirados`.
4. Pague os PIX e clique em `Verificar pagamentos`.
5. `Apostar pagos` → R$ 1 na aumentada escolhida (aba **Aumentadas**) ou na primeira disponível.
6. `Checar apostas` até liquidar.
7. `Sacar liquidados` → manda o saldo para a chave Pix configurada. Quando a Betako confirma a criação do saque, a conta exibe **saque efetuado**, valor e data/hora da confirmação.

Na aba **Aumentadas** você vê as Super Odds do momento, com jogo/mercado/odd e horário, e fixa qual o bot deve pegar (`usar esta`) ou deixa no automático.

Fila sequencial com pausar/retomar/limpar, log ao vivo e status persistido em `data/betako/status.jsonl`. O painel mostra a conta e a etapa em execução, o tempo decorrido e o tamanho da fila, com layout responsivo e animações que respeitam `prefers-reduced-motion`.

A interface usa polling adaptativo (5 s visível, 15 s em segundo plano), cancela pesquisas substituídas e só reconstrói listas quando os dados mudam. QR Codes e odds aumentadas usam cache curto/compartilhado para reduzir renderização e requests repetidas.

### CLI

```powershell
npm i
node betako/make_sample.mjs            # gera exemplo_cpfs.xlsx
node betako/run.mjs register arquivo.xlsx   # cadastra + perfil
node betako/run.mjs deposit all        # gera os PIX (copia-e-cola) de R$ 10
node betako/run.mjs pay all            # aguarda o pagamento
node betako/run.mjs bet all            # aposta R$ 1 na 1ª Super Odd
node betako/run.mjs settle all         # aguarda a aposta resolver
node betako/run.mjs withdraw all email sua@chave.com
```

Pipeline completo por conta (registra, gera PIX, espera pagar, aposta, espera resolver, saca):

```powershell
node betako/run.mjs pipeline arquivo.xlsx email sua@chave.com
```

Variáveis: `BETA_DEPOSIT_CENTS` (1000), `BETA_STAKE_CENTS` (100), `BETA_MIN_WITHDRAW_CENTS` (3000), `BETA_DELAY_MS` (2500), `BETA_PAY_TIMEOUT_MS` (15 min), `BETA_LIMIT`. Proxy: `proxyUrl` no `new Betako(...)`.

Estado e credenciais ficam em `data/betako/`.

## Observações

- `cpf_exists`: o CPF já existe na betako; o bot marca assim (não temos a senha dessas contas para logar).
- A interface lê `cpf`, `name`, `email` e telefone do CSV e gera senha/nascimento estáveis por CPF. Telefones são normalizados com DDD a partir de `telefone`, `celular`, `whatsapp` ou `phone`, incluindo formatos com `+55`, zero inicial, máscara e coluna `ddd` separada.
- A ação `409` é intermitente (deploy/rollout). O cliente tenta de novo e, persistindo, re-resolve os ids.
- `429` = rate limit por IP; aumente o intervalo ou use proxy residencial.
- Antes de automatizar 100% confirme a regra da promoção (valor de depósito que libera o bônus) e o rollover no regulamento.
