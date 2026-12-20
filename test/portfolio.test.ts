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
  renderTaxLedgerCsv,
} from '../src/analytics.js';
import { parseArgs, readIntegerFlag } from '../src/args.js';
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
      vaultDeposits: [{ vaultAddress: '0xvault', equity: '300' }],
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
