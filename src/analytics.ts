import type {
  PerpAccountSummaryResponse,
  PortfolioEntry,
  SpotBalancesResponse,
  SpotMetaAndAssetContexts,
  UserFill,
  UserFunding,
  UserNonFundingLedgerUpdate,
  UserVaultDeposit,
} from '@siebly/hyperliquid-api';
import { formatCsv, toNumber } from './format.js';
import type { TrackedWallet } from './wallets.js';

export interface PositionRow {
  wallet: string;
  walletLabel: string;
  coin: string;
  side: 'LONG' | 'SHORT';
  size: number;
  entryPx: number | null;
  markPx: number | null;
  notionalUsd: number;
  leverageValue: number;
  leverageType: 'cross' | 'isolated';
  marginUsedUsd: number;
  unrealizedPnlUsd: number;
  roePct: number;
  liquidationPx: number | null;
  liquidationDistancePct: number | null;
}

export interface SpotHoldingRow {
  wallet: string;
  walletLabel: string;
  coin: string;
  total: number;
  hold: number;
  priceUsd: number | null;
  valueUsd: number;
}

export interface WalletOverview {
  address: string;
  label: string;
  perpEquityUsd: number;
  spotValueUsd: number;
  vaultEquityUsd: number;
  totalEquityUsd: number;
  marginUsedUsd: number;
  marginRatioPct: number | null;
  withdrawableUsd: number;
  totalNotionalUsd: number;
  unrealizedPnlUsd: number;
  openPositionCount: number;
  positions: PositionRow[];
  spotHoldings: SpotHoldingRow[];
}

export interface CoinExposureRow {
  coin: string;
  walletCount: number;
  longSize: number;
  shortSize: number;
  netSize: number;
  longNotionalUsd: number;
  shortNotionalUsd: number;
  grossNotionalUsd: number;
  netNotionalUsd: number;
  netSide: 'LONG' | 'SHORT' | 'FLAT';
  unrealizedPnlUsd: number;
}

export interface MultiWalletOverview {
  wallets: WalletOverview[];
  totals: {
    perpEquityUsd: number;
    spotValueUsd: number;
    vaultEquityUsd: number;
    totalEquityUsd: number;
    marginUsedUsd: number;
    marginRatioPct: number | null;
    weightedMarginUsagePct: number | null;
    grossLeverage: number | null;
    withdrawableUsd: number;
    totalNotionalUsd: number;
    unrealizedPnlUsd: number;
    openPositionCount: number;
  };
  netExposureByCoin: CoinExposureRow[];
  positions: PositionRow[];
  spotHoldings: SpotHoldingRow[];
}

export interface MarginRiskThresholds {
  warnMarginPct: number;
  warnLiqPct: number;
}

export type RiskSeverity = 'WARNING' | 'CRITICAL';
export type RiskStatus = 'OK' | 'WARNING' | 'CRITICAL';

export interface RiskWarning {
  severity: RiskSeverity;
  code: 'PORTFOLIO_MARGIN' | 'WALLET_MARGIN' | 'LIQUIDATION_DISTANCE';
  wallet?: string;
  walletLabel?: string;
  coin?: string;
  side?: 'LONG' | 'SHORT';
  metricPct: number;
  thresholdPct: number;
  message: string;
}

export interface MarginHealthSummary {
  status: RiskStatus;
  thresholds: MarginRiskThresholds;
  portfolioMarginRatioPct: number | null;
  weightedMarginUsagePct: number | null;
  grossLeverage: number | null;
  nearestLiquidation: {
    wallet: string;
    walletLabel: string;
    coin: string;
    side: 'LONG' | 'SHORT';
    liquidationPx: number | null;
    liquidationDistancePct: number;
  } | null;
  warnings: RiskWarning[];
}

export const DEFAULT_WARN_MARGIN_PCT = 75;
export const DEFAULT_WARN_LIQ_PCT = 15;

