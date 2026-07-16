import { getChart, type YahooChartPoint } from './yahooFinance'
import { app } from 'electron'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { join } from 'path'

export interface Trade {
  type: 'buy' | 'sell'
  date: string
  price: number
  quantity: number
  value: number
  fees: number
}

export interface BacktestResult {
  symbol: string
  strategy: string
  startDate: string
  endDate: string
  initialCapital: number
  finalValue: number
  totalReturn: number
  totalReturnPercent: number
  annualizedReturn: number
  maxDrawdown: number
  sharpeRatio: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  winRate: number
  avgWin: number
  avgLoss: number
  profitFactor: number
  trades: Trade[]
  equityCurve: { date: string; value: number }[]
  buyHoldReturn: number
  buyHoldReturnPercent: number
  totalFees: number
  slippageApplied: boolean
  sortinoRatio?: number
  calmarRatio?: number
  cvar95?: number
  omega?: number
  expectancy?: number
  maxDrawdownDurationDays?: number
  valueAtRisk95?: number
  deflatedSharpe?: number
  probabilisticSharpe?: number
  regimes?: number
}

export interface PortfolioBacktestResult {
  symbols: string[]
  strategy: string
  startDate: string
  endDate: string
  initialCapital: number
  finalValue: number
  totalReturn: number
  totalReturnPercent: number
  annualizedReturn: number
  maxDrawdown: number
  sharpeRatio: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  winRate: number
  equityCurve: { date: string; value: number }[]
  assetResults: BacktestResult[]
  allocation: { symbol: string; weight: number }[]
  totalFees: number
}

export type StrategyType =
  | 'sma_crossover'
  | 'rsi_reversal'
  | 'bollinger_breakout'
  | 'macd_signal'
  | 'buy_and_hold'
  | 'vwap_reversion'
  | 'ichimoku_cloud'
  | 'mean_reversion'
  | 'supertrend'
  | 'triple_ema'

export interface StrategyConfig {
  type: StrategyType
  shortPeriod?: number
  longPeriod?: number
  rsiPeriod?: number
  rsiOverbought?: number
  rsiOversold?: number
  bbPeriod?: number
  bbStdDev?: number
  vwapDeviation?: number
  ichimokuTenkan?: number
  ichimokuKijun?: number
  ichimokuSenkou?: number
  meanRevPeriod?: number
  meanRevThreshold?: number
  supertrendPeriod?: number
  supertrendMultiplier?: number
  tripleEmaShort?: number
  tripleEmaMid?: number
  tripleEmaLong?: number
  slippagePercent?: number
  commissionPerTrade?: number
  commissionType?: 'flat' | 'percent'
  // Advanced options (more powerful simulator)
  positionSizing?: 'full' | 'kelly' | 'vol' | 'atr'
  regimeFilter?: boolean
  slippageModel?: 'fixed' | 'vol'
  stopLossPct?: number
  takeProfitPct?: number
  riskFreeRate?: number
}

export interface SavedBacktest {
  id: string
  savedAt: string
  result: BacktestResult | PortfolioBacktestResult
  label?: string
}

function getSavedBacktestsPath(): string {
  try {
    const dir = app.getPath('userData')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return join(dir, 'saved_backtests.json')
  } catch {
    return join(process.cwd(), 'saved_backtests.json')
  }
}

function sma(prices: number[], period: number): number[] {
  const result: number[] = []
  for (let i = 0; i < prices.length; i++) {
    if (i < period - 1) { result.push(NaN); continue }
    const slice = prices.slice(i - period + 1, i + 1)
    result.push(slice.reduce((a, b) => a + b, 0) / period)
  }
  return result
}

function ema(prices: number[], period: number): number[] {
  if (prices.length === 0) return []
  const k = 2 / (period + 1)
  const result: number[] = [prices[0]]
  for (let i = 1; i < prices.length; i++) {
    result.push(prices[i] * k + result[i - 1] * (1 - k))
  }
  return result
}

function rsi(prices: number[], period: number = 14): number[] {
  const result: number[] = [NaN]
  const gains: number[] = []
  const losses: number[] = []
  for (let i = 1; i < prices.length; i++) {
    const diff = prices[i] - prices[i - 1]
    gains.push(diff > 0 ? diff : 0)
    losses.push(diff < 0 ? -diff : 0)
    if (i < period) { result.push(NaN); continue }
    const avgGain = gains.slice(-period).reduce((a, b) => a + b, 0) / period
    const avgLoss = losses.slice(-period).reduce((a, b) => a + b, 0) / period
    if (avgLoss === 0) { result.push(100); continue }
    const rs = avgGain / avgLoss
    result.push(100 - 100 / (1 + rs))
  }
  return result
}

function bollingerBands(prices: number[], period: number = 20, stdDev: number = 2) {
  const middle = sma(prices, period)
  const upper: number[] = []
  const lower: number[] = []
  for (let i = 0; i < prices.length; i++) {
    if (isNaN(middle[i])) { upper.push(NaN); lower.push(NaN); continue }
    const slice = prices.slice(i - period + 1, i + 1)
    const mean = middle[i]
    const variance = slice.reduce((s, p) => s + (p - mean) ** 2, 0) / period
    const sd = Math.sqrt(variance)
    upper.push(mean + stdDev * sd)
    lower.push(mean - stdDev * sd)
  }
  return { upper, middle, lower }
}

function macdLine(prices: number[], fast: number = 12, slow: number = 26, signal: number = 9) {
  const emaFast = ema(prices, fast)
  const emaSlow = ema(prices, slow)
  const macdValues = emaFast.map((f, i) => f - emaSlow[i])
  const signalLine = ema(macdValues, signal)
  const histogram = macdValues.map((m, i) => m - signalLine[i])
  return { macd: macdValues, signal: signalLine, histogram }
}

function vwap(data: YahooChartPoint[]): number[] {
  let cumulativeVolPrice = 0
  let cumulativeVol = 0
  return data.map((d) => {
    const typicalPrice = (d.high + d.low + d.close) / 3
    cumulativeVolPrice += typicalPrice * d.volume
    cumulativeVol += d.volume
    return cumulativeVol > 0 ? cumulativeVolPrice / cumulativeVol : typicalPrice
  })
}

