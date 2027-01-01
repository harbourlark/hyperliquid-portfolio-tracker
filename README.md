# Hyperliquid Portfolio Tracker (`hl-portfolio`)

![Hyperliquid Portfolio Tracker live terminal demo](assets/demo.gif)

Zero-API-key TypeScript CLI for Hyperliquid multi-wallet portfolio valuation, margin risk monitoring, realised and unrealised PnL analytics, funding history, live WebSocket tracking, and structured CSV, JSON, or JSONL exports. Built on [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for the Hyperliquid API ([Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/)).

## What it does

- **`overview`**: Unified perpetual, spot, and vault equity for one or more public `0x...` wallets, including margin health status, liquidation distance, open perpetual positions, unrealised PnL, ROE, leverage, and optional snapshot export via `--out`.
- **`multi`**: Multi-wallet portfolio aggregation for desks, subaccounts, and bot fleets. Combines perpetual equity, spot balances, vault equity, net notional exposure by coin across long and short wallets, weighted margin usage, and configurable margin and liquidation distance warnings.
- **`pnl`**: Realised PnL, trading fees (including builder fees), net funding payments, closing trade count, win rate, profit factor, per-coin breakdown, and Hyperliquid portfolio period snapshots over any lookback window.
- **`stress`**: Simulated portfolio equity across rising and falling markets, with separate perpetual and Spot changes, liquidation warnings and CSV or JSON exports.
- **`orders`**: Open orders, including attached take-profit and stop-loss orders, or the latest status of historical orders across multiple wallets. Filter by market, side and status, summarise orders by market and compare open orders with current mid prices.
- **`export`**: Tax and accounting-ready ledger export combining fills, hourly funding payments, and non-funding ledger updates (deposits, withdrawals, transfers, staking) in RFC 4180 CSV, JSON, or JSONL. Runs in dry-run preview mode by default; pass `--live` to write the file to disk.
- **`watch`**: Live Hyperliquid WebSocket monitor (`WebsocketClient` with `connectionTimeout: 10_000`) subscribing to `clearinghouseState`, `userFills`, and `userFundings` across tracked wallets, emitting clean human-readable output or pure NDJSON with `--json`.

Every command runs without an API key, accepts multiple wallets through `--addresses 0x...,0x...`, repeatable `--address` flags, or `--wallets <file>`, supports `--testnet` for Hyperliquid testnet endpoints, and offers structured `--json` output.

## Quick start

Requires Node.js 20 or newer.

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-portfolio-tracker --help

# Or install globally, which adds the hl-portfolio command
npm install -g hyperliquid-portfolio-tracker
hl-portfolio --help
```

Or from a clone of this repository:

```bash
git clone https://github.com/harbourlark/hyperliquid-portfolio-tracker.git
cd hyperliquid-portfolio-tracker
npm install
npm run build
```

Run any command directly with `node dist/cli.js` (or `npm link` to expose `hl-portfolio` globally):

```bash
# Unified perp, spot, and vault portfolio overview with margin health
node dist/cli.js overview --address 0x010461c14e146ac35fe42271bdc1134ee31c703a

# Multi-wallet aggregation with net coin exposure and custom risk thresholds
node dist/cli.js multi \
  --addresses 0x010461c14e146ac35fe42271bdc1134ee31c703a,0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 \
  --warn-margin-pct 75 --warn-liq-pct 15

# Export a multi-wallet portfolio snapshot to CSV, JSON, or JSONL
node dist/cli.js multi \
  --addresses 0x010461c14e146ac35fe42271bdc1134ee31c703a,0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 \
  --out portfolio-snapshot.csv

node dist/cli.js multi \
  --addresses 0x010461c14e146ac35fe42271bdc1134ee31c703a,0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 \
  --out portfolio-snapshot.jsonl

# 30-day realised PnL, trading fees, funding, win rate, and per-coin breakdown
node dist/cli.js pnl --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30

# Filter PnL analytics to a single market
node dist/cli.js pnl --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30 --coin BTC

# Dry-run tax and accounting ledger export preview (CSV, JSON, or JSONL)
node dist/cli.js export --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30 --format csv

# Write the tax ledger CSV to disk
node dist/cli.js export --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 30 --format csv --out ledger.csv --live

# Stream live WebSocket equity, fills, and funding as pure NDJSON
node dist/cli.js watch --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --duration 30 --json
```

## Example output (Hyperliquid mainnet)

Running `multi` across two public Hyperliquid mainnet addresses:

```text
Hyperliquid Multi-Wallet Portfolio & Risk Overview (mainnet) | 2 wallets
Total Equity: $138,276,426.94  |  Perp: $5,875,450.34  |  Spot: $0.00  |  Vaults: $132,400,976.60
Unrealised PnL: +$25,350.85  |  Margin Used: $135,058.78  |  Withdrawable: $5,605,810.66  |  Open Positions: 176

Margin Health [OK]: Margin Ratio 2.30% (weighted 2.30%)  |  Gross Leverage: 0.46x  |  Nearest Liq: ASTER SHORT (6767.59% away, liq $27.0521)
Thresholds: warn margin >= 75.0%  |  warn liquidation distance <= 15.0%

Wallet Breakdown:
Wallet            Total Equity           Perp   Spot           Vaults  Margin Ratio  Unrealised PnL  Positions
-------------  ---------------  -------------  -----  ---------------  ------------  --------------  ---------
0x0104...703a    $3,262,169.76  $3,262,169.76  $0.00            $0.00         4.13%     +$25,350.85        176
0xdfc2...f303  $135,014,257.18  $2,613,280.58  $0.00  $132,400,976.60         0.02%           $0.00          0

Net Exposure by Coin (176):
Coin      Net Side  Wallets  Long Notional  Short Notional  Gross Notional  Net Notional  Unrealised PnL
--------  --------  -------  -------------  --------------  --------------  ------------  --------------
ZRO       LONG            1     $66,550.15           $0.00      $66,550.15   +$66,550.15      -$4,063.32
USELESS   LONG            1     $51,651.93           $0.00      $51,651.93   +$51,651.93      +$9,517.48
MORPHO    LONG            1     $47,778.85           $0.00      $47,778.85   +$47,778.85      +$5,560.96
ASTER     SHORT           1          $0.00      $47,335.44      $47,335.44   -$47,335.44        -$316.66
LIT       LONG            1     $44,913.39           $0.00      $44,913.39   +$44,913.39      -$1,763.52
```

## Commands and options

### `overview` and `multi`

Fetches perpetual clearinghouse state, spot token balances, vault deposits, and live mark/spot prices via `RestClient.getBalances()`, `getUserVaultDeposits()`, `getPerpAssetContexts()`, `getSpotAssetContexts()`, and `getAllMids()`.

`multi` displays the full wallet breakdown, net exposure by coin (netting opposing long and short positions across subaccounts), weighted margin usage, liquidation distance summary, and threshold warnings. `overview` provides the same calculations and includes the multi-wallet tables automatically when two or more wallets are supplied.

| Flag | Default | Description |
| --- | --- | --- |
| `--address <0x...>` | required* | Public wallet address (repeatable or comma-separated) |
| `--addresses <0x...,0x...>` | none | Comma-separated list of wallet addresses (repeatable) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--warn-margin-pct <n>` | `75` | Margin ratio warning threshold in percent (`1` to `100`) |
| `--warn-liq-pct <n>` | `15` | Liquidation distance warning threshold in percent (`0.1` to `100`) |
| `--out <path>` | none | Write portfolio snapshot to disk (CSV, JSON, or JSONL) |
| `--format <csv\|json\|jsonl>` | inferred from `--out` | Snapshot export serialisation format |
| `--dex <name>` | primary | Query a specific HIP-3 builder-deployed perpetual DEX |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON |

### `stress`

Simulates price movements for live wallets or a saved JSON snapshot. Long and short perpetual positions and Spot holdings are calculated separately for each wallet. The default scenarios move prices by -50%, -30%, -20%, -10%, 10%, 20%, 30% and 50%.

```bash
node dist/cli.js stress --address 0x010461c14e146ac35fe42271bdc1134ee31c703a
node dist/cli.js stress portfolio.json --moves=-40,-20,20,40
node dist/cli.js stress portfolio.json --coin BTC --out btc-stress.csv
node dist/cli.js stress --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --dex xyz --json
```

Use `=` when passing negative movements to `--moves`. A saved snapshot supplies its own wallets, network and DEX. Broad scenarios leave stablecoin balances unchanged; select a stablecoin with `--coin` to simulate a change in its price. Vault equity remains unchanged.

JSON output includes each wallet and the positions whose reported liquidation price would be reached. CSV exports one row per wallet and scenario, and JSONL exports one scenario per line. Choose a new file for `--out`; existing files are not overwritten.

These are static estimates. They exclude funding, trading costs and liquidation losses, and actual liquidation prices can change as the market moves. Unpriced Spot holdings are listed as warnings.

### `pnl`

Aggregates fills and hourly funding payments across the requested window, calculates win rate and profit factor on closing trades, and displays Hyperliquid portfolio period summaries.

| Flag | Default | Description |
| --- | --- | --- |
| `--address <0x...>` | required* | Public wallet address (repeatable or comma-separated) |
| `--addresses <0x...,0x...>` | none | Comma-separated list of wallet addresses (repeatable) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--days <n>` | `30` | Lookback window in days (1 to 3650) |
| `--coin <symbol>` | all | Restrict fills and funding to a single market (e.g. `BTC`) |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit machine-readable JSON |

### `orders`

Uses `RestClient.getFrontendOpenOrders()` for current open orders, including attached take-profit and stop-loss orders. Child orders retain their parent order ID. With `--history`, `RestClient.getOrderHistory()` returns recent order history across DEXes. The command keeps the latest returned status for each order. Hyperliquid only returns a limited number of recent historical orders, and the command warns when that limit is reached.

```bash
node dist/cli.js orders --addresses 0x010461c14e146ac35fe42271bdc1134ee31c703a,0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
node dist/cli.js orders --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --coin BTC --side buy --out open-orders.csv
node dist/cli.js orders --address 0x010461c14e146ac35fe42271bdc1134ee31c703a --history --days 7 --status cancelled --limit 20
```

| Flag | Default | Description |
| --- | --- | --- |
| `--history` | `false` | Show historical orders instead of open orders |
| `--coin <symbol>` | all | Filter by market, for example `BTC` or a HIP-3 market named `dex:COIN` |
| `--side buy` or `--side sell` | both | Filter by order side |
| `--status <status>` | all | Historical status: `open`, `filled`, `cancelled`, `rejected`, or an exact API status |
| `--days <n>` | `30` | Historical orders whose latest status changed within this many days |
| `--dex <name>` | primary | HIP-3 DEX for open orders |
| `--limit <n>` | `50` | Maximum orders displayed in the terminal or JSON output |
| `--out <path>` | none | Write every matching order to a CSV, JSON or JSONL file |
| `--format <format>` | inferred from `--out` | Export format: `csv`, `json` or `jsonl` |

Summaries cover all matching orders, regardless of `--limit`. Notional values use the order limit price and the quote currency of each market, so summaries are grouped by market. See the [Hyperliquid orders guide](https://docs.siebly.com/hyperliquid/guides/orders.html).

### `diff`

Compare two saved JSON portfolio snapshots, or compare a saved snapshot with current public account data:

```sh
hl-portfolio multi --address 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --out before.json
hl-portfolio multi --address 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --out after.json

hl-portfolio diff before.json after.json
hl-portfolio diff before.json --current
hl-portfolio diff before.json after.json --coin BTC
hl-portfolio diff before.json after.json --min-change-usd 10 --out changes.csv
hl-portfolio diff before.json after.json --include-unchanged --json
```

The report includes changes in portfolio equity, margin, wallets, perpetual positions, Spot holdings and margin-risk status. Position statuses identify opened, closed, flipped and changed positions. `signedSize` is negative for short positions.

Comparing two files works offline. `--current` reads the wallets, network and DEX from the saved file. JSON output from `overview --json` or `multi --json` can also be used as input. CSV and JSONL snapshots cannot be used as comparison input.

Unchanged metrics are hidden unless `--include-unchanged` is set. With `--coin`, only that market's positions and Spot holdings are reported, plus any added or removed wallets. Risk-status, leverage and position-count changes remain visible when `--min-change-usd` filters smaller value changes. When a wallet is added to or removed from the tracked set, the report marks that wallet without classifying its individual positions as opened or closed.

Export changes as JSON, CSV or JSONL with `--out` or `--format`. Existing output files are not overwritten. The command rejects snapshots from different networks or DEXs and snapshots supplied in reverse chronological order. Changes in equity include deposits and withdrawals; use `pnl` for realised PnL.

### `export`

Builds a chronologically sorted accounting and tax ledger from fills, funding payments, and non-funding ledger updates (`getUserNonFundingLedgerUpdates()`). Dry-run preview is enabled by default so no file is written until `--live` is passed.

| Flag | Default | Description |
| --- | --- | --- |
| `--address <0x...>` | required* | Public wallet address (repeatable or comma-separated) |
| `--addresses <0x...,0x...>` | none | Comma-separated list of wallet addresses (repeatable) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--days <n>` | `30` | Lookback window in days (1 to 3650) |
| `--format <csv\|json\|jsonl>` | `csv` | Output serialisation format |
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
| `--addresses <0x...,0x...>` | none | Comma-separated list of wallet addresses (repeatable) |
| `--wallets <file>` | none | Path to a JSON or newline-delimited wallet list |
| `--duration <sec>` | `0` | Stop automatically after N seconds (`0` runs until Ctrl+C) |
| `--testnet` | `false` | Use Hyperliquid testnet endpoints |
| `--json` | `false` | Emit pure NDJSON lines |

\* When neither `--address`, `--addresses`, nor `--wallets` is passed, the CLI reads `HL_WALLET_ADDRESS` or `HL_WALLETS` from the environment or a local `.env` file.

## Multi-wallet file formats

`--wallets <file>` accepts either JSON or a plain text file:

```json
[
  { "address": "0x010461c14e146ac35fe42271bdc1134ee31c703a", "label": "Main Perp" },
  { "address": "0xdfc24b077bc1425ad1dea75bcb6f8158e10df303", "label": "Vault Wallet" }
]
```

Plain text files accept one `0x...` address per line, optional labels after whitespace, and `#` comments.

## Export schemas

### Portfolio snapshot CSV (`overview` / `multi --out <file>.csv`)

RFC 4180 CSV containing `wallet`, `net_exposure`, and `position` rows:

`captured_at_iso, network, dex, record_type, wallet, wallet_label, coin, side, size, entry_px, mark_px, notional_usd, net_notional_usd, leverage, margin_used_usd, margin_ratio_pct, unrealized_pnl_usd, roe_pct, liquidation_px, liquidation_distance_pct, perp_equity_usd, spot_value_usd, vault_equity_usd, total_equity_usd, risk_status`

JSONL snapshot exports (`--out <file>.jsonl`) write one JSON object per line tagged with `recordType` (`snapshot_summary`, `wallet`, `net_exposure`, `position`, or `spot_holding`).

### Tax ledger CSV (`export --format csv`)

RFC 4180 CSV with the following columns:

`timestamp_iso, timestamp_ms, wallet, record_type, coin, side, direction, size, price, notional_usd, realized_pnl_usd, fee, fee_token, funding_usd, net_cashflow_usd, tx_hash, order_id`

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Links and SDK resources

- [Hyperliquid TypeScript SDK docs](https://docs.siebly.com/hyperliquid/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)
- [Siebly developer portal](https://siebly.com/) and [Siebly exchange SDKs](https://siebly.io/)

## Licence

MIT