const STABLE_TOKENS = new Set(['USDC', 'USDT', 'USDH', 'USDE', 'DAI', 'FEUSD']);

/** Build a spot token symbol -> USD price lookup map from spotMetaAndAssetCtxs and allMids. */
export function buildSpotPriceMap(
  spotContexts: SpotMetaAndAssetContexts | null,
  allMids: Record<string, string>,
): Map<string, number> {
  const prices = new Map<string, number>();
  for (const stable of STABLE_TOKENS) {
    prices.set(stable, 1);
  }

  if (spotContexts) {
    const [meta, ctxs] = spotContexts;
    const tokenByIndex = new Map<number, string>();
    for (const tok of meta.tokens) {
      tokenByIndex.set(tok.index, tok.name.toUpperCase());
    }

    for (let i = 0; i < meta.universe.length; i += 1) {
      const pair = meta.universe[i];
      const ctx = ctxs[i];
      if (!pair || !ctx) {
        continue;
      }
      const baseIndex = pair.tokens[0];
      const quoteIndex = pair.tokens[1];
      if (baseIndex === undefined || quoteIndex === undefined) {
        continue;
      }
      const baseSymbol = tokenByIndex.get(baseIndex);
      const quoteSymbol = tokenByIndex.get(quoteIndex);
      if (!baseSymbol || !quoteSymbol || !STABLE_TOKENS.has(quoteSymbol)) {
        continue;
      }
      const px = toNumber(ctx.midPx ?? ctx.markPx);
      if (px > 0) {
        prices.set(baseSymbol, px);
      }
    }
  }

  for (const [coin, mid] of Object.entries(allMids)) {
    if (coin.startsWith('@')) {
      continue;
    }
    const upper = coin.toUpperCase();
    const px = toNumber(mid);
    if (px > 0 && !prices.has(upper)) {
      prices.set(upper, px);
    }
  }

  return prices;
}

export function computeLiquidationDistancePct(
  side: 'LONG' | 'SHORT',
  markPx: number | null,
  liquidationPx: number | null,
): number | null {
  if (markPx === null || liquidationPx === null || markPx <= 0 || liquidationPx <= 0) {
    return null;
  }
  const dist =
    side === 'LONG'
      ? ((markPx - liquidationPx) / markPx) * 100
      : ((liquidationPx - markPx) / markPx) * 100;
  return Number.isFinite(dist) ? dist : null;
}

export function computeMarginRatioPct(marginUsedUsd: number, perpEquityUsd: number): number | null {
  if (!Number.isFinite(marginUsedUsd) || !Number.isFinite(perpEquityUsd) || perpEquityUsd <= 0) {
    return null;
  }
  const ratio = (marginUsedUsd / perpEquityUsd) * 100;
  return Number.isFinite(ratio) ? ratio : null;
}