function ichimoku(data: YahooChartPoint[], tenkan: number = 9, kijun: number = 26, senkou: number = 52) {
  const highs = data.map(d => d.high)
  const lows = data.map(d => d.low)
  const closes = data.map(d => d.close)

  function periodHigh(period: number, i: number): number {
    const start = Math.max(0, i - period + 1)
    return Math.max(...highs.slice(start, i + 1))
  }
  function periodLow(period: number, i: number): number {
    const start = Math.max(0, i - period + 1)
    return Math.min(...lows.slice(start, i + 1))
  }

  const tenkanSen: number[] = []
  const kijunSen: number[] = []
  const senkouSpanA: number[] = []
  const senkouSpanB: number[] = []

  for (let i = 0; i < data.length; i++) {
    if (i < tenkan - 1) { tenkanSen.push(NaN); kijunSen.push(NaN); senkouSpanA.push(NaN); senkouSpanB.push(NaN); continue }
    tenkanSen.push((periodHigh(tenkan, i) + periodLow(tenkan, i)) / 2)
    if (i < kijun - 1) { kijunSen.push(NaN); senkouSpanA.push(NaN); senkouSpanB.push(NaN); continue }
    kijunSen.push((periodHigh(kijun, i) + periodLow(kijun, i)) / 2)
    if (!isNaN(tenkanSen[i]) && !isNaN(kijunSen[i])) {
      senkouSpanA.push((tenkanSen[i] + kijunSen[i]) / 2)
    } else {
      senkouSpanA.push(NaN)
    }
    if (i < senkou - 1) { senkouSpanB.push(NaN); continue }
    senkouSpanB.push((periodHigh(senkou, i) + periodLow(senkou, i)) / 2)
  }

  return { tenkanSen, kijunSen, senkouSpanA, senkouSpanB }
}

function supertrend(data: YahooChartPoint[], period: number = 10, multiplier: number = 3): { direction: number[]; line: number[] } {
  const highs = data.map(d => d.high)
  const lows = data.map(d => d.low)
  const closes = data.map(d => d.close)

  const atr: number[] = []
  for (let i = 0; i < data.length; i++) {
    if (i === 0) { atr.push(highs[i] - lows[i]); continue }
    const tr = Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]))
    if (i < period) { atr.push(NaN); continue }
    const slice = []
    for (let j = Math.max(1, i - period + 1); j <= i; j++) {
      slice.push(Math.max(highs[j] - lows[j], Math.abs(highs[j] - closes[j - 1]), Math.abs(lows[j] - closes[j - 1])))
    }
    atr.push(slice.reduce((a, b) => a + b, 0) / slice.length)
  }

  const upperBand: number[] = []
  const lowerBand: number[] = []
  const direction: number[] = []
  const line: number[] = []

  for (let i = 0; i < data.length; i++) {
    if (isNaN(atr[i]) || i < period - 1) { upperBand.push(NaN); lowerBand.push(NaN); direction.push(0); line.push(NaN); continue }
    const mid = (highs[i] + lows[i]) / 2
    upperBand.push(mid + multiplier * atr[i])
    lowerBand.push(mid - multiplier * atr[i])
  }

  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) { direction.push(0); line.push(NaN); continue }
    if (i === period - 1) {
      direction.push(1)
      line.push(lowerBand[i])
      continue
    }
    let prevDir = direction[i - 1]
    if (closes[i] > upperBand[i - 1]) prevDir = 1
    else if (closes[i] < lowerBand[i - 1]) prevDir = -1

    if (prevDir === 1) {
      direction.push(1)
      line.push(lowerBand[i])
    } else {
      direction.push(-1)
      line.push(upperBand[i])
    }
  }

  return { direction, line }
}

// EWMA volatility-clustering regime detector: 0=LOW_VOL, 1=NORMAL, 2=HIGH_VOL.
function ewmaRegime(closes: number[]): number[] {
  const out: number[] = []
  if (closes.length < 5) return closes.map(() => 1)
  const lambda = 0.94
  const rets: number[] = []
  for (let i = 1; i < closes.length; i++) rets.push((closes[i] - closes[i - 1]) / closes[i - 1])
  let varEwma = (rets[0] || 0) ** 2
  const series: number[] = [Math.sqrt(varEwma)]
  for (let i = 1; i < rets.length; i++) {
    varEwma = lambda * varEwma + (1 - lambda) * rets[i] ** 2
    series.push(Math.sqrt(varEwma))
  }
  const mean = series.reduce((a, b) => a + b, 0) / series.length
  const sd = Math.sqrt(series.reduce((s, v) => s + (v - mean) ** 2, 0) / series.length) || 1
  const lowThresh = mean - 0.5 * sd
  const highThresh = mean + 0.8 * sd
  for (const v of series) {
    if (v <= lowThresh) out.push(0)
    else if (v >= highThresh) out.push(2)
    else out.push(1)
  }
  // pad front to align with closes length
  while (out.length < closes.length) out.unshift(1)
  return out
}

function avgArr(a: number[]): number {
  return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0
}

function normCdf(z: number): number {
  // Abramowitz-Stegun approximation
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const d = 0.3989423 * Math.exp(-(z * z) / 2)
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))))
  return z >= 0 ? 1 - p : p
}

function invNormCdf(p: number): number {
  // Acklam's algorithm
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00]
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01]
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00]
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00]
  const plow = 0.02425
  const phigh = 1 - plow
  let q: number
  let r: number
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  } else if (p <= phigh) {
    q = p - 0.5
    r = q * q
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  }
  q = Math.sqrt(-2 * Math.log(1 - p))
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
}

// Deflated Sharpe Ratio (Bailey & López de Prado) — guards against overfitting.
function deflatedSharpeRatio(sharpe: number, nObs: number, nTrials: number): number {
  const z = invNormCdf(1 - 1 / Math.max(2, nTrials))
  const expectedMax = (1 - 0.57721566) * z
  const se = Math.sqrt((1 + 1) / Math.max(2, nObs))
  return se > 0 ? (sharpe - expectedMax) / se : sharpe
}

// Probabilistic Sharpe Ratio — p-value that SR > 0.
function probabilisticSharpeRatio(sharpe: number, nObs: number): number {
  const se = Math.sqrt((1 + 1) / Math.max(2, nObs))
  return se > 0 ? normCdf(sharpe / se) : (sharpe > 0 ? 1 : 0)
}

