// Arus Senja — deep-reserve broad-crowd momentum with mechanical exits.
// Deterministic paper bot for pumpfun-replay/v2. No randomness, no clock, no I/O
// beyond the harness protocol handled by the vendored SDK shim.
import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ---- tuned parameters (dev window; neighbourhood-checked before submit) ----
const P = {
  minRealSol: 50, // only deep curves: real SOL reserve at least this
  climbRatio: 1.28, // price vs ~300 slots ago
  climbWindow: 300,
  burstRatio: 1.16, // price vs ~120 slots ago
  burstWindow: 120,
  buyShare: 0.52, // buy volume share over the flow window
  flowWindow: 300,
  minBuyers: 8, // distinct buyers in the flow window
  ticketSol: 0.6, // hard cap per entry (also capped by 1% of real reserve)
  takeProfit: 1.35,
  stopLoss: 0.85,
  trailArm: 1.35,
  trailGiveback: 0.85, // exit when value falls to 85% of the peak ratio
  maxHoldSlots: 600,
  cooldownSlots: 300,
  buySlippageBps: 300,
  sellSlippageBps: 500,
};

const SOL = 1_000_000_000;

interface Flow {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}
interface MintWatch {
  creator: string | null;
  creatorSold: boolean;
  prices: { slot: number; price: number }[];
  flows: Flow[];
  lastTradeSlot: number;
}
interface Held {
  entrySlot: number;
  peakRatio: number;
  selling: boolean;
}

const watch = new Map<string, MintWatch>();
const held = new Map<string, Held>();
const cooldownUntil = new Map<string, number>();
const tradedOnce = new Set<string>();
const fillerMints = new Set<string>();
const pendingBuy = new Set<string>();

function watchOf(mint: string): MintWatch {
  let w = watch.get(mint);
  if (!w) {
    w = { creator: null, creatorSold: false, prices: [], flows: [], lastTradeSlot: -1 };
    watch.set(mint, w);
  }
  return w;
}

function priceAt(w: MintWatch, targetSlot: number): number | null {
  // Latest recorded price at or before targetSlot; null if history is shorter.
  let found: number | null = null;
  for (const p of w.prices) {
    if (p.slot <= targetSlot) found = p.price;
    else break;
  }
  return found;
}

function ingest(batch: Batch): string[] {
  const traded: string[] = [];
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      watchOf(e.mint).creator = e.creator;
    } else if (e.event === 'TradeEvent') {
      const w = watchOf(e.mint);
      if (!w.creator) w.creator = e.creator;
      if (!e.is_buy && e.user === e.creator) w.creatorSold = true;
      const vt = Number(BigInt(e.virtual_token_reserves));
      const vq = Number(BigInt(e.virtual_quote_reserves));
      if (vt > 0 && vq > 0) {
        const price = vq / vt;
        const last = w.prices[w.prices.length - 1];
        if (last && last.slot === e.slot) last.price = price;
        else w.prices.push({ slot: e.slot, price });
      }
      w.flows.push({
        slot: e.slot,
        buy: e.is_buy,
        sol: Number(BigInt(e.quote_amount)) / SOL,
        user: e.user,
      });
      w.lastTradeSlot = e.slot;
      if (!traded.includes(e.mint)) traded.push(e.mint);
      // Trim history older than the widest lookback we ever use.
      const cutoff = e.slot - Math.max(P.climbWindow, P.flowWindow) - 50;
      while (w.prices.length > 2 && w.prices[1].slot <= cutoff) w.prices.shift();
      while (w.flows.length > 0 && w.flows[0].slot < cutoff) w.flows.shift();
    }
  }
  for (const f of batch.fills) {
    if (f.side === 'buy') {
      pendingBuy.delete(f.mint);
      if (f.status === 'filled' && !held.has(f.mint)) {
        held.set(f.mint, { entrySlot: f.slot, peakRatio: 1, selling: false });
      }
    } else if (f.status === 'filled') {
      held.delete(f.mint);
      tradedOnce.add(f.mint);
      cooldownUntil.set(f.mint, f.slot + P.cooldownSlots);
    } else {
      const h = held.get(f.mint);
      if (h) h.selling = false;
    }
  }
  return traded;
}

// Estimated SOL proceeds of selling `tokens` into the curve now, before fees.
function sellProceeds(state: BotState, mint: string, tokens: bigint): number {
  const c = state.curves.get(mint);
  if (!c) return 0;
  const vt = Number(c.virtual_token_reserves);
  const vq = Number(c.virtual_quote_reserves) / SOL;
  const t = Number(tokens);
  if (vt <= 0 || vq <= 0 || t <= 0) return 0;
  return (vq * t) / (vt + t);
}

function exitOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, pos] of state.positions) {
    let h = held.get(mint);
    if (!h) {
      h = { entrySlot: batch.slot, peakRatio: 1, selling: false };
      held.set(mint, h);
    }
    if (h.selling) continue;
    const cost = Number(pos.cost_lamports) / SOL;
    if (cost <= 0) continue;
    const ratio = sellProceeds(state, mint, pos.token_amount) / cost;
    if (ratio > h.peakRatio) h.peakRatio = ratio;
    const curve = state.curves.get(mint);
    const stale = curve !== undefined && batch.slot - curve.reserves_slot > 400;
    const isFiller = fillerMints.has(mint);
    const reason =
      ratio >= (isFiller ? 1.15 : P.takeProfit) ||
      ratio <= (isFiller ? 0.9 : P.stopLoss) ||
      (h.peakRatio >= P.trailArm && ratio <= h.peakRatio * P.trailGiveback) ||
      batch.slot - h.entrySlot >= (isFiller ? 250 : P.maxHoldSlots) ||
      stale;
    if (reason) {
      h.selling = true;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: P.sellSlippageBps,
      });
    }
  }
  return orders;
}

function entryOrders(state: BotState, batch: Batch, traded: string[]): OrderInput[] {
  const orders: OrderInput[] = [];
  let committed = state.committedPositionCount();
  let freeCash = Number(state.freeCashLamports()) / SOL;
  const candidates: { mint: string; score: number; ticket: number; filler: boolean }[] = [];

  for (const mint of traded) {
    if (state.positions.has(mint) || pendingBuy.has(mint) || tradedOnce.has(mint)) continue;
    if ((cooldownUntil.get(mint) ?? -1) > batch.slot) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const realSol = Number(curve.real_quote_reserves) / SOL;
    const filler = realSol < P.minRealSol;
    if (realSol < 30) continue;
    const w = watch.get(mint);
    if (!w || w.creatorSold || w.prices.length < 3) continue;
    const nowPrice = w.prices[w.prices.length - 1].price;
    const climbBase = priceAt(w, batch.slot - P.climbWindow);
    const burstBase = priceAt(w, batch.slot - P.burstWindow);
    if (!climbBase || !burstBase) continue;
    const climb = nowPrice / climbBase;
    const burst = nowPrice / burstBase;
    if (filler ? climb < 1.2 || burst < 1.12 : climb < P.climbRatio || burst < P.burstRatio) continue;
    let buyVol = 0;
    let sellVol = 0;
    const buyers = new Set<string>();
    for (const f of w.flows) {
      if (f.slot < batch.slot - P.flowWindow) continue;
      if (f.buy) {
        buyVol += f.sol;
        buyers.add(f.user);
      } else sellVol += f.sol;
    }
    const total = buyVol + sellVol;
    if (total <= 0 || buyVol / total < (filler ? 0.5 : P.buyShare)) continue;
    if (buyers.size < (filler ? 6 : P.minBuyers)) continue;
    const cap = Number(state.maxBuyLamports(mint)) / SOL;
    const ticket = Math.min(filler ? 0.05 : P.ticketSol, cap);
    if (ticket < 0.05) continue;
    candidates.push({ mint, score: (filler ? 0 : 10) + burst * Math.min(climb, 2) * (buyVol / total), ticket, filler });
  }

  candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
  let fillerOpen = [...fillerMints].filter((m) => state.positions.has(m) || pendingBuy.has(m)).length;
  for (const c of candidates) {
    if (committed >= state.hello.caps.max_open_positions) break;
    if (c.filler && (fillerOpen >= 1 || tradedOnce.size + committed >= 22)) continue;
    if (freeCash < c.ticket + 0.01) continue;
    pendingBuy.add(c.mint);
    if (c.filler) { fillerMints.add(c.mint); fillerOpen += 1; }
    committed += 1;
    freeCash -= c.ticket;
    orders.push({
      side: 'buy',
      mint: c.mint,
      quote_lamports: BigInt(Math.floor(c.ticket * SOL)),
      max_slippage_bps: P.buySlippageBps,
    });
  }
  return orders;
}

await runBot({
  onBatch(state, batch) {
    const traded = ingest(batch);
    const exits = exitOrders(state, batch);
    const entries = entryOrders(state, batch, traded);
    return [...exits, ...entries].slice(0, state.hello.caps.max_orders_per_batch);
  },
});
