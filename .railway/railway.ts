import { defineRailway, fn, github, project, service, volume } from "railway/iac";

/**
 * Infra do Hero Sures no Railway (substitui o railway.toml, descontinuado em 01/12/2026).
 * Aplicar: `railway config plan` e depois `railway config apply`.
 * Variáveis (AUTH_SECRET, ADMIN_*, GOLAZO_API_KEY…) ficam fora do código, no painel do Railway.
 */
export default defineRailway(() => {
  // Usuários (auth.db), histórico (sure-bot.db) e o perfil do navegador das casas.
  // Holanda (Amsterdã): a Betby (Bingo em Casa, Duel) bloqueia os EUA; a Cloudbet bloqueia a Holanda.
  const data = volume("hero-sures-data", { region: "europe-west4-drams3a", sizeMB: 5000 });

  const heroSures = service("hero-sures", {
    source: github("kaiqueq147/hero-sures", { branch: "main", checkSuites: false }),
    // O Dockerfile instala o Chromium do Playwright e o Xvfb que as fontes de navegador usam.
    build: { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    deploy: {
      healthcheckPath: "/health",
      healthcheckTimeout: 60,
      restartPolicyType: "ON_FAILURE",
      restartPolicyMaxRetries: 10,
    },
    // Uma réplica só: odds em memória e SQLite/perfil do navegador num volume (que monta em uma
    // instância). Para crescer, aumente CPU/RAM, não o número de réplicas.
    replicas: { "europe-west4-drams3a": 1 },
    volumeMounts: { "/data": data },
  });

  // Alerta de promoções no Discord: serviço à parte (função Bun, sem repositório), para os deploys
  // do site não o reiniciarem. Lê /internal/promos do site e guarda o que já avisou no próprio volume.
  // Variáveis no painel: DISCORD_WEBHOOK_URL, INTERNAL_TOKEN (o mesmo do hero-sures), DISCORD_PROMO_ODDS,
  // DISCORD_ALL_WEBHOOK_URL (opcional: o canal que recebe todas as aumentadas).
  const alertsData = volume("discord-alerts-data", { region: "europe-west4-drams3a", sizeMB: 500 });
  const discordAlerts = fn("discord-alerts", {
    codeFile: "./discord-alerts.ts",
    deploy: { restartPolicyType: "ALWAYS" },
    replicas: { "europe-west4-drams3a": 1 },
    volumeMounts: { "/data": alertsData },
  });

  return project("hero-sures", {
    variables: { managed: false },
    resources: [data, heroSures, alertsData, discordAlerts],
  });
});
