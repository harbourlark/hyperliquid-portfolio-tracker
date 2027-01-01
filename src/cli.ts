#!/usr/bin/env node
import { parseArgs, readBoolFlag } from './args.js';
import { loadDotEnv } from './client.js';
import { runExport } from './commands/export.js';
import { runMulti, runOverview } from './commands/overview.js';
import { runDiff } from './commands/diff.js';
import { runOrders } from './commands/orders.js';
import { runPnl } from './commands/pnl.js';
import { runStress } from './commands/stress.js';
import { runWatch } from './commands/watch.js';

const VERSION = '1.1.0';

const HELP_TEXT = `Hyperliquid Portfolio Tracker (hl-portfolio) v${VERSION}
Zero-API-key portfolio valuation, multi-wallet aggregation, margin risk monitoring, PnL analytics, WebSocket tracking, and structured exports.
Built on @siebly/hyperliquid-api (https://docs.siebly.com/hyperliquid/).

Usage:
  hl-portfolio <command> [options]

Commands:
  overview   Unified perp, spot, and vault equity with margin health and snapshot export
  multi      Multi-wallet aggregation with net coin exposure, weighted margin usage, and risk alerts
  pnl        Realised PnL, trading fees, net funding, win rate, and per-coin breakdown
  orders     Open orders, trigger orders and order history across wallets, with filters and exports
  diff       Compare saved JSON portfolio snapshots or compare a saved snapshot with current data
  stress     Simulate price movements and show estimated equity and liquidation risk
  export     Tax and accounting-ready CSV, JSON, or JSONL ledger export (dry-run by default; --live writes)
  watch      Live WebSocket equity, fill, and funding stream (pure NDJSON with --json)

Order options:
  --history                 Show the latest status of recent historical orders
  --side <buy|sell>         Filter orders by side
  --status <status>         Filter history by status (open, filled, cancelled, rejected or exact API status)
  --limit <n>               Maximum orders displayed in terminal or JSON output (default: 50)

Stress options:
  hl-portfolio stress [snapshot.json]
  --moves=<n,n,...>         Price movements in percent (default: -50,-30,-20,-10,10,20,30,50)
  --coin <symbol>           With stress, move only this perpetual market or Spot token

Diff options:
  hl-portfolio diff <before.json> <after.json>
  --current                 Compare the saved snapshot with live data for the same wallets, network and DEX
  --min-change-usd <n>      Hide changes below this absolute USD value (default: 0)
  --include-unchanged       Include unchanged metrics
  --coin <symbol>           With diff, show only position and Spot holding changes for this market

Common options:
  --address <0x...>         Wallet address (repeatable or comma-separated)
  --addresses <0x...,0x...> Comma-separated list of wallet addresses (repeatable)
  --wallets <file>          Path to a JSON or newline-delimited wallet list
  --warn-margin-pct <n>     Margin ratio warning threshold % for overview/multi (default: 75)
  --warn-liq-pct <n>        Liquidation distance warning threshold % for overview/multi (default: 15)
  --days <n>                Lookback window in days for pnl/export/orders --history (default: 30, range: 1..3650)
  --coin <symbol>           Filter pnl or orders report to a single market (e.g. BTC, ETH)
  --format <csv|json|jsonl> Output file format (inferred from --out extension in overview/multi/orders/stress)
  --out <path>              Target file path for snapshot or ledger export
  --live                    Write tax ledger export output to disk (default is dry-run preview)
  --duration <sec>          Stop watch automatically after N seconds (default: 0 = run until Ctrl+C)
  --dex <name>              Query a specific HIP-3 builder-deployed perp DEX in overview/multi/orders
  --testnet                 Use Hyperliquid testnet endpoints
  --json                    Emit structured JSON (or NDJSON for watch)
  -h, --help                Show this help message
  -v, --version             Show CLI version
`;

async function main(): Promise<void> {
  loadDotEnv();
  const parsed = parseArgs(process.argv.slice(2));

  if (readBoolFlag(parsed.flags, 'version', false)) {
    console.log(VERSION);
    return;
  }

  if (readBoolFlag(parsed.flags, 'help', false) || parsed.command === null || parsed.command === 'help') {
    console.log(HELP_TEXT);
    return;
  }

  switch (parsed.command) {
    case 'overview':
      await runOverview(parsed.flags);
      return;
    case 'multi':
      await runMulti(parsed.flags);
      return;
    case 'pnl':
      await runPnl(parsed.flags);
      return;
    case 'orders':
      await runOrders(parsed.flags);
      return;
    case 'stress':
      await runStress(parsed.flags, parsed.positionals);
      return;
    case 'diff':
      await runDiff(parsed.flags, parsed.positionals);
      return;
    case 'export':
      await runExport(parsed.flags);
      return;
    case 'watch':
      await runWatch(parsed.flags);
      return;
    default:
      throw new Error(`Unknown command "${parsed.command}". Run with --help to see available commands.`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