export function buildWalletOverview(input: {
  wallet: TrackedWallet;
  perp: PerpAccountSummaryResponse;
  spot: SpotBalancesResponse;
  vaultDeposits: readonly UserVaultDeposit[];
  markPrices: ReadonlyMap<string, number>;
  spotPrices: ReadonlyMap<string, number>;
}): WalletOverview {
  const perpEquityUsd = toNumber(input.perp.marginSummary.accountValue);
  const marginUsedUsd = toNumber(input.perp.marginSummary.totalMarginUsed);
  const marginRatioPct = computeMarginRatioPct(marginUsedUsd, perpEquityUsd);
  const withdrawableUsd = toNumber(input.perp.withdrawable);
  const totalNotionalUsd = toNumber(input.perp.marginSummary.totalNtlPos);

  const positions: PositionRow[] = [];
  let unrealizedPnlUsd = 0;

  for (const entry of input.perp.assetPositions) {
    const pos = entry.position;
    const rawSize = toNumber(pos.szi);
    if (rawSize === 0) {
      continue;
    }
    const side: 'LONG' | 'SHORT' = rawSize > 0 ? 'LONG' : 'SHORT';
    const absSize = Math.abs(rawSize);
    const entryPx = pos.entryPx !== null ? toNumber(pos.entryPx) : null;
    const positionValue = Math.abs(toNumber(pos.positionValue));
    const derivedMark = absSize > 0 && positionValue > 0 ? positionValue / absSize : null;
    const markPx = input.markPrices.get(pos.coin) ?? derivedMark;
    const notionalUsd = positionValue > 0 ? positionValue : markPx !== null ? absSize * markPx : 0;
    const upnl = toNumber(pos.unrealizedPnl);
    const roePct = toNumber(pos.returnOnEquity) * 100;
    const liqPx = pos.liquidationPx !== null ? toNumber(pos.liquidationPx) : null;
    const liqDist = computeLiquidationDistancePct(side, markPx, liqPx);

    unrealizedPnlUsd += upnl;
    positions.push({
      wallet: input.wallet.address,
      walletLabel: input.wallet.label,
      coin: pos.coin,
      side,
      size: absSize,
      entryPx,
      markPx,
      notionalUsd,
      leverageValue: pos.leverage.value,
      leverageType: pos.leverage.type,
      marginUsedUsd: toNumber(pos.marginUsed),
      unrealizedPnlUsd: upnl,
      roePct,
      liquidationPx: liqPx,
      liquidationDistancePct: liqDist,
    });
  }

  positions.sort((a, b) => b.notionalUsd - a.notionalUsd);

  const spotHoldings: SpotHoldingRow[] = [];
  let spotValueUsd = 0;

  for (const bal of input.spot.balances) {
    const total = toNumber(bal.total);
    if (total === 0) {
      continue;
    }
    const hold = toNumber(bal.hold);
    const upperCoin = bal.coin.toUpperCase();
    const priceUsd = input.spotPrices.get(upperCoin) ?? null;
    const valueUsd = priceUsd !== null ? total * priceUsd : 0;
    spotValueUsd += valueUsd;
    spotHoldings.push({
      wallet: input.wallet.address,
      walletLabel: input.wallet.label,
      coin: bal.coin,
      total,
      hold,
      priceUsd,
      valueUsd,
    });
  }

  spotHoldings.sort((a, b) => b.valueUsd - a.valueUsd);

  const vaultEquityUsd = input.vaultDeposits.reduce((acc, v) => acc + toNumber(v.equity), 0);
  const totalEquityUsd = perpEquityUsd + spotValueUsd + vaultEquityUsd;

  return {
    address: input.wallet.address,
    label: input.wallet.label,
    perpEquityUsd,
    spotValueUsd,
    vaultEquityUsd,
    totalEquityUsd,
    marginUsedUsd,
    marginRatioPct,
    withdrawableUsd,
    totalNotionalUsd,
    unrealizedPnlUsd,
    openPositionCount: positions.length,
    positions,
    spotHoldings,
  };
}

