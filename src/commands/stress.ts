import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { readBoolFlag, readStringFlag } from '../args.js';
import { formatCsv, formatPct, formatUsd, formatSignedUsd, renderTable } from '../format.js';
import { parsePortfolioSnapshot } from './diff.js';
import { runOverview } from './overview.js';

const STABLE_TOKENS = new Set(['USDC', 'USDT', 'USDH', 'USDE', 'DAI', 'FEUSD']);
const DEFAULT_MOVES = [-50, -30, -20, -10, 10, 20, 30, 50];

export function parseMoves(value?: string): number[] {
  if (value === undefined) return [...DEFAULT_MOVES];
  const parts = value.split(',');
  if (parts.length > 30) throw new Error('--moves accepts at most 30 price movements.');
  const moves = parts.map((part) => {
    const text = part.trim();
    if (!/^[+-]?\d+(\.\d+)?$/.test(text)) {
      throw new Error('Invalid price movement "' + part + '". Use --moves=-20,-10,10,20.');
    }
    const n = Number(text);
    if (!Number.isFinite(n) || n < -100 || n > 1000) {
      throw new Error('Price movements must be between -100% and 1000%.');
    }
    return n === 0 ? 0 : n;
  });
  if (new Set(moves).size !== moves.length) throw new Error('--moves contains duplicate price movements.');
  return moves;
}

interface StressOptions {
  moves: readonly number[];
  coin?: string;
}

export function stressPortfolio(snapshot: ReturnType<typeof parsePortfolioSnapshot>, options: StressOptions) {
  const coin = options.coin?.trim();
  if (coin !== undefined && !coin) throw new Error('--coin cannot be empty.');
  const selected = coin?.toUpperCase();
  const perpetualMatches = (market: string) => selected === undefined || market.toUpperCase() === selected;
  const spotMatches = (token: string) => {
    const upper = token.toUpperCase();
    if (selected !== undefined) return upper === selected;
    return !STABLE_TOKENS.has(upper);
  };

  let perpCount = 0, spotCount = 0;
  const warnings: string[] = [];
  for (const w of snapshot.wallets) {
    for (const p of w.positions) {
      if (!perpetualMatches(p.coin)) continue;
      perpCount++;
      if ((p.markPx === null || p.markPx <= 0) && p.notionalUsd <= 0) {
        throw new Error('Cannot simulate ' + p.coin + ': the snapshot has no usable position price or notional value.');
      }
    }
    for (const s of w.spotHoldings) {
      if (s.total === 0) continue;
      if (s.priceUsd === null) {
        warnings.push('Unpriced Spot holding ' + s.coin + ' in wallet ' + w.address + ' is excluded from simulated changes.');
      } else if (spotMatches(s.coin)) {
        spotCount++;
      }
    }
  }
  if (selected !== undefined && !perpCount && !spotCount) {
    const knownUnpriced = snapshot.wallets.some((w) => w.spotHoldings.some((s) => s.coin.toUpperCase() === selected));
    if (!knownUnpriced) throw new Error('No position or Spot holding matches --coin ' + coin + '.');
  }

  const scenarios = options.moves.map((movePct) => {
    const fraction = movePct / 100;
    const wallets = snapshot.wallets.map((w) => {
      const liquidations: {
        coin: string; side: 'LONG' | 'SHORT'; scenarioPx: number; liquidationPx: number;
        leverageType: 'cross' | 'isolated';
      }[] = [];
      let perpChangeUsd = 0, spotChangeUsd = 0;
      for (const p of w.positions) {
        if (!perpetualMatches(p.coin)) continue;
        const hasPrice = p.markPx !== null && p.markPx > 0;
        const value = hasPrice ? Math.abs(p.size) * (p.markPx as number) : Math.abs(p.notionalUsd);
        perpChangeUsd += value * fraction * (p.side === 'LONG' ? 1 : -1);
        if (hasPrice && p.markPx !== null && p.liquidationPx !== null && p.liquidationPx > 0) {
          const scenarioPx = p.markPx * (1 + fraction);
          const reached = p.side === 'LONG' ? scenarioPx <= p.liquidationPx : scenarioPx >= p.liquidationPx;
          if (reached) {
            liquidations.push({
              coin: p.coin, side: p.side, scenarioPx, liquidationPx: p.liquidationPx,
              leverageType: p.leverageType,
            });
          }
        }
      }
      for (const s of w.spotHoldings) {
        if (s.priceUsd !== null && spotMatches(s.coin)) spotChangeUsd += s.valueUsd * fraction;
      }
      const changeUsd = perpChangeUsd + spotChangeUsd;
      return {
        address: w.address, label: w.label, initialEquityUsd: w.totalEquityUsd,
        perpChangeUsd, spotChangeUsd, changeUsd,
        estimatedEquityUsd: w.totalEquityUsd + changeUsd,
        liquidations,
      };
    });
    const sum = (key: 'perpChangeUsd' | 'spotChangeUsd' | 'changeUsd') =>
      wallets.reduce((total, w) => total + w[key], 0);
    const changeUsd = sum('changeUsd');
    const initialEquityUsd = snapshot.totals.totalEquityUsd;
    return {
      movePct, initialEquityUsd,
      perpChangeUsd: sum('perpChangeUsd'), spotChangeUsd: sum('spotChangeUsd'),
      changeUsd, estimatedEquityUsd: initialEquityUsd + changeUsd,
      changePct: initialEquityUsd > 0 ? changeUsd / initialEquityUsd * 100 : null,
      liquidationCount: wallets.reduce((n, w) => n + w.liquidations.length, 0),
      wallets,
    };
  });
  const worst = scenarios.reduce<(typeof scenarios)[number] | null>(
    (lowest, s) => lowest === null || s.changeUsd < lowest.changeUsd ? s : lowest, null,
  );
  return {
    capturedAtIso: snapshot.capturedAtIso, network: snapshot.network, dex: snapshot.dex,
    coin: coin ?? null,
    worstMovePct: worst?.movePct ?? null,
    warnings,
    assumptions: 'Static price simulation. Vault equity is unchanged. Stablecoin holdings are unchanged unless explicitly selected. Estimates exclude funding, trading costs and liquidation losses.',
    scenarios,
  };
}

