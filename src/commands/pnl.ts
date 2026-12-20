import type { UserFill, UserFunding } from '@siebly/hyperliquid-api';
import { aggregatePnl, extractPortfolioPeriods, type PortfolioPeriodSummary } from '../analytics.js';
import { readBoolFlag, readIntegerFlag, readStringFlag, readStringFlags } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { formatPct, formatSignedUsd, formatUsd, renderTable } from '../format.js';
import { fetchUserFillsRange, fetchUserFundingRange } from '../history.js';
import { resolveWallets } from '../wallets.js';

export async function runPnl(flags: Map<string, string[]>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet', process.env['HL_TESTNET'] === 'true');
  const json = readBoolFlag(flags, 'json', false);
  const days = readIntegerFlag(flags, 'days', 30, 1, 3650);
  const coinFilter = readStringFlag(flags, 'coin')?.trim().toUpperCase();
  const wallets = resolveWallets({
    addressFlags: readStringFlags(flags, 'address'),
    walletsFile: readStringFlag(flags, 'wallets'),
    envAddress: process.env['HL_WALLET_ADDRESS'],
    envWallets: process.env['HL_WALLETS'],
  });

  const endTime = Date.now();
  const startTime = endTime - days * 24 * 60 * 60 * 1000;
  const client = createRestClient(testnet);

  const allFills: UserFill[] = [];
  const allFundings: UserFunding[] = [];
  let anyTruncated = false;
  const portfolioByWallet: Array<{ address: string; label: string; periods: PortfolioPeriodSummary[] }> = [];

  await Promise.all(
    wallets.map(async (wallet) => {
      const [fillsRes, fundings, portfolio] = await Promise.all([
        fetchUserFillsRange(client, wallet.address, startTime, endTime),
        fetchUserFundingRange(client, wallet.address, startTime, endTime),
        client.getPortfolio({ user: wallet.address }).catch(() => []),
      ]);
      allFills.push(...fillsRes.items);
      allFundings.push(...fundings);
      if (fillsRes.truncated) {
        anyTruncated = true;
      }
      portfolioByWallet.push({
        address: wallet.address,
        label: wallet.label,
        periods: extractPortfolioPeriods(portfolio),
      });
    }),
  );

  const summary = aggregatePnl({
    fills: allFills,
    fundings: allFundings,
    coinFilter,
  });

  if (json) {
    console.log(
      JSON.stringify(
        {
          network: networkLabel(testnet),
          days,
          coinFilter: coinFilter ?? null,
          wallets: wallets.map((w) => w.address),
          fillsTruncated: anyTruncated,
          summary,
          portfolioPeriods: portfolioByWallet,
        },
        null,
        2,
      ),
    );
    return;
  }

  const scope = wallets.length === 1 ? wallets[0]?.address ?? '' : `${wallets.length} wallets`;
  console.log(
    `Hyperliquid PnL Report (${networkLabel(testnet)}, last ${days}d${coinFilter ? `, coin=${coinFilter}` : ''}) | ${scope}`,
  );
  console.log(
    `Net Realised PnL: ${formatSignedUsd(summary.netPnlUsd)}  |  Realised PnL: ${formatSignedUsd(summary.realizedPnlUsd)}  |  Fees: ${formatUsd(summary.feesUsd)}  |  Net Funding: ${formatSignedUsd(summary.fundingUsd)}`,
  );
  console.log(
    `Fills: ${summary.fillCount} (${summary.closingFillCount} closing)  |  W/L: ${summary.wins}/${summary.losses}  |  Win Rate: ${formatPct(summary.winRatePct)}  |  Profit Factor: ${summary.profitFactor !== null ? summary.profitFactor.toFixed(2) : '-'}  |  Volume: ${formatUsd(summary.volumeUsd)}`,
  );

  if (anyTruncated) {
    console.log(
      'Note: Fill history reached the API pagination cap for this window; shorten --days for complete fill granularity.',
    );
  }

  if (summary.byCoin.length > 0) {
    console.log('');
    console.log('Per-Coin Breakdown:');
    console.log(
      renderTable(
        [
          { header: 'Coin' },
          { header: 'Fills', align: 'right' },
          { header: 'Closes', align: 'right' },
          { header: 'Win Rate', align: 'right' },
          { header: 'Volume', align: 'right' },
          { header: 'Realised PnL', align: 'right' },
          { header: 'Fees', align: 'right' },
          { header: 'Funding', align: 'right' },
          { header: 'Net PnL', align: 'right' },
        ],
        summary.byCoin.slice(0, 15).map((c) => [
          c.coin,
          String(c.fills),
          String(c.closingFills),
          formatPct(c.winRatePct),
          formatUsd(c.volumeUsd),
          formatSignedUsd(c.realizedPnlUsd),
          formatUsd(c.feesUsd),
          formatSignedUsd(c.fundingUsd),
          formatSignedUsd(c.netPnlUsd),
        ]),
      ),
    );
  } else {
    console.log('');
    console.log('No fills or funding events found in this window.');
  }

  const primaryPeriods = portfolioByWallet.length === 1 ? portfolioByWallet[0]?.periods ?? [] : [];
  if (primaryPeriods.length > 0) {
    console.log('');
    console.log('Hyperliquid Portfolio Snapshots:');
    console.log(
      renderTable(
        [
          { header: 'Period' },
          { header: 'Period PnL', align: 'right' },
          { header: 'Latest Equity', align: 'right' },
          { header: 'Volume', align: 'right' },
        ],
        primaryPeriods.map((p) => [
          p.period,
          p.periodPnlUsd !== null ? formatSignedUsd(p.periodPnlUsd) : '-',
          p.latestAccountValueUsd !== null ? formatUsd(p.latestAccountValueUsd) : '-',
          formatUsd(p.volumeUsd),
        ]),
      ),
    );
  }
}
