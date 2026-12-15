/**
 * Redes e moedas aceitas na assinatura em cripto (mesmas opções e regras do herofixed).
 *
 * Stablecoins (USDC/USDT) em Base, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche e Ethereum
 * chegam na carteira EVM (`CRYPTO_RECEIVE_ADDRESS`, a mesma em todas as redes) e são lidas por
 * `eth_getLogs` (evento Transfer para a carteira). USDC, USDT e SOL na Solana chegam na carteira
 * Solana (`SOLANA_RECEIVE_ADDRESS`) e são lidos transação a transação ("finalized").
 *
 * O valor "quebrado" de cada cobrança (ex.: 60,4137 USDC) é o que liga o depósito à cobrança.
 */
import { createLogger } from '../core/logger.js';

const log = createLogger('billing');

export type ChainKind = 'evm' | 'solana';
export interface Chain {
  name: string;
  kind: ChainKind;
  confirmations?: number;
  /** Blocos por consulta de `eth_getLogs` */
  chunk?: number;
  rpcs?: () => Array<string | undefined>;
  tx: string;
  addr: string;
  token: string;
}

/** publicnode primeiro: é o público que aceita `eth_getLogs` de 1000 blocos (teste do herofixed). */
export const CHAINS: Record<string, Chain> = {
  solana: { name: 'Solana', kind: 'solana', tx: 'https://solscan.io/tx/', addr: 'https://solscan.io/account/', token: 'https://solscan.io/token/' },
  base: {
    name: 'Base', kind: 'evm', confirmations: 10, chunk: 1000,
    rpcs: () => [process.env.BASE_RPC, 'https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
    tx: 'https://basescan.org/tx/', addr: 'https://basescan.org/address/', token: 'https://basescan.org/token/',
  },
  polygon: {
    // RPCs públicos da Polygon limitam getLogs (drpc: 100 blocos, 1rpc: 50); 10 lotes de 50 = ~17 min por consulta
    name: 'Polygon', kind: 'evm', confirmations: 12, chunk: 50,
    rpcs: () => [process.env.POLYGON_RPC, 'https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org', 'https://1rpc.io/matic'],
    tx: 'https://polygonscan.com/tx/', addr: 'https://polygonscan.com/address/', token: 'https://polygonscan.com/token/',
  },
  arbitrum: {
    // publicnode exige token na Arbitrum; o RPC oficial aceita getLogs de 5000 blocos (blocos de 0,25 s)
    name: 'Arbitrum', kind: 'evm', confirmations: 40, chunk: 5000,
    rpcs: () => [process.env.ARBITRUM_RPC, 'https://arb1.arbitrum.io/rpc'],
    tx: 'https://arbiscan.io/tx/', addr: 'https://arbiscan.io/address/', token: 'https://arbiscan.io/token/',
  },
  optimism: {
    name: 'Optimism', kind: 'evm', confirmations: 10, chunk: 2000,
    rpcs: () => [process.env.OPTIMISM_RPC, 'https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io'],
    tx: 'https://optimistic.etherscan.io/tx/', addr: 'https://optimistic.etherscan.io/address/', token: 'https://optimistic.etherscan.io/token/',
  },
  bsc: {
    name: 'BNB Chain', kind: 'evm', confirmations: 15, chunk: 2000,
    rpcs: () => [process.env.BSC_RPC, 'https://bsc-rpc.publicnode.com'],
    tx: 'https://bscscan.com/tx/', addr: 'https://bscscan.com/address/', token: 'https://bscscan.com/token/',
  },
  avalanche: {
    name: 'Avalanche', kind: 'evm', confirmations: 5, chunk: 2000,
    rpcs: () => [process.env.AVALANCHE_RPC, 'https://avalanche-c-chain-rpc.publicnode.com'],
    tx: 'https://snowtrace.io/tx/', addr: 'https://snowtrace.io/address/', token: 'https://snowtrace.io/token/',
  },
  ethereum: {
    name: 'Ethereum', kind: 'evm', confirmations: 6, chunk: 500,
    rpcs: () => [process.env.ETH_RPC, 'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'],
    tx: 'https://etherscan.io/tx/', addr: 'https://etherscan.io/address/', token: 'https://etherscan.io/token/',
  },
};

export interface PayOption {
  key: string;
  chain: string;
  asset: 'USDC' | 'USDT' | 'SOL';
  /** Casas guardadas na cobrança */
  dec: number;
  /** Casas do contrato, quando diferentes (BNB Chain: 18) */
  raw?: number;
  native?: boolean;
  mint?: string;
  tokens?: string[];
  highFee?: boolean;
}

/** Ordem = ordem na tela (taxa mais baixa primeiro). */
const LIST: PayOption[] = [
  { key: 'sol-usdc', chain: 'solana', asset: 'USDC', dec: 6, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
  { key: 'sol-usdt', chain: 'solana', asset: 'USDT', dec: 6, mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' },
  { key: 'sol-sol', chain: 'solana', asset: 'SOL', dec: 9, native: true },
  { key: 'base-usdc', chain: 'base', asset: 'USDC', dec: 6, tokens: ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'] },
  { key: 'arb-usdc', chain: 'arbitrum', asset: 'USDC', dec: 6, tokens: ['0xaf88d065e77c8cC2239327C5EDb3A432268e5831'] },
  { key: 'arb-usdt', chain: 'arbitrum', asset: 'USDT', dec: 6, tokens: ['0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9'] },
  { key: 'op-usdc', chain: 'optimism', asset: 'USDC', dec: 6, tokens: ['0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85'] },
  { key: 'op-usdt', chain: 'optimism', asset: 'USDT', dec: 6, tokens: ['0x94b008aA00579c1307B0EF2c499aD98a8ce58e58'] },
  // Polygon: USDC nativo + USDC.e
  { key: 'polygon-usdc', chain: 'polygon', asset: 'USDC', dec: 6, tokens: ['0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', '0x2791bca1f2de4661ed88a30c99a7a9449aa84174'] },
  { key: 'polygon-usdt', chain: 'polygon', asset: 'USDT', dec: 6, tokens: ['0xc2132d05d31c914a87c6611c10748aeb04b58e8f'] },
  // BNB Chain: USDT/USDC com 18 casas no contrato; a cobrança guarda 6 e compara × 10^12
  { key: 'bsc-usdt', chain: 'bsc', asset: 'USDT', dec: 6, raw: 18, tokens: ['0x55d398326f99059fF775485246999027B3197955'] },
  { key: 'bsc-usdc', chain: 'bsc', asset: 'USDC', dec: 6, raw: 18, tokens: ['0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d'] },
  { key: 'avax-usdc', chain: 'avalanche', asset: 'USDC', dec: 6, tokens: ['0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E'] },
  { key: 'avax-usdt', chain: 'avalanche', asset: 'USDT', dec: 6, tokens: ['0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7'] },
  { key: 'eth-usdc', chain: 'ethereum', asset: 'USDC', dec: 6, tokens: ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'], highFee: true },
  { key: 'eth-usdt', chain: 'ethereum', asset: 'USDT', dec: 6, tokens: ['0xdAC17F958D2ee523a2206206994597C13D831ec7'], highFee: true },
];
export const OPTIONS: Record<string, PayOption> = Object.fromEntries(LIST.map((o) => [o.key, o]));
export const optionOf = (method: string): (PayOption & { net: Chain }) | null => {
  const o = OPTIONS[method];
  return o ? { ...o, net: CHAINS[o.chain] } : null;
};

/** Uma transferência que chegou na carteira. */
export interface Incoming {
  /** Id único da transferência (nunca paga duas cobranças) */
  providerId: string;
  /** Quanto chegou, nas casas da cobrança (`dec`) */
  units: number;
  /** Quando (s); nas EVM, lido do bloco só quando precisa */
  ts?: number;
  /** Bloco (EVM, hex) */
  block?: string;
}

// ---------------------------------------------------------------- EVM

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

async function jsonRpc(urls: Array<string | undefined>, method: string, params: unknown[], label: string): Promise<unknown> {
  let last = '';
  for (const url of urls.filter((u): u is string => !!u)) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15_000),
      });
      const j = (await r.json()) as { result?: unknown; error?: { message?: string } };
      if (j?.result !== undefined) return j.result;
      last = j?.error?.message || `HTTP ${r.status}`;
    } catch (e) {
      last = (e as Error).message;
    }
  }
  throw new Error(`${label} RPC indisponível (${last})`);
}

