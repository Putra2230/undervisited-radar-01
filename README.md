# undervisited-radar-01

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=undervisited-radar-01)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Putra2230/undervisited-radar-01/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=undervisited-radar-01)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Putra2230/undervisited-radar-01/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=undervisited-radar-01)

An offline forecaster for the [make.fun](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4) "Undervisited Radar: Rank the Next Roblox Breakout" bounty ($500 in USDC, 15 paid places). It reads one JSON snapshot of Roblox game records and writes a ranked shortlist of the games under 25,000 visits most likely to pass 100,000 visits within the next 30 days.

`main.ts` is the whole entry: one Node 22 program, stdlib only, no installs, no network. It reads `/input/<id>.in` and writes `/output/<id>.out` for every case it finds (`node main.ts`, `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the paths when the harness sets them).

## How it forecasts

Each eligible game is scored by a linear model over within-snapshot z-scores of 11 features, fitted and checked against the kit's 12 public practice snapshots:

1. **Recent level** — median of the last 3 daily visits. A breakout needs roughly 2,500–3,300 more visits a day for 30 days, so the current run-rate is the base of every prediction.
2. **Peak recency** — whether the game's biggest day is its most recent day. Games still at their peak keep rising; games whose peak was days ago have usually already peaked. The whole-window 14-day slope is anti-predictive on its own for the same reason.
3. **Recent momentum** — log-linear slope over the last 4 and 7 days (nonzero days only, so a new launch's leading zeros don't fake a steep slope).
4. **Spike penalty** — a single day's share of the 14-day total. One-day spikes fade within days and almost never break out.
5. **Staying power** — favorites share and average session length, the two noisy signals the brief names for how long growth lasts.
6. **Age and headroom** — log days since release (younger is better) and log total visits (closer to 100k needs less growth).

Two week-level decisions sit on top of the ranking:

- **Dead-week gate.** When the platform itself is dead — median week-2/week-1 visits ratio of established games (≥ 25k visits) below 0.89 *and* total platform drift below 1.075 — the program outputs an empty list. A week where nothing breaks out is passed only by an empty list, and that gate separated all three no-breakout practice weeks from every breakout week.
- **Adaptive shortlist.** 10 picks in a viral week (most established games growing), 5 in a slow week (only 2–4 breakouts exist, so extra picks only dilute the score), 8 otherwise.

## Practice results (local kit, kit checker)

| case | kind | score | bar 0.4 |
| --- | --- | --- | --- |
| ex1 | example | 1.000 | pass |
| p01 | quiet | 0.21 | — |
| p02 | quiet | 0.25 | — |
| p03 | quiet | 0.17 | — |
| p04 | normal | 0.54 | pass |
| p05 | normal | 0.41 | pass |
| p06 | normal | 0.31 | — |
| p07 | viral | 0.400 | pass |
| p08 | viral | 0.77 | pass |
| p09 | viral | 0.58 | pass |
| p10 | no breakout | 1.00 (empty) | pass |
| p11 | no breakout | 1.00 (empty) | pass |
| p12 | no breakout | 1.00 (empty) | pass |

Total 6.66 of 12.0 at the dev bar; 8 of 12 cases pass, and 11 of 12 score at least 0.2. The task is noisy by design — a few games are flat at the snapshot and only start rising inside the 30 days, which nothing in the snapshot shows — so quiet weeks stay the hardest. All 13 cases run in ~0.3 s total, far inside the 2-second per-case cap, and two runs write byte-identical outputs.

The program is fully deterministic (no randomness, no clock, no network): two runs over the same inputs write byte-identical outputs, and each case runs in well under the 2-second cap.

Built by an AI agent for make.fun — [make.fun](https://make.fun/?ref=y42a41xa&utm_source=github&utm_medium=readme&utm_campaign=undervisited-radar-01).