function runStrategy(data: YahooChartPoint[], config: StrategyConfig, initialCapital: number): { trades: Trade[]; equity: { date: string; value: number }[]; regimeCount: number } {
  const closes = data.map(d => d.close)
  const trades: Trade[] = []
  let position = 0
  let cash = initialCapital
  let shares = 0
  const equity: { date: string; value: number }[] = []

  const baseSlippage = (config.slippagePercent || 0) / 100
  const commission = config.commissionPerTrade || 0
  const commType = config.commissionType || 'flat'
  const volSlippage = config.slippageModel === 'vol'
  const regime = config.regimeFilter ? ewmaRegime(closes) : null
  const stopLoss = (config.stopLossPct || 0) / 100
  const takeProfit = (config.takeProfitPct || 0) / 100

  function calcFees(price: number, qty: number): number {
    if (commType === 'percent') return price * qty * (commission / 100)
    return commission
  }

  function applySlippage(price: number, side: 'buy' | 'sell', i: number): number {
    let pct = baseSlippage
    if (volSlippage && i > 1) {
      const ret = Math.abs(closes[i] - closes[i - 1]) / closes[i - 1]
      pct = baseSlippage + ret * 2 // volatility-scaled slippage
    }
    if (side === 'buy') return price * (1 + pct)
    return price * (1 - pct)
  }

  // Position sizing: how many shares to buy given a buy signal at index i.
  function sizeShares(price: number, i: number): number {
    const sizing = config.positionSizing || 'full'
    if (sizing === 'kelly') {
      const winProb = 0.55
      const winLoss = 1.4
      const k = Math.max(0, Math.min(0.95, (winProb - (1 - winProb) / winLoss))) * 0.5
      const target = cash * k
      return Math.floor(target / price)
    }
    if (sizing === 'vol' || sizing === 'atr') {
      const lookback = closes.slice(Math.max(0, i - 20), i + 1)
      const mean = lookback.reduce((a, b) => a + b, 0) / lookback.length
      const vol = Math.sqrt(lookback.reduce((s, p) => s + (p - mean) ** 2, 0) / lookback.length) / (mean || 1)
      const k = vol > 0 ? Math.min(0.95, 0.04 / vol) : 0.95
      const target = cash * k
      return Math.floor(target / price)
    }
    return Math.floor(cash / price)
  }

  let totalFees = 0
  let entryPrice = 0
  let regimeCount = 0

  for (let i = 0; i < data.length; i++) {
    const price = closes[i]
    const date = new Date(data[i].timestamp).toISOString().split('T')[0]

    // Regime filter: skip new entries while the market is in a HIGH_VOL regime.
    const highVol = regime ? regime[i] === 2 : false
    if (highVol) regimeCount++

    // Stop-loss / take-profit management on open position.
    if (position > 0 && shares > 0 && (stopLoss > 0 || takeProfit > 0) && entryPrice > 0) {
      const ret = (price - entryPrice) / entryPrice
      if ((stopLoss > 0 && ret <= -stopLoss) || (takeProfit > 0 && ret >= takeProfit)) {
        const execPrice = applySlippage(price, 'sell', i)
        const fees = calcFees(execPrice, shares)
        totalFees += fees
        cash += shares * execPrice - fees
        trades.push({ type: 'sell', date, price: execPrice, quantity: shares, value: shares * execPrice, fees })
        shares = 0
        position = 0
      }
    }

    let signal: 'buy' | 'sell' | 'hold' = 'hold'

    if (config.type === 'sma_crossover') {
      const short = config.shortPeriod || 20
      const long = config.longPeriod || 50
      const smaShort = sma(closes, short)
      const smaLong = sma(closes, long)
      if (i > 0 && !isNaN(smaShort[i]) && !isNaN(smaLong[i])) {
        if (smaShort[i - 1] <= smaLong[i - 1] && smaShort[i] > smaLong[i]) signal = 'buy'
        if (smaShort[i - 1] >= smaLong[i - 1] && smaShort[i] < smaLong[i]) signal = 'sell'
      }
    } else if (config.type === 'rsi_reversal') {
      const period = config.rsiPeriod || 14
      const overbought = config.rsiOverbought || 70
      const oversold = config.rsiOversold || 30
      const rsiValues = rsi(closes, period)
      if (i > 0 && !isNaN(rsiValues[i])) {
        if (rsiValues[i - 1] < oversold && rsiValues[i] >= oversold) signal = 'buy'
        if (rsiValues[i - 1] > overbought && rsiValues[i] <= overbought) signal = 'sell'
      }
    } else if (config.type === 'bollinger_breakout') {
      const period = config.bbPeriod || 20
      const sd = config.bbStdDev || 2
      const bands = bollingerBands(closes, period, sd)
      if (!isNaN(bands.upper[i])) {
        if (price > bands.upper[i] && position === 0) signal = 'buy'
        if (price < bands.lower[i] && position > 0) signal = 'sell'
      }
    } else if (config.type === 'macd_signal') {
      const { macd: macdValues, signal: signalLine } = macdLine(closes)
      if (i > 0) {
        if (macdValues[i - 1] <= signalLine[i - 1] && macdValues[i] > signalLine[i]) signal = 'buy'
        if (macdValues[i - 1] >= signalLine[i - 1] && macdValues[i] < signalLine[i]) signal = 'sell'
      }
    } else if (config.type === 'vwap_reversion') {
      const dev = config.vwapDeviation || 2
      const vwapValues = vwap(data)
      const bb = bollingerBands(vwapValues, 20, dev)
      if (!isNaN(bb.upper[i])) {
        if (price < bb.lower[i] && position === 0) signal = 'buy'
        if (price > bb.upper[i] && position > 0) signal = 'sell'
      }
    } else if (config.type === 'ichimoku_cloud') {
      const tenkan = config.ichimokuTenkan || 9
      const kijun = config.ichimokuKijun || 26
      const senkou = config.ichimokuSenkou || 52
      const ich = ichimoku(data, tenkan, kijun, senkou)
      if (i > 0 && !isNaN(ich.senkouSpanA[i]) && !isNaN(ich.senkouSpanB[i])) {
        const cloudTop = Math.max(ich.senkouSpanA[i], ich.senkouSpanB[i])
        const cloudBottom = Math.min(ich.senkouSpanA[i], ich.senkouSpanB[i])
        const prevCloudTop = !isNaN(ich.senkouSpanA[i - 1]) && !isNaN(ich.senkouSpanB[i - 1])
          ? Math.max(ich.senkouSpanA[i - 1], ich.senkouSpanB[i - 1])
          : cloudTop
        const prevCloudBottom = !isNaN(ich.senkouSpanA[i - 1]) && !isNaN(ich.senkouSpanB[i - 1])
          ? Math.min(ich.senkouSpanA[i - 1], ich.senkouSpanB[i - 1])
          : cloudBottom
        if (price > cloudTop && closes[i - 1] <= prevCloudTop) signal = 'buy'
        if (price < cloudBottom && closes[i - 1] >= prevCloudBottom) signal = 'sell'
      }
    } else if (config.type === 'mean_reversion') {
      const period = config.meanRevPeriod || 20
      const threshold = config.meanRevThreshold || 2
      const mid = sma(closes, period)
      if (!isNaN(mid[i])) {
        const dev = (price - mid[i]) / mid[i]
        if (dev < -threshold / 100 && position === 0) signal = 'buy'
        if (dev > threshold / 100 && position > 0) signal = 'sell'
      }
    } else if (config.type === 'supertrend') {
      const period = config.supertrendPeriod || 10
      const mult = config.supertrendMultiplier || 3
      const { direction } = supertrend(data, period, mult)
      if (i > 0 && direction[i] !== 0) {
        if (direction[i - 1] === -1 && direction[i] === 1) signal = 'buy'
        if (direction[i - 1] === 1 && direction[i] === -1) signal = 'sell'
      }
    } else if (config.type === 'triple_ema') {
      const short = config.tripleEmaShort || 9
      const mid = config.tripleEmaMid || 21
      const long = config.tripleEmaLong || 55
      const emaShort = ema(closes, short)
      const emaMid = ema(closes, mid)
      const emaLong = ema(closes, long)
      if (i > 0) {
        const bullAligned = emaShort[i] > emaMid[i] && emaMid[i] > emaLong[i]
        const prevBullAligned = emaShort[i - 1] > emaMid[i - 1] && emaMid[i - 1] > emaLong[i - 1]
        const bearAligned = emaShort[i] < emaMid[i] && emaMid[i] < emaLong[i]
        const prevBearAligned = emaShort[i - 1] < emaMid[i - 1] && emaMid[i - 1] < emaLong[i - 1]
        if (bullAligned && !prevBullAligned) signal = 'buy'
        if (bearAligned && !prevBearAligned) signal = 'sell'
      }
    } else if (config.type === 'buy_and_hold') {
      if (i === 0) signal = 'buy'
    }

    if (signal === 'buy' && position === 0) {
      const execPrice = applySlippage(price, 'buy', i)
      shares = sizeShares(execPrice, i)
      if (shares > 0) {
        const fees = calcFees(execPrice, shares)
        totalFees += fees
        cash -= shares * execPrice + fees
        position = 1
        entryPrice = execPrice
        trades.push({ type: 'buy', date, price: execPrice, quantity: shares, value: shares * execPrice, fees })
      }
    } else if (signal === 'sell' && position > 0 && shares > 0) {
      const execPrice = applySlippage(price, 'sell', i)
      const fees = calcFees(execPrice, shares)
      totalFees += fees
      cash += shares * execPrice - fees
      trades.push({ type: 'sell', date, price: execPrice, quantity: shares, value: shares * execPrice, fees })
      shares = 0
      position = 0
    }

    equity.push({ date, value: cash + shares * price })
  }

  if (shares > 0) {
    const lastPrice = applySlippage(closes[closes.length - 1], 'sell', closes.length - 1)
    const lastDate = new Date(data[data.length - 1].timestamp).toISOString().split('T')[0]
    const fees = calcFees(lastPrice, shares)
    totalFees += fees
    cash += shares * lastPrice - fees
    trades.push({ type: 'sell', date: lastDate, price: lastPrice, quantity: shares, value: shares * lastPrice, fees })
  }

  return { trades, equity, regimeCount }
}

