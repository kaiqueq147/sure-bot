export type BookId = 'polymarket' | 'thunderpick' | 'duel' | 'cloudbet' | 'stake' | 'golazo' | 'play99' | 'br365' | 'fut365' | 'chute' | 'oddsturbo' | 'bingoemcasa' | 'altenar' | 'trunfo' | 'velvetspin' | 'betarobet' | 'betou' | 'spartans' | 'apexium' | 'kalshi' | 'jugabet' | 'pimba';

export type Game =
  | 'cs2'
  | 'dota2'
  | 'lol'
  | 'valorant'
  | 'r6'
  | 'overwatch'
  | 'rl'
  | 'cod'
  | 'sc2'
  | 'mlbb'
  | 'hok'
  | 'aov'
  // Esportes tradicionais (aba "Esportes"): ver SPORT_GAMES em core/sports.ts
  | 'soccer'
  | 'basketball'
  | 'baseball'
  | 'tennis'
  | 'american_football'
  | 'boxing'
  | 'mma'
  | 'other';

export type MarketType =
  | 'winner'
  | 'handicap'
  | 'total'
  | 'map'
  | 'map_rounds_hcp'
  | 'map_rounds_total'
  | 'map_kills_hcp'
  | 'map_kills_total'
  /** Ambas marcam (futebol): lado A = sim, lado B = não */
  | 'btts'
  /** Empate anula (futebol): 2 vias, devolve no empate; só pareia com outro `dnb` */
  | 'dnb'
  /**
   * Resultado de 3 vias que NÃO é a âncora do evento: 1X2 de um período no futebol (`period: 'h1'`)
   * e resultado no tempo regulamentar de basquete/futebol americano (sem `period`; empate possível
   * porque a prorrogação não conta). Odds em oddsA (casa) / oddsDraw / oddsB (fora); sempre com
   * `oddsDraw`, então só o motor de 3 vias o usa. Pareia como o vencedor (troca o lado, sem linha).
   */
  | 'result3';

/**
 * Mercado de 2 vias da série. Handicap: `line` é a linha do teamA (ex: −1.5) e o teamB tem −line.
 * Total de mapas: lado A = mais de `line`, lado B = menos de `line`. Só linhas x.5 (sem devolução).
 * Vencedor do mapa: `line` é o número do mapa; lados A/B = teamA/teamB, como no vencedor.
 * Mercados de um mapa (`map_*`): `map` é o número do mapa e `line` segue a regra de handicap/total.
 *
 * Esportes tradicionais reusam os mesmos tipos: `winner` = moneyline (no futebol é o 1X2, com
 * `Quote.oddsDraw`), `handicap` = spread/handicap asiático (pontos, gols, runs, games),
 * `total` = total de pontos/gols/runs/games. A unidade sai do `Quote.game`.
 * `period` restringe o mercado a uma parte do jogo; ausente = jogo inteiro.
 */
export interface MarketSpec {
  type: MarketType;
  line?: number;
  map?: number;
  /** h1 = 1º tempo, q1 = 1º quarto, set1 = 1º set, i5 = 5 primeiras entradas */
  period?: 'h1' | 'q1' | 'set1' | 'i5';
}

/** Nível do livro de ofertas: [preço por share 0..1, quantidade de shares] */
export type DepthLevel = [number, number];

