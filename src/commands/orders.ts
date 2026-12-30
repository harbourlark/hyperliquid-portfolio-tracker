import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type {
  AccountDexRequest,
  AllMidsResponse,
  FrontendOpenOrder,
  HistoricalOrder,
  OrderState,
} from '@siebly/hyperliquid-api';
import { readAddressFlags, readBoolFlag, readIntegerFlag, readStringFlag } from '../args.js';
import { createRestClient, networkLabel } from '../client.js';
import { formatCsv, formatPct, formatPrice, formatSize, renderTable, toNumber } from '../format.js';
import { resolveSnapshotFormat } from '../snapshot.js';
import { resolveWallets, type TrackedWallet } from '../wallets.js';

export interface OrderRow {
  wallet: string;
  walletLabel: string;
  oid: number;
  cloid: string | null;
  parentOid: number | null;
  coin: string;
  side: 'buy' | 'sell';
  orderType: string;
  status: OrderState;
  limitPrice: number;
  originalSize: number;
  remainingSize: number;
  remainingNotional: number;
  midPrice: number | null;
  distanceFromMidPct: number | null;
  timeInForce: string | null;
  reduceOnly: boolean;
  isTrigger: boolean;
  isPositionTpsl: boolean;
  triggerPrice: number | null;
  triggerCondition: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderFilters {
  coin?: string;
  side?: 'buy' | 'sell';
  status?: string;
}

function flatten(order: FrontendOpenOrder, parentOid: number | null = null): Array<{ order: FrontendOpenOrder; parentOid: number | null }> {
  return [
    { order, parentOid },
    ...(order.children ?? []).flatMap((child) => flatten(child, order.oid)),
  ];
}

function toRow(
  wallet: TrackedWallet,
  order: FrontendOpenOrder,
  parentOid: number | null,
  status: OrderState,
  updatedAt: number,
  mids: AllMidsResponse,
): OrderRow {
  const limitPrice = toNumber(order.limitPx);
  const remainingSize = toNumber(order.sz);
  const mid = toNumber(mids[order.coin]);
  return {
    wallet: wallet.address,
    walletLabel: wallet.label,
    oid: order.oid,
    cloid: order.cloid ?? null,
    parentOid,
    coin: order.coin,
    side: order.side === 'B' ? 'buy' : 'sell',
    orderType: order.orderType,
    status,
    limitPrice,
    originalSize: toNumber(order.origSz),
    remainingSize,
    remainingNotional: limitPrice * remainingSize,
    midPrice: mid > 0 ? mid : null,
    distanceFromMidPct: mid > 0 && limitPrice > 0 ? ((limitPrice - mid) / mid) * 100 : null,
    timeInForce: order.tif ?? null,
    reduceOnly: order.reduceOnly,
    isTrigger: order.isTrigger,
    isPositionTpsl: order.isPositionTpsl,
    triggerPrice: order.isTrigger ? toNumber(order.triggerPx) : null,
    triggerCondition: order.isTrigger ? order.triggerCondition : null,
    createdAt: new Date(order.timestamp).toISOString(),
    updatedAt: new Date(updatedAt).toISOString(),
  };
}

export function buildOpenOrderRows(wallet: TrackedWallet, orders: readonly FrontendOpenOrder[], mids: AllMidsResponse): OrderRow[] {
  const rows = new Map<number, OrderRow>();
  for (const entry of orders.flatMap((order) => flatten(order))) {
    if (!rows.has(entry.order.oid)) {
      rows.set(entry.order.oid, toRow(wallet, entry.order, entry.parentOid, 'open', entry.order.timestamp, mids));
    }
  }
  return [...rows.values()];
}

/** Keep the latest returned status for each order. */
export function buildHistoryRows(wallet: TrackedWallet, history: readonly HistoricalOrder[]): OrderRow[] {
  const sorted = [...history].sort((a, b) => b.statusTimestamp - a.statusTimestamp);
  const rows = new Map<number, OrderRow>();
  for (const entry of sorted) {
    if (!rows.has(entry.order.oid)) {
      rows.set(entry.order.oid, toRow(wallet, entry.order, null, entry.status, entry.statusTimestamp, {}));
    }
  }
  return [...rows.values()];
}

export function statusGroup(status: OrderState): string {
  const value: string = status;
  if (value === 'open' || value === 'filled') return value;
  if (/Rejected$/i.test(value) || value.toLowerCase() === 'rejected') return 'rejected';
  if (/cancel/i.test(value)) return 'cancelled';
  return value;
}

export function filterOrders(rows: readonly OrderRow[], filters: OrderFilters, startTime?: number): OrderRow[] {
  const coin = filters.coin?.toLowerCase();
  const status = filters.status?.toLowerCase();
  const normalizedStatus = status === 'canceled' ? 'cancelled' : status;
  return rows
    .filter((row) =>
      (!coin || row.coin.toLowerCase() === coin) &&
      (!filters.side || row.side === filters.side) &&
      (!normalizedStatus || row.status.toLowerCase() === normalizedStatus || statusGroup(row.status) === normalizedStatus) &&
      (startTime === undefined || Date.parse(row.updatedAt) >= startTime))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.oid - a.oid);
}

