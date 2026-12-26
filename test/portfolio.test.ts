import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  PerpAccountSummaryResponse,
  SpotBalancesResponse,
  UserFill,
  UserFunding,
  UserNonFundingLedgerUpdate,
} from '@siebly/hyperliquid-api';
import {
  aggregatePnl,
  buildTaxLedgerRows,
  buildWalletOverview,
  combineWalletOverviews,
  computeLiquidationDistancePct,
  computeMarginRatioPct,
  computeNetCoinExposure,
  evaluateMarginHealth,
  renderTaxLedgerCsv,
} from '../src/analytics.js';
import { parseArgs, readAddressFlags, readIntegerFlag, readNumberFlag } from '../src/args.js';
import {
  renderPortfolioSnapshotCsv,
  renderPortfolioSnapshotJson,
  renderPortfolioSnapshotJsonl,
  resolveSnapshotFormat,
  SNAPSHOT_CSV_HEADERS,
  type PortfolioSnapshot,
} from '../src/snapshot.js';
import { parseExportFormat } from '../src/commands/export.js';
import { escapeCsvCell } from '../src/format.js';
import { parseWalletsFileContent, resolveWallets, validateAddress } from '../src/wallets.js';

const ADDR_A = '0x1111111111111111111111111111111111111111';
const ADDR_B = '0x2222222222222222222222222222222222222222';

function makeFill(overrides: Partial<UserFill>): UserFill {
  return {
    closedPnl: '0',
    coin: 'BTC',
    crossed: true,
    dir: 'Open Long',
    fee: '1.50',
    feeToken: 'USDC',
    hash: '0xabc',
    oid: 101,
    px: '100000',
    side: 'B',
    startPosition: '0',
    sz: '0.1',
    time: 1_766_000_000_000,
    tid: 1,
    ...overrides,
  };
}

describe('wallet validation and resolution', () => {
  it('accepts valid 0x addresses and normalises to lowercase', () => {
    const mixed = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
    assert.equal(validateAddress(mixed), mixed.toLowerCase());
  });

  it('rejects malformed addresses', () => {
    assert.throws(() => validateAddress('0x1234'), /Invalid Hyperliquid wallet address/);
    assert.throws(() => validateAddress('not-an-address'), /Invalid Hyperliquid wallet address/);
  });

  it('deduplicates comma-separated and repeated --address flags', () => {
    const wallets = resolveWallets({
      addressFlags: [`${ADDR_A},${ADDR_B}`, '0x' + ADDR_A.slice(2).toUpperCase()],
    });
    assert.equal(wallets.length, 2);
    assert.equal(wallets[0]?.address, ADDR_A);
    assert.equal(wallets[1]?.address, ADDR_B);
  });

  it('parses JSON and text wallet files with labels', () => {
    const jsonWallets = parseWalletsFileContent(
      JSON.stringify([
        { address: ADDR_A, label: 'Main Perp' },
        ADDR_B,
      ]),
      'wallets.json',
    );
    assert.equal(jsonWallets.length, 2);
    assert.equal(jsonWallets[0]?.label, 'Main Perp');
    assert.equal(jsonWallets[1]?.address, ADDR_B);

    const textWallets = parseWalletsFileContent(
      `# Comment line\n${ADDR_A} Vault Alpha\n${ADDR_B}\n`,
      'wallets.txt',
    );
    assert.equal(textWallets.length, 2);
    assert.equal(textWallets[0]?.label, 'Vault Alpha');
  });
});

describe('flag and guard validation', () => {
  it('rejects invalid --days and --format values', () => {
    const badDays = parseArgs(['pnl', '--days', '0']);
    assert.throws(() => readIntegerFlag(badDays.flags, 'days', 30, 1, 3650), /between 1 and 3650/);

    const nonIntDays = parseArgs(['pnl', '--days', 'abc']);
    assert.throws(() => readIntegerFlag(nonIntDays.flags, 'days', 30, 1, 3650), /must be an integer/);

    assert.equal(parseExportFormat('csv'), 'csv');
    assert.equal(parseExportFormat('JSON'), 'json');
    assert.throws(() => parseExportFormat('xlsx'), /Invalid --format/);
  });

  it('rejects unknown flags', () => {
    assert.throws(() => parseArgs(['overview', '--bogus']), /Unknown flag/);
  });
});

