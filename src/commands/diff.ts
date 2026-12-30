import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import type { PositionRow, SpotHoldingRow, WalletOverview } from '../analytics.js';
import { readBoolFlag, readNumberFlag, readStringFlag } from '../args.js';
import { formatCsv, renderTable } from '../format.js';
import type { PortfolioSnapshot } from '../snapshot.js';
import { validateAddress } from '../wallets.js';
import { runOverview } from './overview.js';

type Obj = Record<string, unknown>;
function obj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function fail(source: string, field: string): never {
  throw new Error(source + ': invalid or missing portfolio snapshot field ' + field + '.');
}
function str(o: Obj, k: string, source: string): string {
  const v = o[k];
  return typeof v === 'string' ? v : fail(source, k);
}
function num(o: Obj, k: string, source: string): number {
  const v = o[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : fail(source, k);
}
function opt(o: Obj, k: string, source: string): number | null {
  return o[k] === null ? null : num(o, k, source);
}
function list(v: unknown, source: string, field: string): Obj[] {
  return Array.isArray(v) && v.every(obj) ? v : fail(source, field);
}

interface DiffSnapshot {
  capturedAtIso: string;
  network: string;
  dex: string;
  totals: PortfolioSnapshot['totals'];
  riskStatus: PortfolioSnapshot['risk']['status'];
  wallets: WalletOverview[];
}

// Nested wallet data is present in both exported snapshots and overview --json output.
export function parsePortfolioSnapshot(content: string, source = 'snapshot'): DiffSnapshot {
  let v: unknown;
  try {
    v = JSON.parse(content);
  } catch {
    throw new Error(source + ': expected a JSON portfolio snapshot. Export one with overview or multi --out <file>.json.');
  }
  if (!obj(v)) return fail(source, 'root');
  const capturedAtIso = str(v, 'capturedAtIso', source);
  if (!Number.isFinite(Date.parse(capturedAtIso))) return fail(source, 'capturedAtIso');
  const network = str(v, 'network', source);
  if (network !== 'mainnet' && network !== 'testnet') return fail(source, 'network');
  const dex = str(v, 'dex', source);
  const t = v['totals'];
  const risk = v['risk'];
  if (!obj(t) || !obj(risk)) return fail(source, 'totals/risk');
  const totals: PortfolioSnapshot['totals'] = {
    totalEquityUsd: num(t, 'totalEquityUsd', source),
    perpEquityUsd: num(t, 'perpEquityUsd', source),
    spotValueUsd: num(t, 'spotValueUsd', source),
    vaultEquityUsd: num(t, 'vaultEquityUsd', source),
    marginUsedUsd: num(t, 'marginUsedUsd', source),
    withdrawableUsd: num(t, 'withdrawableUsd', source),
    totalNotionalUsd: num(t, 'totalNotionalUsd', source),
    unrealizedPnlUsd: num(t, 'unrealizedPnlUsd', source),
    openPositionCount: num(t, 'openPositionCount', source),
    marginRatioPct: opt(t, 'marginRatioPct', source),
    weightedMarginUsagePct: opt(t, 'weightedMarginUsagePct', source),
    grossLeverage: opt(t, 'grossLeverage', source),
  };
  const wallets: WalletOverview[] = list(v['wallets'], source, 'wallets').map((w) => {
    const address = validateAddress(str(w, 'address', source));
    const label = str(w, 'label', source);
    const positions: PositionRow[] = list(w['positions'], source, 'wallets.positions').map((p) => {
      const side = str(p, 'side', source);
      const leverageType = str(p, 'leverageType', source);
      if (side !== 'LONG' && side !== 'SHORT') return fail(source, 'positions.side');
      if (leverageType !== 'cross' && leverageType !== 'isolated') return fail(source, 'positions.leverageType');
      return {
        wallet: address, walletLabel: label, coin: str(p, 'coin', source), side,
        size: num(p, 'size', source),
        entryPx: opt(p, 'entryPx', source), markPx: opt(p, 'markPx', source),
        notionalUsd: num(p, 'notionalUsd', source),
        leverageValue: num(p, 'leverageValue', source), leverageType,
        marginUsedUsd: num(p, 'marginUsedUsd', source),
        unrealizedPnlUsd: num(p, 'unrealizedPnlUsd', source),
        roePct: num(p, 'roePct', source),
        liquidationPx: opt(p, 'liquidationPx', source),
        liquidationDistancePct: opt(p, 'liquidationDistancePct', source),
      };
    });
    const spotHoldings: SpotHoldingRow[] = list(w['spotHoldings'], source, 'wallets.spotHoldings').map((s) => ({
      wallet: address, walletLabel: label, coin: str(s, 'coin', source),
      total: num(s, 'total', source), hold: num(s, 'hold', source),
      priceUsd: opt(s, 'priceUsd', source), valueUsd: num(s, 'valueUsd', source),
    }));
    return {
      address, label, positions, spotHoldings,
      perpEquityUsd: num(w, 'perpEquityUsd', source),
      spotValueUsd: num(w, 'spotValueUsd', source),
      vaultEquityUsd: num(w, 'vaultEquityUsd', source),
      totalEquityUsd: num(w, 'totalEquityUsd', source),
      marginUsedUsd: num(w, 'marginUsedUsd', source),
      marginRatioPct: opt(w, 'marginRatioPct', source),
      withdrawableUsd: num(w, 'withdrawableUsd', source),
      totalNotionalUsd: num(w, 'totalNotionalUsd', source),
      unrealizedPnlUsd: num(w, 'unrealizedPnlUsd', source),
      openPositionCount: num(w, 'openPositionCount', source),
    };
  });
  if (!wallets.length) return fail(source, 'wallets');
  if (new Set(wallets.map((w) => w.address)).size !== wallets.length) {
    throw new Error(source + ': duplicate wallet in portfolio snapshot.');
  }
  const riskStatus = risk['status'];
  if (riskStatus !== 'OK' && riskStatus !== 'WARNING' && riskStatus !== 'CRITICAL') {
    return fail(source, 'risk.status');
  }
  return { capturedAtIso, network, dex, totals, riskStatus, wallets };
}

export interface ChangeRow {
  category: 'total' | 'wallet' | 'position' | 'spot' | 'risk';
  wallet: string;
  coin: string;
  metric: string;
  status: string;
  before: number | string | null;
  after: number | string | null;
  change: number | null;
  changePct: number | null;
}
export interface PortfolioDiffOptions {
  coin?: string;
  minChangeUsd?: number;
  includeUnchanged?: boolean;
}
export interface PortfolioDiff {
  network: string;
  dex: string;
  beforeCapturedAtIso: string;
  afterCapturedAtIso: string;
  elapsedSeconds: number;
  changes: ChangeRow[];
  hiddenUnchanged: number;
}

function index<T>(items: readonly T[], key: (item: T) => string, category: string): Map<string, T> {
  const result = new Map<string, T>();
  for (const item of items) {
    const k = key(item);
    if (result.has(k)) throw new Error('Duplicate ' + category + ' in portfolio snapshot.');
    result.set(k, item);
  }
  return result;
}
function union<T>(a: Map<string, T>, b: Map<string, T>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])];
}
function metric(
  category: ChangeRow['category'], wallet: string, coin: string,
  name: string, status: string, before: number, after: number,
): ChangeRow {
  const difference = after - before;
  const change = Math.abs(difference) < 1e-10 ? 0 : difference;
  return {
    category, wallet, coin, metric: name,
    status: status === 'changed' && change === 0 ? 'unchanged' : status,
    before, after, change,
    changePct: before === 0 ? null : change / Math.abs(before) * 100,
  };
}

