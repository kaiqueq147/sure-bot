try {
  process.loadEnvFile();
} catch {
  // .env é opcional
}

const env = (key: string, fallback = ""): string =>
  process.env[key]?.trim() || fallback;
const num = (key: string, fallback: number): number => {
  const v = Number(process.env[key]);
  return Number.isFinite(v) && process.env[key]?.trim() ? v : fallback;
};
const bool = (key: string, fallback: boolean): boolean => {
  const v = process.env[key]?.trim().toLowerCase();
  if (!v) return fallback;
  return ["1", "true", "yes", "on"].includes(v);
};
const list = (key: string, fallback: string): string[] =>
  env(key, fallback)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Pasta persistente: `DATA_DIR` (VPS) ou o volume do Railway. Bancos e perfis do navegador vão para ela. */
const volume = (process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH)?.trim().replace(
  /[\\/]+$/,
  "",
);
const configuredDb = process.env.DB_PATH?.trim();
/** No Railway, o caminho local padrão vai para o volume, se existir um montado. */
const dbPath =
  volume && (!configuredDb || configuredDb === "data/sure-bot.db")
    ? `${volume}/sure-bot.db`
    : configuredDb || "data/sure-bot.db";

/** Produção: NODE_ENV=production ou rodando no Railway */
const production = process.env.NODE_ENV === "production" || !!process.env.RAILWAY_ENVIRONMENT;
/**
 * Todas as fontes atrás de Cloudflare/Kasada falam por HTTP puro imitando navegador (impit).
 * `HTTP_BROWSER` escolhe o fingerprint; `HTTP_PROXY_URL` (residencial/móvel) cobre bloqueio por IP
 * de datacenter.
 */
const httpBrowser = env("HTTP_BROWSER", "chrome131");
const httpProxy = env("HTTP_PROXY_URL");
const httpGap = num("HTTP_GAP_MS", 500);

/**
 * Listas de promoções das casas da Altenar usadas como fonte comum: o site da Betou e o da BR365 só
 * mostram 20 aumentadas, então as outras da mesma odd (o id da odd é o mesmo em toda a Altenar) são
 * procuradas nas listas das outras casas e confirmadas no widget com a integração de cada casa.
 */
const altenarPool = list(
  "ALTENAR_POOL_URLS",
  "https://99play.io/sports-native-api/api/v2/promotions?integration=24games1,https://br365.io/sports-native-api/api/v2/promotions?integration=24games2,https://betou.fun/sports-native-api/api/v2/promotions?integration=apuesterapido5",
);

/** Pasta dos dados persistentes (no Railway, o volume) */
const dataDir = volume || "data";

/**
 * Site da Altenar só com Super Odds (mesma fonte da 99play/BR365). `promotionsPath` é a lista de
 * promoções do próprio site (evoxgames); vazio quando o site não tem essa rota.
 */
function altenarBoostSite(prefix: string, siteUrl: string, integration: string, promotionsPath: string) {
  return {
    enabled: bool(`${prefix}_ENABLED`, true),
    siteUrl: env(`${prefix}_SITE_URL`, siteUrl),
    apiBase: env(`${prefix}_API_BASE`, "https://sb2frontend-altenar2.biahosted.com/api/widget/"),
    integration: env(`${prefix}_INTEGRATION`, integration),
    countsUrl: env(`${prefix}_COUNTS_URL`, "https://sb2commongateway-altenar2.biahosted.com/api/BoostedBets/GetCountsByIntegration"),
    promotionsPath: env(`${prefix}_PROMOTIONS_PATH`, promotionsPath),
    eventPromotions: bool(`${prefix}_EVENT_PROMOTIONS`, false),
    sports: list(`${prefix}_SPORTS`, "66,67,68,84,71,75,76").map(Number).filter((n) => n > 0),
    superOddsSportId: num(`${prefix}_SUPER_ODDS_SPORT_ID`, 115),
    intervalMs: num(`${prefix}_INTERVAL_MS`, 3 * 60_000),
    maxDetails: num(`${prefix}_MAX_DETAILS`, 10),
    commissionPct: num(`${prefix}_COMMISSION_PCT`, 0),
    poolUrls: altenarPool,
  };
}

