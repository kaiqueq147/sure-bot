# Como enviar o app para outra pessoa

## 0) Versão executável (Windows) — pacote leve

O zip `betako-slim.zip` traz o app em si (código + `Betako.exe`), sem dependências. Na **primeira execução** ele baixa as dependências (npm, ~10 MB) — exige **Node.js 22+** e internet uma vez. Não baixa navegador: a coleta de IDs de ação é 100% HTTP.

- A pessoa instala o Node (https://nodejs.org), descompacta e abre **`Betako.exe`**.
- O exe instala as dependências, sobe o painel numa porta livre e abre o navegador.
- Usa `contas.xlsx` (ou `contas.csv`) da pasta, se existir. Também dá para trocar a base pelo painel, em **Base de contas → Carregar arquivo** (aceita CSV/XLSX).
- Windows pode mostrar "SmartScreen" por ser .exe sem assinatura: **Mais informações → Executar assim mesmo**.
- Tamanho do zip: ~4 MB.

O restante abaixo são alternativas (código-fonte, Docker, túnel).

O app é um servidor Node local + painel. Ele **não tem login**, então exponha com cuidado (ver token).

## 1) Enviar para a pessoa rodar na máquina dela (mais simples)

Compacte a pasta `betako/` (sem `node_modules` e sem `data/`) e mande junto o `auge.csv` (ou ela usa o próprio arquivo).

Requisitos na máquina dela: **Windows** e **Node.js 22+** (https://nodejs.org). Passos:

1. Descompactar.
2. Duplo clique em `iniciar.bat` (instala dependências, baixa o navegador do Playwright e abre o painel).
3. Apontar o CSV: crie um atalho/terminal com
   ```powershell
   $env:AUGE_CSV="C:\pasta\contas.csv"; npm start
   ```
4. Usar o painel em `http://127.0.0.1:8787`.

Observação: `data/` guarda sessões (cookies) das contas. Se enviar seu `data/`, a pessoa herda as sessões; se não, começa limpo.

## 2) Docker (mais reproduzível / servidor)

Build na pasta `betako/`:

```bash
docker build -t betako-bot .
docker run -d -p 8787:8787 \
  -v "$PWD/data:/app/data" \
  -v "$PWD/auge.csv:/app/auge.csv:ro" \
  -e AUGE_CSV=/app/auge.csv \
  -e BETA_UI_TOKEN=troque-este-token \
  betako-bot
```

Acesse `http://IP:8787/?t=troque-este-token`. A imagem já traz o Chromium do Playwright.

## 3) Expor o seu painel local por túnel (rápido, sem instalar nada para a pessoa)

Com o servidor rodando, use Cloudflare Tunnel ou ngrok:

```powershell
cloudflared tunnel --url http://127.0.0.1:8787
# ou
ngrok http 8787
```

Passe o link gerado. **Sempre suba com token**: `$env:BETA_UI_TOKEN="segredo"; npm run betako:ui` e mande o link com `?t=segredo`.

## 4) Hospedado de verdade (Railway/VPS)

- Rode o serviço com `BETA_UI_HOST=0.0.0.0`, `BETA_UI_PORT`, `BETA_UI_TOKEN` e um volume persistente em `/app/data`.
- Configure `AUGE_CSV` para o arquivo enviado.
- IP de datacenter costuma tomar bloqueio/`429`: use `proxyUrl` residencial no `Betako` (variável dedicada) para volume alto.

## Configurações por variável de ambiente

| variável | uso |
|---|---|
| `AUGE_CSV` | caminho do CSV de CPFs |
| `BETA_UI_HOST` | interface de escuta (padrão `127.0.0.1`) |
| `BETA_UI_PORT` | porta (padrão `8787`) |
| `BETA_UI_TOKEN` | exige `?t=TOKEN` (protege o painel) |
| `BETA_DEPOSIT_CENTS` / `BETA_STAKE_CENTS` | valores padrão |

## Segurança

- O painel mostra e controla contas; use token em qualquer acesso remoto.
- `data/betako/` contém cookies de sessão: trate como credencial.
- Não comite `data/` nem `node_modules/`.

## Se o QR n�o aparecer ao depositar

- Veja a faixa vermelha no topo do painel: ela mostra falha de impit ou de resolu��o de actions.
- Confirme que o Node � 22+ e que a pasta 
ode_modules terminou de instalar (a primeira execu��o pode falhar sem internet).
- O dep�sito s� aparece em contas com status **cadastrado**. Contas com status **j� existe** precisam de login (o bot n�o tem a senha delas).
- Se a faixa n�o mostrar nada, recarregue com Ctrl+F5 (pode ser painel em cache antigo).