describe('PnL, win-rate, fee, and funding aggregation', () => {
  const fills: UserFill[] = [
    makeFill({ coin: 'BTC', dir: 'Open Long', closedPnl: '0', fee: '2.00', px: '100000', sz: '0.1' }),
    makeFill({ coin: 'BTC', dir: 'Close Long', closedPnl: '350.00', fee: '2.50', builderFee: '0.50', px: '103500', sz: '0.1', side: 'A' }),
    makeFill({ coin: 'ETH', dir: 'Close Short', closedPnl: '-100.00', fee: '1.00', px: '3000', sz: '1', side: 'B' }),
    makeFill({ coin: 'ETH', dir: 'Close Long', closedPnl: '50.00', fee: '1.00', px: '3050', sz: '1', side: 'A' }),
  ];

  const fundings: UserFunding[] = [
    {
      time: 1_766_001_000_000,
      hash: '0xf1',
      delta: { coin: 'BTC', fundingRate: '0.0001', nSamples: null, szi: '0.1', type: 'funding', usdc: '-3.25' },
    },
    {
      time: 1_766_002_000_000,
      hash: '0xf2',
      delta: { coin: 'ETH', fundingRate: '-0.0002', nSamples: null, szi: '-1', type: 'funding', usdc: '4.75' },
    },
  ];

  it('computes net PnL, fees, funding, win rate, and profit factor accurately', () => {
    const summary = aggregatePnl({ fills, fundings });
    assert.equal(summary.fillCount, 4);
    assert.equal(summary.closingFillCount, 3);
    assert.equal(summary.wins, 2);
    assert.equal(summary.losses, 1);
    assert.ok(Math.abs((summary.winRatePct ?? 0) - 66.6666) < 0.01);
    assert.equal(summary.grossProfitUsd, 400);
    assert.equal(summary.grossLossUsd, 100);
    assert.equal(summary.profitFactor, 4);
    assert.equal(summary.realizedPnlUsd, 300);
    assert.equal(summary.feesUsd, 7);
    assert.equal(summary.fundingUsd, 1.5);
    assert.equal(summary.netPnlUsd, 294.5);
    assert.equal(summary.byCoin.length, 2);
    assert.equal(summary.byCoin[0]?.coin, 'BTC');
  });

  it('filters fills and funding by --coin', () => {
    const ethOnly = aggregatePnl({ fills, fundings, coinFilter: 'eth' });
    assert.equal(ethOnly.fillCount, 2);
    assert.equal(ethOnly.realizedPnlUsd, -50);
    assert.equal(ethOnly.feesUsd, 2);
    assert.equal(ethOnly.fundingUsd, 4.75);
    assert.equal(ethOnly.netPnlUsd, -47.25);
  });
});