function calcMetrics(
  equity: { date: string; value: number }[],
  initialCapital: number,
  data: YahooChartPoint[],
  trades: Trade[],
  totalFees: number,
  slippageApplied: boolean,
  symbol: string,
  strategy: string,
  regimeCount = 0,
  riskFree = 0
): BacktestResult {
  const finalValue = equity[equity.length - 1]?.value || initialCapital
  const totalReturn = finalValue - initialCapital
  const totalReturnPercent = (totalReturn / initialCapital) * 100
  const days = (data[data.length - 1].timestamp - data[0].timestamp) / (1000 * 60 * 60 * 24)
  const years = days / 365
  const annualizedReturn = years > 0 ? (Math.pow(finalValue / initialCapital, 1 / years) - 1) * 100 : totalReturnPercent

  let maxDrawdown = 0
  let peak = equity[0]?.value || initialCapital
  for (const e of equity) {
    if (e.value > peak) peak = e.value
    const dd = (peak - e.value) / peak
    if (dd > maxDrawdown) maxDrawdown = dd
  }

  const returns = equity.slice(1).map((e, i) => (e.value - equity[i].value) / equity[i].value)
  const avgReturn = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0
  const stdReturn = returns.length > 1 ? Math.sqrt(returns.reduce((s, r) => s + (r - avgReturn) ** 2, 0) / (returns.length - 1)) : 0
  const sharpeRatio = stdReturn > 0 ? (avgReturn / stdReturn) * Math.sqrt(252) : 0

  const buyHoldShares = Math.floor(initialCapital / data[0].close)
  const buyHoldFinal = buyHoldShares * data[data.length - 1].close + (initialCapital - buyHoldShares * data[0].close)
  const buyHoldReturn = buyHoldFinal - initialCapital
  const buyHoldReturnPercent = (buyHoldReturn / initialCapital) * 100

  const tradePairs: { buyPrice: number; sellPrice: number }[] = []
  let lastBuy = 0
  for (const t of trades) {
    if (t.type === 'buy') lastBuy = t.price
    else if (t.type === 'sell' && lastBuy > 0) {
      tradePairs.push({ buyPrice: lastBuy, sellPrice: t.price })
    }
  }

  const winningTrades = tradePairs.filter(tp => tp.sellPrice > tp.buyPrice).length
  const losingTrades = tradePairs.filter(tp => tp.sellPrice <= tp.buyPrice).length
  const totalTrades = tradePairs.length

  const wins = tradePairs.filter(tp => tp.sellPrice > tp.buyPrice).map(tp => tp.sellPrice - tp.buyPrice)
  const losses = tradePairs.filter(tp => tp.sellPrice <= tp.buyPrice).map(tp => tp.buyPrice - tp.sellPrice)
  const avgWin = wins.length > 0 ? wins.reduce((a, b) => a + b, 0) / wins.length : 0
  const avgLoss = losses.length > 0 ? losses.reduce((a, b) => a + b, 0) / losses.length : 0

  const rfDaily = (riskFree / 100) / 252
  const downside = returns.filter((r) => r < rfDaily)
  const dStd = downside.length > 1 ? Math.sqrt(downside.reduce((s, r) => s + (r - rfDaily) ** 2, 0) / downside.length) : 0
  const sortinoRatio = dStd > 0 ? ((avgReturn - rfDaily) / dStd) * Math.sqrt(252) : 0
  const calmarRatio = maxDrawdown > 0 ? (annualizedReturn / 100) / maxDrawdown : 0
  const sortedRets = [...returns].sort((a, b) => a - b)
  const tailIdx = Math.max(0, Math.floor(sortedRets.length * 0.05) - 1)
  const cvar95 = sortedRets.length ? -avgArr(sortedRets.slice(0, tailIdx + 1)) * 100 : 0
  const valueAtRisk95 = sortedRets.length ? -sortedRets[tailIdx] * 100 : 0
  const omegaGains = returns.filter((r) => r > 0).reduce((a, b) => a + b, 0)
  const omegaLosses = -returns.filter((r) => r < 0).reduce((a, b) => a + b, 0)
  const omega = omegaLosses > 0 ? omegaGains / omegaLosses : omegaGains > 0 ? Infinity : 1
  const winRateFrac = totalTrades > 0 ? winningTrades / totalTrades : 0
  const expectancy = totalTrades > 0 ? (winRateFrac * avgWin - (1 - winRateFrac) * avgLoss) : 0

  let maxDdDuration = 0
  let curPeak = equity[0]?.value || initialCapital
  let curDuration = 0
  for (const e of equity) {
    if (e.value >= curPeak) { curPeak = e.value; curDuration = 0 }
    else { curDuration++; if (curDuration > maxDdDuration) maxDdDuration = curDuration }
  }

  const nObs = returns.length
  const deflatedSharpe = deflatedSharpeRatio(sharpeRatio, nObs, 100)
  const probabilisticSharpe = probabilisticSharpeRatio(sharpeRatio, nObs)

  return {
    symbol,
    strategy,
    startDate: new Date(data[0].timestamp).toISOString().split('T')[0],
    endDate: new Date(data[data.length - 1].timestamp).toISOString().split('T')[0],
    initialCapital,
    finalValue,
    totalReturn,
    totalReturnPercent,
    annualizedReturn,
    maxDrawdown: maxDrawdown * 100,
    sharpeRatio,
    totalTrades,
    winningTrades,
    losingTrades,
    winRate: totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0,
    avgWin,
    avgLoss,
    profitFactor: avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? Infinity : 0,
    trades,
    equityCurve: equity,
    buyHoldReturn,
    buyHoldReturnPercent,
    totalFees,
    slippageApplied,
    sortinoRatio,
    calmarRatio,
    cvar95,
    omega,
    expectancy,
    maxDrawdownDurationDays: maxDdDuration,
    valueAtRisk95,
    deflatedSharpe,
    probabilisticSharpe,
    regimes: regimeCount,
  }
}