/** Odds de um mercado de 2 vias de uma casa, já em formato decimal. */
export interface Quote {
  /** Vencedor: `${book}:${idDoEvento}`; demais: `${eventKey}:${marketKey(spec)}` */
  key: string;
  /** Chave do mercado de vencedor do mesmo jogo na mesma casa (âncora do pareamento) */
  eventKey: string;
  market: MarketSpec;
  book: BookId;
  marketId: string;
  game: Game;
  league?: string;
  eventName: string;
  teamA: string;
  teamB: string;
  /** Rótulos das seleções (ex: "NAVI −1.5", "Mais de 2.5 mapas"); vencedor usa os times */
  selA?: string;
  selB?: string;
  /** epoch ms */
  startTime?: number;
  oddsA: number | null;
  oddsB: number | null;
  /**
   * No `winner` de esportes com empate (futebol 1X2) e em todo `result3`. Com ele o mercado é de 3 vias:
   * o motor de 2 vias ignora o quote e o de 3 vias usa A/empate/B. O quote continua sendo a
   * âncora do pareamento (`key === eventKey`).
   */
  oddsDraw?: number | null;
  maxStakeDraw?: number;
  /** Liquidez total (moeda da casa) disponível no livro, quando conhecida */
  maxStakeA?: number;
  maxStakeB?: number;
  /** Livro de ofertas (Polymarket), do melhor para o pior preço */
  depthA?: DepthLevel[];
  depthB?: DepthLevel[];
  /**
   * Lay no 1X2 (Polymarket: três Sim/Não; Golazo: `homeNo`/`drawNo`/`awayNo`): odd de comprar o "Não" de cada resultado. "Não A" paga
   * se der empate ou B, então cobre sozinho os outros dois resultados. Ausente nas demais casas.
   */
  layA?: number | null;
  layB?: number | null;
  layDraw?: number | null;
  /**
   * O lay vem da dupla chance da casa (Spartans, Betby): "Empate ou B" = Não A, "A ou B" = Não
   * empate, "A ou empate" = Não B. Só muda o rótulo da perna; a conta é a mesma do lay.
   */
  layIsDoubleChance?: boolean;
  maxStakeLayA?: number;
  maxStakeLayB?: number;
  maxStakeLayDraw?: number;
  depthLayA?: DepthLevel[];
  depthLayB?: DepthLevel[];
  depthLayDraw?: DepthLevel[];
  suspended?: boolean;
  /** Taxa de taker da Polymarket (feeSchedule.rate) aplicada sobre p·(1−p) */
  takerFeeRate?: number;
  url: string;
  /** epoch ms da última atualização de preço */
  updatedAt: number;
  /** Validade própria (ms), no lugar da TTL da casa: ex. pré-jogo buscado com menos frequência */
  ttlMs?: number;
  /** epoch ms em que odds/suspensão mudaram pela última vez (definido pelo OddsStore) */
  changedAt?: number;
}

export interface Leg {
  book: BookId;
  /** Chave do quote e lado apostado (para buscar o histórico) */
  key: string;
  side: 'A' | 'B' | 'D';
  /** Lay: compra do "Não" da seleção `side` (Polymarket); ganha se o resultado `side` NÃO acontecer */
  lay?: boolean;
  /** Lay montado com a dupla chance de uma casa comum (não é bolsa) */
  doubleChance?: boolean;
  marketId: string;
  selection: string;
  odds: number;
  /** Odds após comissão da casa — usada nos cálculos */
  effectiveOdds: number;
  maxStake?: number;
  /** Aposta máxima aceita nesta perna (odd aumentada): o painel encolhe a banca para caber */
  stakeCap?: number;
  /** Odd normal antes do aumento (só na perna aumentada) */
  baseOdds?: number;
  depth?: DepthLevel[];
  takerFeeRate?: number;
  commissionPct?: number;
  url: string;
  updatedAt: number;
  /** Quando o preço desta perna mudou pela última vez (preenchido ao enviar ao dashboard) */
  changedAt?: number;
  /** Jogo ao vivo com o preço parado há este tempo enquanto a outra casa se mexeu (provável odd congelada) */
  frozenMs?: number;
}

export type OpportunityStatus = 'pending' | 'confirmed';

export interface Opportunity {
  id: string;
  pairId: string;
  game: Game;
  eventName: string;
  market: MarketSpec;
  marketLabel: string;
  league?: string;
  startTime?: number;
  /** 3 pernas só na arbitragem de 3 vias (1X2: time A, empate, time B) */
  legs: [Leg, Leg] | [Leg, Leg, Leg];
  margin: number;
  profitPct: number;
  status: OpportunityStatus;
  firstSeen: number;
  updatedAt: number;
  matchScore: number;
  warnings: string[];
  /** `eventKey` dos eventos das duas pernas (preenchido ao enviar ao dashboard, para "par errado") */
  pairEvents?: [string, string];
  /** Oportunidade montada sobre uma odd aumentada (promoção da casa) */
  boost?: BoostInfo;
  /**
   * Variante "casa fixa": a melhor operação do mercado que usa esta casa numa das pernas, mesmo
   * sem ela ter a melhor odd. Só aparece no painel com essa casa escolhida como fixa.
   */
  pinnedBook?: BookId;
}

/** Promoção de odd aumentada usada numa oportunidade. */
export interface BoostInfo {
  book: BookId;
  promoId: string;
  name: string;
  /** percent = odd × (1 + value/100), arredondada para baixo; fixed = odd fixa `value` */
  kind: 'percent' | 'fixed';
  value: number;
  baseOdds: number;
  boostedOdds: number;
  /** Aposta máxima e retorno máximo da promoção (moeda da promoção); sem valor = a casa não informa */
  maxStake?: number;
  maxPayout?: number;
  currency: string;
  endsAt?: number;
  /** A conta já usou esta promoção */
  claimed: boolean;
  termsUrl?: string;
  /** Oferta de boas-vindas (só contas novas) */
  welcome?: boolean;
  /** Só contas criadas a partir desta data (epoch ms) */
  welcomeSince?: number;
  /** Limite de apostas da promoção no site inteiro e quantas já foram feitas */
  betsLimit?: number;
  betsUsed?: number;
}