const evmRpc = (net: Chain, method: string, params: unknown[]) => jsonRpc(net.rpcs!(), method, params, net.name);

export async function blockNumber(net: Chain): Promise<number> {
  return parseInt(String(await evmRpc(net, 'eth_blockNumber', [])), 16);
}

/**
 * Transferências da moeda para a carteira entre `from` e o último bloco confirmado (no máximo 10
 * trechos por chamada; o resto fica para a próxima). Devolve até onde leu.
 */
export async function evmIncoming(o: PayOption & { net: Chain }, receiver: string, from: number): Promise<{ items: Incoming[]; next: number; done: boolean }> {
  const net = o.net;
  const safe = (await blockNumber(net)) - (net.confirmations ?? 6);
  const items: Incoming[] = [];
  const scale = 10n ** BigInt((o.raw ?? o.dec) - o.dec);
  let cur = Math.max(from, 0);
  for (let i = 0; i < 10 && cur <= safe; i++) {
    const to = Math.min(cur + (net.chunk ?? 1000) - 1, safe);
    const logs = (await evmRpc(net, 'eth_getLogs', [
      {
        fromBlock: '0x' + cur.toString(16),
        toBlock: '0x' + to.toString(16),
        address: o.tokens,
        topics: [TRANSFER, null, '0x' + receiver.toLowerCase().replace('0x', '').padStart(64, '0')],
      },
    ])) as Array<{ removed?: boolean; data: string; transactionHash: string; logIndex: string; blockNumber: string }>;
    for (const lg of logs ?? []) {
      if (lg.removed) continue;
      const value = BigInt(lg.data);
      items.push({ providerId: `${o.chain}:${lg.transactionHash.toLowerCase()}:${parseInt(lg.logIndex, 16)}`, units: Number(value / scale), block: lg.blockNumber });
    }
    cur = to + 1;
  }
  return { items, next: cur, done: cur > safe };
}

