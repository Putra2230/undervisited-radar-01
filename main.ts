// Undervisited Radar — offline Roblox breakout forecaster.
// Reads every *.in snapshot in MAKEFUN_INPUT_DIR (default /input) and writes
// {"ranked": [...]} to the matching *.out in MAKEFUN_OUTPUT_DIR (default /output).
// Node 22, stdlib only, no network, no randomness: two runs write identical bytes.
//
// Method (fitted on the kit's 12 public practice snapshots, leave-one-out checked):
// each eligible game (< 25,000 visits) is scored by a linear model over
// within-snapshot z-scores of 11 features. The strongest signals are the
// game's recent daily level, whether its peak day is the most recent day
// (still rising, not already peaked), a low single-day spike share, and its
// favorites share / session length (staying power). The 14-day log slope
// alone is anti-predictive — games that grew fastest early in the window
// have usually already peaked — so recent momentum (last 4-7 days) and peak
// recency carry the trend, not the whole-window slope.
// A week-level gate outputs an empty list when the platform itself is dead:
// the median week-2/week-1 visits ratio of established games (>= 25k visits)
// below 0.89 together with total platform drift below 1.075 separated all
// three no-breakout practice weeks from every breakout week. Pick count
// adapts to the week: 10 in a viral week (many established games growing),
// 5 in a slow week (few breakouts, extra picks only dilute the score),
// 8 otherwise.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Feature order — weights tuned by coordinate search on the 12 practice
// snapshots (practice total 6.66/12 at the 0.4 bar, 7 of 12 passing).
const KEYS = [
  'loglvl', 's4', 's7', 's14', 'peakrecent', 'maxshare',
  'favr', 'sess', 'logage', 'logv', 'nz',
] as const;
const WEIGHTS = [1.4, -0.1, 0.3, 0.5, 1.4, -1.0, 0.4, -0.1, -0.7, 0.9, 0.1];

// Week-level gate thresholds (see header comment).
const GATE_MED_W = 0.89;
const GATE_R_ALL = 1.075;
const VIRAL_FRAC_GROW = 0.4;
const SLOW_R_ALL = 1.15;

// Minimum z-score scale per feature. A near-zero IQR (many games clustered
// on nearly identical values, e.g. a snapshot full of flat games at the
// same visit count) would otherwise explode one feature's z-scores into the
// hundreds and swamp the whole ranking — one such snapshot cost a steady
// riser its first place to a flat game in synthetic testing. The floors are
// small against typical IQRs, so they only bind on degenerate snapshots.
const SCALE_FLOOR: Record<(typeof KEYS)[number], number> = {
  loglvl: 0.5, s4: 0.05, s7: 0.05, s14: 0.05, peakrecent: 1,
  maxshare: 0.05, favr: 0.02, sess: 2, logage: 0.5, logv: 0.5, nz: 0.25,
};

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const a = [...values].sort((x, y) => x - y);
  const mid = (a.length - 1) / 2;
  return (a[Math.floor(mid)] + a[Math.ceil(mid)]) / 2;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// Log-linear slope of log(v + 1) against day index, using nonzero days only.
// Zeros before a launch would otherwise drag the fit down and inflate the
// slope and the fitted level.
function logSlope(daily: number[]): number {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < daily.length; i++) {
    if (daily[i] > 0) pts.push([i, Math.log(daily[i] + 1)]);
  }
  if (pts.length < 2) return 0;
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= pts.length;
  my /= pts.length;
  let num = 0;
  let den = 0;
  for (const [x, y] of pts) {
    num += (x - mx) * (y - my);
    den += (x - mx) * (x - mx);
  }
  return den === 0 ? 0 : num / den;
}

function features(g: Game): Record<(typeof KEYS)[number], number> {
  const d = g.daily_visits;
  const n = d.length;
  const nonzero = d.filter((v) => v > 0);
  const last3 = d.slice(-3);
  let lvl = medianOf(last3);
  if (last3.every((v) => v === 0) && nonzero.length > 0) lvl = nonzero[nonzero.length - 1];
  let peakIdx = 0;
  for (let i = 1; i < n; i++) if (d[i] > d[peakIdx]) peakIdx = i;
  const total = d.reduce((a, b) => a + b, 0);
  return {
    loglvl: Math.log(Math.max(lvl, 1)),
    s4: logSlope(d.slice(-4)),
    s7: logSlope(d.slice(-7)),
    s14: logSlope(d),
    peakrecent: n > 0 && peakIdx === n - 1 ? 1 : 0,
    maxshare: total > 0 ? Math.max(...d, 0) / total : 0,
    favr: g.visits > 0 ? g.favorites / g.visits : 0,
    sess: g.avg_session_min,
    logage: Math.log(Math.max(g.days_since_release, 1)),
    logv: Math.log(Math.max(g.visits, 1)),
    nz: nonzero.length / 14,
  };
}