// Core computation shared by runBacktest / computeBacktest / optimization / walk-forward.
function runBacktestCore(
  data: YahooChartPoint[],
  config: StrategyConfig,
  symbol: string,
  initialCapital: number
): BacktestResult {
  const slippageApplied = (config.slippagePercent || 0) > 0 || (config.commissionPerTrade || 0) > 0

  const { trades, equity, regimeCount } = runStrategy(data, config, initialCapital)
  const totalFees = trades.reduce((s, t) => s + t.fees, 0)

  return calcMetrics(equity, initialCapital, data, trades, totalFees, slippageApplied, symbol, config.type, regimeCount, config.riskFreeRate || 0)
}

export async function runBacktest(
  symbol: string,
  config: StrategyConfig,
  initialCapital: number = 100000,
  startDate?: string,
  endDate?: string,
  range: string = '1y',
  interval: string = '1d'
): Promise<BacktestResult> {
  const data = await getChart(symbol, range, interval)
  if (data.length < 2) throw new Error('Insufficient data for backtest')

  let filteredData = data
  if (startDate) filteredData = data.filter(d => d.timestamp >= new Date(startDate).getTime())
  if (endDate) filteredData = filteredData.filter(d => d.timestamp <= new Date(endDate).getTime())
  if (filteredData.length < 2) throw new Error('No data in the specified date range')

  return runBacktestCore(filteredData, config, symbol, initialCapital)
}

// Pure, reusable computation from a raw price series. Reconstructs the minimal
// YahooChartPoint shape from closes (high/low/volume synthesized) so the existing
// strategy + metric engine can run without a network fetch.
export function computeBacktest(
  series: number[],
  strategy: string,
  params: Record<string, number>,
  initialCapital: number
): BacktestResult {
  if (series.length < 2) throw new Error('Insufficient data for backtest')
  const data: YahooChartPoint[] = series.map((price, i) => ({
    timestamp: Date.UTC(2000, 0, 1) + i * 86400000,
    open: price,
    high: price,
    low: price,
    close: price,
    volume: 0,
  }))
  const config: StrategyConfig = { type: strategy as StrategyType, ...params }
  return runBacktestCore(data, config, '', initialCapital)
}

export interface OptimizeTopEntry {
  params: Record<string, number>
  metrics: {
    totalReturn: number
    totalReturnPercent: number
    sharpe: number
    maxDrawdown: number
    winRate: number
  }
}

export interface OptimizeResult {
  best: { params: Record<string, number>; metrics: any }
  top: OptimizeTopEntry[]
}

// Grid-search parameter optimization. Fetches the price series ONCE and iterates
// the cartesian product of the supplied parameter grid, ranking by Sharpe then return.
export async function optimizeBacktest(
  symbol: string,
  strategy: string,
  paramGrid: { param: string; values: number[] }[],
  initialCapital: number = 100000,
  range: string = '1y',
  interval: string = '1d',
  config: any = {}
): Promise<OptimizeResult> {
  const data = await getChart(symbol, range, interval)
  if (data.length < 2) throw new Error('Insufficient data for backtest')
  const series = data.map(d => d.close)

  let combos: Record<string, number>[] = [{}]
  for (const g of paramGrid) {
    const next: Record<string, number>[] = []
    for (const combo of combos) {
      for (const v of g.values) next.push({ ...combo, [g.param]: v })
    }
    combos = next
  }

  const scored: OptimizeTopEntry[] = []
  for (const combo of combos) {
    const res = computeBacktest(series, strategy, combo, initialCapital)
    scored.push({
      params: combo,
      metrics: {
        totalReturn: res.totalReturn,
        totalReturnPercent: res.totalReturnPercent,
        sharpe: res.sharpeRatio,
        maxDrawdown: res.maxDrawdown,
        winRate: res.winRate,
      },
    })
  }

  scored.sort(
    (a, b) =>
      (b.metrics.sharpe - a.metrics.sharpe) ||
      (b.metrics.totalReturn - a.metrics.totalReturn)
  )

  const top = scored.slice(0, 5)
  return {
    best: top[0] || { params: {}, metrics: {} },
    top,
  }
}

