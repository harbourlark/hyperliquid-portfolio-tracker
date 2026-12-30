import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  buildSpotPriceMap,
  buildWalletOverview,
  combineWalletOverviews,
  DEFAULT_WARN_LIQ_PCT,
  DEFAULT_WARN_MARGIN_PCT,
  evaluateMarginHealth,
  type WalletOverview,
} from '../analytics.js';
import {
  readAddressFlags,
  readBoolFlag,
  readNumberFlag,
  readStringFlag,
} from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import {
  formatPct,
  formatPrice,
  formatSignedUsd,
  formatSize,
  formatUsd,
  renderTable,
  toNumber,
} from '../format.js';
import {
  resolveSnapshotFormat,
  serializePortfolioSnapshot,
  type PortfolioSnapshot,
  type SnapshotFormat,
} from '../snapshot.js';
import { resolveWallets } from '../wallets.js';

export interface OverviewRunOptions {
  multiMode?: boolean;
  onSnapshot?: (snapshot: PortfolioSnapshot) => void;
}

export async function runMulti(flags: Map<string, string[]>): Promise<void> {
  return runOverview(flags, { multiMode: true });
}

export async function runOverview(
  flags: Map<string, string[]>,
  options: OverviewRunOptions = {},
): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet', process.env['HL_TESTNET'] === 'true');
  const json = readBoolFlag(flags, 'json', false);
  const dex = readStringFlag(flags, 'dex');
  const warnMarginPct = readNumberFlag(
    flags,
    'warn-margin-pct',
    DEFAULT_WARN_MARGIN_PCT,
    1,
    100,
  );
  const warnLiqPct = readNumberFlag(
    flags,
    'warn-liq-pct',
    DEFAULT_WARN_LIQ_PCT,
    0.1,
    100,
  );
  const outFlag = readStringFlag(flags, 'out');
  const formatFlag = readStringFlag(flags, 'format');

  let exportTarget: { path: string; format: SnapshotFormat } | null = null;
  if (outFlag !== undefined) {
    const outPath = resolve(outFlag);
    exportTarget = {
      path: outPath,
      format: resolveSnapshotFormat(formatFlag, outPath),
    };
  } else if (formatFlag !== undefined) {
    // Validate format flag early even if --out was omitted
    resolveSnapshotFormat(formatFlag, 'snapshot.json');
  }

  const wallets = resolveWallets({
    addressFlags: readAddressFlags(flags),
    walletsFile: readStringFlag(flags, 'wallets'),
    envAddress: process.env['HL_WALLET_ADDRESS'],
    envWallets: process.env['HL_WALLETS'],
  });

  const client = createRestClient(testnet);

  const [allMids, perpContexts, spotContexts] = await Promise.all([
    client.getAllMids(dex ? { dex } : undefined),
    client.getPerpAssetContexts(dex ? { dex } : undefined),
    client.getSpotAssetContexts().catch(() => null),
  ]);

  const markPrices = new Map<string, number>();
  const [perpMeta, perpAssetCtxs] = perpContexts;
  for (let i = 0; i < perpMeta.universe.length; i += 1) {
    const asset = perpMeta.universe[i];
    const ctx = perpAssetCtxs[i];
    if (!asset || !ctx) {
      continue;
    }
    const mark = toNumber(ctx.markPx);
    if (mark > 0) {
      markPrices.set(asset.name, mark);
    }
  }

  const spotPrices = buildSpotPriceMap(spotContexts, allMids);

  const walletOverviews: WalletOverview[] = await Promise.all(
    wallets.map(async (wallet) => {
      const [balances, vaultDeposits] = await Promise.all([
        client.getBalances(dex ? { user: wallet.address, dex } : { user: wallet.address }),
        client.getUserVaultDeposits({ user: wallet.address }).catch(() => []),
      ]);
      return buildWalletOverview({
        wallet,
        perp: balances.perp,
        spot: balances.spot,
        vaultDeposits,
        markPrices,
        spotPrices,
      });
    }),
  );

  const combined = combineWalletOverviews(walletOverviews);
  const risk = evaluateMarginHealth(combined, { warnMarginPct, warnLiqPct });
  const capturedAtIso = new Date().toISOString();

  const snapshot: PortfolioSnapshot = {
    capturedAtIso,
    network: networkLabel(testnet),
    dex: dex ?? 'primary',
    walletCount: combined.wallets.length,
    totals: combined.totals,
    risk,
    netExposureByCoin: combined.netExposureByCoin,
    wallets: combined.wallets,
    positions: combined.positions,
    spotHoldings: combined.spotHoldings,
  };

  if (options.onSnapshot) {
    options.onSnapshot(snapshot);
    return;
  }

  let exported: { path: string; format: SnapshotFormat; rowCount: number; bytes: number } | undefined;
  if (exportTarget) {
    const serialized = serializePortfolioSnapshot(snapshot, exportTarget.format);
    mkdirSync(dirname(exportTarget.path), { recursive: true });
    writeFileSync(exportTarget.path, serialized.content, 'utf8');
    exported = {
      path: exportTarget.path,
      format: exportTarget.format,
      rowCount: serialized.rowCount,
      bytes: Buffer.byteLength(serialized.content, 'utf8'),
    };
  }

  if (json) {
    console.log(
      JSON.stringify(
        {
          capturedAtIso: snapshot.capturedAtIso,
          network: snapshot.network,
          dex: snapshot.dex,
          walletCount: snapshot.walletCount,
          totals: snapshot.totals,
          risk: snapshot.risk,
          netExposureByCoin: snapshot.netExposureByCoin,
          wallets: snapshot.wallets,
          ...(exported ? { exported } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }

  const headerScope =
    combined.wallets.length === 1
      ? combined.wallets[0]?.address ?? ''
      : `${combined.wallets.length} wallets`;
  const title = options.multiMode
    ? 'Hyperliquid Multi-Wallet Portfolio & Risk Overview'
    : 'Hyperliquid Portfolio Overview';

  console.log(`${title} (${networkLabel(testnet)}${dex ? `, dex=${dex}` : ''}) | ${headerScope}`);
  console.log(
    `Total Equity: ${formatUsd(combined.totals.totalEquityUsd)}  |  Perp: ${formatUsd(combined.totals.perpEquityUsd)}  |  Spot: ${formatUsd(combined.totals.spotValueUsd)}  |  Vaults: ${formatUsd(combined.totals.vaultEquityUsd)}`,
  );
  console.log(
    `Unrealised PnL: ${formatSignedUsd(combined.totals.unrealizedPnlUsd)}  |  Margin Used: ${formatUsd(combined.totals.marginUsedUsd)}  |  Withdrawable: ${formatUsd(combined.totals.withdrawableUsd)}  |  Open Positions: ${combined.totals.openPositionCount}`,
  );

  // Margin Health & Liquidation Distance summary
  const grossLevText =
    risk.grossLeverage !== null ? `${risk.grossLeverage.toFixed(2)}x` : '-';
  const nearestText = risk.nearestLiquidation
    ? `${risk.nearestLiquidation.coin} ${risk.nearestLiquidation.side} (${formatPct(risk.nearestLiquidation.liquidationDistancePct)} away, liq ${formatPrice(risk.nearestLiquidation.liquidationPx)})`
    : 'none';
  console.log('');
  console.log(
    `Margin Health [${risk.status}]: Margin Ratio ${formatPct(risk.portfolioMarginRatioPct)} (weighted ${formatPct(risk.weightedMarginUsagePct)})  |  Gross Leverage: ${grossLevText}  |  Nearest Liq: ${nearestText}`,
  );
  console.log(
    `Thresholds: warn margin >= ${risk.thresholds.warnMarginPct.toFixed(1)}%  |  warn liquidation distance <= ${risk.thresholds.warnLiqPct.toFixed(1)}%`,
  );
  if (risk.warnings.length > 0) {
    for (const warning of risk.warnings) {
      console.log(`  [${warning.severity}] ${warning.message}`);
    }
  }

  if (combined.wallets.length > 1 || options.multiMode) {
    console.log('');
    console.log('Wallet Breakdown:');
    console.log(
      renderTable(
        [
          { header: 'Wallet' },
          { header: 'Total Equity', align: 'right' },
          { header: 'Perp', align: 'right' },
          { header: 'Spot', align: 'right' },
          { header: 'Vaults', align: 'right' },
          { header: 'Margin Ratio', align: 'right' },
          { header: 'Unrealised PnL', align: 'right' },
          { header: 'Positions', align: 'right' },
        ],
        combined.wallets.map((w) => [
          w.label,
          formatUsd(w.totalEquityUsd),
          formatUsd(w.perpEquityUsd),
          formatUsd(w.spotValueUsd),
          formatUsd(w.vaultEquityUsd),
          formatPct(w.marginRatioPct),
          formatSignedUsd(w.unrealizedPnlUsd),
          String(w.openPositionCount),
        ]),
      ),
    );
  }

  if (combined.netExposureByCoin.length > 0 && (combined.wallets.length > 1 || options.multiMode)) {
    console.log('');
    console.log(`Net Exposure by Coin (${combined.netExposureByCoin.length}):`);
    console.log(
      renderTable(
        [
          { header: 'Coin' },
          { header: 'Net Side' },
          { header: 'Wallets', align: 'right' },
          { header: 'Long Notional', align: 'right' },
          { header: 'Short Notional', align: 'right' },
          { header: 'Gross Notional', align: 'right' },
          { header: 'Net Notional', align: 'right' },
          { header: 'Unrealised PnL', align: 'right' },
        ],
        combined.netExposureByCoin.map((e) => [
          e.coin,
          e.netSide,
          String(e.walletCount),
          formatUsd(e.longNotionalUsd),
          formatUsd(e.shortNotionalUsd),
          formatUsd(e.grossNotionalUsd),
          formatSignedUsd(e.netNotionalUsd),
          formatSignedUsd(e.unrealizedPnlUsd),
        ]),
      ),
    );
  }

  if (combined.positions.length > 0) {
    console.log('');
    console.log(`Open Perpetual Positions (${combined.positions.length}):`);
    const showWalletCol = combined.wallets.length > 1;
    const cols = [
      ...(showWalletCol ? [{ header: 'Wallet' }] : []),
      { header: 'Coin' },
      { header: 'Side' },
      { header: 'Size', align: 'right' as const },
      { header: 'Entry', align: 'right' as const },
      { header: 'Mark', align: 'right' as const },
      { header: 'Notional', align: 'right' as const },
      { header: 'Lev', align: 'right' as const },
      { header: 'Unrealised PnL', align: 'right' as const },
      { header: 'ROE', align: 'right' as const },
      { header: 'Liq Px', align: 'right' as const },
      { header: 'Liq Dist', align: 'right' as const },
    ];
    console.log(
      renderTable(
        cols,
        combined.positions.map((p) => [
          ...(showWalletCol ? [p.walletLabel] : []),
          p.coin,
          p.side,
          formatSize(p.size),
          formatPrice(p.entryPx),
          formatPrice(p.markPx),
          formatUsd(p.notionalUsd),
          `${p.leverageValue}x ${p.leverageType === 'isolated' ? 'iso' : 'x'}`,
          formatSignedUsd(p.unrealizedPnlUsd),
          formatPct(p.roePct, true),
          formatPrice(p.liquidationPx),
          formatPct(p.liquidationDistancePct),
        ]),
      ),
    );
  }

  if (combined.spotHoldings.length > 0) {
    console.log('');
    console.log(`Spot Balances (${combined.spotHoldings.length}):`);
    const showWalletCol = combined.wallets.length > 1;
    console.log(
      renderTable(
        [
          ...(showWalletCol ? [{ header: 'Wallet' }] : []),
          { header: 'Token' },
          { header: 'Total', align: 'right' },
          { header: 'On Hold', align: 'right' },
          { header: 'Price', align: 'right' },
          { header: 'USD Value', align: 'right' },
        ],
        combined.spotHoldings.slice(0, 15).map((s) => [
          ...(showWalletCol ? [s.walletLabel] : []),
          s.coin,
          formatSize(s.total),
          formatSize(s.hold),
          formatPrice(s.priceUsd),
          formatUsd(s.valueUsd),
        ]),
      ),
    );
  }

  if (exported) {
    console.log('');
    console.log(
      `Snapshot exported (${exported.format.toUpperCase()}, ${exported.rowCount} rows, ${exported.bytes.toLocaleString('en-US')} bytes) -> ${exported.path}`,
    );
  }
}