describe('multi-wallet overview and liquidation distance', () => {
  it('computes long and short liquidation distances', () => {
    assert.ok(Math.abs((computeLiquidationDistancePct('LONG', 100, 80) ?? 0) - 20) < 0.001);
    assert.ok(Math.abs((computeLiquidationDistancePct('SHORT', 100, 125) ?? 0) - 25) < 0.001);
    assert.equal(computeLiquidationDistancePct('LONG', 100, null), null);
  });

  it('sums perp, spot, and vault equity across wallets', () => {
    const perpA: PerpAccountSummaryResponse = {
      assetPositions: [
        {
          type: 'oneWay',
          position: {
            coin: 'BTC',
            cumFunding: { allTime: '0', sinceChange: '0', sinceOpen: '0' },
            entryPx: '95000',
            leverage: { type: 'cross', value: 10 },
            liquidationPx: '85000',
            marginUsed: '1000',
            maxLeverage: 50,
            positionValue: '10000',
            returnOnEquity: '0.5',
            szi: '0.1',
            unrealizedPnl: '500',
          },
        },
      ],
      crossMaintenanceMarginUsed: '250',
      crossMarginSummary: { accountValue: '5000', totalMarginUsed: '1000', totalNtlPos: '10000', totalRawUsd: '4500' },
      marginSummary: { accountValue: '5000', totalMarginUsed: '1000', totalNtlPos: '10000', totalRawUsd: '4500' },
      time: 1_766_000_000_000,
      withdrawable: '4000',
    };

    const spotA: SpotBalancesResponse = {
      balances: [
        { coin: 'USDC', entryNtl: '0', hold: '0', token: 0, total: '1200' },
        { coin: 'HYPE', entryNtl: '500', hold: '0', token: 150, total: '100' },
      ],
    };

    const perpB: PerpAccountSummaryResponse = {
      assetPositions: [],
      crossMaintenanceMarginUsed: '0',
      crossMarginSummary: { accountValue: '2000', totalMarginUsed: '0', totalNtlPos: '0', totalRawUsd: '2000' },
      marginSummary: { accountValue: '2000', totalMarginUsed: '0', totalNtlPos: '0', totalRawUsd: '2000' },
      time: 1_766_000_000_000,
      withdrawable: '2000',
    };

    const spotPrices = new Map<string, number>([
      ['USDC', 1],
      ['HYPE', 25],
    ]);
    const markPrices = new Map<string, number>([['BTC', 100000]]);

    const ovA = buildWalletOverview({
      wallet: { address: ADDR_A, label: 'Wallet A' },
      perp: perpA,
      spot: spotA,
      vaultDeposits: [{ vaultAddress: '0xvault', equity: '300', lockedUntilTimestamp: 0 }],
      markPrices,
      spotPrices,
    });
    const ovB = buildWalletOverview({
      wallet: { address: ADDR_B, label: 'Wallet B' },
      perp: perpB,
      spot: { balances: [] },
      vaultDeposits: [],
      markPrices,
      spotPrices,
    });

    const combined = combineWalletOverviews([ovA, ovB]);
    assert.equal(ovA.spotValueUsd, 3700);
    assert.equal(ovA.totalEquityUsd, 9000);
    assert.equal(combined.totals.perpEquityUsd, 7000);
    assert.equal(combined.totals.spotValueUsd, 3700);
    assert.equal(combined.totals.vaultEquityUsd, 300);
    assert.equal(combined.totals.totalEquityUsd, 11000);
    assert.equal(combined.totals.unrealizedPnlUsd, 500);
    assert.equal(combined.positions.length, 1);
  });
});

describe('CSV escaping and tax ledger formatting', () => {
  it('escapes commas, quotes, and newlines per RFC 4180', () => {
    assert.equal(escapeCsvCell('plain'), 'plain');
    assert.equal(escapeCsvCell('a,b'), '"a,b"');
    assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
    assert.equal(escapeCsvCell('line1\nline2'), '"line1\nline2"');
  });

  it('builds chronologically sorted tax ledger rows and renders CSV', () => {
    const fills: UserFill[] = [
      makeFill({ time: 2000, closedPnl: '120', fee: '2', dir: 'Close Long, Partial' }),
    ];
    const fundings: UserFunding[] = [
      {
        time: 1000,
        hash: '0xfund',
        delta: { coin: 'BTC', fundingRate: '0.0001', nSamples: null, szi: '0.1', type: 'funding', usdc: '-1.25' },
      },
    ];
    const ledgerUpdates: UserNonFundingLedgerUpdate[] = [
      {
        time: 500,
        hash: '0xdep',
        delta: { type: 'deposit', usdc: '5000' },
      },
    ];

    const rows = buildTaxLedgerRows({ wallet: ADDR_A, fills, fundings, ledgerUpdates });
    assert.equal(rows.length, 3);
    assert.equal(rows[0]?.recordType, 'ledger');
    assert.equal(rows[1]?.recordType, 'funding');
    assert.equal(rows[2]?.recordType, 'fill');

    const csv = renderTaxLedgerCsv(rows);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 4);
    assert.ok(lines[0]?.startsWith('timestamp_iso,timestamp_ms,wallet,record_type'));
    assert.ok(lines[3]?.includes('"Close Long, Partial"'));
  });
});


