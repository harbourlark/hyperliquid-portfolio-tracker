import { extname } from 'node:path';
import type { MarginHealthSummary, MultiWalletOverview } from './analytics.js';
import { formatCsv } from './format.js';

export type SnapshotFormat = 'csv' | 'json' | 'jsonl';

export interface PortfolioSnapshot {
  capturedAtIso: string;
  network: string;
  dex: string;
  walletCount: number;
  totals: MultiWalletOverview['totals'];
  risk: MarginHealthSummary;
  netExposureByCoin: MultiWalletOverview['netExposureByCoin'];
  wallets: MultiWalletOverview['wallets'];
  positions: MultiWalletOverview['positions'];
  spotHoldings: MultiWalletOverview['spotHoldings'];
}

export const SNAPSHOT_CSV_HEADERS = [
  'captured_at_iso',
  'network',
  'dex',
  'record_type',
  'wallet',
  'wallet_label',
  'coin',
  'side',
  'size',
  'entry_px',
  'mark_px',
  'notional_usd',
  'net_notional_usd',
  'leverage',
  'margin_used_usd',
  'margin_ratio_pct',
  'unrealized_pnl_usd',
  'roe_pct',
  'liquidation_px',
  'liquidation_distance_pct',
  'perp_equity_usd',
  'spot_value_usd',
  'vault_equity_usd',
  'total_equity_usd',
  'risk_status',
] as const;

export function resolveSnapshotFormat(
  formatFlag: string | undefined,
  outPath: string,
): SnapshotFormat {
  if (formatFlag !== undefined) {
    const normalized = formatFlag.trim().toLowerCase();
    if (normalized === 'csv' || normalized === 'json' || normalized === 'jsonl') {
      return normalized;
    }
    throw new Error(`Invalid --format "${formatFlag}". Expected "csv", "json", or "jsonl".`);
  }

  const ext = extname(outPath).toLowerCase();
  if (ext === '.csv') {
    return 'csv';
  }
  if (ext === '.jsonl' || ext === '.ndjson') {
    return 'jsonl';
  }
  return 'json';
}

function fmtOpt(val: number | null | undefined, decimals = 6): string {
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return '';
  }
  return val.toFixed(decimals);
}

export function renderPortfolioSnapshotCsv(snapshot: PortfolioSnapshot): {
  content: string;
  rowCount: number;
} {
  const rows: Array<Array<string | number>> = [];

  for (const w of snapshot.wallets) {
    rows.push([
      snapshot.capturedAtIso,
      snapshot.network,
      snapshot.dex,
      'wallet',
      w.address,
      w.label,
      '',
      '',
      '',
      '',
      '',
      w.totalNotionalUsd.toFixed(6),
      '',
      '',
      w.marginUsedUsd.toFixed(6),
      fmtOpt(w.marginRatioPct, 4),
      w.unrealizedPnlUsd.toFixed(6),
      '',
      '',
      '',
      w.perpEquityUsd.toFixed(6),
      w.spotValueUsd.toFixed(6),
      w.vaultEquityUsd.toFixed(6),
      w.totalEquityUsd.toFixed(6),
      snapshot.risk.status,
    ]);
  }

  for (const exp of snapshot.netExposureByCoin) {
    rows.push([
      snapshot.capturedAtIso,
      snapshot.network,
      snapshot.dex,
      'net_exposure',
      '',
      '',
      exp.coin,
      exp.netSide,
      exp.netSize.toFixed(6),
      '',
      '',
      exp.grossNotionalUsd.toFixed(6),
      exp.netNotionalUsd.toFixed(6),
      '',
      '',
      '',
      exp.unrealizedPnlUsd.toFixed(6),
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      snapshot.risk.status,
    ]);
  }

  for (const p of snapshot.positions) {
    rows.push([
      snapshot.capturedAtIso,
      snapshot.network,
      snapshot.dex,
      'position',
      p.wallet,
      p.walletLabel,
      p.coin,
      p.side,
      p.size.toFixed(6),
      fmtOpt(p.entryPx, 6),
      fmtOpt(p.markPx, 6),
      p.notionalUsd.toFixed(6),
      (p.side === 'LONG' ? p.notionalUsd : -p.notionalUsd).toFixed(6),
      `${p.leverageValue}x ${p.leverageType}`,
      p.marginUsedUsd.toFixed(6),
      '',
      p.unrealizedPnlUsd.toFixed(6),
      p.roePct.toFixed(4),
      fmtOpt(p.liquidationPx, 6),
      fmtOpt(p.liquidationDistancePct, 4),
      '',
      '',
      '',
      '',
      snapshot.risk.status,
    ]);
  }

  return {
    content: formatCsv(SNAPSHOT_CSV_HEADERS, rows),
    rowCount: rows.length,
  };
}

export function renderPortfolioSnapshotJson(snapshot: PortfolioSnapshot): {
  content: string;
  rowCount: number;
} {
  return {
    content: JSON.stringify(snapshot, null, 2) + '\n',
    rowCount: snapshot.wallets.length + snapshot.positions.length,
  };
}

export function renderPortfolioSnapshotJsonl(snapshot: PortfolioSnapshot): {
  content: string;
  rowCount: number;
} {
  const lines: string[] = [];

  lines.push(
    JSON.stringify({
      recordType: 'snapshot_summary',
      capturedAtIso: snapshot.capturedAtIso,
      network: snapshot.network,
      dex: snapshot.dex,
      walletCount: snapshot.walletCount,
      totals: snapshot.totals,
      risk: snapshot.risk,
    }),
  );

  for (const w of snapshot.wallets) {
    lines.push(
      JSON.stringify({
        recordType: 'wallet',
        capturedAtIso: snapshot.capturedAtIso,
        address: w.address,
        label: w.label,
        perpEquityUsd: w.perpEquityUsd,
        spotValueUsd: w.spotValueUsd,
        vaultEquityUsd: w.vaultEquityUsd,
        totalEquityUsd: w.totalEquityUsd,
        marginUsedUsd: w.marginUsedUsd,
        marginRatioPct: w.marginRatioPct,
        withdrawableUsd: w.withdrawableUsd,
        totalNotionalUsd: w.totalNotionalUsd,
        unrealizedPnlUsd: w.unrealizedPnlUsd,
        openPositionCount: w.openPositionCount,
      }),
    );
  }

  for (const exp of snapshot.netExposureByCoin) {
    lines.push(
      JSON.stringify({
        recordType: 'net_exposure',
        capturedAtIso: snapshot.capturedAtIso,
        ...exp,
      }),
    );
  }

  for (const p of snapshot.positions) {
    lines.push(
      JSON.stringify({
        recordType: 'position',
        capturedAtIso: snapshot.capturedAtIso,
        ...p,
      }),
    );
  }

  for (const s of snapshot.spotHoldings) {
    lines.push(
      JSON.stringify({
        recordType: 'spot_holding',
        capturedAtIso: snapshot.capturedAtIso,
        ...s,
      }),
    );
  }

  return {
    content: lines.join('\n') + '\n',
    rowCount: lines.length,
  };
}

export function serializePortfolioSnapshot(
  snapshot: PortfolioSnapshot,
  format: SnapshotFormat,
): { content: string; rowCount: number } {
  switch (format) {
    case 'csv':
      return renderPortfolioSnapshotCsv(snapshot);
    case 'jsonl':
      return renderPortfolioSnapshotJsonl(snapshot);
    case 'json':
      return renderPortfolioSnapshotJson(snapshot);
  }
}