export const config = {
  production,
  port: num("PORT", 3000),
  host: env("HOST", "0.0.0.0"),
  simulator: process.argv.includes("--simulator") || bool("SIMULATOR", false),

  /** Impersonação HTTP (impit) compartilhada pelas casas atrás de Cloudflare/Kasada */
  http: {
    browser: httpBrowser,
    proxyUrl: httpProxy,
    gapMs: httpGap,
  },

  polymarket: {
    enabled: bool("POLYMARKET_ENABLED", true),
    gammaUrl: env("POLYMARKET_GAMMA_URL", "https://gamma-api.polymarket.com"),
    wsUrl: env(
      "POLYMARKET_WS_URL",
      "wss://ws-subscriptions-clob.polymarket.com/ws/market",
    ),
    tagSlugs: list("POLYMARKET_TAG_SLUGS", "esports"),
    discoveryIntervalMs: num("POLYMARKET_DISCOVERY_INTERVAL_MS", 60_000),
    commissionPct: num("POLYMARKET_COMMISSION_PCT", 0),
    /** A odd publicada é o preço médio para comprar este valor (US$): ignora ordens de centavos no topo do livro */
    minFillUsd: num("POLYMARKET_MIN_FILL_USD", 10),
    /** Níveis do livro enviados ao dashboard para o cálculo de lucro pela banca */
    depthLevels: num("POLYMARKET_DEPTH_LEVELS", 15),
    /** Tags do Gamma com jogos de esportes tradicionais (aba "Esportes"); vazio desliga */
    sportTagSlugs: list("POLYMARKET_SPORT_TAG_SLUGS", "soccer,basketball,baseball,tennis,nfl"),
    /** Só jogos de esportes tradicionais que começam dentro desta janela (horas) */
    sportsHorizonH: num("POLYMARKET_SPORTS_HORIZON_H", 48),
  },

  thunderpick: {
    enabled: bool("THUNDERPICK_ENABLED", true),
    /** http (padrão) = POST /api/matches por HTTP puro (impit); poll = API/proxy próprio */
    mode: env("THUNDERPICK_MODE", "http") as "poll" | "http",
    pageUrls: list("THUNDERPICK_PAGE_URLS", "https://thunderpick.io/esports"),
    apiUrl: env("THUNDERPICK_API_URL", "https://thunderpick.io/api/matches"),
    /** gameIds do POST /api/matches no modo http (1 ow,2 sc2,3 lol,4 dota2,6 cs2,23 r6,32 valorant,39 aov,41 mlbb) */
    gameIds: list("THUNDERPICK_GAME_IDS", "6,3,4,32,23,1,2,39,41").map(Number).filter((n) => n > 0),
    pollIntervalMs: num("THUNDERPICK_POLL_INTERVAL_MS", 1_500),
    matchUrlTemplate: env("THUNDERPICK_MATCH_URL_TEMPLATE"),
    staleMs: num("THUNDERPICK_STALE_MS", 45_000),
    commissionPct: num("THUNDERPICK_COMMISSION_PCT", 0),
    captureDir: env("THUNDERPICK_CAPTURE_DIR"),
  },

  duel: {
    enabled: bool("DUEL_ENABLED", true),
    book: "duel" as const,
    apiBase: env(
      "DUEL_API_BASE",
      "https://api-a-c7818b61-600.sptpub.com/api/v4",
    ),
    brandId: env("DUEL_BRAND_ID", "2482975601191952386"),
    siteUrl: env("DUEL_SITE_URL", "https://duel.com"),
    lang: env("DUEL_LANG", "en"),
    liveIntervalMs: num("DUEL_LIVE_INTERVAL_MS", 1_000),
    prematchIntervalMs: num("DUEL_PREMATCH_INTERVAL_MS", 3_000),
    /** Consulta de cada jogo (mercados fora do feed): intervalo mínimo entre duas; 0 desliga */
    detailsGapMs: num("DUEL_DETAILS_GAP_MS", 3_000),
    detailsHours: num("DUEL_DETAILS_HOURS", 168),
    /** Os ciclos renovam as odds a cada 1-3 s; mercado extra sem consulta recente vence nisto */
    staleMs: num("DUEL_STALE_MS", 60_000),
    commissionPct: num("DUEL_COMMISSION_PCT", 0),
  },

  /**
   * Bingo em Casa (sportsbook Betby, o mesmo widget da Duel): odds pelo feed público da Betby.
   * O site troca de domínio (bingoemcasa17 -> 18...): ajuste BINGOEMCASA_SITE_URL se mudar.
   */
  bingoemcasa: {
    enabled: bool("BINGOEMCASA_ENABLED", true),
    book: "bingoemcasa" as const,
    apiBase: env("BINGOEMCASA_API_BASE", "https://api-a-c7818b61-600.sptpub.com/api/v4"),
    brandId: env("BINGOEMCASA_BRAND_ID", "2653178116142407687"),
    siteUrl: env("BINGOEMCASA_SITE_URL", "https://www.bingoemcasa18.com"),
    sportsPath: env("BINGOEMCASA_SPORTS_PATH", "/pt-BR/sportsbook"),
    lang: env("BINGOEMCASA_LANG", "en"),
    liveIntervalMs: num("BINGOEMCASA_LIVE_INTERVAL_MS", 1_000),
    prematchIntervalMs: num("BINGOEMCASA_PREMATCH_INTERVAL_MS", 3_000),
    /** Mesmo limite por IP da Duel: as duas dividem o ritmo (ver betby.ts) */
    detailsGapMs: num("BINGOEMCASA_DETAILS_GAP_MS", 3_000),
    detailsHours: num("BINGOEMCASA_DETAILS_HOURS", 168),
    staleMs: num("BINGOEMCASA_STALE_MS", 60_000),
    /**
     * Aumentadas: vêm da lista pública de banners (`/api/v2/promo/banners`, view=boosted_odds)
     * resolvida contra o snapshot, sem login.
     */
    boostsBannersUrl: env("BINGOEMCASA_BOOSTS_BANNERS_URL", ""),
    /** Widget de promoções da Betby (público): "Múltipla do dia" com multiplicador */
    promoApi: env("BINGOEMCASA_PROMO_API", "https://api-j-c7818b61-624.sptpub.com/api/v1"),
    promoLang: env("BINGOEMCASA_PROMO_LANG", "pt-BR"),
    promoIntervalMs: num("BINGOEMCASA_PROMO_INTERVAL_MS", 3 * 60_000),
    boostsEnabled: bool("BINGOEMCASA_BOOSTS_ENABLED", true),
    boostsIntervalMs: num("BINGOEMCASA_BOOSTS_INTERVAL_MS", 3 * 60_000),
    commissionPct: num("BINGOEMCASA_COMMISSION_PCT", 0),
  },

  /**
   * Altenar como casa de odds (motor de sure): um só feed serve BR365, Trunfo, 99play, Velvet Spin e
   * Betarobet com odds idênticas (o painel mostra o link do jogo em cada site). API pública do
   * widget, por HTTP com fingerprint (impit), sem login. Os sites evoxgames dizem qual sportsbook
   * mostram em `GET https://api.evoxgames.com/api/site-config` (com o Origin do site).
   */
  altenar: {
    enabled: bool("ALTENAR_ENABLED", true),
    book: "altenar" as const,
    siteUrl: env("ALTENAR_SITE_URL", "https://br365.io"),
    apiBase: env("ALTENAR_API_BASE", "https://sb2frontend-altenar2.biahosted.com/api/widget/"),
    integration: env("ALTENAR_INTEGRATION", "24games2"),
    /** Esportes da Altenar: 66 futebol, 67 basquete, 68 tênis, 75 fut. americano, 76 beisebol, 84 MMA, 145 eSports */
    sports: list("ALTENAR_SPORTS", "66,67,68,75,76,84,145").map(Number).filter((n) => n > 0),
    liveIntervalMs: num("ALTENAR_LIVE_INTERVAL_MS", 2_000),
    prematchIntervalMs: num("ALTENAR_PREMATCH_INTERVAL_MS", 60_000),
    gapMs: num("ALTENAR_GAP_MS", 200),
    commissionPct: num("ALTENAR_COMMISSION_PCT", 0),
  },

  /**
   * Spartans (spartans323.com/sports/lsports): sportsbook da Bluestuff sobre a LSports, sem login.
   * `X-Client-Id`/`X-Api-Key` são as credenciais públicas que o próprio widget embute no bundle.
   * Só esportes tradicionais (a casa não tem eSports).
   */
  spartans: {
    enabled: bool("SPARTANS_ENABLED", true),
    apiBase: env("SPARTANS_API_BASE", "https://spartans-javawrapper-prod-v2.bluestufftech.com"),
    clientId: env("SPARTANS_CLIENT_ID", "e5a4cd45-5bd5-408d-8911-af674e950d14"),
    apiKey: env("SPARTANS_API_KEY", "7145a5fa-7352-481e-a802-438ecf28bf65"),
    siteUrl: env("SPARTANS_SITE_URL", "https://spartans323.com"),
    sportsPath: env("SPARTANS_SPORTS_PATH", "/sports/lsports"),
    /** IDs da LSports: 6046 futebol, 48242 basquete, 54094 tênis, 131506 NFL, 154919 boxe/MMA */
    sports: list("SPARTANS_SPORTS", "6046,48242,54094,131506,154919").map(Number).filter((n) => n > 0),
    /** Todos os jogos ao vivo numa requisição só */
    liveIntervalMs: num("SPARTANS_LIVE_INTERVAL_MS", 2_000),
    prematchIntervalMs: num("SPARTANS_PREMATCH_INTERVAL_MS", 60_000),
    prematchHours: num("SPARTANS_PREMATCH_HOURS", 72),
    prematchMax: num("SPARTANS_PREMATCH_MAX", 1_500),
    /** Linhas de handicap/total do pré-jogo: detalhes dos jogos que começam em até X horas */
    detailsHours: num("SPARTANS_DETAILS_HOURS", 12),
    detailsGapMs: num("SPARTANS_DETAILS_GAP_MS", 700),
    detailsTtlMs: num("SPARTANS_DETAILS_TTL_MS", 15 * 60_000),
    staleMs: num("SPARTANS_STALE_MS", 30_000),
    proxyUrl: env("SPARTANS_PROXY_URL", httpProxy),
    commissionPct: num("SPARTANS_COMMISSION_PCT", 0),
  },

  cloudbet: {
    enabled: bool("CLOUDBET_ENABLED", true),
    apiBase: env(
      "CLOUDBET_API_BASE",
      "https://www.cloudbet.com/sports-api/c/v6",
    ),
    siteUrl: env("CLOUDBET_SITE_URL", "https://www.cloudbet.com"),
    lang: env("CLOUDBET_LANG", "en"),
    sports: list(
      "CLOUDBET_SPORTS",
      "counter-strike,dota-2,league-of-legends,esport-valorant,rainbow-six,overwatch,rocket-league,call-of-duty,starcraft,esport-king-of-glory,esport-arena-of-valor",
    ),
    /** Intervalo entre requisições (só os jogos ao vivo, payload pequeno) */
    liveIntervalMs: num("CLOUDBET_LIVE_INTERVAL_MS", 1_000),
    /** A cada quanto uma das voltas busca todos os jogos (pré-jogo muda pouco e pesa mais) */
    allIntervalMs: num("CLOUDBET_ALL_INTERVAL_MS", 15_000),
    /** Esportes tradicionais (aba "Esportes"); vazio desliga. Dividem o mesmo ciclo dos eSports. */
    traditionalSports: list(
      "CLOUDBET_TRADITIONAL_SPORTS",
      "soccer,basketball,baseball,tennis,american-football",
    ),
    /** A cada quanto uma volta busca os esportes tradicionais ao vivo */
    sportsLiveIntervalMs: num("CLOUDBET_SPORTS_LIVE_INTERVAL_MS", 2_500),
    /**
     * A cada quanto uma volta busca todos os jogos dos esportes tradicionais (~15 MB por busca).
     * O pré-jogo desses esportes vale 2x este intervalo (Quote.ttlMs), não CLOUDBET_STALE_MS.
     */
    sportsAllIntervalMs: num("CLOUDBET_SPORTS_ALL_INTERVAL_MS", 60_000),
    /** Pausa pedida pela Cloudflare num 429, preservada entre reinícios */
    cooldownFile: env(
      "CLOUDBET_COOLDOWN_FILE",
      volume ? `${volume}/cloudbet-cooldown.json` : "data/cloudbet-cooldown.json",
    ),
    staleMs: num("CLOUDBET_STALE_MS", 20_000),
    commissionPct: num("CLOUDBET_COMMISSION_PCT", 0),
  },

  golazo: {
    enabled: bool("GOLAZO_ENABLED", true),
    /** Exchange sobre a 4casters: a chave vai no header Authorization (nunca no frontend) */
    apiBase: env("GOLAZO_API_BASE", "https://api.4casters.io"),
    apiKey: env("GOLAZO_API_KEY"),
    siteUrl: env("GOLAZO_SITE_URL", "https://golazo44.com"),
    /** Esportes da 4casters (um por requisição, em rodízio) */
    sports: list("GOLAZO_SPORTS", "soccer,basketball,fighting,tennis,esports,football"),
    intervalMs: num("GOLAZO_INTERVAL_MS", 2_000),
    staleMs: num("GOLAZO_STALE_MS", 90_000),
    /** Comissão da exchange sobre o lucro, se houver */
    commissionPct: num("GOLAZO_COMMISSION_PCT", 0),
  },

  /**
   * Apexium (apexiumbet.com): broker que roteia a aposta para Pinnacle, Betfair, Polymarket, sx.bet,
   * sharp.ag... API pública de visitante (`user-api.<domínio>`, o `apiBaseUrl` do `/config.js`),
   * por impit. sportIds da própria Apexium: 10 futebol, 11 basquete, 12 tênis, 13 beisebol,
   * 14 NFL, 20 MMA, 21 boxe, 16 Dota 2, 17 CS2, 18 LoL, 61 Valorant.
   */
  apexium: {
    enabled: bool("APEXIUM_ENABLED", true),
    apiBase: env("APEXIUM_API_BASE", "https://user-api.apexiumbet.com"),
    siteUrl: env("APEXIUM_SITE_URL", "https://apexiumbet.com"),
    sports: list("APEXIUM_SPORTS", "16,17,18,61,10,11,12,13,14,20,21").map(Number).filter((n) => n > 0),
    /** Casas roteadas aceitas (slugs de /public/trade/available-bookmakers/active); vazio = todas */
    bookmakers: list("APEXIUM_BOOKMAKERS", ""),
    /** A odd só vale se o livro daquela casa cobre ao menos isto (USD) nesse preço */
    minStake: num("APEXIUM_MIN_STAKE", 10),
    /** Visitante tem limite de taxa (~18 chamadas em rajada): uma chamada a cada X ms */
    gapMs: num("APEXIUM_GAP_MS", 2_000),
    listIntervalMs: num("APEXIUM_LIST_INTERVAL_MS", 60_000),
    marketsIntervalMs: num("APEXIUM_MARKETS_INTERVAL_MS", 6 * 3_600_000),
    liveIntervalMs: num("APEXIUM_LIVE_INTERVAL_MS", 8_000),
    esportsIntervalMs: num("APEXIUM_ESPORTS_INTERVAL_MS", 30_000),
    prematchIntervalMs: num("APEXIUM_PREMATCH_INTERVAL_MS", 120_000),
    prematchHours: num("APEXIUM_PREMATCH_HOURS", 48),
    staleMs: num("APEXIUM_STALE_MS", 30_000),
    proxyUrl: env("APEXIUM_PROXY_URL", httpProxy),
    commissionPct: num("APEXIUM_COMMISSION_PCT", 0),
  },

  /**
   * Jugabet (br-jugabet.com -> jugabet-brazil.com): plataforma própria ("iolite"), atrás da Cloudflare,
   * lida por HTTP com fingerprint (impit), sem login. Só o mercado principal de cada jogo (vencedor,
   * 1X2 ou total); os outros mercados só chegam pelo websocket do site. Ver sources/jugabet.ts.
   */
  jugabet: {
    enabled: bool("JUGABET_ENABLED", true),
    siteUrl: env("JUGABET_SITE_URL", "https://jugabet-brazil.com"),
    /** O site brasileiro barra IP de fora do Brasil; o chileno tem as mesmas odds e abre de qualquer lugar */
    apiUrl: env("JUGABET_API_URL", "https://juga-bet.com"),
    sports: list("JUGABET_SPORTS", "Football,Basketball,Tennis,Baseball,AmericanFootball,MMA,Boxing,CyberSport"),
    liveIntervalMs: num("JUGABET_LIVE_INTERVAL_MS", 5_000),
    prematchIntervalMs: num("JUGABET_PREMATCH_INTERVAL_MS", 300_000),
    maxPages: num("JUGABET_MAX_PAGES", 40),
    gapMs: num("JUGABET_GAP_MS", 150),
    staleMs: num("JUGABET_STALE_MS", 60_000),
    commissionPct: num("JUGABET_COMMISSION_PCT", 0),
  },

  /**
   * Pimba (pimba.io): plataforma própria, odds da LSports. A API JSON do site responde sem login e de
   * qualquer país (só as páginas têm desafio do AWS WAF). Linha principal de cada mercado, ao vivo e
   * pré-jogo, e as Super Odds. Ver sources/pimba.ts.
   */
  pimba: {
    enabled: bool("PIMBA_ENABLED", true),
    siteUrl: env("PIMBA_SITE_URL", "https://pimba.io"),
    /** 1 futebol, 2 basquete, 3 tênis, 7 futebol americano, 8 beisebol, 17 boxe/MMA, 92 e 26 eSports */
    sports: list("PIMBA_SPORTS", "92,26,1,2,3,7,8,17"),
    liveIntervalMs: num("PIMBA_LIVE_INTERVAL_MS", 5_000),
    prematchIntervalMs: num("PIMBA_PREMATCH_INTERVAL_MS", 300_000),
    boostsIntervalMs: num("PIMBA_BOOSTS_INTERVAL_MS", 60_000),
    gapMs: num("PIMBA_GAP_MS", 150),
    staleMs: num("PIMBA_STALE_MS", 60_000),
    commissionPct: num("PIMBA_COMMISSION_PCT", 0),
  },

  /**
   * Kalshi (kalshi.com): bolsa de previsão dos EUA, contratos Sim/Não de US$ 1. API REST pública de
   * leitura, sem chave. Séries de eSports descobertas por `/series?tags=Esports` (ver SERIES_RE em
   * sources/kalshi.ts). Taxa de taker: 0,07·p·(1−p) por contrato, vezes o fee_multiplier da série.
   */
  kalshi: {
    enabled: bool("KALSHI_ENABLED", true),
    apiBase: env("KALSHI_API_BASE", "https://api.elections.kalshi.com/trade-api/v2"),
    siteUrl: env("KALSHI_SITE_URL", "https://kalshi.com"),
    /** A odd é a média para comprar isto (USD) no livro; menos que isso não vira odd */
    minFillUsd: num("KALSHI_MIN_FILL_USD", 10),
    depthLevels: num("KALSHI_DEPTH_LEVELS", 15),
    takerFeeRate: num("KALSHI_TAKER_FEE_RATE", 0.07),
    /** Leitura pública aceita ~20 chamadas/s; uma a cada X ms basta */
    gapMs: num("KALSHI_GAP_MS", 250),
    seriesIntervalMs: num("KALSHI_SERIES_INTERVAL_MS", 3_600_000),
    listIntervalMs: num("KALSHI_LIST_INTERVAL_MS", 60_000),
    liveIntervalMs: num("KALSHI_LIVE_INTERVAL_MS", 4_000),
    prematchIntervalMs: num("KALSHI_PREMATCH_INTERVAL_MS", 20_000),
    prematchHours: num("KALSHI_PREMATCH_HOURS", 48),
    staleMs: num("KALSHI_STALE_MS", 30_000),
    proxyUrl: env("KALSHI_PROXY_URL", httpProxy),
    commissionPct: num("KALSHI_COMMISSION_PCT", 0),
  },

  stake: {
    enabled: bool("STAKE_ENABLED", true),
    apiUrl: env("STAKE_API_URL", "https://stake.com/_api/graphql"),
    /**
     * http = GraphQL por HTTP puro com fingerprint de navegador (impit), sem navegador;
     * graphql = fetch direto (só com STAKE_ACCESS_TOKEN de sessão válida); sportsbook = API
     * pública sportsbook-api.stake.com (sem chave: ~4 consultas/hora)
     */
    feed: env("STAKE_FEED", "http"),
    sportsbookKey: env("SPORTSBOOK_API_KEY"),
    siteUrl: env("STAKE_SITE_URL", "https://stake.com"),
    lang: env("STAKE_LANG", "en"),
    sports: list(
      "STAKE_SPORTS",
      "counter-strike,dota-2,league-of-legends,valorant,rainbow-six,overwatch,rocket-league,call-of-duty,starcraft-2,king-of-glory,arena-of-valor,mobile-legends",
    ),
    /** Uma requisição traz todos os jogos (ao vivo + pré-jogo); nunca abaixo de 1s */
    intervalMs: num("STAKE_INTERVAL_MS", 1_000),
    accessToken: env("STAKE_ACCESS_TOKEN"),
    staleMs: num("STAKE_STALE_MS", 20_000),
    commissionPct: num("STAKE_COMMISSION_PCT", 0),
    /** Esportes tradicionais (slugs da Stake), em ciclo próprio; vazio desliga */
    tradSports: list("STAKE_TRAD_SPORTS", "soccer,basketball,baseball,tennis,american-football"),
    tradLiveIntervalMs: num("STAKE_TRAD_LIVE_INTERVAL_MS", 2_000),
    tradPrematchIntervalMs: num("STAKE_TRAD_PREMATCH_INTERVAL_MS", 60_000),
    /** Máximo de jogos de pré-jogo por esporte (páginas de 50) */
    tradPrematchMax: num("STAKE_TRAD_PREMATCH_MAX", 150),
    tradHorizonH: num("STAKE_TRAD_HORIZON_H", 48),
  },

  /**
   * Odds aumentadas da Stake. A API é protegida pelo Kasada; consulta por HTTP puro com
   * fingerprint de navegador (impit), sem navegador e sem login.
   */
  stakeBoosts: {
    enabled: bool("STAKE_BOOSTS_ENABLED", true),
    apiUrl: env("STAKE_BOOSTS_API_URL", "https://stake.com/_api/v1/graphql"),
    siteUrl: env("STAKE_BOOSTS_SITE_URL", "https://stake.com/pt"),
    /** Lista de promoções: muda poucas vezes por dia */
    promoIntervalMs: num("STAKE_BOOSTS_PROMO_INTERVAL_MS", 10 * 60_000),
    /** Odds dos jogos com promoção */
    oddsIntervalMs: num("STAKE_BOOSTS_ODDS_INTERVAL_MS", 90_000),
  },

  /** Cotação do dólar para mostrar em R$ as apostas das casas brasileiras (99play, br365) */
  fx: {
    url: env("FX_USD_BRL_URL", "https://economia.awesomeapi.com.br/json/last/USD-BRL"),
    /** Usado até a primeira cotação chegar (ou se a fonte cair) */
    fallbackUsdBrl: num("FX_USD_BRL", 5.6),
    intervalMs: num("FX_INTERVAL_MS", 30 * 60_000),
  },

  /** 99play.io (Altenar): aumentadas e Super Odds, lidas pelo mesmo navegador das aumentadas da Stake */
  play99: {
    enabled: bool("PLAY99_ENABLED", true),
    siteUrl: env("PLAY99_SITE_URL", "https://99play.io"),
    apiBase: env("PLAY99_API_BASE", "https://sb2frontend-altenar2.biahosted.com/api/widget/"),
    integration: env("PLAY99_INTEGRATION", "24games1"),
    countsUrl: env("PLAY99_COUNTS_URL", "https://sb2commongateway-altenar2.biahosted.com/api/BoostedBets/GetCountsByIntegration"),
    /** Esportes da Altenar: 66 futebol, 67 basquete, 68 tênis, 84 MMA, 71 boxe, 75 fut. americano, 76 beisebol */
    sports: list("PLAY99_SPORTS", "66,67,68,84,71,75,76").map(Number).filter((n) => n > 0),
    superOddsSportId: num("PLAY99_SUPER_ODDS_SPORT_ID", 115),
    intervalMs: num("PLAY99_INTERVAL_MS", 3 * 60_000),
    maxDetails: num("PLAY99_MAX_DETAILS", 10),
    commissionPct: num("PLAY99_COMMISSION_PCT", 0),
    /** Lista de promoções do site: o widget da Altenar parou de marcar as aumentadas da 99play. */
    promotionsPath: env("PLAY99_PROMOTIONS_PATH", "/sports-native-api/api/v2/promotions?integration=24games1"),
    /** Lista de cada jogo: a do site corta as Golden Boost (100 itens de ~20 jogos, quase tudo turbinada). */
    eventPromotions: bool("PLAY99_EVENT_PROMOTIONS", true),
    poolUrls: altenarPool,
  },

  /** br365.io: a mesma plataforma (Altenar) do 99play, integração 24games2, mais a lista de promoções do site */
  br365: {
    enabled: bool("BR365_ENABLED", true),
    siteUrl: env("BR365_SITE_URL", "https://br365.io"),
    apiBase: env("BR365_API_BASE", "https://sb2frontend-altenar2.biahosted.com/api/widget/"),
    integration: env("BR365_INTEGRATION", "24games2"),
    countsUrl: env("BR365_COUNTS_URL", "https://sb2commongateway-altenar2.biahosted.com/api/BoostedBets/GetCountsByIntegration"),
    promotionsPath: env("BR365_PROMOTIONS_PATH", "/sports-native-api/api/v2/promotions?integration=24games2"),
    /** A lista da BR365 já traz as Golden Boost primeiro: a lista de cada jogo fica desligada. */
    eventPromotions: bool("BR365_EVENT_PROMOTIONS", false),
    sports: list("BR365_SPORTS", "66,67,68,84,71,75,76").map(Number).filter((n) => n > 0),
    superOddsSportId: num("BR365_SUPER_ODDS_SPORT_ID", 115),
    intervalMs: num("BR365_INTERVAL_MS", 3 * 60_000),
    maxDetails: num("BR365_MAX_DETAILS", 10),
    commissionPct: num("BR365_COMMISSION_PCT", 0),
    poolUrls: altenarPool,
  },

  /**
   * Super Odds dos outros sites da Altenar, cada um como casa separada nas Promoções (as odds
   * normais vêm da casa "altenar"). As ofertas são por integração: Trunfo tem as mesmas da BR365
   * (24games2) e Velvet Spin as mesmas da Betarobet (apuesterapido4), mas cada site tem a própria
   * conta, então cada um aparece com o seu link.
   */
  // A Trunfo não tem a rota de promoções do site (404): a lista da integração 24games2 sai da BR365.
  trunfo: altenarBoostSite("TRUNFO", "https://trunfopt.com", "24games2", "https://br365.io/sports-native-api/api/v2/promotions?integration=24games2"),
  velvetspin: altenarBoostSite("VELVETSPIN", "https://velvetspin.fun", "apuesterapido4", "/sports-native-api/api/v2/promotions?integration=apuesterapido4"),
  betarobet: altenarBoostSite("BETAROBET", "https://betarobet.com", "apuesterapido4", "/sports-native-api/api/v2/promotions?integration=apuesterapido4"),
  betou: altenarBoostSite("BETOU", "https://betou.fun", "apuesterapido5", "/sports-native-api/api/v2/promotions?integration=apuesterapido5"),

  /** fut365.io (plataforma própria, atrás do Cloudflare): Super Odds da página inicial */
  fut365: {
    enabled: bool("FUT365_ENABLED", true),
    siteUrl: env("FUT365_SITE_URL", "https://fut365.io"),
    intervalMs: num("FUT365_INTERVAL_MS", 3 * 60_000),
    commissionPct: num("FUT365_COMMISSION_PCT", 0),
  },

  /**
   * Chute da Sorte (br-chutedasorte.com, plataforma própria; integração autorizada por escrito pelo
   * operador): odds para sure (pré-jogo e ao vivo) e Super Odds. A API responde direto ao servidor.
   */
  chute: {
    enabled: bool("CHUTE_ENABLED", true),
    siteUrl: env("CHUTE_SITE_URL", "https://br-chutedasorte.com"),
    apiBase: env("CHUTE_API_BASE", "https://br-chutedasorte.com"),
    /** Varredura completa do pré-jogo (~11 páginas de 100 jogos) */
    prematchIntervalMs: num("CHUTE_PREMATCH_INTERVAL_MS", 60_000),
    liveIntervalMs: num("CHUTE_LIVE_INTERVAL_MS", 2_000),
    boostsIntervalMs: num("CHUTE_BOOSTS_INTERVAL_MS", 60_000),
    /** Pausa mínima entre duas requisições */
    gapMs: num("CHUTE_GAP_MS", 1_000),
    /** Validade das odds ao vivo */
    staleMs: num("CHUTE_STALE_MS", 30_000),
    commissionPct: num("CHUTE_COMMISSION_PCT", 0),
  },

  /** OddsTurbo (oddsturbo.com, plataforma Solutiplay): odds para sure, turbinadas e Super Odds, direto pela API do site */
  oddsturbo: {
    enabled: bool("ODDSTURBO_ENABLED", true),
    siteUrl: env("ODDSTURBO_SITE_URL", "https://oddsturbo.com"),
    apiBase: env("ODDSTURBO_API_BASE", "https://oddsturbo.com"),
    /** Lista completa do pré-jogo (~500 KB por busca) */
    prematchIntervalMs: num("ODDSTURBO_PREMATCH_INTERVAL_MS", 60_000),
    liveIntervalMs: num("ODDSTURBO_LIVE_INTERVAL_MS", 2_000),
    promosIntervalMs: num("ODDSTURBO_PROMOS_INTERVAL_MS", 60_000),
    gapMs: num("ODDSTURBO_GAP_MS", 1_000),
    staleMs: num("ODDSTURBO_STALE_MS", 30_000),
    commissionPct: num("ODDSTURBO_COMMISSION_PCT", 0),
  },

  /**
   * Casas desligadas na subida (ex.: `DISABLED_BOOKS=fut365,br365`). Vale só até o painel de admin
   * gravar a própria lista em `Casas`; daí em diante quem manda é o painel.
   */
  disabledBooks: list("DISABLED_BOOKS", ""),

  /**
   * Bot das aumentadas (opcional, por usuário): loga nas contas da Altenar que o usuário
   * cadastrar e aposta nas aumentadas com odd >= mínima. As senhas ficam cifradas com BOT_SECRET
   * (sem ele, com o segredo das sessões). A Altenar pode recusar aposta de IP fora do Brasil:
   * BOT_PROXY_URL (proxy residencial BR) cobre isso.
   */
  bot: {
    enabled: bool("BOT_ENABLED", true),
    dbPath: env("BOT_DB_PATH", `${dataDir}/bot.db`),
    secret: env("BOT_SECRET"),
    proxyUrl: env("BOT_PROXY_URL", httpProxy),
    intervalMs: num("BOT_INTERVAL_MS", 60_000),
    retryMs: num("BOT_RETRY_MS", 5 * 60_000),
    maxAttempts: num("BOT_MAX_ATTEMPTS", 4),
    probeStake: num("BOT_PROBE_STAKE", 1000),
    floorOdds: num("BOT_FLOOR_ODDS", 1.01),
    gapMs: num("BOT_GAP_MS", 400),
    /** Modelo das aumentadas: intervalo da análise (0 desliga) e proxy próprio (vazio = direto; o GetEventDetails pesa ~1,5 MB) */
    modelIntervalMs: num("BOT_MODEL_INTERVAL_MS", 2 * 60_000),
    modelProxyUrl: env("BOT_MODEL_PROXY_URL"),
    /** Chave do 2captcha: liga o Sofascore (estatísticas de jogadores e times de todos os esportes e eSports) */
    captchaKey: env("TWOCAPTCHA_API_KEY"),
    /** API da plataforma (evoxgames) de cada site; a Velvet Spin tem a própria */
    siteApi: env("BOT_SITE_API", "https://api.koraigaming.com"),
    velvetspinApi: env("BOT_VELVETSPIN_API", "https://api.velvetspin.live"),
  },

  /** Login do painel e painel de admin */
  auth: {
    /** Desligar só em uso local: sem login, o painel e a API ficam abertos para quem alcançar a porta */
    enabled: bool("AUTH_ENABLED", true),
    dbPath: env("AUTH_DB_PATH", `${dataDir}/auth.db`),
    /** Segredo que assina as sessões; vazio = gerado e guardado no banco de usuários */
    secret: env("AUTH_SECRET"),
    sessionDays: num("AUTH_SESSION_DAYS", 7),
    secureCookies: bool("AUTH_SECURE_COOKIES", production),
    /** Primeiro administrador, criado quando não há nenhum usuário (sem senha: uma provisória vai para o log) */
    adminEmail: env("ADMIN_EMAIL", "admin"),
    adminPassword: env("ADMIN_PASSWORD"),
    /** Redefine a senha do ADMIN_EMAIL para ADMIN_PASSWORD ao iniciar (recuperar acesso; desligue depois) */
    adminForceReset: bool("ADMIN_FORCE_RESET", false),
    maxFailures: num("AUTH_MAX_FAILURES", 8),
    lockMs: num("AUTH_LOCK_MS", 15 * 60_000),
  },

  db: {
    enabled: bool("DB_ENABLED", true),
    path: dbPath,
    retentionDays: num("DB_RETENTION_DAYS", 90),
  },

  engine: {
    minProfitPct: num("MIN_PROFIT_PCT", 0),
    /**
     * Sure perdendo: os motores também listam operações com perda de até este % (o painel só as
     * mostra com o filtro ligado, até o % que o usuário escolher). Cada ponto a mais traz muitos
     * pares a mais para o painel; 0 desliga.
     */
    maxLossPct: Math.max(0, num("MAX_LOSS_PCT", 3)),
    maxProfitPct: num("MAX_PROFIT_PCT", 15),
    confirmMs: num("CONFIRM_MS", 1_500),
    matchThreshold: num("MATCH_THRESHOLD", 0.78),
    maxStartDiffMs: num("MAX_START_DIFF_MS", 6 * 3600_000),
    /** Ao vivo: preço parado por este tempo enquanto a outra casa se mexe vira aviso de odd congelada (0 desliga) */
    frozenMs: num("ENGINE_FROZEN_MS", 30_000),
    /** Intervalo mínimo entre repareamentos de cada motor: segura a CPU com milhares de eventos */
    rematchGapMs: num("REMATCH_GAP_MS", 5_000),
    /**
     * Jogo em andamento: odd que a casa não confirma há mais que isto sai do painel e dos motores.
     * Os motores varrem a cada 1s, então nada fica em tela com mais de LIVE_MAX_AGE_MS + 1s.
     * A Polymarket (WebSocket) fica de fora: preço parado vale enquanto a conexão está de pé.
     */
    liveMaxAgeMs: num("LIVE_MAX_AGE_MS", 4_000),
  },

  /** IA (API compatível com a Anthropic) que confirma pareamentos incertos */
  llm: {
    apiKey: env("LLM_API_KEY"),
    baseUrl: env("LLM_BASE_URL", "https://api.refuseless.com").replace(/\/+$/, ""),
    model: env("LLM_MODEL", "glm-5.3-abliterated"),
    /** Liga a checagem de pares (padrão: ligada quando há chave) */
    pairCheck: bool("LLM_PAIR_CHECK", !!env("LLM_API_KEY")),
    /** Pares com score abaixo disso vão para a IA */
    pairMaxScore: num("LLM_PAIR_MAX_SCORE", 0.9),
    pairIntervalMs: num("LLM_PAIR_INTERVAL_MS", 30_000),
    /** Quantos pares no máximo por rodada (limita custo e rate limit) */
    pairMaxPerCycle: num("LLM_PAIR_MAX_PER_CYCLE", 5),
    timeoutMs: num("LLM_TIMEOUT_MS", 60_000),
  },

  /** Assinatura em cripto (página /assinar): preço, prazo e as carteiras que recebem */
  billing: {
    priceUsd: num("PRICE_USD", 60),
    days: num("ACCESS_DAYS", 30),
    /** Carteira 0x que recebe USDC/USDT em todas as redes EVM */
    evmAddress: env("CRYPTO_RECEIVE_ADDRESS"),
    /** Carteira Solana (USDC, USDT e SOL) */
    solAddress: env("SOLANA_RECEIVE_ADDRESS"),
  },

  /** Token das rotas `/internal/*` (o alerta do Discord, em outro serviço, lê as promoções por ela) */
  internalToken: env("INTERNAL_TOKEN"),

  ev: {
    /** EV mínimo (%) para uma seleção aparecer na aba EV */
    minEvPct: num("EV_MIN_PCT", 0),
    /** Acima disso o card avisa que provavelmente é erro de pareamento ou odd congelada */
    warnEvPct: num("EV_WARN_PCT", 20),
    /**
     * Casas com margem (1/oA + 1/oB − 1) acima disso não entram no consenso: em livros finos da
     * Polymarket o spread chega a 30–80% e a probabilidade "sem margem" deixa de significar algo.
     */
    maxOverroundPct: num("EV_MAX_OVERROUND_PCT", 12),
    /** Mínimo de outras casas no consenso para calcular a odd justa (1 = aceita uma só) */
    minConsensusBooks: num("EV_MIN_CONSENSUS_BOOKS", 2),
    frozenMs: num("ENGINE_FROZEN_MS", 30_000),
  },
};

export type AppConfig = typeof config;
