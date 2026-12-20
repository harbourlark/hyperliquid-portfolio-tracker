import type {
  ClearinghouseStateEvent,
  UserFillsEvent,
  UserFundingsEvent,
} from '@siebly/hyperliquid-api';
import { readBoolFlag, readIntegerFlag, readStringFlag, readStringFlags } from '../args.js';
import { createWebsocketClient, networkLabel } from '../client.js';
import { formatPrice, formatSignedUsd, formatUsd, toNumber } from '../format.js';
import { resolveWallets, shortAddress } from '../wallets.js';

export async function runWatch(flags: Map<string, string[]>): Promise<void> {
  const testnet = readBoolFlag(flags, 'testnet', process.env['HL_TESTNET'] === 'true');
  const json = readBoolFlag(flags, 'json', false);
  const durationSec = readIntegerFlag(flags, 'duration', 0, 0, 86400);
  const wallets = resolveWallets({
    addressFlags: readStringFlags(flags, 'address'),
    walletsFile: readStringFlag(flags, 'wallets'),
    envAddress: process.env['HL_WALLET_ADDRESS'],
    envWallets: process.env['HL_WALLETS'],
  });

  const ws = createWebsocketClient(testnet);
  let eventsSeen = 0;

  if (!json) {
    console.log(
      `Watching ${wallets.length} Hyperliquid wallet(s) on ${networkLabel(testnet)} WebSocket (clearinghouseState, userFills, userFundings)${durationSec > 0 ? ` for ${durationSec}s` : ''}...`,
    );
  } else {
    console.log(
      JSON.stringify({
        event: 'watch_started',
        network: networkLabel(testnet),
        wallets: wallets.map((w) => w.address),
      }),
    );
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      process.off('SIGINT', cleanup);
      process.off('SIGTERM', cleanup);
      try {
        ws.closeAll();
      } catch {
        // Ignore close errors during shutdown.
      }
      if (json) {
        console.log(JSON.stringify({ event: 'watch_stopped', eventsSeen }));
      } else {
        console.log(`Stopped WebSocket watch (${eventsSeen} events processed).`);
      }
      resolve();
    };

    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);

    if (durationSec > 0) {
      timer = setTimeout(cleanup, durationSec * 1000);
    }

    ws.on('exception', (err) => {
      if (!settled) {
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        try {
          ws.closeAll();
        } catch {
          // Ignore close errors.
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    ws.on('message', (message) => {
      if (settled) {
        return;
      }
      const channel = message.channel;

      if (channel === 'clearinghouseState') {
        const data = message.data as ClearinghouseStateEvent;
        const equity = toNumber(data.clearinghouseState.marginSummary.accountValue);
        const marginUsed = toNumber(data.clearinghouseState.marginSummary.totalMarginUsed);
        const withdrawable = toNumber(data.clearinghouseState.withdrawable);
        const upnl = data.clearinghouseState.assetPositions.reduce(
          (acc, p) => acc + toNumber(p.position.unrealizedPnl),
          0,
        );
        const openPositions = data.clearinghouseState.assetPositions.filter(
          (p) => toNumber(p.position.szi) !== 0,
        ).length;

        eventsSeen += 1;
        if (json) {
          console.log(
            JSON.stringify({
              event: 'equity',
              wallet: data.user,
              equityUsd: equity,
              unrealizedPnlUsd: upnl,
              marginUsedUsd: marginUsed,
              withdrawableUsd: withdrawable,
              openPositions,
              time: data.clearinghouseState.time,
            }),
          );
        } else {
          console.log(
            `[EQUITY] ${shortAddress(data.user)}  equity=${formatUsd(equity)}  upnl=${formatSignedUsd(upnl)}  margin=${formatUsd(marginUsed)}  positions=${openPositions}`,
          );
        }
        return;
      }

      if (channel === 'userFills') {
        const data = message.data as UserFillsEvent;
        if (data.isSnapshot) {
          const latest = data.fills[data.fills.length - 1];
          eventsSeen += 1;
          if (json) {
            console.log(
              JSON.stringify({
                event: 'fills_snapshot',
                wallet: data.user,
                count: data.fills.length,
                latestTime: latest?.time ?? null,
              }),
            );
          } else {
            console.log(
              `[FILLS]  ${shortAddress(data.user)}  snapshot loaded (${data.fills.length} recent fills)`,
            );
          }
          return;
        }

        for (const fill of data.fills) {
          eventsSeen += 1;
          const closedPnl = toNumber(fill.closedPnl);
          const fee = toNumber(fill.fee) + toNumber(fill.builderFee);
          if (json) {
            console.log(
              JSON.stringify({
                event: 'fill',
                wallet: data.user,
                coin: fill.coin,
                side: fill.side === 'B' ? 'BUY' : 'SELL',
                dir: fill.dir,
                size: toNumber(fill.sz),
                price: toNumber(fill.px),
                realizedPnlUsd: closedPnl,
                fee,
                time: fill.time,
              }),
            );
          } else {
            console.log(
              `[FILL]   ${shortAddress(data.user)}  ${fill.coin} ${fill.side === 'B' ? 'BUY' : 'SELL'} ${fill.sz} @ ${formatPrice(toNumber(fill.px))}  pnl=${formatSignedUsd(closedPnl)}  fee=${formatUsd(fee)}`,
            );
          }
        }
        return;
      }

      if (channel === 'userFundings') {
        const data = message.data as UserFundingsEvent;
        if (data.isSnapshot) {
          return;
        }
        for (const f of data.fundings) {
          eventsSeen += 1;
          const usdc = toNumber(f.usdc);
          if (json) {
            console.log(
              JSON.stringify({
                event: 'funding',
                wallet: data.user,
                coin: f.coin,
                usdc,
                fundingRate: toNumber(f.fundingRate),
                time: f.time,
              }),
            );
          } else {
            console.log(
              `[FUND]   ${shortAddress(data.user)}  ${f.coin}  ${formatSignedUsd(usdc)}`,
            );
          }
        }
      }
    });

    const subscriptions = wallets.flatMap((w) => [
      { type: 'clearinghouseState' as const, user: w.address },
      { type: 'userFills' as const, user: w.address },
      { type: 'userFundings' as const, user: w.address },
    ]);

    ws.subscribe(subscriptions).catch((err) => {
      if (!settled) {
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}