/** Hora (s) de um bloco EVM. */
export async function evmBlockTime(net: Chain, blockHex: string): Promise<number | undefined> {
  const blk = (await evmRpc(net, 'eth_getBlockByNumber', [blockHex, false]).catch(() => null)) as { timestamp?: string } | null;
  return blk?.timestamp ? parseInt(blk.timestamp, 16) : undefined;
}

// ---------------------------------------------------------------- Solana

/** Públicos sem chave: só o oficial; `SOLANA_RPC` = RPC próprio. */
const solRpcs = () => [process.env.SOLANA_RPC, 'https://api.mainnet-beta.solana.com'];
const solRpc = (method: string, params: unknown[]) => jsonRpc(solRpcs(), method, params, 'Solana');
/** assinatura+moeda → quanto entrou (cada transação é lida uma vez) */
const solSeen = new Map<string, number>();
let solTxVersion = 1;
const SOL_MAX_READS = 15;

interface SolTx {
  meta?: { err?: unknown; preBalances?: number[]; postBalances?: number[]; preTokenBalances?: SolTokenBal[]; postTokenBalances?: SolTokenBal[] };
  transaction?: { message?: { accountKeys?: Array<string | { pubkey: string }> } };
}
interface SolTokenBal {
  mint: string;
  owner?: string;
  uiTokenAmount?: { amount?: string };
}