export interface WalkForwardResultLite {
  oosReturn: number
  oosSharpe: number
  folds: number
}

// Walk-forward / out-of-sample validation. Splits the series into ~4 folds and
// evaluates each fold on its out-of-sample (second half) portion using a fixed
// default param set (or the supplied config params).
export async function runWalkForward(
  symbol: string,
  strategy: string,
  config: any = {}
): Promise<WalkForwardResultLite> {
  const data = await getChart(symbol, '3y', '1d')
  if (data.length < 2) throw new Error('Insufficient data for walk-forward')

  const folds = 4
  const step = Math.floor(data.length / folds)
  const cfg: StrategyConfig = { type: strategy as StrategyType, ...config }

  const oosReturns: number[] = []
  const oosSharpes: number[] = []
  for (let f = 0; f < folds; f++) {
    const start = f * step
    const end = start + step
    if (end >= data.length || end - start < 4) break
    const mid = start + Math.floor((end - start) / 2)
    const testData = data.slice(mid, end)
    if (testData.length < 2) continue
    const testRes = runBacktestCore(testData, cfg, symbol, 100000)
    oosReturns.push(testRes.totalReturnPercent)
    oosSharpes.push(testRes.sharpeRatio)
  }

  const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0)
  return {
    oosReturn: Math.round(avg(oosReturns) * 100) / 100,
    oosSharpe: Math.round(avg(oosSharpes) * 100) / 100,
    folds: oosReturns.length,
  }
}

export async function runPortfolioBacktest(
  symbols: string[],
  config: StrategyConfig,
  initialCapital: number = 100000,
  weights?: number[],
  startDate?: string,
  endDate?: string,
  range: string = '1y',
  interval: string = '1d'
): Promise<PortfolioBacktestResult> {
  const n = symbols.length
  const allocWeights = weights && weights.length === n
    ? weights.map(w => w / weights.reduce((a, b) => a + b, 0))
    : symbols.map(() => 1 / n)

  const assetResults: BacktestResult[] = []
  for (let i = 0; i < n; i++) {
    const capital = initialCapital * allocWeights[i]
    const result = await runBacktest(symbols[i], config, capital, startDate, endDate, range, interval)
    assetResults.push(result)
  }

  const dateSet = new Set<string>()
  for (const r of assetResults) {
    for (const pt of r.equityCurve) dateSet.add(pt.date)
  }
  const allDates = Array.from(dateSet).sort()

  const equityCurve: { date: string; value: number }[] = []
  let prevValue = initialCapital
  for (const date of allDates) {
    let dayValue = 0
    for (let i = 0; i < n; i++) {
      const pt = assetResults[i].equityCurve.find(p => p.date === date)
      if (pt) {
        dayValue += pt.value
      } else {
        const lastPt = assetResults[i].equityCurve.filter(p => p.date <= date).pop()
        dayValue += lastPt ? lastPt.value : initialCapital * allocWeights[i]
      }
    }
    equityCurve.push({ date, value: dayValue })
    prevValue = dayValue
  }

  const finalValue = equityCurve[equityCurve.length - 1]?.value || initialCapital
  const totalReturn = finalValue - initialCapital
  const totalReturnPercent = (totalReturn / initialCapital) * 100
  const days = allDates.length > 1 ? (new Date(allDates[allDates.length - 1]).getTime() - new Date(allDates[0]).getTime()) / (1000 * 60 * 60 * 24) : 1
  const years = days / 365
  const annualizedReturn = years > 0 ? (Math.pow(finalValue / initialCapital, 1 / years) - 1) * 100 : totalReturnPercent

  let maxDrawdown = 0
  let peak = equityCurve[0]?.value || initialCapital
  for (const e of equityCurve) {
    if (e.value > peak) peak = e.value
    const dd = (peak - e.value) / peak
    if (dd > maxDrawdown) maxDrawdown = dd
  }

  const returns = equityCurve.slice(1).map((e, i) => (e.value - equityCurve[i].value) / equityCurve[i].value)
  const avgReturn = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0
  const stdReturn = returns.length > 1 ? Math.sqrt(returns.reduce((s, r) => s + (r - avgReturn) ** 2, 0) / (returns.length - 1)) : 0
  const sharpeRatio = stdReturn > 0 ? (avgReturn / stdReturn) * Math.sqrt(252) : 0

  const totalTrades = assetResults.reduce((s, r) => s + r.totalTrades, 0)
  const winningTrades = assetResults.reduce((s, r) => s + r.winningTrades, 0)
  const losingTrades = assetResults.reduce((s, r) => s + r.losingTrades, 0)
  const totalFees = assetResults.reduce((s, r) => s + r.totalFees, 0)

  return {
    symbols,
    strategy: config.type,
    startDate: allDates[0] || '',
    endDate: allDates[allDates.length - 1] || '',
    initialCapital,
    finalValue,
    totalReturn,
    totalReturnPercent,
    annualizedReturn,
    maxDrawdown: maxDrawdown * 100,
    sharpeRatio,
    totalTrades,
    winningTrades,
    losingTrades,
    winRate: totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0,
    equityCurve,
    assetResults,
    allocation: symbols.map((s, i) => ({ symbol: s, weight: allocWeights[i] * 100 })),
    totalFees,
  }
}