describe('v1.1.0 multi-wallet flags and threshold validation', () => {
  it('combines --address and --addresses flags and deduplicates', () => {
    const parsed = parseArgs([
      'multi',
      '--addresses',
      `${ADDR_A},${ADDR_B}`,
      '--address',
      `0x${ADDR_A.slice(2).toUpperCase()}`,
      '--warn-margin-pct',
      '65.5',
      '--warn-liq-pct',
      '12.5',
    ]);
    assert.equal(parsed.command, 'multi');
    const wallets = resolveWallets({ addressFlags: readAddressFlags(parsed.flags) });
    assert.equal(wallets.length, 2);
    assert.equal(wallets[0]?.address, ADDR_A);
    assert.equal(wallets[1]?.address, ADDR_B);
    assert.equal(readNumberFlag(parsed.flags, 'warn-margin-pct', 75, 1, 100), 65.5);
    assert.equal(readNumberFlag(parsed.flags, 'warn-liq-pct', 15, 0.1, 100), 12.5);
  });

  it('rejects invalid numeric threshold flags and supports jsonl in export format', () => {
    const parsed = parseArgs(['multi', '--warn-margin-pct', '150', '--warn-liq-pct', 'abc']);
    assert.throws(() => readNumberFlag(parsed.flags, 'warn-margin-pct', 75, 1, 100));
    assert.throws(() => readNumberFlag(parsed.flags, 'warn-liq-pct', 15, 0.1, 100));
    assert.equal(parseExportFormat('jsonl'), 'jsonl');
    assert.equal(parseExportFormat('JSONL'), 'jsonl');
  });
});

describe('v1.1.0 net coin exposure across long and short subaccounts', () => {
  it('nets opposing long and short positions by coin across wallets', () => {
    const positions = [
      {
        wallet: ADDR_A,
        walletLabel: 'Desk Long',
        coin: 'BTC',
        side: 'LONG' as const,
        size: 1.5,
        entryPx: 98000,
        markPx: 100000,
        notionalUsd: 150000,
        leverageValue: 5,
        leverageType: 'cross' as const,
        marginUsedUsd: 30000,
        unrealizedPnlUsd: 3000,
        roePct: 10,
        liquidationPx: 80000,
        liquidationDistancePct: 20,
      },
      {
        wallet: ADDR_B,
        walletLabel: 'Hedge Short',
        coin: 'BTC',
        side: 'SHORT' as const,
        size: 0.5,
        entryPx: 101000,
        markPx: 100000,
        notionalUsd: 50000,
        leverageValue: 5,
        leverageType: 'cross' as const,
        marginUsedUsd: 10000,
        unrealizedPnlUsd: 500,
        roePct: 5,
        liquidationPx: 120000,
        liquidationDistancePct: 20,
      },
      {
        wallet: ADDR_A,
        walletLabel: 'Desk Long',
        coin: 'ETH',
        side: 'LONG' as const,
        size: 10,
        entryPx: 3000,
        markPx: 3000,
        notionalUsd: 30000,
        leverageValue: 3,
        leverageType: 'cross' as const,
        marginUsedUsd: 10000,
        unrealizedPnlUsd: 0,
        roePct: 0,
        liquidationPx: 2000,
        liquidationDistancePct: 33.33,
      },
      {
        wallet: ADDR_B,
        walletLabel: 'Hedge Short',
        coin: 'ETH',
        side: 'SHORT' as const,
        size: 10,
        entryPx: 3100,
        markPx: 3000,
        notionalUsd: 30000,
        leverageValue: 3,
        leverageType: 'cross' as const,
        marginUsedUsd: 10000,
        unrealizedPnlUsd: 1000,
        roePct: 10,
        liquidationPx: 4000,
        liquidationDistancePct: 33.33,
      },
      {
        wallet: ADDR_B,
        walletLabel: 'Hedge Short',
        coin: 'SOL',
        side: 'SHORT' as const,
        size: 100,
        entryPx: 200,
        markPx: 190,
        notionalUsd: 19000,
        leverageValue: 4,
        leverageType: 'isolated' as const,
        marginUsedUsd: 4750,
        unrealizedPnlUsd: 1000,
        roePct: 21.05,
        liquidationPx: 235,
        liquidationDistancePct: 23.68,
      },
    ];

    const exposure = computeNetCoinExposure(positions);
    assert.equal(exposure.length, 3);

    // Sorted by gross notional descending: BTC (200k), ETH (60k), SOL (19k)
    const btc = exposure[0]!;
    assert.equal(btc.coin, 'BTC');
    assert.equal(btc.walletCount, 2);
    assert.equal(btc.netSide, 'LONG');
    assert.equal(btc.longSize, 1.5);
    assert.equal(btc.shortSize, 0.5);
    assert.equal(btc.netSize, 1.0);
    assert.equal(btc.grossNotionalUsd, 200000);
    assert.equal(btc.netNotionalUsd, 100000);
    assert.equal(btc.unrealizedPnlUsd, 3500);

    const eth = exposure[1]!;
    assert.equal(eth.coin, 'ETH');
    assert.equal(eth.walletCount, 2);
    assert.equal(eth.netSide, 'FLAT');
    assert.equal(eth.netSize, 0);
    assert.equal(eth.grossNotionalUsd, 60000);
    assert.equal(eth.netNotionalUsd, 0);

    const sol = exposure[2]!;
    assert.equal(sol.coin, 'SOL');
    assert.equal(sol.walletCount, 1);
    assert.equal(sol.netSide, 'SHORT');
    assert.equal(sol.netNotionalUsd, -19000);
  });
});

