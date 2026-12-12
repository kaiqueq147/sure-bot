# Deploy no Railway

O serviço sobe o painel (`betako/server.mjs`) com Dockerfile próprio, volume persistente para os dados e acesso protegido por token.

## Passo a passo

1. **GitHub**: suba este repositório (inclui `betako/Dockerfile` e `railway.toml` na raiz apontando para ele).

2. **Railway → New Project → Deploy from GitHub repo**.
   O Railway detecta `railway.toml` e usa `betako/Dockerfile`.

3. **Variables**:
   ```
   BETA_UI_HOST=0.0.0.0
   BETA_UI_TOKEN=troque-isto-por-um-token-forte
   ```
   `PORT` o Railway injeta automaticamente (o app usa `process.env.PORT`).

4. **Volume**: em *Volumes*, monte em `/app/data`. Assim `data/betako/` (sessões, status, config) sobrevive a redeploy.

5. **Deploy**. Abra o domínio gerado e acesse `https://SEU-DOMINIO/?t=SEU_TOKEN`.

6. **Contas**: o painel começa vazio no Railway. Carregue a base em **Base de contas → Carregar arquivo** (CSV ou XLSX).

## Limites importantes

- **IP de datacenter**: a betako costuma dar `429`/bloqueio em volume alto. Para muitas contas use proxy residencial/móvel no `Betako` (`proxyUrl`).
- **Token obrigatório**: sem `BETA_UI_TOKEN` o painel fica aberto na internet (não use assim).
- **Sem Playwright**: a imagem é `node:22-slim`; as requisições são HTTP (impit). Não precisa de Chromium.

## Alternativa (CLI)

```bash
npm i -g @railway/cli
railway login
railway link
railway up
```

Depois repita os passos 3–6 acima (volume e token).