export function computeNetCoinExposure(positions: readonly PositionRow[]): CoinExposureRow[] {
  const map = new Map<
    string,
    {
      wallets: Set<string>;
      longSize: number;
      shortSize: number;
      longNotionalUsd: number;
      shortNotionalUsd: number;
      unrealizedPnlUsd: number;
    }
  >();

  for (const p of positions) {
    let bucket = map.get(p.coin);
    if (!bucket) {
      bucket = {
        wallets: new Set<string>(),
        longSize: 0,
        shortSize: 0,
        longNotionalUsd: 0,
        shortNotionalUsd: 0,
        unrealizedPnlUsd: 0,
      };
      map.set(p.coin, bucket);
    }
    bucket.wallets.add(p.wallet);
    if (p.side === 'LONG') {
      bucket.longSize += p.size;
      bucket.longNotionalUsd += p.notionalUsd;
    } else {
      bucket.shortSize += p.size;
      bucket.shortNotionalUsd += p.notionalUsd;
    }
    bucket.unrealizedPnlUsd += p.unrealizedPnlUsd;
  }

  const rows: CoinExposureRow[] = Array.from(map.entries()).map(([coin, b]) => {
    const netSize = b.longSize - b.shortSize;
    const netNotionalUsd = b.longNotionalUsd - b.shortNotionalUsd;
    const grossNotionalUsd = b.longNotionalUsd + b.shortNotionalUsd;
    const isFlat = Math.abs(netNotionalUsd) < 1e-6 && Math.abs(netSize) < 1e-9;
    const netSide: 'LONG' | 'SHORT' | 'FLAT' = isFlat
      ? 'FLAT'
      : netNotionalUsd >= 0
        ? 'LONG'
        : 'SHORT';
    return {
      coin,
      walletCount: b.wallets.size,
      longSize: b.longSize,
      shortSize: b.shortSize,
      netSize,
      longNotionalUsd: b.longNotionalUsd,
      shortNotionalUsd: b.shortNotionalUsd,
      grossNotionalUsd,
      netNotionalUsd,
      netSide,
      unrealizedPnlUsd: b.unrealizedPnlUsd,
    };
  });

  rows.sort((a, b) => b.grossNotionalUsd - a.grossNotionalUsd);
  return rows;
}

export function combineWalletOverviews(overviews: readonly WalletOverview[]): MultiWalletOverview {
  const totals = {
    perpEquityUsd: 0,
    spotValueUsd: 0,
    vaultEquityUsd: 0,
    totalEquityUsd: 0,
    marginUsedUsd: 0,
    marginRatioPct: null as number | null,
    weightedMarginUsagePct: null as number | null,
    grossLeverage: null as number | null,
    withdrawableUsd: 0,
    totalNotionalUsd: 0,
    unrealizedPnlUsd: 0,
    openPositionCount: 0,
  };

  const positions: PositionRow[] = [];
  const spotHoldings: SpotHoldingRow[] = [];
  let weightedMarginNumerator = 0;
  let weightedMarginDenominator = 0;

  for (const w of overviews) {
    totals.perpEquityUsd += w.perpEquityUsd;
    totals.spotValueUsd += w.spotValueUsd;
    totals.vaultEquityUsd += w.vaultEquityUsd;
    totals.totalEquityUsd += w.totalEquityUsd;
    totals.marginUsedUsd += w.marginUsedUsd;
    totals.withdrawableUsd += w.withdrawableUsd;
    totals.totalNotionalUsd += w.totalNotionalUsd;
    totals.unrealizedPnlUsd += w.unrealizedPnlUsd;
    totals.openPositionCount += w.openPositionCount;
    if (w.perpEquityUsd > 0 && w.marginRatioPct !== null) {
      weightedMarginNumerator += w.perpEquityUsd * w.marginRatioPct;
      weightedMarginDenominator += w.perpEquityUsd;
    }
    positions.push(...w.positions);
    spotHoldings.push(...w.spotHoldings);
  }

  totals.marginRatioPct = computeMarginRatioPct(totals.marginUsedUsd, totals.perpEquityUsd);
  totals.weightedMarginUsagePct =
    weightedMarginDenominator > 0 ? weightedMarginNumerator / weightedMarginDenominator : null;
  totals.grossLeverage =
    totals.perpEquityUsd > 0 ? totals.totalNotionalUsd / totals.perpEquityUsd : null;

  positions.sort((a, b) => b.notionalUsd - a.notionalUsd);
  spotHoldings.sort((a, b) => b.valueUsd - a.valueUsd);
  const netExposureByCoin = computeNetCoinExposure(positions);

  return {
    wallets: [...overviews],
    totals,
    netExposureByCoin,
    positions,
    spotHoldings,
  };
}