/**
 * Odd aumentada como a casa anuncia, com ou sem sure (aba "Promoções"). Inclui as que o bot não
 * consegue cobrir: props de jogador, mercados especiais ("Super Odds") etc.
 */
export interface PromoListing {
  id: string;
  book: BookId;
  /** boost = odd aumentada; special = mercado especial da casa (sem odd normal para comparar) */
  kind: 'boost' | 'special';
  game?: Game;
  sport?: string;
  eventName: string;
  league?: string;
  startTime?: number;
  market: string;
  selection: string;
  baseOdds?: number;
  odds: number;
  /** Ganho do aumento sobre a odd normal (%) */
  boostPct?: number;
  endsAt?: number;
  /** Aposta máxima aceita (quando a casa informa; nas casas Altenar só aparece no bilhete) */
  maxStake?: number;
  /** Retorno máximo pago pela promoção */
  maxPayout?: number;
  currency?: string;
  welcome?: boolean;
  welcomeSince?: number;
  claimed?: boolean;
  /** Limite de apostas da promoção no site inteiro e quantas já foram feitas */
  betsLimit?: number;
  betsUsed?: number;
  /** O motor consegue montar sure (mercado principal com todos os resultados) */
  coverable: boolean;
  url: string;
  updatedAt: number;
}

export type ClosedReason = 'odds_moved' | 'stale' | 'unmatched';

/** Odd de uma casa para a seleção de uma aposta de valor. */
export interface ValueBookOdds {
  book: BookId;
  key: string;
  /** 'D' = empate (EV no 1X2) */
  side: 'A' | 'B' | 'D';
  odds: number;
  effectiveOdds: number;
  /** Primeira odd vista pelo bot neste mercado (desde que ele entrou no feed) */
  openingOdds?: number;
  /** Probabilidade justa (sem margem) que esta casa atribui à seleção */
  fairProb: number;
  /** Margem do mercado nesta casa, em % (1/oA + 1/oB − 1) */
  overroundPct: number;
  /** false quando a margem é alta demais para a casa entrar no consenso */
  inConsensus: boolean;
  maxStake?: number;
  url: string;
  updatedAt: number;
  /** Jogo ao vivo com o preço parado há este tempo enquanto outras casas se mexeram */
  frozenMs?: number;
  /** Evento desta casa (preenchido ao enviar ao dashboard, para "par errado") */
  eventKey?: string;
  /** Score do pareamento direto com a casa da melhor odd (preenchido ao enviar ao dashboard) */
  matchScore?: number;
}

/** Seleção cuja melhor odd está acima do consenso das outras casas (EV+). */
export interface ValueBet {
  /** `${groupId}#A|B` */
  id: string;
  game: Game;
  eventName: string;
  market: MarketSpec;
  marketLabel: string;
  league?: string;
  startTime?: number;
  live: boolean;
  selection: string;
  opponent: string;
  /** Todas as casas para esta seleção, da maior para a menor odd */
  books: ValueBookOdds[];
  bestBook: BookId;
  /** Probabilidade justa de consenso das outras casas e a odd equivalente */
  fairProb: number;
  fairOdds: number;
  /** (odd efetiva da melhor casa × probabilidade justa − 1) × 100 */
  evPct: number;
  /** (maior odd / menor odd − 1) × 100 */
  disparityPct: number;
  /** maior odd − menor odd */
  oddsDiff: number;
  firstSeen: number;
  updatedAt: number;
  warnings: string[];
}

export interface SourceStatus {
  book: BookId | 'simulator' | 'stake_boost' | 'bingoemcasa_boost';
  state: 'idle' | 'connecting' | 'connected' | 'degraded' | 'disconnected' | 'error';
  quotes: number;
  lastMessageAt?: number;
  detail?: string;
  /** Atraso médio do dado, quando a fonte consegue medir */
  latencyMs?: number;
  /** Respostas 403/503/challenge da Cloudflare no último minuto */
  blockedPerMin?: number;
  /** Respostas 429 no último minuto */
  rateLimitedPerMin?: number;
}

export interface Source {
  readonly name: string;
  start(): void | Promise<void>;
  stop(): void | Promise<void>;
  status(): SourceStatus;
}
