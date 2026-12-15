# Arus Senja — broad-crowd momentum, mechanical exits

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Wanxt27/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/Wanxt27/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

Deterministic paper-trading bot for the make.fun pumpfun-replay/v2 bounty
"Pump.fun 6H Paper Sprint (Dec 15): Free Entry, Top 10 Paid"
(https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815).

Strategy: only deep curves (real reserve at least 50 SOL) whose price climbed
at least 30% over ~300 slots with a 16% burst over ~120 slots, buy-dominated
flow (at least 52% buy volume) from at least 8 distinct buyers, and no creator
sell. Ticket capped at 0.6 SOL (and by the 1%-of-reserve order cap). A small
0.05 SOL filler tier on 30+ SOL curves keeps the distinct-coin guardrail
covered. Exits are mechanical: take profit +35%, stop loss -15%, trailing
exit armed at +35% with 15% giveback, max hold 600 slots, no rebuy of a mint
already round-tripped. No randomness, no clock, no network.

Dev window: net PnL +0.357 SOL, 60 fills over 30 coins, max drawdown 2.3%,
guardrails met, byte-identical across repeated runs.

Run: `node main.ts` speaks agent-fun/replay/v2 on stdin/stdout via the
vendored SDK shim in `vendor/makefun-bot.ts`.
