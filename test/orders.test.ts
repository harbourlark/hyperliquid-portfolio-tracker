import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { FrontendOpenOrder } from '@siebly/hyperliquid-api';
import { buildHistoryRows, buildOpenOrderRows, filterOrders, summariseOrders } from '../src/commands/orders.js';

const wallet = { address: '0x010461c14e146ac35fe42271bdc1134ee31c703a', label: 'Main' };
const base: FrontendOpenOrder = {
  coin: 'kPEPE', side: 'B', limitPx: '10', sz: '2', oid: 1, timestamp: 1_000,
  triggerCondition: 'N/A', isTrigger: false, triggerPx: '0.0', children: [],
  isPositionTpsl: false, reduceOnly: false, orderType: 'Limit', origSz: '3', tif: 'Gtc',
};

it('includes attached trigger orders once and keeps parent order IDs', () => {
  const child: FrontendOpenOrder = { ...base, oid: 2, side: 'A', isTrigger: true, reduceOnly: true, triggerPx: '9', triggerCondition: 'Price below 9' };
  const rows = buildOpenOrderRows(wallet, [{ ...base, children: [child] }, child], { kPEPE: '8' });
  assert.equal(rows.length, 2);
  assert.equal(rows[1]?.parentOid, 1);
  assert.equal(rows[0]?.distanceFromMidPct, 25);
  assert.equal(rows[0]?.remainingNotional, 20);
  assert.deepEqual(summariseOrders(rows), [{ coin: 'kPEPE', orders: 2, buyOrders: 1, sellOrders: 1, buyNotional: 20, sellNotional: 20 }]);
  assert.equal(filterOrders(rows, { coin: 'KPEPE', side: 'sell' }).length, 1);
});

it('keeps the latest historical status and groups cancellation and rejection reasons', () => {
  const rows = buildHistoryRows(wallet, [
    { order: base, status: 'open', statusTimestamp: 1_000 },
    { order: base, status: 'marginCanceled', statusTimestamp: 3_000 },
    { order: { ...base, oid: 2 }, status: 'badAloPxRejected', statusTimestamp: 2_000 },
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(filterOrders(rows, { status: 'cancelled' }).map((r) => r.oid), [1]);
  assert.deepEqual(filterOrders(rows, { status: 'rejected' }).map((r) => r.oid), [2]);
  assert.deepEqual(filterOrders(rows, {}, 2_500).map((r) => r.oid), [1]);
});