export function evaluateMarginHealth(
  combined: MultiWalletOverview,
  thresholdsInput?: Partial<MarginRiskThresholds>,
): MarginHealthSummary {
  const warnMarginPct = thresholdsInput?.warnMarginPct ?? DEFAULT_WARN_MARGIN_PCT;
  const warnLiqPct = thresholdsInput?.warnLiqPct ?? DEFAULT_WARN_LIQ_PCT;
  const criticalMarginPct = Math.min(95, warnMarginPct + 15);
  const criticalLiqPct = warnLiqPct / 2;

  const warnings: RiskWarning[] = [];

  if (
    combined.totals.marginRatioPct !== null &&
    combined.totals.marginRatioPct >= warnMarginPct
  ) {
    const severity: RiskSeverity =
      combined.totals.marginRatioPct >= criticalMarginPct ? 'CRITICAL' : 'WARNING';
    warnings.push({
      severity,
      code: 'PORTFOLIO_MARGIN',
      metricPct: combined.totals.marginRatioPct,
      thresholdPct: warnMarginPct,
      message: `Portfolio margin ratio is ${combined.totals.marginRatioPct.toFixed(2)}% (threshold ${warnMarginPct.toFixed(2)}%).`,
    });
  }

  if (combined.wallets.length > 1) {
    for (const w of combined.wallets) {
      if (w.marginRatioPct !== null && w.marginRatioPct >= warnMarginPct) {
        const severity: RiskSeverity =
          w.marginRatioPct >= criticalMarginPct ? 'CRITICAL' : 'WARNING';
        warnings.push({
          severity,
          code: 'WALLET_MARGIN',
          wallet: w.address,
          walletLabel: w.label,
          metricPct: w.marginRatioPct,
          thresholdPct: warnMarginPct,
          message: `Wallet ${w.label} margin ratio is ${w.marginRatioPct.toFixed(2)}% (threshold ${warnMarginPct.toFixed(2)}%).`,
        });
      }
    }
  }

  let nearestLiquidation: MarginHealthSummary['nearestLiquidation'] = null;

  for (const p of combined.positions) {
    if (p.liquidationDistancePct === null) {
      continue;
    }
    if (
      nearestLiquidation === null ||
      p.liquidationDistancePct < nearestLiquidation.liquidationDistancePct
    ) {
      nearestLiquidation = {
        wallet: p.wallet,
        walletLabel: p.walletLabel,
        coin: p.coin,
        side: p.side,
        liquidationPx: p.liquidationPx,
        liquidationDistancePct: p.liquidationDistancePct,
      };
    }

    if (p.liquidationDistancePct <= warnLiqPct) {
      const severity: RiskSeverity =
        p.liquidationDistancePct <= criticalLiqPct ? 'CRITICAL' : 'WARNING';
      warnings.push({
        severity,
        code: 'LIQUIDATION_DISTANCE',
        wallet: p.wallet,
        walletLabel: p.walletLabel,
        coin: p.coin,
        side: p.side,
        metricPct: p.liquidationDistancePct,
        thresholdPct: warnLiqPct,
        message: `${p.walletLabel} ${p.coin} ${p.side} is ${p.liquidationDistancePct.toFixed(2)}% from liquidation (threshold ${warnLiqPct.toFixed(2)}%).`,
      });
    }
  }

  const hasCritical = warnings.some((w) => w.severity === 'CRITICAL');
  const status: RiskStatus = hasCritical ? 'CRITICAL' : warnings.length > 0 ? 'WARNING' : 'OK';

  return {
    status,
    thresholds: { warnMarginPct, warnLiqPct },
    portfolioMarginRatioPct: combined.totals.marginRatioPct,
    weightedMarginUsagePct: combined.totals.weightedMarginUsagePct,
    grossLeverage: combined.totals.grossLeverage,
    nearestLiquidation,
    warnings,
  };
}

