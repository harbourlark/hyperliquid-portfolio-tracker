import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildTaxLedgerRows, renderTaxLedgerCsv, type TaxLedgerRow } from '../analytics.js';
import { readAddressFlags, readBoolFlag, readIntegerFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { formatSignedUsd, formatUsd, renderTable } from '../format.js';
import { fetchUserFillsRange, fetchUserFundingRange, fetchUserLedgerRange } from '../history.js';
import { resolveWallets } from '../wallets.js';

export type ExportFormat = 'csv' | 'json' | 'jsonl';

export function parseExportFormat(raw: string | undefined): ExportFormat {
  const value = (raw ?? 'csv').trim().toLowerCase();
  if (value === 'csv' || value === 'json' || value === 'jsonl') {
    return value;
  }
  throw new Error(`Invalid --format "${raw}". Expected "csv", "json", or "jsonl".`);
}

export async function runExport(flags: Map<string, string[]>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet', process.env['HL_TESTNET'] === 'true');
  const jsonOut = readBoolFlag(flags, 'json', false);
  const live = readBoolFlag(flags, 'live', false);
  const includeLedger = !readBoolFlag(flags, 'no-ledger', false);
  const days = readIntegerFlag(flags, 'days', 30, 1, 3650);
  const previewLimit = readIntegerFlag(flags, 'preview', 8, 1, 50);
  const format = parseExportFormat(readStringFlag(flags, 'format'));
  const outFlag = readStringFlag(flags, 'out');
  const outPath = resolve(outFlag ?? `hyperliquid-ledger-${days}d.${format}`);

  const wallets = resolveWallets({
    addressFlags: readAddressFlags(flags),
    walletsFile: readStringFlag(flags, 'wallets'),
    envAddress: process.env['HL_WALLET_ADDRESS'],
    envWallets: process.env['HL_WALLETS'],
  });

  const endTime = Date.now();
  const startTime = endTime - days * 24 * 60 * 60 * 1000;
  const client = createRestClient(testnet);

  const allRows: TaxLedgerRow[] = [];
  let fillCount = 0;
  let fundingCount = 0;
  let ledgerCount = 0;
  let anyTruncated = false;

  await Promise.all(
    wallets.map(async (wallet) => {
      const [fillsRes, fundings, ledgerUpdates] = await Promise.all([
        fetchUserFillsRange(client, wallet.address, startTime, endTime),
        fetchUserFundingRange(client, wallet.address, startTime, endTime),
        includeLedger ? fetchUserLedgerRange(client, wallet.address, startTime, endTime) : Promise.resolve([]),
      ]);
      if (fillsRes.truncated) {
        anyTruncated = true;
      }
      fillCount += fillsRes.items.length;
      fundingCount += fundings.length;
      ledgerCount += ledgerUpdates.length;
      allRows.push(
        ...buildTaxLedgerRows({
          wallet: wallet.address,
          fills: fillsRes.items,
          fundings,
          ledgerUpdates,
        }),
      );
    }),
  );

  allRows.sort((a, b) => a.timestampMs - b.timestampMs);

  const serialized =
    format === 'csv'
      ? renderTaxLedgerCsv(allRows)
      : format === 'jsonl'
        ? allRows.map((row) => JSON.stringify(row)).join('\n') + (allRows.length > 0 ? '\n' : '')
        : JSON.stringify(
            {
              network: networkLabel(testnet),
              days,
              wallets: wallets.map((w) => w.address),
              rowCount: allRows.length,
              rows: allRows,
            },
            null,
            2,
          ) + '\n';

  const bytes = Buffer.byteLength(serialized, 'utf8');

  if (live) {
    writeFileSync(outPath, serialized, 'utf8');
  }

  const totalRealized = allRows.reduce((acc, r) => acc + r.realizedPnlUsd, 0);
  const totalFunding = allRows.reduce((acc, r) => acc + r.fundingUsd, 0);
  const totalFees = allRows.reduce((acc, r) => acc + r.fee, 0);

  if (jsonOut) {
    console.log(
      JSON.stringify(
        {
          mode: live ? 'live' : 'dry-run',
          written: live,
          outputPath: outPath,
          format,
          bytes,
          network: networkLabel(testnet),
          days,
          wallets: wallets.map((w) => w.address),
          counts: {
            total: allRows.length,
            fills: fillCount,
            fundings: fundingCount,
            ledgerUpdates: ledgerCount,
          },
          totals: {
            realizedPnlUsd: totalRealized,
            fundingUsd: totalFunding,
            fees: totalFees,
          },
          fillsTruncated: anyTruncated,
          preview: allRows.slice(0, previewLimit),
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(
    `Hyperliquid Tax & Accounting Export [${live ? 'WRITTEN' : 'DRY-RUN'}] (${networkLabel(testnet)}, last ${days}d, ${format.toUpperCase()})`,
  );
  console.log(
    `Rows: ${allRows.length} (fills=${fillCount}, funding=${fundingCount}, ledger=${ledgerCount})  |  Size: ${bytes.toLocaleString('en-US')} bytes  |  Target: ${outPath}`,
  );
  console.log(
    `Realised PnL: ${formatSignedUsd(totalRealized)}  |  Funding: ${formatSignedUsd(totalFunding)}  |  Fees: ${formatUsd(totalFees)}`,
  );

  if (!live) {
    console.log('Dry-run mode: no file written to disk. Re-run with --live to write the export.');
  }

  if (allRows.length > 0) {
    console.log('');
    console.log(`Preview (showing ${Math.min(previewLimit, allRows.length)} of ${allRows.length} rows):`);
    console.log(
      renderTable(
        [
          { header: 'Timestamp (UTC)' },
          { header: 'Type' },
          { header: 'Coin' },
          { header: 'Side' },
          { header: 'Size', align: 'right' },
          { header: 'Realised PnL', align: 'right' },
          { header: 'Funding', align: 'right' },
          { header: 'Fee', align: 'right' },
          { header: 'Net Flow', align: 'right' },
        ],
        allRows.slice(0, previewLimit).map((r) => [
          r.timestampIso.slice(0, 19).replace('T', ' '),
          r.recordType,
          r.coin,
          r.side,
          r.size.toFixed(4),
          formatSignedUsd(r.realizedPnlUsd),
          formatSignedUsd(r.fundingUsd),
          formatUsd(r.fee),
          formatSignedUsd(r.netCashflowUsd),
        ]),
      ),
    );
  }
}
