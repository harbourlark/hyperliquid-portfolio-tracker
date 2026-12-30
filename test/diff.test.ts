import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PositionRow, WalletOverview } from '../src/analytics.js';
import { diffPortfolios, parsePortfolioSnapshot, renderDiffCsv } from '../src/commands/diff.js';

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

describe('portfolio snapshot differences', () => {
  it('detects opened, closed and flipped positions and spot changes', () => {
    const a = fixture(), b = fixture();
    const aw = a.wallets[0], bw = b.wallets[0];
    assert(aw && bw);
    aw.positions.push(position(A, 'ETH'));
    bw.positions[0] = { ...position(A, 'BTC'), side: 'SHORT', leverageValue: 5 };
    bw.positions.push(position(A, 'SOL'));
    bw.spotHoldings = [];
    b.capturedAtIso = '2026-01-01T00:01:00.000Z';
    b.totals.totalEquityUsd = 1200;
    b.risk.status = 'WARNING';
    const d = diffPortfolios(parse(a), parse(b));
    assert.equal(d.elapsedSeconds, 60);
    assert.equal(d.changes.find((r) => r.category === 'position' && r.coin === 'BTC')?.status, 'flipped');
    assert.equal(d.changes.find((r) => r.coin === 'ETH')?.status, 'closed');
    assert.equal(d.changes.find((r) => r.coin === 'SOL')?.status, 'opened');
    assert.equal(d.changes.find((r) => r.metric === 'leverage')?.after, '5x cross');
    assert.equal(d.changes.find((r) => r.category === 'spot')?.status, 'closed');
    assert.equal(d.changes.find((r) => r.category === 'risk')?.after, 'WARNING');
    assert.equal(d.changes.find((r) => r.category === 'total' && r.metric === 'totalEquityUsd')?.change, 100);
  });

  it('hides unchanged values and supports coin and value filters', () => {
    const a = fixture(), b = fixture();
    assert.equal(diffPortfolios(parse(a), parse(b)).changes.length, 0);
    assert(diffPortfolios(parse(a), parse(b), { includeUnchanged: true }).changes.length > 0);
    const p = b.wallets[0]?.positions[0];
    assert(p);
    p.notionalUsd = 305;
    const spot = b.wallets[0]?.spotHoldings[0];
    assert(spot);
    spot.valueUsd = 150;
    assert.deepEqual(
      diffPortfolios(parse(a), parse(b), { minChangeUsd: 10 }).changes.map((r) => r.category),
      ['spot'],
    );
    assert(diffPortfolios(parse(a), parse(b), { coin: 'BTC' }).changes.every((r) => r.coin === 'BTC'));
  });

  it('reports added and removed wallets without treating their holdings as closed', () => {
    const a = fixture(), b = fixture();
    b.wallets = [wallet(B)];
    const d = diffPortfolios(parse(a), parse(b));
    assert.deepEqual(d.changes.filter((r) => r.category === 'wallet').map((r) => r.status), ['removed', 'added']);
    assert(!d.changes.some((r) => r.category === 'position' || r.category === 'spot'));
  });

  it('rejects incompatible, reversed and invalid snapshots', () => {
    const a = fixture();
    assert.throws(() => diffPortfolios(parse(a), parse({ ...a, network: 'testnet' })), /mainnet and testnet/);
    assert.throws(() => diffPortfolios(parse(a), parse({ ...a, dex: 'xyz' })), /different perpetual DEXs/);
    assert.throws(() => diffPortfolios(parse(a), parse({ ...a, capturedAtIso: '2025-01-01T00:00:00Z' })), /older/);
    assert.throws(() => parsePortfolioSnapshot('a,b,c'), /JSON portfolio snapshot/);
    assert.throws(() => parse({ ...a, wallets: [] }), /wallets/);
  });

  it('exports CSV and protects text cells against spreadsheet formulas', () => {
    const a = fixture(), b = fixture();
    const w = b.wallets[0];
    assert(w);
    w.positions.push(position(A, '=FORMULA'));
    const csv = renderDiffCsv(diffPortfolios(parse(a), parse(b)));
    assert(csv.startsWith('category,wallet,coin,metric,status,before,after,change,change_pct\n'));
    assert(csv.includes("'=FORMULA"));
  });
});