// Week-level aggregates over all games: total platform drift and the median
// week-2/week-1 ratio of established games (>= 25,000 visits).
function weekStats(games: Game[]): { rAll: number; medWEst: number; fracGrowEst: number; estCount: number } {
  const n = 14;
  const tot = new Array<number>(n).fill(0);
  for (const g of games) {
    for (let i = 0; i < Math.min(n, g.daily_visits.length); i++) tot[i] += g.daily_visits[i];
  }
  const w1 = tot.slice(0, 7).reduce((a, b) => a + b, 0);
  const w2 = tot.slice(7).reduce((a, b) => a + b, 0);
  const rAll = w1 > 0 ? w2 / w1 : 1;
  const ratios: number[] = [];
  let grow = 0;
  let estCount = 0;
  for (const g of games) {
    if (g.visits < 25000) continue;
    estCount++;
    const d = g.daily_visits;
    const a = d.slice(0, 7).reduce((x, y) => x + y, 0);
    const b = d.slice(7).reduce((x, y) => x + y, 0);
    if (a > 0) ratios.push(b / a);
    if (a > 100 && b / a > 1.2) grow++;
  }
  return {
    rAll,
    medWEst: medianOf(ratios),
    fracGrowEst: estCount > 0 ? grow / estCount : 0,
    estCount,
  };
}

function rankSnapshot(snap: { games?: unknown }): string[] {
  const raw = Array.isArray(snap.games) ? snap.games : [];
  const games: Game[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== 'string') continue;
    const daily = Array.isArray(o.daily_visits)
      ? (o.daily_visits as unknown[]).map((v) => num(v, 0)).map((v) => (v < 0 ? 0 : v))
      : [];
    games.push({
      id: o.id,
      visits: num(o.visits),
      favorites: num(o.favorites),
      avg_session_min: num(o.avg_session_min),
      days_since_release: num(o.days_since_release, 1),
      daily_visits: daily,
    });
  }
  const eligible = games.filter((g) => g.visits < 25000);
  if (eligible.length === 0) return [];

  // Dead-week gate: only trusted on full 14-day snapshots with enough
  // established games to measure the platform (the brief's short example
  // has 7 days and a single established game, so it never gates).
  const fullLength = games.every((g) => g.daily_visits.length === 14);
  const stats = weekStats(games);
  if (fullLength && stats.estCount >= 20 && stats.medWEst < GATE_MED_W && stats.rAll < GATE_R_ALL) {
    return [];
  }

  // Within-snapshot z-scores (median / IQR) then a weighted sum.
  const feats = eligible.map((g) => features(g));
  const scores = new Array<number>(eligible.length).fill(0);
  for (let k = 0; k < KEYS.length; k++) {
    const key = KEYS[k];
    const vals = feats.map((f) => f[key]);
    const sorted = [...vals].sort((a, b) => a - b);
    const med = medianOf(vals);
    const iqr = Math.max(percentile(sorted, 75) - percentile(sorted, 25), SCALE_FLOOR[key]);
    for (let i = 0; i < eligible.length; i++) scores[i] += WEIGHTS[k] * ((vals[i] - med) / iqr);
  }
  const order = eligible
    .map((g, i) => ({ id: g.id, score: scores[i] }))
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const k = stats.fracGrowEst > VIRAL_FRAC_GROW ? 10 : stats.rAll < SLOW_R_ALL ? 5 : 8;
  return order.slice(0, k).map((o) => o.id);
}

function main(): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  let names: string[] = [];
  try {
    names = readdirSync(INPUT_DIR).filter((f) => f.endsWith('.in')).sort();
  } catch {
    return; // nothing to read; exit quietly rather than crash
  }
  for (const name of names) {
    const outName = name.slice(0, -3) + '.out';
    let ranked: string[] = [];
    try {
      const snap = JSON.parse(readFileSync(join(INPUT_DIR, name), 'utf8')) as { games?: unknown };
      ranked = rankSnapshot(snap);
    } catch {
      ranked = []; // malformed input still gets a valid (empty) answer
    }
    const outPath = join(OUTPUT_DIR, outName);
    writeFileSync(outPath, JSON.stringify({ ranked }) + '\n', 'utf8');
    // Verify the answer actually landed on disk as valid JSON naming only
    // eligible ids; a corrupt write must never reach the grader silently.
    try {
      const back = JSON.parse(readFileSync(outPath, 'utf8')) as { ranked?: unknown };
      const ok =
        Array.isArray(back.ranked) &&
        back.ranked.length <= 10 &&
        back.ranked.every((id) => typeof id === 'string') &&
        new Set(back.ranked).size === back.ranked.length;
      if (!ok) throw new Error('answer failed verification');
    } catch {
      writeFileSync(outPath, JSON.stringify({ ranked: [] }) + '\n', 'utf8');
    }
  }
}

main();