export interface CoinPnlSummary {
  coin: string;
  fills: number;
  closingFills: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  volumeUsd: number;
  realizedPnlUsd: number;
  feesUsd: number;
  fundingUsd: number;
  netPnlUsd: number;
}

export interface PortfolioPeriodSummary {
  period: string;
  volumeUsd: number;
  latestAccountValueUsd: number | null;
  periodPnlUsd: number | null;
}

export interface PnlSummary {
  fillCount: number;
  closingFillCount: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRatePct: number | null;
  profitFactor: number | null;
  grossProfitUsd: number;
  grossLossUsd: number;
  volumeUsd: number;
  realizedPnlUsd: number;
  feesUsd: number;
  fundingUsd: number;
  netPnlUsd: number;
  fundingEventCount: number;
  byCoin: CoinPnlSummary[];
}

function isUsdFeeToken(feeToken: string | undefined): boolean {
  if (!feeToken) {
    return true;
  }
  return STABLE_TOKENS.has(feeToken.toUpperCase());
}

export function aggregatePnl(input: {
  fills: readonly UserFill[];
  fundings: readonly UserFunding[];
  coinFilter?: string;
}): PnlSummary {
  const filterUpper = input.coinFilter?.trim().toUpperCase();
  const coinMap = new Map<
    string,
    {
      fills: number;
      closingFills: number;
      wins: number;
      losses: number;
      volumeUsd: number;
      realizedPnlUsd: number;
      feesUsd: number;
      fundingUsd: number;
    }
  >();

  const ensureCoin = (coin: string) => {
    let bucket = coinMap.get(coin);
    if (!bucket) {
      bucket = {
        fills: 0,
        closingFills: 0,
        wins: 0,
        losses: 0,
        volumeUsd: 0,
        realizedPnlUsd: 0,
        feesUsd: 0,
        fundingUsd: 0,
      };
      coinMap.set(coin, bucket);
    }
    return bucket;
  };

  let fillCount = 0;
  let closingFillCount = 0;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let grossProfitUsd = 0;
  let grossLossUsd = 0;
  let volumeUsd = 0;
  let realizedPnlUsd = 0;
  let feesUsd = 0;

  for (const fill of input.fills) {
    if (filterUpper && fill.coin.toUpperCase() !== filterUpper) {
      continue;
    }
    const px = toNumber(fill.px);
    const sz = Math.abs(toNumber(fill.sz));
    const notional = px * sz;
    const closedPnl = toNumber(fill.closedPnl);
    const rawFee = toNumber(fill.fee) + toNumber(fill.builderFee);
    const feeUsd = isUsdFeeToken(fill.feeToken) ? rawFee : rawFee * px;
    const isClosing =
      closedPnl !== 0 ||
      fill.dir.toLowerCase().includes('close') ||
      fill.dir.toLowerCase().includes('short > long') ||
      fill.dir.toLowerCase().includes('long > short');

    const bucket = ensureCoin(fill.coin);
    bucket.fills += 1;
    bucket.volumeUsd += notional;
    bucket.realizedPnlUsd += closedPnl;
    bucket.feesUsd += feeUsd;

    fillCount += 1;
    volumeUsd += notional;
    realizedPnlUsd += closedPnl;
    feesUsd += feeUsd;

    if (isClosing) {
      closingFillCount += 1;
      bucket.closingFills += 1;
      if (closedPnl > 0) {
        wins += 1;
        bucket.wins += 1;
        grossProfitUsd += closedPnl;
      } else if (closedPnl < 0) {
        losses += 1;
        bucket.losses += 1;
        grossLossUsd += Math.abs(closedPnl);
      } else {
        breakeven += 1;
      }
    }
  }

  let fundingUsd = 0;
  let fundingEventCount = 0;

  for (const f of input.fundings) {
    if (filterUpper && f.delta.coin.toUpperCase() !== filterUpper) {
      continue;
    }
    const amount = toNumber(f.delta.usdc);
    const bucket = ensureCoin(f.delta.coin);
    bucket.fundingUsd += amount;
    fundingUsd += amount;
    fundingEventCount += 1;
  }

  const byCoin: CoinPnlSummary[] = Array.from(coinMap.entries()).map(([coin, b]) => {
    const decided = b.wins + b.losses;
    return {
      coin,
      fills: b.fills,
      closingFills: b.closingFills,
      wins: b.wins,
      losses: b.losses,
      winRatePct: decided > 0 ? (b.wins / decided) * 100 : null,
      volumeUsd: b.volumeUsd,
      realizedPnlUsd: b.realizedPnlUsd,
      feesUsd: b.feesUsd,
      fundingUsd: b.fundingUsd,
      netPnlUsd: b.realizedPnlUsd - b.feesUsd + b.fundingUsd,
    };
  });

  byCoin.sort((a, b) => Math.abs(b.netPnlUsd) - Math.abs(a.netPnlUsd));

  const decidedTotal = wins + losses;
  const winRatePct = decidedTotal > 0 ? (wins / decidedTotal) * 100 : null;
  const profitFactor =
    grossLossUsd > 0 ? grossProfitUsd / grossLossUsd : grossProfitUsd > 0 ? null : null;

  return {
    fillCount,
    closingFillCount,
    wins,
    losses,
    breakeven,
    winRatePct,
    profitFactor,
    grossProfitUsd,
    grossLossUsd,
    volumeUsd,
    realizedPnlUsd,
    feesUsd,
    fundingUsd,
    netPnlUsd: realizedPnlUsd - feesUsd + fundingUsd,
    fundingEventCount,
    byCoin,
  };
}