describe('v1.1.0 margin health, weighted margin usage, and warning thresholds', () => {
  const makePerp = (accountValue: string, marginUsed: string, totalNtl: string, pos?: {
    coin: string;
    szi: string;
    entryPx: string;
    positionValue: string;
    liqPx: string | null;
    upnl: string;
  }): PerpAccountSummaryResponse => ({
    assetPositions: pos
      ? [
          {
            type: 'oneWay',
            position: {
              coin: pos.coin,
              cumFunding: { allTime: '0', sinceChange: '0', sinceOpen: '0' },
              entryPx: pos.entryPx,
              leverage: { type: 'cross', value: 10 },
              liquidationPx: pos.liqPx,
              marginUsed,
              maxLeverage: 50,
              positionValue: pos.positionValue,
              returnOnEquity: '0.05',
              szi: pos.szi,
              unrealizedPnl: pos.upnl,
            },
          },
        ]
      : [],
    crossMaintenanceMarginUsed: '0',
    crossMarginSummary: {
      accountValue,
      totalMarginUsed: marginUsed,
      totalNtlPos: totalNtl,
      totalRawUsd: accountValue,
    },
    marginSummary: {
      accountValue,
      totalMarginUsed: marginUsed,
      totalNtlPos: totalNtl,
      totalRawUsd: accountValue,
    },
    time: 1_766_000_000_000,
    withdrawable: '0',
  });

  it('computes margin ratio edge cases cleanly', () => {
    assert.equal(computeMarginRatioPct(2500, 10000), 25);
    assert.equal(computeMarginRatioPct(0, 0), null);
    assert.equal(computeMarginRatioPct(100, -50), null);
    assert.equal(computeLiquidationDistancePct('LONG', 100, 105), -5);
  });

  it('evaluates weighted margin usage and OK / WARNING / CRITICAL states', () => {
    const markPrices = new Map<string, number>([['BTC', 100000], ['ETH', 3000]]);
    const spotPrices = new Map<string, number>([['USDC', 1]]);

    // Wallet A: $10,000 perp equity, $8,000 margin used (80%), BTC long liq at $90,000 (10% away)
    const ovA = buildWalletOverview({
      wallet: { address: ADDR_A, label: 'Wallet A' },
      perp: makePerp('10000', '8000', '50000', {
        coin: 'BTC',
        szi: '0.5',
        entryPx: '99000',
        positionValue: '50000',
        liqPx: '90000',
        upnl: '500',
      }),
      spot: { balances: [] },
      vaultDeposits: [],
      markPrices,
      spotPrices,
    });

    // Wallet B: $30,000 perp equity, $6,000 margin used (20%), ETH short liq at $3,900 (30% away)
    const ovB = buildWalletOverview({
      wallet: { address: ADDR_B, label: 'Wallet B' },
      perp: makePerp('30000', '6000', '30000', {
        coin: 'ETH',
        szi: '-10',
        entryPx: '3050',
        positionValue: '30000',
        liqPx: '3900',
        upnl: '500',
      }),
      spot: { balances: [{ coin: 'USDC', token: 0, total: '5000', hold: '0', entryNtl: '5000' }] },
      vaultDeposits: [],
      markPrices,
      spotPrices,
    });

    const combined = combineWalletOverviews([ovA, ovB]);
    // Weighted margin usage = (8000 + 6000) / (10000 + 30000) = 35%
    assert.ok(Math.abs((combined.totals.weightedMarginUsagePct ?? 0) - 35) < 1e-6);
    assert.ok(Math.abs((combined.totals.grossLeverage ?? 0) - 2) < 1e-6);

    // Default thresholds (75% margin, 15% liq): Wallet A triggers WALLET_MARGIN (80%) and LIQUIDATION_DISTANCE (10%) -> WARNING
    const warnHealth = evaluateMarginHealth(combined);
    assert.equal(warnHealth.status, 'WARNING');
    assert.equal(warnHealth.nearestLiquidation?.coin, 'BTC');
    assert.ok(Math.abs((warnHealth.nearestLiquidation?.liquidationDistancePct ?? 0) - 10) < 1e-6);
    assert.ok(warnHealth.warnings.some((w) => w.code === 'WALLET_MARGIN' && w.wallet === ADDR_A));
    assert.ok(warnHealth.warnings.some((w) => w.code === 'LIQUIDATION_DISTANCE' && w.coin === 'BTC'));

    // Relaxed thresholds (90% margin, 5% liq) -> OK
    const okHealth = evaluateMarginHealth(combined, { warnMarginPct: 90, warnLiqPct: 5 });
    assert.equal(okHealth.status, 'OK');
    assert.equal(okHealth.warnings.length, 0);

    // Tight thresholds (30% margin, 25% liq): BTC 10% <= 12.5% critical liq -> CRITICAL
    const critHealth = evaluateMarginHealth(combined, { warnMarginPct: 30, warnLiqPct: 25 });
    assert.equal(critHealth.status, 'CRITICAL');
    assert.ok(critHealth.warnings.some((w) => w.severity === 'CRITICAL'));
  });
});

