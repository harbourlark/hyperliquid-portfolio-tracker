# Hyperliquid Portfolio Tracker (`hl-portfolio`)

![Hyperliquid Portfolio Tracker live terminal demo](assets/demo.gif)

Zero-API-key TypeScript CLI for Hyperliquid portfolio valuation, realised and unrealised PnL analytics, funding history, live WebSocket tracking, and tax-ready CSV or JSON ledger exports. Built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for the Hyperliquid API ([Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/)).

## What it does

- **`overview`**: Unified perpetual, spot, and vault equity for one or more public `0x...` wallets, including margin used, withdrawable balance, open perpetual positions, unrealised PnL, ROE, leverage, and liquidation distance.
- **`pnl`**: Realised PnL, trading fees (including builder fees), net funding payments, closing trade count, win rate, profit factor, per-coin breakdown, and Hyperliquid portfolio period snapshots over any lookback window.
- **`export`**: Tax and accounting-ready ledger export combining fills, hourly funding payments, and non-funding ledger updates (deposits, withdrawals, transfers, staking) in RFC 4180 CSV or JSON. Runs in dry-run preview mode by default; pass `--live` to write the file to disk.
- **`watch`**: Live Hyperliquid WebSocket monitor (`WebsocketClient` with `connectionTimeout: 10_000`) subscribing to `clearinghouseState`, `userFills`, and `userFundings` across tracked wallets, emitting clean human-readable output or pure NDJSON with `--json`.

Every command works out of the box with no API key, supports multi-wallet aggregation via repeatable `--address` flags or `--wallets <file>`, supports `--testnet` for Hyperliquid testnet endpoints, and offers structured `--json` output.

## Quick start

Requires Node.js 20 or newer.

```bash
git clone https://github.com/harbourlark/hyperliquid-portfolio-tracker.git
cd hyperliquid-portfolio-tracker
npm install
npm run build
```

Run any command directly with `node dist/cli.js` (or `npm link` to expose `hl-portfolio` globally):

```bash
# Unified perp, spot, and vault portfolio overview for a public wallet
node dist/cli.js overview --address 0x010461c14e146ac35fe42271bdc1134ee31c703a

# Multi-wallet portfolio summary across several addresses
node dist/cli.js overview --address 0x... --address 0x... --json

# 30-day realised PnL, trading fees, funding, win rate, and per-coin breakdown
node dist/cli.js pnl --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30

# Filter PnL analytics to a single market
node dist/cli.js pnl --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30 --coin BTC

# Dry-run tax and accounting CSV export preview (no file written)
node dist/cli.js export --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30 --format csv

# Write the tax ledger CSV to disk
node dist/cli.js export --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30 --format csv --out ledger.csv --live

# Stream live WebSocket equity, fills, and funding as pure NDJSON
node dist/cli.js watch --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --duration 30 --json
```

## Commands and options

### `overview`

Fetches perpetual clearinghouse state, spot token balances, vault deposits, and live mark/spot prices via `RestClient.getBalances()`, `getUserVaultDeposits()`, `getPerpAssetContexts()`, `getSpotAssetContexts()`, and `getAllMids()`.

| Flag | Default | Description |
| --- | --- | --- |
| `--address <0x...>` | required* | Public wallet address (repeatable or comma-separated) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--dex <name>` | primary | Query a specific HIP-3 builder-deployed perpetual DEX |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON |

### `pnl`

Paginates `RestClient.getUserFillsByTime()` alongside `getUserFundingHistory()` and `getPortfolio()` to calculate net realised performance after fees and funding.

| Flag | Default | Description |
| --- | --- | --- |
| `--address <0x...>` | required* | Public wallet address (repeatable or comma-separated) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--days <n>` | `30` | Lookback window in days (1 to 3650) |
| `--coin <symbol>` | all | Restrict fills and funding to a single market (e.g. `BTC`) |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON |

### `export`

Builds a chronologically sorted accounting and tax ledger from fills, funding payments, and non-funding ledger updates (`getUserNonFundingLedgerUpdates()`). Dry-run preview is enabled by default so no file is written until `--live` is passed.

| Flag | Default | Description |
| --- | --- | --- |
| `--address <0x...>` | required* | Public wallet address (repeatable or comma-separated) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--days <n>` | `30` | Lookback window in days (1 to 3650) |
| `--format <csv\|json>` | `csv` | Output serialisation format |
| `--out <path>` | `hyperliquid-ledger-<days>d.<format>` | Destination file path when `--live` is passed |
| `--preview <n>` | `8` | Number of preview rows displayed in terminal output (1 to 50) |
| `--no-ledger` | `false` | Omit non-funding ledger updates (deposits, withdrawals, transfers) |
| `--live` | `false` | Write the export file to disk |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON summary and preview rows |

### `watch`

Opens a single Hyperliquid WebSocket connection with `connectionTimeout: 10_000` and silent SDK info logging so `--json` streams pure NDJSON suitable for `jq`, pipelines, or dashboards.

| Flag | Default | Description |
| --- | --- | --- |
| `--address <0x...>` | required* | Public wallet address (repeatable or comma-separated) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--duration <sec>` | `0` | Stop automatically after N seconds (`0` runs until Ctrl+C) |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit pure NDJSON lines |

\* When neither `--address` nor `--wallets` is passed, the CLI reads `HL_WALLET_ADDRESS` or `HL_WALLETS` from the environment or a local `.env` file.

## Multi-wallet file formats

`--wallets <file>` accepts either JSON or a plain text file:

```json
[
  { "address": "0x010461c14e146ac35fe42271bdc1134ee31c703a", "label": "Main Perp" },
  { "address": "0xdfc24b077bc1425ad1dea75bcb6f8158e10df303", "label": "Vault Wallet" }
]
```

Plain text files accept one `0x...` address per line, optional labels after whitespace, and `#` comments.

## CSV ledger schema

Exported CSV files use RFC 4180 quoting with the following columns:

`timestamp_iso, timestamp_ms, wallet, record_type, coin, side, direction, size, price, notional_usd, realized_pnl_usd, fee, fee_token, funding_usd, net_cashflow_usd, tx_hash, order_id`

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Links and SDK resources

- [Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly developer portal](https://siebly.com/) and [Siebly exchange SDKs](https://siebly.io/)

## Licence

MIT
