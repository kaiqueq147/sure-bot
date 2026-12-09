import { defineRailway, github, project, service, volume } from "railway/iac";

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

  return project("hero-sures", {
    variables: { managed: false },
    resources: [data, heroSures],
  });
});