export interface OrderMarketSummary {
  coin: string;
  orders: number;
  buyOrders: number;
  sellOrders: number;
  buyNotional: number;
  sellNotional: number;
}

export function summariseOrders(rows: readonly OrderRow[]): OrderMarketSummary[] {
  const markets = new Map<string, OrderMarketSummary>();
  for (const row of rows) {
    const current = markets.get(row.coin) ?? { coin: row.coin, orders: 0, buyOrders: 0, sellOrders: 0, buyNotional: 0, sellNotional: 0 };
    current.orders += 1;
    if (row.side === 'buy') {
      current.buyOrders += 1;
      current.buyNotional += row.remainingNotional;
    } else {
      current.sellOrders += 1;
      current.sellNotional += row.remainingNotional;
    }
    markets.set(row.coin, current);
  }
  return [...markets.values()].sort((a, b) => b.orders - a.orders || a.coin.localeCompare(b.coin));
}

export async function runOrders(flags: Map<string, string[]>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet', process.env['HL_TESTNET'] === 'true');
  const json = readBoolFlag(flags, 'json', false);
  const history = readBoolFlag(flags, 'history', false);
  const dex = readStringFlag(flags, 'dex')?.trim();
  const limit = readIntegerFlag(flags, 'limit', 50, 1, 100000);
  const filters: OrderFilters = {};

  const coin = readStringFlag(flags, 'coin')?.trim();
  if (coin !== undefined) {
    if (!coin) throw new Error('Flag --coin cannot be empty.');
    filters.coin = coin;
  }
  const side = readStringFlag(flags, 'side')?.trim().toLowerCase();
  if (side !== undefined) {
    if (side !== 'buy' && side !== 'sell') throw new Error('Flag --side must be "buy" or "sell".');
    filters.side = side;
  }
  const status = readStringFlag(flags, 'status')?.trim();
  if (status !== undefined) {
    if (!status) throw new Error('Flag --status cannot be empty.');
    filters.status = status;
  }
  let startTime: number | undefined;
  if (history) {
    if (dex !== undefined) throw new Error('Order history covers all DEXes. Use --coin <dex:symbol> instead of --dex.');
    startTime = Date.now() - readIntegerFlag(flags, 'days', 30, 1, 3650) * 24 * 60 * 60 * 1000;
  } else {
    if (status !== undefined || flags.has('days')) {
      throw new Error('Flags --status and --days require orders --history.');
    }
    if (dex === '') throw new Error('Flag --dex cannot be empty.');
  }

  const out = readStringFlag(flags, 'out');
  const formatFlag = readStringFlag(flags, 'format');
  const format = resolveSnapshotFormat(formatFlag, out ?? 'orders.json');
  if (out === undefined && formatFlag !== undefined) throw new Error('Flag --format requires --out for orders.');
  if (out !== undefined && !out.trim()) throw new Error('Flag --out cannot be empty.');

  const wallets = resolveWallets({
    addressFlags: readAddressFlags(flags),
    walletsFile: readStringFlag(flags, 'wallets'),
    envAddress: process.env['HL_WALLET_ADDRESS'],
    envWallets: process.env['HL_WALLETS'],
  });
  const client = createRestClient(testnet);
  const mids: AllMidsResponse = history ? {} : await client.getAllMids(dex ? { dex } : undefined);

  const results = await Promise.all(wallets.map(async (wallet) => {
    if (history) {
      const data = await client.getOrderHistory({ user: wallet.address });
      return { wallet: wallet.address, rows: buildHistoryRows(wallet, data), historyLimitReached: data.length >= 2000 };
    }
    const params: AccountDexRequest = dex ? { user: wallet.address, dex } : { user: wallet.address };
    const data = await client.getFrontendOpenOrders(params);
    return { wallet: wallet.address, rows: buildOpenOrderRows(wallet, data, mids), historyLimitReached: false };
  }));

  const orders = filterOrders(results.flatMap((r) => r.rows), filters, startTime);
  const byMarket = summariseOrders(orders);
  const byStatus: Record<string, number> = {};
  for (const row of orders) {
    const group = statusGroup(row.status);
    byStatus[group] = (byStatus[group] ?? 0) + 1;
  }
  const report = {
    capturedAt: new Date().toISOString(),
    network: networkLabel(testnet),
    mode: history ? 'history' : 'open',
    dex: history ? 'all' : dex ?? 'primary',
    wallets: wallets.map((w) => w.address),
    historyLimitReachedWallets: results.filter((r) => r.historyLimitReached).map((r) => r.wallet),
    totalOrders: orders.length,
    byStatus,
    byMarket,
    orders,
  };

  let exported: string | undefined;
  if (out !== undefined) {
    exported = resolve(out);
    let content: string;
    if (format === 'csv') {
      const columns = ORDER_COLUMNS;
      content = formatCsv(
        columns,
        orders.map((row) => columns.map((key) => {
          const value = row[key];
          if (typeof value === 'boolean') return String(value);
          if (typeof value === 'string' && /^[=+@-]/.test(value)) return "'" + value;
          return value;
        })),
      );
    } else if (format === 'jsonl') {
      content = orders.map((row) => JSON.stringify(row) + '\n').join('');
    } else {
      content = JSON.stringify(report, null, 2) + '\n';
    }
    mkdirSync(dirname(exported), { recursive: true });
    writeFileSync(exported, content, 'utf8');
  }
  if (json) {
    console.log(JSON.stringify({ ...report, orders: orders.slice(0, limit), returnedOrders: Math.min(limit, orders.length), exported: exported ?? null }, null, 2));
    return;
  }

  console.log('Hyperliquid ' + (history ? 'Order History' : 'Open Orders') + ' (' + report.network + ', DEX: ' + report.dex + ') | ' + wallets.length + (wallets.length === 1 ? ' wallet' : ' wallets'));
  console.log('Orders: ' + orders.length + (orders.length ? ' | ' + Object.entries(byStatus).map(([k, v]) => k + '=' + v).join(', ') : ''));
  if (orders.length === 0) {
    console.log('No matching orders found.');
  } else {
    console.log('');
    console.log('Per-Market Summary (notional at order limit price, in each market quote currency):');
    console.log(renderTable(
      [
        { header: 'Market' },
        { header: 'Orders', align: 'right' },
        { header: 'Buy', align: 'right' },
        { header: 'Sell', align: 'right' },
        { header: 'Buy Notional', align: 'right' },
        { header: 'Sell Notional', align: 'right' },
      ],
      byMarket.slice(0, 20).map((m) => [
        m.coin, String(m.orders), String(m.buyOrders), String(m.sellOrders),
        formatSize(m.buyNotional), formatSize(m.sellNotional),
      ]),
    ));
    console.log('');
    console.log('Showing ' + Math.min(limit, orders.length) + ' of ' + orders.length + ' orders (newest first):');
    console.log(renderTable(
      [
        { header: 'Wallet' },
        { header: 'Order ID' },
        { header: 'Market' },
        { header: 'Side' },
        { header: 'Type' },
        { header: 'Status' },
        { header: 'Limit', align: 'right' },
        { header: 'Trigger', align: 'right' },
        { header: 'Remaining', align: 'right' },
        { header: 'From Mid', align: 'right' },
        { header: 'Updated (UTC)' },
      ],
      orders.slice(0, limit).map((o) => [
        o.walletLabel, String(o.oid), o.coin, o.side, o.orderType, o.status,
        formatPrice(o.limitPrice), formatPrice(o.triggerPrice), formatSize(o.remainingSize),
        formatPct(o.distanceFromMidPct, true), o.updatedAt.slice(0, 19).replace('T', ' '),
      ]),
    ));
  }
  if (report.historyLimitReachedWallets.length > 0) {
    console.error('Note: One or more wallets returned the maximum recent order history. Older orders may not be included.');
  }
  if (exported) console.log('Exported all ' + orders.length + ' matching orders to ' + exported);
}

const ORDER_COLUMNS: Array<keyof OrderRow> = [
  'wallet', 'walletLabel', 'oid', 'cloid', 'parentOid', 'coin', 'side', 'orderType',
  'status', 'limitPrice', 'originalSize', 'remainingSize', 'remainingNotional',
  'midPrice', 'distanceFromMidPct', 'timeInForce', 'reduceOnly', 'isTrigger',
  'isPositionTpsl', 'triggerPrice', 'triggerCondition', 'createdAt', 'updatedAt',
];