describe('v1.1.0 structured snapshot exports (CSV, JSON, JSONL)', () => {
  const sampleSnapshot: PortfolioSnapshot = {
    capturedAtIso: '2026-12-22T09:45:00.000Z',
    network: 'mainnet',
    dex: 'primary',
    walletCount: 1,
    totals: {
      perpEquityUsd: 10000,
      spotValueUsd: 2500,
      vaultEquityUsd: 500,
      totalEquityUsd: 13000,
      marginUsedUsd: 2000,
      marginRatioPct: 20,
      weightedMarginUsagePct: 20,
      grossLeverage: 1,
      withdrawableUsd: 8000,
      totalNotionalUsd: 10000,
      unrealizedPnlUsd: 250,
      openPositionCount: 1,
    },
    risk: {
      status: 'OK',
      thresholds: { warnMarginPct: 75, warnLiqPct: 15 },
      portfolioMarginRatioPct: 20,
      weightedMarginUsagePct: 20,
      grossLeverage: 1,
      nearestLiquidation: {
        wallet: ADDR_A,
        walletLabel: 'Desk, "Main"',
        coin: 'BTC',
        side: 'LONG',
        liquidationPx: 75000,
        liquidationDistancePct: 25,
      },
      warnings: [],
    },
    netExposureByCoin: [
      {
        coin: 'BTC',
        walletCount: 1,
        longSize: 0.1,
        shortSize: 0,
        netSize: 0.1,
        longNotionalUsd: 10000,
        shortNotionalUsd: 0,
        grossNotionalUsd: 10000,
        netNotionalUsd: 10000,
        netSide: 'LONG',
        unrealizedPnlUsd: 250,
      },
    ],
    wallets: [
      {
        address: ADDR_A,
        label: 'Desk, "Main"',
        perpEquityUsd: 10000,
        spotValueUsd: 2500,
        vaultEquityUsd: 500,
        totalEquityUsd: 13000,
        marginUsedUsd: 2000,
        marginRatioPct: 20,
        withdrawableUsd: 8000,
        totalNotionalUsd: 10000,
        unrealizedPnlUsd: 250,
        openPositionCount: 1,
        positions: [],
        spotHoldings: [],
      },
    ],
    positions: [
      {
        wallet: ADDR_A,
        walletLabel: 'Desk, "Main"',
        coin: 'BTC',
        side: 'LONG',
        size: 0.1,
        entryPx: 97500,
        markPx: 100000,
        notionalUsd: 10000,
        leverageValue: 5,
        leverageType: 'cross',
        marginUsedUsd: 2000,
        unrealizedPnlUsd: 250,
        roePct: 12.5,
        liquidationPx: 75000,
        liquidationDistancePct: 25,
      },
    ],
    spotHoldings: [
      {
        wallet: ADDR_A,
        walletLabel: 'Desk, "Main"',
        coin: 'USDC',
        total: 2500,
        hold: 0,
        priceUsd: 1,
        valueUsd: 2500,
      },
    ],
  };

  it('infers snapshot format from file extension or explicit --format', () => {
    assert.equal(resolveSnapshotFormat(undefined, 'snap.csv'), 'csv');
    assert.equal(resolveSnapshotFormat(undefined, 'snap.jsonl'), 'jsonl');
    assert.equal(resolveSnapshotFormat(undefined, 'snap.ndjson'), 'jsonl');
    assert.equal(resolveSnapshotFormat(undefined, 'snap.json'), 'json');
    assert.equal(resolveSnapshotFormat('csv', 'snap.out'), 'csv');
    assert.throws(() => resolveSnapshotFormat('xml', 'snap.xml'));
  });

  it('renders RFC 4180 CSV, structured JSON, and valid JSONL lines', () => {
    const csvRes = renderPortfolioSnapshotCsv(sampleSnapshot);
    assert.equal(csvRes.rowCount, 3); // 1 wallet + 1 net_exposure + 1 position
    const csvLines = csvRes.content.trim().split('\n');
    assert.equal(csvLines.length, 4);
    assert.equal(csvLines[0], SNAPSHOT_CSV_HEADERS.join(','));
    assert.ok(csvLines[1]?.includes('"Desk, ""Main"""'));
    assert.ok(csvLines[2]?.includes(',net_exposure,'));
    assert.ok(csvLines[3]?.includes(',position,'));

    const jsonRes = renderPortfolioSnapshotJson(sampleSnapshot);
    const parsedJson = JSON.parse(jsonRes.content) as PortfolioSnapshot;
    assert.equal(parsedJson.walletCount, 1);
    assert.equal(parsedJson.risk.status, 'OK');
    assert.equal(parsedJson.netExposureByCoin[0]?.coin, 'BTC');

    const jsonlRes = renderPortfolioSnapshotJsonl(sampleSnapshot);
    const jsonlLines = jsonlRes.content.trim().split('\n');
    assert.equal(jsonlLines.length, 5); // summary + wallet + net_exposure + position + spot_holding
    const records = jsonlLines.map((line) => JSON.parse(line) as { recordType: string });
    assert.deepEqual(
      records.map((r) => r.recordType),
      ['snapshot_summary', 'wallet', 'net_exposure', 'position', 'spot_holding'],
    );
  });
});
