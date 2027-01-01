import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import type { PositionRow, WalletOverview } from '../src/analytics.js';
import { parsePortfolioSnapshot } from '../src/commands/diff.js';
import { parseMoves, stressPortfolio } from '../src/commands/stress.js';

const A = '0x' + '1'.repeat(40);
const B = '0x' + '2'.repeat(40);
function wallet(address: string): WalletOverview {
  return {
    address, label: address, perpEquityUsd: 1000, spotValueUsd: 100,
    vaultEquityUsd: 0, totalEquityUsd: 1100, marginUsedUsd: 100,
    marginRatioPct: 10, withdrawableUsd: 900, totalNotionalUsd: 300,
    unrealizedPnlUsd: 0, openPositionCount: 1,
    positions: [position(address, 'BTC')],
    spotHoldings: [{ wallet: address, walletLabel: address, coin: 'HYPE', total: 10, hold: 0, priceUsd: 10, valueUsd: 100 }],
  };
}
function position(walletAddress: string, coin: string): PositionRow {
  return {
    wallet: walletAddress, walletLabel: walletAddress, coin, side: 'LONG',
    size: 1, entryPx: 300, markPx: 300, notionalUsd: 300,
    leverageValue: 3, leverageType: 'cross', marginUsedUsd: 100,
    unrealizedPnlUsd: 0, roePct: 0, liquidationPx: null, liquidationDistancePct: null,
  };
}
function fixture() {
  const w = wallet(A);
  return {
    capturedAtIso: '2026-01-01T00:00:00.000Z', network: 'mainnet', dex: 'primary',
    totals: {
      totalEquityUsd: 1100, perpEquityUsd: 1000, spotValueUsd: 100, vaultEquityUsd: 0,
      marginUsedUsd: 100, withdrawableUsd: 900, totalNotionalUsd: 300,
      unrealizedPnlUsd: 0, openPositionCount: 1, marginRatioPct: 10,
      weightedMarginUsagePct: 10, grossLeverage: 0.3,
    },
    risk: { status: 'OK' },
    wallets: [w],
  };
}
const parse = (v: unknown) => parsePortfolioSnapshot(JSON.stringify(v));

describe('portfolio stress tests', () => {
  it('simulates long, short and Spot changes per wallet and reports liquidations', () => {
    const f = fixture();
    const first = f.wallets[0];
    assert(first && first.positions[0]);
    first.positions[0].liquidationPx = 240;
    first.spotHoldings.push({ wallet: A, walletLabel: A, coin: 'USDC', total: 200, hold: 0, priceUsd: 1, valueUsd: 200 });
    first.spotValueUsd += 200;
    first.totalEquityUsd += 200;
    f.totals.totalEquityUsd += 200;
    const second = wallet(B);
    second.positions = [{ ...position(B, 'BTC'), side: 'SHORT', liquidationPx: 390 }];
    second.spotHoldings = [];
    second.spotValueUsd = 0;
    second.totalEquityUsd = 1000;
    f.wallets.push(second);
    f.totals.totalEquityUsd += 1000;
    const r = stressPortfolio(parse(f), { moves: [-20, 0, 30] });
    assert.equal(r.scenarios[0]?.perpChangeUsd, 0);
    assert.equal(r.scenarios[0]?.spotChangeUsd, -20);
    assert.equal(r.scenarios[0]?.wallets[0]?.liquidations.length, 1);
    assert.equal(r.scenarios[0]?.wallets[1]?.liquidations.length, 0);
    assert.equal(r.scenarios[1]?.changeUsd, 0);
    assert.equal(r.scenarios[2]?.wallets[1]?.liquidations.length, 1);
    assert.equal(r.scenarios[2]?.changeUsd, 30);
    assert.equal(r.worstMovePct, -20);
  });

  it('targets individual markets and explicitly selected stablecoins', () => {
    const f = fixture();
    f.wallets[0]?.spotHoldings.push({ wallet: A, walletLabel: A, coin: 'USDC', total: 200, hold: 0, priceUsd: 1, valueUsd: 200 });
    assert.equal(stressPortfolio(parse(f), { moves: [-10], coin: 'btc' }).scenarios[0]?.changeUsd, -30);
    assert.equal(stressPortfolio(parse(f), { moves: [-10], coin: 'USDC' }).scenarios[0]?.changeUsd, -20);
    assert.throws(() => stressPortfolio(parse(f), { moves: [-10], coin: 'ETH' }), /No position/);
  });

  it('warns about unpriced holdings and validates movements', () => {
    const f = fixture();
    f.wallets[0]?.spotHoldings.push({ wallet: A, walletLabel: A, coin: 'UNKNOWN', total: 2, hold: 0, priceUsd: null, valueUsd: 0 });
    assert.equal(stressPortfolio(parse(f), { moves: [10] }).warnings.length, 1);
    assert.deepEqual(parseMoves('-100,+10.5,0'), [-100, 10.5, 0]);
    for (const invalid of ['', '-101', '1001', 'NaN', '10,', '10,10', '0x10']) {
      assert.throws(() => parseMoves(invalid));
    }
    assert.equal(parseMoves().length, 8);
  });

  it('runs offline and exports without overwriting existing files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hl-stress-'));
    try {
      const f = fixture();
      assert(f.wallets[0]);
      f.wallets[0].label = '=FORMULA';
      const input = join(dir, 'snapshot.json');
      const output = join(dir, 'stress.csv');
      writeFileSync(input, JSON.stringify(f));
      const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
      const run = (...args: string[]) => execFileSync(process.execPath, [cli, 'stress', input, ...args], { encoding: 'utf8', stdio: 'pipe' });
      const report: { scenarios: { changeUsd: number }[] } = JSON.parse(run('--moves=-10,10', '--json'));
      assert.equal(report.scenarios[0]?.changeUsd, -40);
      const lines = run('--moves=-10,10', '--format', 'jsonl').trim().split('\n');
      assert.equal(lines.length, 2);
      run('--moves=-10', '--out', output);
      const csv = readFileSync(output, 'utf8');
      assert(csv.includes("'=FORMULA"));
      assert.throws(() => run('--out', output));
      assert.equal(readFileSync(input, 'utf8'), JSON.stringify(f));
      assert.throws(() => run('--out', input));
      assert.throws(() => run('--testnet'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