/** getTransaction aceitando as versões novas de transação (a rede diz qual quer). */
async function solTx(signature: string): Promise<SolTx | null> {
  for (let i = 0; i < 3; i++) {
    try {
      return (await solRpc('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: solTxVersion, commitment: 'finalized' }])) as SolTx | null;
    } catch (e) {
      const m = /maxSupportedTransactionVersion"?\s*:\s*(\d+)/.exec((e as Error).message);
      const want = m ? Number(m[1]) : null;
      if (want == null || want === solTxVersion) throw e;
      solTxVersion = want;
    }
  }
  throw new Error('versão de transação da Solana não suportada');
}

/** Quanto da moeda entrou na carteira `owner` nesta transação (unidades mínimas). */
export function solReceived(tx: SolTx | null, owner: string, o: PayOption): number {
  if (!tx?.meta || tx.meta.err) return 0;
  if (o.native) {
    const keys = (tx.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === 'string' ? k : k.pubkey));
    const i = keys.indexOf(owner);
    if (i < 0) return 0;
    return Number(tx.meta.postBalances?.[i] ?? 0) - Number(tx.meta.preBalances?.[i] ?? 0);
  }
  const sum = (arr?: SolTokenBal[]) => (arr ?? []).filter((b) => b.mint === o.mint && b.owner === owner).reduce((a, b) => a + Number(b.uiTokenAmount?.amount ?? 0), 0);
  return sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances);
}

/** Entradas na carteira Solana desde `sinceS` (mais novas primeiro). */
export async function solIncoming(o: PayOption, owner: string, sinceS: number): Promise<Incoming[]> {
  let addrs = [owner];
  if (!o.native) {
    const accs = (await solRpc('getTokenAccountsByOwner', [owner, { mint: o.mint }, { encoding: 'jsonParsed', commitment: 'finalized' }])) as { value?: Array<{ pubkey: string }> };
    addrs = (accs?.value ?? []).map((a) => a.pubkey);
  }
  const out: Incoming[] = [];
  // RPC público limita getTransaction (~4/s): ritmo de 250 ms, até 15 leituras novas por rodada
  // (o resto fica para a próxima; o que já foi lido fica no cache) e para ao primeiro 429.
  let reads = 0;
  let limited = false;
  for (const addr of addrs) {
    if (limited) break;
    const sigs = (await solRpc('getSignaturesForAddress', [addr, { limit: 60, commitment: 'finalized' }])) as Array<{ signature: string; blockTime?: number; err?: unknown }>;
    for (const s of sigs ?? []) {
      if (s.blockTime && s.blockTime < sinceS) break;
      if (s.err) continue;
      const ck = `${s.signature}:${o.key}`;
      let got = solSeen.get(ck);
      if (got === undefined) {
        if (reads >= SOL_MAX_READS) break;
        if (reads++) await new Promise((r) => setTimeout(r, 250));
        let tx: SolTx | null;
        try {
          tx = await solTx(s.signature);
        } catch (e) {
          const msg = (e as Error).message;
          if (/too many requests|rate limit|429/i.test(msg)) {
            log.warn(`Solana RPC limitou as consultas; continua na próxima rodada (${msg})`);
            limited = true;
            break;
          }
          // uma transação com problema não pode travar a busca das outras
          log.warn(`transação solana ilegível ${s.signature.slice(0, 12)}: ${msg}`);
          continue;
        }
        if (!tx) continue; // ainda não finalizada
        got = solReceived(tx, owner, o);
        solSeen.set(ck, got);
        if (solSeen.size > 5000) solSeen.delete(solSeen.keys().next().value!);
      }
      if (got > 0) out.push({ providerId: `sol:${s.signature}`, units: got, ts: s.blockTime });
    }
  }
  return out;
}

/** Cotação do SOL em dólar: a mediana de três fontes, que precisam concordar (±3%). */
export async function solPrice(): Promise<number> {
  const get = async (url: string, pick: (j: any) => unknown) => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const v = Number(pick(await r.json()));
      return v > 1 && v < 100_000 ? v : null;
    } catch {
      return null;
    }
  };
  const xs = (
    await Promise.all([
      get('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd', (j) => j?.solana?.usd),
      get('https://api.kraken.com/0/public/Ticker?pair=SOLUSD', (j) => j?.result && (Object.values(j.result)[0] as any)?.c?.[0]),
      get('https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT', (j) => j?.price),
    ])
  )
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b);
  if (!xs.length) throw new Error('Cotação do SOL indisponível agora: tente de novo ou pague em USDC.');
  const mid = xs[Math.floor(xs.length / 2)];
  if (xs.length > 1 && (xs[xs.length - 1] - xs[0]) / mid > 0.03) throw new Error('Cotação do SOL instável agora: tente de novo em instantes.');
  return mid;
}