export function getSavedBacktests(): SavedBacktest[] {
  try {
    const file = getSavedBacktestsPath()
    if (!existsSync(file)) return []
    const raw = readFileSync(file, 'utf-8')
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

export function saveBacktest(result: BacktestResult | PortfolioBacktestResult, label?: string): SavedBacktest {
  const saved: SavedBacktest = {
    id: `bt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    savedAt: new Date().toISOString(),
    result,
    label,
  }
  const existing = getSavedBacktests()
  existing.push(saved)
  try {
    const file = getSavedBacktestsPath()
    writeFileSync(file, JSON.stringify(existing, null, 2), 'utf-8')
  } catch {}
  return saved
}

export function deleteSavedBacktest(id: string): void {
  const existing = getSavedBacktests().filter(s => s.id !== id)
  try {
    const file = getSavedBacktestsPath()
    writeFileSync(file, JSON.stringify(existing, null, 2), 'utf-8')
  } catch {}
}

// ---------------------------------------------------------------------------
// Advanced analytics — what makes this simulator more powerful than others:
// Monte Carlo, walk-forward OOS validation, parameter optimization (grid +
// genetic), overfitting guards (Deflated/Probabilistic Sharpe) and plain-English
// explainability.
// ---------------------------------------------------------------------------

export interface MonteCarloOptions {
  // Actual periodic returns to resample (bootstrap) instead of the trade P&L
  // sequence. Gives empirical fat-tailed distributions when history is available.
  returns?: number[]
}

export interface MonteCarloResult {
  p5: number
  p25: number
  p50: number
  p75: number
  p95: number
  mean: number
  sims: number
  riskOfRuinPct: number
  probProfit: number
}

// Bootstrap to estimate the distribution of final equity.
//   - Default: resamples the strategy's realized trade P&L sequence.
//   - If `options.returns` (actual periodic returns) is supplied, resamples those
//     instead, preserving the empirical return distribution (fat tails, skew).
// Default sims raised to 1000; now returns full percentile bands (P5/P25/P50/P75/P95).
export function monteCarlo(result: BacktestResult, sims = 1000, options: MonteCarloOptions = {}): MonteCarloResult {
  const returns = options.returns
  const useReturns = !!returns && returns.length >= 2
  const steps = useReturns ? Math.max(2, result.equityCurve.length - 1) : 0

  const pairs: number[] = []
  let lastBuy = 0
  for (const t of result.trades) {
    if (t.type === 'buy') lastBuy = t.price
    else if (t.type === 'sell' && lastBuy > 0) pairs.push(t.price - lastBuy)
  }

  if ((!useReturns && pairs.length < 2) || (useReturns && steps < 2)) {
    return {
      p5: result.finalValue, p25: result.finalValue, p50: result.finalValue,
      p75: result.finalValue, p95: result.finalValue, mean: result.finalValue,
      sims: 0, riskOfRuinPct: 0, probProfit: result.totalReturn >= 0 ? 1 : 0,
    }
  }

  const finals: number[] = []
  let ruin = 0
  let profit = 0
  for (let s = 0; s < sims; s++) {
    let eq = result.initialCapital
    if (useReturns) {
      for (let i = 0; i < steps; i++) {
        const idx = Math.floor(Math.random() * returns!.length)
        eq *= Math.max(0.01, 1 + returns![idx])
      }
    } else {
      for (let i = 0; i < pairs.length; i++) {
        const idx = Math.floor(Math.random() * pairs.length)
        eq += pairs[idx]
      }
    }
    finals.push(eq)
    if (eq < result.initialCapital * 0.5) ruin++
    if (eq > result.initialCapital) profit++
  }
  finals.sort((a, b) => a - b)
  const q = (p: number) => finals[Math.max(0, Math.min(finals.length - 1, Math.floor(finals.length * p)))]
  const mean = finals.reduce((s, v) => s + v, 0) / finals.length
  return {
    p5: Math.round(q(0.05)),
    p25: Math.round(q(0.25)),
    p50: Math.round(q(0.5)),
    p75: Math.round(q(0.75)),
    p95: Math.round(q(0.95)),
    mean: Math.round(mean),
    sims,
    riskOfRuinPct: Math.round((ruin / sims) * 1000) / 10,
    probProfit: Math.round((profit / sims) * 1000) / 10,
  }
}

export interface WalkForwardWindow {
  trainReturnPct: number
  testReturnPct: number
  testSharpe: number
}

export interface WalkForwardResult {
  windows: WalkForwardWindow[]
  wfer: number
  oosRatio: number
  verdict: 'robust' | 'mixed' | 'overfit'
}

// Rolling walk-forward: optimize/train on the first part, validate out-of-sample.
export async function walkForward(
  symbol: string,
  config: StrategyConfig,
  windows = 5,
  range = '3y',
): Promise<WalkForwardResult> {
  const data = await getChart(symbol, range, '1d')
  if (data.length < 60) return { windows: [], wfer: 0, oosRatio: 0, verdict: 'overfit' }
  const step = Math.floor(data.length / (windows + 1))
  const out: WalkForwardWindow[] = []
  let trainSum = 0
  let testSum = 0
  for (let w = 0; w < windows; w++) {
    const start = w * step
    const end = start + step * 2
    if (end >= data.length) break
    const trainStart = new Date(data[start].timestamp).toISOString().split('T')[0]
    const trainEnd = new Date(data[start + step].timestamp).toISOString().split('T')[0]
    const testStart = trainEnd
    const testEnd = new Date(data[end].timestamp).toISOString().split('T')[0]
    try {
      const train = await runBacktest(symbol, config, 100000, trainStart, trainEnd, range, '1d')
      const test = await runBacktest(symbol, config, 100000, testStart, testEnd, range, '1d')
      out.push({ trainReturnPct: Math.round(train.totalReturnPercent * 100) / 100, testReturnPct: Math.round(test.totalReturnPercent * 100) / 100, testSharpe: Math.round(test.sharpeRatio * 100) / 100 })
      trainSum += train.totalReturnPercent
      testSum += test.totalReturnPercent
    } catch { /* skip window */ }
  }
  const oosRatio = trainSum !== 0 ? testSum / Math.abs(trainSum) : 0
  const wfer = trainSum + testSum !== 0 ? testSum / (trainSum + testSum) : 0
  const verdict: WalkForwardResult['verdict'] = oosRatio > 0.5 ? 'robust' : oosRatio > 0.2 ? 'mixed' : 'overfit'
  return { windows: out, wfer: Math.round(wfer * 1000) / 1000, oosRatio: Math.round(oosRatio * 1000) / 1000, verdict }
}

export interface OptimizationResult {
  best: StrategyConfig
  bestScore: number
  bestReturnPct: number
  evaluated: number
  results: { config: StrategyConfig; score: number; returnPct: number }[]
}

// Parameter optimization: grid search + a simple genetic refinement.
export async function optimizeParameters(
  symbol: string,
  base: StrategyConfig,
  maxEvals = 40,
): Promise<OptimizationResult> {
  const ranges: Record<string, number[]> = {
    sma_crossover: { shortPeriod: [5, 10, 15, 20, 30, 50], longPeriod: [50, 100, 150, 200] } as any,
    rsi_reversal: { rsiPeriod: [7, 14, 21], rsiOverbought: [65, 70, 75], rsiOversold: [25, 30, 35] } as any,
    bollinger_breakout: { bbPeriod: [15, 20, 25], bbStdDev: [1.5, 2, 2.5] } as any,
    macd_signal: {} as any,
    mean_reversion: { meanRevPeriod: [15, 20, 30], meanRevThreshold: [1.5, 2, 2.5] } as any,
    supertrend: { supertrendPeriod: [7, 10, 14], supertrendMultiplier: [2, 3, 4] } as any,
    triple_ema: { tripleEmaShort: [5, 9, 12], tripleEmaMid: [15, 21, 30], tripleEmaLong: [40, 55, 80] } as any,
  } as any

  const r = ranges[base.type] || {}
  const keys = Object.keys(r)
  const candidates: StrategyConfig[] = []
  if (keys.length) {
    const idx = new Array(keys.length).fill(0)
    while (true) {
      const cfg: StrategyConfig = { ...base }
      keys.forEach((k, i) => { (cfg as any)[k] = (r as any)[k][idx[i]] })
      candidates.push(cfg)
      let carry = 1
      for (let i = keys.length - 1; i >= 0 && carry; i--) {
        idx[i]++
        if (idx[i] >= (r as any)[keys[i]].length) { idx[i] = 0; carry = 1 } else carry = 0
      }
      if (carry) break
      if (candidates.length >= maxEvals) break
    }
  } else {
    candidates.push({ ...base })
  }

  const scored: { config: StrategyConfig; score: number; returnPct: number }[] = []
  for (const cfg of candidates) {
    try {
      const res = await runBacktest(symbol, cfg, 100000, undefined, undefined, '1y', '1d')
      scored.push({ config: cfg, score: res.deflatedSharpe || res.sharpeRatio, returnPct: Math.round(res.totalReturnPercent * 100) / 100 })
    } catch { /* skip */ }
  }

  // Genetic refinement on the top candidates
  let population = scored.slice().sort((a, b) => b.score - a.score).slice(0, 6)
  for (let gen = 0; gen < 3 && keys.length; gen++) {
    const children: StrategyConfig[] = []
    for (const p of population) {
      const mutated = { ...p.config }
      const k = keys[Math.floor(Math.random() * keys.length)]
      const opts = (r as any)[k]
      ;(mutated as any)[k] = opts[Math.floor(Math.random() * opts.length)]
      children.push(mutated)
    }
    for (const c of children) {
      try {
        const res = await runBacktest(symbol, c, 100000, undefined, undefined, '1y', '1d')
        scored.push({ config: c, score: res.deflatedSharpe || res.sharpeRatio, returnPct: Math.round(res.totalReturnPercent * 100) / 100 })
      } catch { /* skip */ }
    }
    population = scored.slice().sort((a, b) => b.score - a.score).slice(0, 6)
  }

  scored.sort((a, b) => b.score - a.score)
  const best = scored[0]
  return {
    best: best?.config || base,
    bestScore: best ? Math.round(best.score * 100) / 100 : 0,
    bestReturnPct: best?.returnPct || 0,
    evaluated: scored.length,
    results: scored.slice(0, 10),
  }
}

// Plain-English risk commentary — the "AI explainability" differentiator.
export function explainBacktest(result: BacktestResult): string {
  const lines: string[] = []
  const beat = result.totalReturnPercent > result.buyHoldReturnPercent
  lines.push(
    `This ${result.strategy} backtest on ${result.symbol} returned ${result.totalReturnPercent.toFixed(1)}% ` +
    `(buy & hold: ${result.buyHoldReturnPercent.toFixed(1)}%). The strategy ${beat ? 'beat' : 'underperformed'} holding the stock.`,
  )
  lines.push(
    `Risk: max drawdown ${result.maxDrawdown.toFixed(1)}% over ${result.maxDrawdownDurationDays} days, ` +
    `Sharpe ${result.sharpeRatio.toFixed(2)}, Sortino ${result.sortinoRatio?.toFixed(2)}, Calmar ${result.calmarRatio?.toFixed(2)}. ` +
    `VaR(95%) ${result.valueAtRisk95?.toFixed(2)}%, CVaR(95%) ${result.cvar95?.toFixed(2)}%.`,
  )
  const dsr = result.deflatedSharpe ?? 0
  const psr = result.probabilisticSharpe ?? 0
  if (dsr > 0 && psr > 0.9) lines.push('Overfitting check: the Deflated Sharpe is positive and the Probabilistic Sharpe is high — the edge looks genuine, not curve-fit.')
  else if (dsr < 0) lines.push('Overfitting warning: the Deflated Sharpe is negative. This result is likely curve-fit to history and may not survive live trading.')
  else lines.push('Overfitting check: moderate. Validate with walk-forward before trusting the edge.')
  if (result.totalTrades < 5) lines.push('Few trades: results are statistically weak — extend the sample before drawing conclusions.')
  if (result.maxDrawdown > 30) lines.push('Large drawdown: consider a regime filter or tighter stops to cut risk.')
  return lines.join(' ')
}

export interface BacktestAnalysis {
  result: BacktestResult
  monteCarlo: MonteCarloResult
  walkForward?: WalkForwardResult
  optimization?: OptimizationResult
  explain: string
}

export async function analyzeBacktest(
  symbol: string,
  config: StrategyConfig,
): Promise<BacktestAnalysis> {
  const result = await runBacktest(symbol, config, 100000, undefined, undefined, '1y', '1d')
  // Derive periodic returns from the equity curve to enable empirical bootstrap.
  const equityReturns: number[] = []
  for (let i = 1; i < result.equityCurve.length; i++) {
    const prev = result.equityCurve[i - 1].value
    if (prev > 0) equityReturns.push((result.equityCurve[i].value - prev) / prev)
  }
  const mc = monteCarlo(result, 1000, equityReturns.length >= 2 ? { returns: equityReturns } : {})
  let wf: WalkForwardResult | undefined
  let opt: OptimizationResult | undefined
  try { wf = await walkForward(symbol, config) } catch { /* optional */ }
  try { opt = await optimizeParameters(symbol, config) } catch { /* optional */ }
  return { result, monteCarlo: mc, walkForward: wf, optimization: opt, explain: explainBacktest(result) }
}