const TOTAL_FIELDS = [
  'totalEquityUsd', 'perpEquityUsd', 'spotValueUsd', 'vaultEquityUsd',
  'marginUsedUsd', 'withdrawableUsd', 'totalNotionalUsd', 'unrealizedPnlUsd',
  'openPositionCount',
] as const;

export function diffPortfolios(
  before: DiffSnapshot, after: DiffSnapshot, options: PortfolioDiffOptions = {},
): PortfolioDiff {
  if (before.network !== after.network) {
    throw new Error('Cannot compare mainnet and testnet portfolio snapshots.');
  }
  if (before.dex !== after.dex) {
    throw new Error('Cannot compare portfolio snapshots from different perpetual DEXs.');
  }
  if (Date.parse(after.capturedAtIso) < Date.parse(before.capturedAtIso)) {
    throw new Error('The second portfolio snapshot is older than the first. Supply the earlier snapshot first.');
  }
  const rows: { row: ChangeRow; usdChange: number | null }[] = [];
  const add = (row: ChangeRow, usdChange: number | null = row.change) => {
    rows.push({ row, usdChange });
  };
  const coinFilter = options.coin;
  if (coinFilter === undefined) {
    for (const field of TOTAL_FIELDS) {
      const row = metric('total', '', '', field, 'changed', before.totals[field], after.totals[field]);
      add(row, field === 'openPositionCount' ? null : row.change);
    }
    add({
      category: 'risk', wallet: '', coin: '', metric: 'riskStatus',
      status: before.riskStatus === after.riskStatus ? 'unchanged' : 'changed',
      before: before.riskStatus, after: after.riskStatus, change: null, changePct: null,
    }, null);
  }

  const a = index(before.wallets, (w) => w.address, 'wallet');
  const b = index(after.wallets, (w) => w.address, 'wallet');
  for (const address of union(a, b)) {
    const old = a.get(address), now = b.get(address);
    const walletStatus = !old ? 'added' : !now ? 'removed' : 'changed';
    if (coinFilter === undefined || !old || !now) {
      add(metric('wallet', address, '', 'totalEquityUsd', walletStatus,
        old?.totalEquityUsd ?? 0, now?.totalEquityUsd ?? 0));
    }
    // An untracked wallet's positions cannot be classified as opened or closed.
    if (!old || !now) continue;

    const p1 = index(old.positions, (p) => p.coin, 'position');
    const p2 = index(now.positions, (p) => p.coin, 'position');
    for (const coin of union(p1, p2)) {
      if (coinFilter !== undefined && coin !== coinFilter) continue;
      const p = p1.get(coin), q = p2.get(coin);
      const status = !p ? 'opened' : !q ? 'closed' :
        p.side !== q.side ? 'flipped' :
        p.size !== q.size || p.leverageValue !== q.leverageValue || p.leverageType !== q.leverageType ?
          'changed' : 'unchanged';
      const signed = (x: PositionRow | undefined) => x ? (x.side === 'SHORT' ? -x.size : x.size) : 0;
      const usd = (q?.notionalUsd ?? 0) - (p?.notionalUsd ?? 0);
      add(metric('position', address, coin, 'signedSize', status, signed(p), signed(q)), usd);
      add(metric('position', address, coin, 'notionalUsd', 'changed',
        p?.notionalUsd ?? 0, q?.notionalUsd ?? 0), usd);
      if (p && q && (p.leverageValue !== q.leverageValue || p.leverageType !== q.leverageType)) {
        add({
          category: 'position', wallet: address, coin, metric: 'leverage', status: 'changed',
          before: p.leverageValue + 'x ' + p.leverageType,
          after: q.leverageValue + 'x ' + q.leverageType,
          change: null, changePct: null,
        }, null);
      }
    }
    const s1 = index(old.spotHoldings, (s) => s.coin, 'spot holding');
    const s2 = index(now.spotHoldings, (s) => s.coin, 'spot holding');
    for (const coin of union(s1, s2)) {
      if (coinFilter !== undefined && coin !== coinFilter) continue;
      const p = s1.get(coin), q = s2.get(coin);
      const usd = (q?.valueUsd ?? 0) - (p?.valueUsd ?? 0);
      add(metric('spot', address, coin, 'total', !p ? 'opened' : !q ? 'closed' : 'changed',
        p?.total ?? 0, q?.total ?? 0), usd);
      add(metric('spot', address, coin, 'valueUsd', 'changed',
        p?.valueUsd ?? 0, q?.valueUsd ?? 0), usd);
    }
  }
  let hiddenUnchanged = 0;
  const threshold = options.minChangeUsd ?? 0;
  const changes = rows.filter(({ row, usdChange }) => {
    if (row.status === 'unchanged' && !options.includeUnchanged) {
      hiddenUnchanged++;
      return false;
    }
    return threshold === 0 || usdChange === null || Math.abs(usdChange) >= threshold;
  }).map(({ row }) => row);
  return {
    network: before.network, dex: before.dex,
    beforeCapturedAtIso: before.capturedAtIso, afterCapturedAtIso: after.capturedAtIso,
    elapsedSeconds: (Date.parse(after.capturedAtIso) - Date.parse(before.capturedAtIso)) / 1000,
    changes, hiddenUnchanged,
  };
}