export function extractPortfolioPeriods(entries: readonly PortfolioEntry[]): PortfolioPeriodSummary[] {
  const wanted = new Set(['day', 'week', 'month', 'allTime']);
  const results: PortfolioPeriodSummary[] = [];

  for (const [period, snapshot] of entries) {
    if (!wanted.has(period)) {
      continue;
    }
    const lastAccount = snapshot.accountValueHistory[snapshot.accountValueHistory.length - 1];
    const lastPnl = snapshot.pnlHistory[snapshot.pnlHistory.length - 1];
    results.push({
      period,
      volumeUsd: toNumber(snapshot.vlm),
      latestAccountValueUsd: lastAccount ? toNumber(lastAccount[1]) : null,
      periodPnlUsd: lastPnl ? toNumber(lastPnl[1]) : null,
    });
  }

  return results;
}

export interface TaxLedgerRow {
  timestampIso: string;
  timestampMs: number;
  wallet: string;
  recordType: 'fill' | 'funding' | 'ledger';
  coin: string;
  side: string;
  direction: string;
  size: number;
  price: number;
  notionalUsd: number;
  realizedPnlUsd: number;
  fee: number;
  feeToken: string;
  fundingUsd: number;
  netCashflowUsd: number;
  txHash: string;
  orderId: string;
}

export const TAX_LEDGER_HEADERS = [
  'timestamp_iso',
  'timestamp_ms',
  'wallet',
  'record_type',
  'coin',
  'side',
  'direction',
  'size',
  'price',
  'notional_usd',
  'realized_pnl_usd',
  'fee',
  'fee_token',
  'funding_usd',
  'net_cashflow_usd',
  'tx_hash',
  'order_id',
] as const;