export function renderStressCsv(report: ReturnType<typeof stressPortfolio>): string {
  const safe = (s: string): string =>
    /^[=+@-]/.test(s) || s.startsWith(String.fromCharCode(9)) || s.startsWith(String.fromCharCode(13)) ? "'" + s : s;
  return formatCsv(
    ['captured_at_iso', 'network', 'dex', 'coin_filter', 'move_pct', 'wallet', 'wallet_label',
      'initial_equity_usd', 'perp_change_usd', 'spot_change_usd', 'change_usd',
      'estimated_equity_usd', 'liquidation_count', 'liquidation_positions'],
    report.scenarios.flatMap((s) => s.wallets.map((w) => [
      safe(report.capturedAtIso), report.network, safe(report.dex), safe(report.coin ?? ''),
      s.movePct, safe(w.address), safe(w.label), w.initialEquityUsd,
      w.perpChangeUsd, w.spotChangeUsd, w.changeUsd, w.estimatedEquityUsd,
      w.liquidations.length, safe(w.liquidations.map((l) => l.coin + ':' + l.side).join(';')),
    ])),
  );
}

export async function runStress(flags: Map<string, string[]>, positionals: readonly string[]): Promise<void> {
  const usage = 'Usage: hl-portfolio stress [snapshot.json] [--address <0x...>] [--moves=-20,-10,10,20] [--coin <symbol>]';
  if (positionals.length > 1) throw new Error(usage);
  const saved = positionals[0];
  const liveOnly = ['address', 'addresses', 'wallets', 'dex', 'testnet'];
  const allowed = new Set([
    'moves', 'coin', 'json', 'format', 'out', ...(saved === undefined ? liveOnly : []),
  ]);
  for (const flag of flags.keys()) {
    if (!allowed.has(flag)) throw new Error('Flag --' + flag + ' is not supported by this stress command. ' + usage);
    if ((flags.get(flag)?.length ?? 0) > 1 && flag !== 'address' && flag !== 'addresses') {
      throw new Error('Flag --' + flag + ' can only be specified once.');
    }
  }
  const moves = parseMoves(readStringFlag(flags, 'moves'));
  const coin = readStringFlag(flags, 'coin');
  if (coin !== undefined && !coin.trim()) throw new Error('--coin cannot be empty.');
  const out = readStringFlag(flags, 'out');
  if (out !== undefined && !out.trim()) throw new Error('--out cannot be empty.');
  const json = readBoolFlag(flags, 'json', false);
  const formatFlag = readStringFlag(flags, 'format');
  const format = formatFlag ?? (json ? 'json' : out ? extname(out).toLowerCase().slice(1) || 'json' : 'json');
  if (!['json', 'csv', 'jsonl'].includes(format)) throw new Error('stress supports --format json, csv or jsonl.');
  if (json && format !== 'json') throw new Error('--json cannot be combined with --format ' + format + '.');

  let snapshot: ReturnType<typeof parsePortfolioSnapshot> | undefined;
  if (saved !== undefined) {
    snapshot = parsePortfolioSnapshot(readFileSync(saved, 'utf8'), saved);
  } else {
    const liveFlags = new Map([...flags].filter(([key]) => liveOnly.includes(key)));
    await runOverview(liveFlags, {
      onSnapshot: (value) => { snapshot = parsePortfolioSnapshot(JSON.stringify(value)); },
    });
  }
  if (!snapshot) throw new Error('No portfolio snapshot was returned.');
  const report = stressPortfolio(snapshot, { moves, ...(coin !== undefined ? { coin } : {}) });
  const serialised = format === 'csv' ? renderStressCsv(report) :
    format === 'jsonl' ? report.scenarios.map((s) => JSON.stringify(s) + String.fromCharCode(10)).join('') :
    JSON.stringify(report, null, 2) + String.fromCharCode(10);
  if (out !== undefined) {
    const path = resolve(out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, serialised, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    console.log('Portfolio stress test saved to ' + path);
    return;
  }
  if (json || formatFlag !== undefined) {
    process.stdout.write(serialised);
    return;
  }
  console.log('Hyperliquid portfolio stress test (' + report.network + ', ' + report.dex + ')');
  console.log('Snapshot: ' + report.capturedAtIso + '; prices: ' + (report.coin ?? 'all markets'));
  console.log(renderTable(
    [
      { header: 'Price move', align: 'right' }, { header: 'Perp change', align: 'right' },
      { header: 'Spot change', align: 'right' }, { header: 'Estimated equity', align: 'right' },
      { header: 'Equity change', align: 'right' }, { header: 'At liquidation', align: 'right' },
    ],
    report.scenarios.map((s) => [
      formatPct(s.movePct, true), formatSignedUsd(s.perpChangeUsd), formatSignedUsd(s.spotChangeUsd),
      formatUsd(s.estimatedEquityUsd), formatPct(s.changePct, true), String(s.liquidationCount),
    ]),
  ));
  if (report.worstMovePct !== null) console.log('Lowest estimated equity at price move: ' + formatPct(report.worstMovePct, true));
  const seen = new Set<string>();
  for (const s of report.scenarios) {
    for (const w of s.wallets) {
      for (const l of w.liquidations) {
        const key = JSON.stringify([w.address, l.coin]);
        if (seen.has(key)) continue;
        seen.add(key);
        console.log('Liquidation threshold: ' + w.label + ' ' + l.coin + ' ' + l.side +
          ' at ' + formatPct(s.movePct, true) + ' (liquidation price ' + l.liquidationPx + ')');
      }
    }
  }
  for (const warning of report.warnings) console.error('Warning: ' + warning);
  console.log(report.assumptions);
}