export function renderDiffCsv(diff: PortfolioDiff): string {
  const safe = (s: string | number | null): string | number | null =>
    typeof s === 'string' && /^[=+@-]/.test(s) ? "'" + s : s;
  return formatCsv(
    ['category', 'wallet', 'coin', 'metric', 'status', 'before', 'after', 'change', 'change_pct'],
    diff.changes.map((r) => [
      r.category, safe(r.wallet), safe(r.coin), r.metric, r.status,
      safe(r.before), safe(r.after), r.change, r.changePct,
    ]),
  );
}
function display(v: string | number | null): string {
  if (v === null) return '-';
  return typeof v === 'number' ? v.toLocaleString('en-GB', { maximumFractionDigits: 6 }) : v;
}

export async function runDiff(flags: Map<string, string[]>, positionals: readonly string[]): Promise<void> {
  const current = readBoolFlag(flags, 'current', false);
  const usage = 'Usage: hl-portfolio diff <before.json> <after.json> | diff <before.json> --current';
  if (positionals.length !== (current ? 1 : 2)) throw new Error(usage);
  const allowed = new Set([
    'current', 'json', 'format', 'out', 'coin', 'min-change-usd', 'include-unchanged',
  ]);
  for (const flag of flags.keys()) {
    if (!allowed.has(flag)) {
      throw new Error('Flag --' + flag + ' is not supported by diff.' +
        (flag === 'testnet' || flag === 'dex' ? ' The network and DEX are read from the saved snapshot.' : ''));
    }
  }
  const out = readStringFlag(flags, 'out');
  const json = readBoolFlag(flags, 'json', false);
  const formatFlag = readStringFlag(flags, 'format');
  const format = formatFlag ?? (json ? 'json' : out ? extname(out).toLowerCase().slice(1) || 'json' : 'json');
  if (!['json', 'csv', 'jsonl'].includes(format)) {
    throw new Error('diff supports --format json, csv or jsonl.');
  }
  if (json && format !== 'json') throw new Error('--json cannot be combined with --format ' + format + '.');
  const minChangeUsd = readNumberFlag(flags, 'min-change-usd', 0, 0, Number.MAX_SAFE_INTEGER);
  const coin = readStringFlag(flags, 'coin');
  if (coin !== undefined && !coin.trim()) throw new Error('--coin cannot be empty.');
  const firstPath = positionals[0];
  if (firstPath === undefined) throw new Error(usage);
  const before = parsePortfolioSnapshot(readFileSync(firstPath, 'utf8'), firstPath);

  let after: DiffSnapshot | undefined;
  if (current) {
    const liveFlags = new Map<string, string[]>([
      ['address', before.wallets.map((w) => w.address)],
      ['testnet', [String(before.network === 'testnet')]],
    ]);
    if (before.dex !== 'primary') liveFlags.set('dex', [before.dex]);
    await runOverview(liveFlags, {
      onSnapshot: (snapshot) => { after = parsePortfolioSnapshot(JSON.stringify(snapshot)); },
    });
  } else {
    const secondPath = positionals[1];
    if (secondPath === undefined) throw new Error(usage);
    after = parsePortfolioSnapshot(readFileSync(secondPath, 'utf8'), secondPath);
  }
  if (!after) throw new Error('No current portfolio snapshot was returned.');
  const options: PortfolioDiffOptions = {
    minChangeUsd,
    includeUnchanged: readBoolFlag(flags, 'include-unchanged', false),
  };
  if (coin !== undefined) options.coin = coin.trim();
  const diff = diffPortfolios(before, after, options);
  const serialised = format === 'csv' ? renderDiffCsv(diff) :
    format === 'jsonl' ? diff.changes.map((r) => JSON.stringify(r) + '\n').join('') :
    JSON.stringify(diff, null, 2) + '\n';
  if (out !== undefined) {
    const path = resolve(out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, serialised, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    console.log('Portfolio comparison saved to ' + path);
    return;
  }
  if (json || formatFlag !== undefined) {
    process.stdout.write(serialised);
    return;
  }
  console.log('Hyperliquid portfolio changes (' + diff.network + ', ' + diff.dex + ')');
  console.log(diff.beforeCapturedAtIso + ' to ' + diff.afterCapturedAtIso);
  if (diff.changes.length) {
    console.log(renderTable(
      [
        { header: 'Category' }, { header: 'Wallet' }, { header: 'Coin' },
        { header: 'Metric' }, { header: 'Status' }, { header: 'Before', align: 'right' },
        { header: 'After', align: 'right' }, { header: 'Change', align: 'right' },
      ],
      diff.changes.map((r) => [
        r.category, r.wallet ? r.wallet.slice(0, 6) + '...' + r.wallet.slice(-4) : '',
        r.coin, r.metric, r.status, display(r.before), display(r.after), display(r.change),
      ]),
    ));
  } else {
    console.log('No changes match the selected filters.');
  }
  console.log('Equity changes include transfers; they are not a realised PnL calculation.');
}