export function buildTaxLedgerRows(input: {
  wallet: string;
  fills: readonly UserFill[];
  fundings: readonly UserFunding[];
  ledgerUpdates: readonly UserNonFundingLedgerUpdate[];
}): TaxLedgerRow[] {
  const rows: TaxLedgerRow[] = [];

  for (const fill of input.fills) {
    const sz = Math.abs(toNumber(fill.sz));
    const px = toNumber(fill.px);
    const notional = sz * px;
    const realized = toNumber(fill.closedPnl);
    const fee = toNumber(fill.fee) + toNumber(fill.builderFee);
    const feeUsd = isUsdFeeToken(fill.feeToken) ? fee : fee * px;
    rows.push({
      timestampIso: new Date(fill.time).toISOString(),
      timestampMs: fill.time,
      wallet: input.wallet,
      recordType: 'fill',
      coin: fill.coin,
      side: fill.side === 'B' ? 'BUY' : 'SELL',
      direction: fill.dir,
      size: sz,
      price: px,
      notionalUsd: notional,
      realizedPnlUsd: realized,
      fee,
      feeToken: fill.feeToken || 'USDC',
      fundingUsd: 0,
      netCashflowUsd: realized - feeUsd,
      txHash: fill.hash,
      orderId: String(fill.oid),
    });
  }

  for (const f of input.fundings) {
    const usdc = toNumber(f.delta.usdc);
    rows.push({
      timestampIso: new Date(f.time).toISOString(),
      timestampMs: f.time,
      wallet: input.wallet,
      recordType: 'funding',
      coin: f.delta.coin,
      side: usdc >= 0 ? 'RECEIVE' : 'PAY',
      direction: 'Funding Payment',
      size: Math.abs(toNumber(f.delta.szi)),
      price: toNumber(f.delta.fundingRate),
      notionalUsd: 0,
      realizedPnlUsd: 0,
      fee: 0,
      feeToken: 'USDC',
      fundingUsd: usdc,
      netCashflowUsd: usdc,
      txHash: f.hash,
      orderId: '',
    });
  }

  for (const u of input.ledgerUpdates) {
    const delta = u.delta as Record<string, unknown>;
    const deltaType = typeof delta['type'] === 'string' ? delta['type'] : 'unknown';
    const usdc = toNumber(typeof delta['usdc'] === 'string' ? delta['usdc'] : undefined);
    const amount = toNumber(typeof delta['amount'] === 'string' ? delta['amount'] : undefined);
    const fee = toNumber(typeof delta['fee'] === 'string' ? delta['fee'] : undefined);
    const coin = typeof delta['token'] === 'string' ? delta['token'] : 'USDC';
    const magnitude = usdc !== 0 ? usdc : amount;
    const isOutflow = deltaType === 'withdraw' || deltaType === 'vaultWithdraw';
    const signedFlow = isOutflow ? -Math.abs(magnitude) : magnitude;

    rows.push({
      timestampIso: new Date(u.time).toISOString(),
      timestampMs: u.time,
      wallet: input.wallet,
      recordType: 'ledger',
      coin,
      side: deltaType.toUpperCase(),
      direction: deltaType,
      size: Math.abs(magnitude),
      price: coin === 'USDC' ? 1 : 0,
      notionalUsd: coin === 'USDC' ? Math.abs(magnitude) : 0,
      realizedPnlUsd: 0,
      fee,
      feeToken: 'USDC',
      fundingUsd: 0,
      netCashflowUsd: signedFlow - fee,
      txHash: u.hash,
      orderId: '',
    });
  }

  rows.sort((a, b) => a.timestampMs - b.timestampMs);
  return rows;
}

export function renderTaxLedgerCsv(rows: readonly TaxLedgerRow[]): string {
  const matrix = rows.map((r) => [
    r.timestampIso,
    r.timestampMs,
    r.wallet,
    r.recordType,
    r.coin,
    r.side,
    r.direction,
    r.size,
    r.price,
    r.notionalUsd.toFixed(6),
    r.realizedPnlUsd.toFixed(6),
    r.fee.toFixed(6),
    r.feeToken,
    r.fundingUsd.toFixed(6),
    r.netCashflowUsd.toFixed(6),
    r.txHash,
    r.orderId,
  ]);
  return formatCsv(TAX_LEDGER_HEADERS, matrix);
}
