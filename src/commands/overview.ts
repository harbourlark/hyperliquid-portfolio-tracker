import {
  buildSpotPriceMap,
  buildWalletOverview,
  combineWalletOverviews,
  type WalletOverview,
} from '../analytics.js';
import { readBoolFlag, readStringFlag, readStringFlags } from '../args.js';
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
import { resolveWallets } from '../wallets.js';

export async function runOverview(flags: Map<string, string[]>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet', process.env['HL_TESTNET'] === 'true');
  const json = readBoolFlag(flags, 'json', false);
  const dex = readStringFlag(flags, 'dex');
  const wallets = resolveWallets({
    addressFlags: readStringFlags(flags, 'address'),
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

  if (json) {
    console.log(
      JSON.stringify(
        {
          network: networkLabel(testnet),
          dex: dex ?? 'primary',
          walletCount: combined.wallets.length,
          totals: combined.totals,
          wallets: combined.wallets,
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

  console.log(
    `Hyperliquid Portfolio Overview (${networkLabel(testnet)}${dex ? `, dex=${dex}` : ''}) | ${headerScope}`,
  );
  console.log(
    `Total Equity: ${formatUsd(combined.totals.totalEquityUsd)}  |  Perp: ${formatUsd(combined.totals.perpEquityUsd)}  |  Spot: ${formatUsd(combined.totals.spotValueUsd)}  |  Vaults: ${formatUsd(combined.totals.vaultEquityUsd)}`,
  );
  console.log(
    `Unrealised PnL: ${formatSignedUsd(combined.totals.unrealizedPnlUsd)}  |  Margin Used: ${formatUsd(combined.totals.marginUsedUsd)}  |  Withdrawable: ${formatUsd(combined.totals.withdrawableUsd)}  |  Open Positions: ${combined.totals.openPositionCount}`,
  );

  if (combined.wallets.length > 1) {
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
          { header: 'Unrealised PnL', align: 'right' },
          { header: 'Positions', align: 'right' },
        ],
        combined.wallets.map((w) => [
          w.label,
          formatUsd(w.totalEquityUsd),
          formatUsd(w.perpEquityUsd),
          formatUsd(w.spotValueUsd),
          formatUsd(w.vaultEquityUsd),
          formatSignedUsd(w.unrealizedPnlUsd),
          String(w.openPositionCount),
        ]),
      ),
    );
  }

  console.log('');
  if (combined.positions.length === 0) {
    console.log('Open Perpetual Positions: none');
  } else {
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
}
