import type { AgentTool } from '../types'

interface SimInput {
  ticker: string
  currentPrice?: number
  pe?: number
  eps?: number
  marketCap?: string
  high52w?: number
  low52w?: number
  beta?: number
  sentiment?: string
  newsHeadlines?: string[]
  currency?: string
  dividendYield?: number
  revenue?: string
  profitMargin?: number
}

function parseMarketCap(mc: string): number {
  if (!mc) return 0
  const s = mc.replace(/[^0-9.TBMKtmbk]/g, '')
  const num = parseFloat(s)
  if (s.endsWith('T') || s.endsWith('t')) return num * 1e12
  if (s.endsWith('B') || s.endsWith('b')) return num * 1e9
  if (s.endsWith('M') || s.endsWith('m')) return num * 1e6
  if (s.endsWith('K') || s.endsWith('k')) return num * 1e3
  return num
}

function detectCurrency(ticker: string, currency?: string): string {
  if (currency) return currency
  const upper = ticker.toUpperCase()
  if (upper.includes(':NSE') || upper.includes(':BSE')) return '₹'
  const indianTickers = ['RELIANCE','TCS','INFY','HDFCBANK','ICICIBANK','SBIN','WIPRO','TATAMOTORS','ITC','LT','AXISBANK','KOTAKBANK','BHARTIARTL','MARUTI','TITAN','SUNPHARMA','ASIANPAINT','HCLTECH','TECHM','POWERGRID','NTPC','ONGC','TATACONSUM','ADANIENT','ADANIPORTS','BAJFINANCE','BAJAJFINSV','DRREDDY','CIPLA','DIVISLAB','APOLLOHOSP','NESTLEIND','ULTRACEMCO','JSWSTEEL','TATASTEEL','COALINDIA','GRASIM','HINDALCO','INDUSINDBK','BRITANNIA','EICHERMOT','HEROMOTOCO','BAJAJ-AUTO','SBILIFE','HDFCLIFE','ICICIPRULI','HDFCAMC','SHREECEM','VEDL','NMDC','NATIONALUM','HAL','BPCL','HINDPETRO','ONGC']
  for (const t of indianTickers) {
    if (upper.includes(t)) return '₹'
  }
  if (upper.includes(':HKG')) return 'HK$'
  if (upper.includes(':KRX')) return '₩'
  if (upper.includes(':TSE') || upper.includes(':TYO')) return '¥'
  if (upper.includes(':LSE')) return '£'
  if (upper.includes(':ETR') || upper.includes(':EPA') || upper.includes(':AMS')) return '€'
  return '$'
}

function analyzeSentiment(headlines: string[]): { score: number; label: string; momentum: number } {
  if (!headlines || headlines.length === 0) return { score: 0.5, label: 'Neutral', momentum: 0 }
  const bullish = /surge|rally|beat|upgrade|buy|strong|growth|record|bullish|outperform|positive|gain|up|rise|soar|breakout|momentum/i
  const bearish = /crash|drop|fall|downgrade|sell|weak|loss|bearish|underperform|negative|decline|slump|miss|cut|risk|correction|pullback/i
  let bull = 0, bear = 0
  for (const h of headlines) {
    if (bullish.test(h)) bull++
    if (bearish.test(h)) bear++
  }
  const total = bull + bear
  if (total === 0) return { score: 0.5, label: 'Neutral', momentum: 0 }
  const score = bull / total
  const momentum = (bull - bear) / total
  if (score > 0.65) return { score, label: 'Bullish', momentum }
  if (score < 0.35) return { score, label: 'Bearish', momentum }
  return { score, label: 'Mixed', momentum }
}

// Standard normal draw via Box-Muller transform.
function gaussian(): number {
  let u = 0
  let v = 0
  while (u === 0) u = Math.random()
  while (v === 0) v = Math.random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

// Percentile of an ascending-sorted array (linear interpolation).
function percentileSorted(sorted: Float64Array, p: number): number {
  const n = sorted.length
  if (n === 0) return 0
  if (n === 1) return sorted[0]
  const rank = p * (n - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  if (lo === hi) return sorted[lo]
  const frac = rank - lo
  return sorted[lo] * (1 - frac) + sorted[hi] * frac
}

export interface MonteCarloOptions {
  iterations?: number
  mode?: 'gbm' | 'bootstrap'
  returns?: number[]
}

export interface MonteCarloStats {
  mode: 'gbm' | 'bootstrap'
  iterations: number
  days: number
  startPrice: number
  mean: number
  median: number
  p5: number
  p25: number
  p50: number
  p75: number
  p95: number
  stdDev: number
  probAboveStart: number
}

// Monte Carlo simulation for price paths.
//   - mode 'gbm': parametric Geometric Brownian Motion (exact log-return step)
//     driven by drift / volatility.
//   - mode 'bootstrap': resamples an array of actual periodic returns instead
//     of drawing from a normal distribution (preserves empirical fat tails).
// Default iterations 2000, default mode 'gbm'. Return type is a strict superset
// of the old { mean, p5, p25, p75, p95, stdDev } shape so callers keep working.
function monteCarloSimulation(
  price: number,
  drift: number,
  volatility: number,
  days: number,
  options: MonteCarloOptions = {}
): MonteCarloStats {
  const iterations = options.iterations ?? 2000
  const mode: 'gbm' | 'bootstrap' = options.mode ?? 'gbm'
  const historical = options.returns && options.returns.length >= 2 ? options.returns : null

  const terminals = new Float64Array(iterations)
  let aboveStart = 0

  for (let i = 0; i < iterations; i++) {
    let current = price
    if (mode === 'bootstrap' && historical) {
      for (let d = 0; d < days; d++) {
        const idx = Math.floor(Math.random() * historical.length)
        const step = Math.max(0.01, 1 + historical[idx] + drift)
        current *= step
      }
    } else {
      // Exact GBM step on log-returns: E[price ratio] = exp(drift).
      const muStep = drift - 0.5 * volatility * volatility
      for (let d = 0; d < days; d++) {
        current *= Math.exp(muStep + volatility * gaussian())
      }
    }
    terminals[i] = current
    if (current >= price) aboveStart++
  }

  const sorted = terminals.slice().sort()
  const mean = terminals.reduce((s, v) => s + v, 0) / iterations
  const variance = terminals.reduce((s, v) => s + (v - mean) ** 2, 0) / iterations
  const stdDev = Math.sqrt(variance)

  return {
    mode,
    iterations,
    days,
    startPrice: price,
    mean,
    median: percentileSorted(sorted, 0.5),
    p5: percentileSorted(sorted, 0.05),
    p25: percentileSorted(sorted, 0.25),
    p50: percentileSorted(sorted, 0.5),
    p75: percentileSorted(sorted, 0.75),
    p95: percentileSorted(sorted, 0.95),
    stdDev,
    probAboveStart: aboveStart / iterations,
  }
}

// Support and resistance levels
function calculateSupportResistance(
  price: number,
  high52: number,
  low52: number,
  beta: number
): { support: number; resistance: number; supportStrength: number; resistanceStrength: number } {
  const range = high52 - low52
  
  // Fibonacci retracement levels
  const fib382 = low52 + range * 0.382
  const fib500 = low52 + range * 0.500
  const fib618 = low52 + range * 0.618
  
  // Support is near the closest Fibonacci level below current price
  let support = low52
  let supportStrength = 0.3
  if (price > fib382) { support = fib382; supportStrength = 0.5 }
  if (price > fib500) { support = fib500; supportStrength = 0.7 }
  if (price > fib618) { support = fib618; supportStrength = 0.8 }
  
  // Resistance is near the closest Fibonacci level above current price
  let resistance = high52
  let resistanceStrength = 0.3
  if (price < fib618) { resistance = fib618; resistanceStrength = 0.5 }
  if (price < fib500) { resistance = fib500; resistanceStrength = 0.7 }
  if (price < fib382) { resistance = fib382; resistanceStrength = 0.8 }
  
  return { support, resistance, supportStrength, resistanceStrength }
}

// Mean reversion adjustment
function meanReversionAdjustment(
  price: number,
  high52: number,
  low52: number,
  pe: number,
  eps: number
): number {
  const midRange = (high52 + low52) / 2
  const priceVsMid = (price - midRange) / midRange
  
  // Mean reversion tendency (stocks tend to revert to mean)
  let reversionStrength = 0.3
  
  // Stronger reversion if overvalued (high PE)
  if (pe > 30) reversionStrength += 0.2
  if (pe < 0) reversionStrength += 0.15 // Negative earnings = higher reversion risk
  
  // Stronger reversion if near extremes
  if (Math.abs(priceVsMid) > 0.2) reversionStrength += 0.15
  
  // Mean reversion factor (negative = expect reversion towards mean)
  const reversionFactor = -priceVsMid * reversionStrength
  
  return reversionFactor
}

// Trend analysis based on price position
function analyzeTrend(
  price: number,
  high52: number,
  low52: number,
  momentum: number
): { trend: string; strength: number; supportBounce: boolean } {
  const range = high52 - low52
  const position = range > 0 ? (price - low52) / range : 0.5
  
  let trend = 'Sideways'
  let strength = 0.3
  let supportBounce = false
  
  if (position > 0.7 && momentum > 0.1) {
    trend = 'Uptrend'
    strength = 0.6 + momentum * 0.3
  } else if (position < 0.3 && momentum < -0.1) {
    trend = 'Downtrend'
    strength = 0.6 + Math.abs(momentum) * 0.3
  } else if (position < 0.2) {
    trend = 'Near Support'
    strength = 0.5
    supportBounce = true
  } else if (position > 0.8) {
    trend = 'Near Resistance'
    strength = 0.5
  }
  
  return { trend, strength: Math.min(1, strength), supportBounce }
}

function simulate(input: SimInput): any {
  const price = input.currentPrice || 100
  const pe = input.pe || 25
  const eps = input.eps || 4
  const beta = input.beta || 1.0
  const high52 = input.high52w || price * 1.3
  const low52 = input.low52w || price * 0.7
  const dividendYield = input.dividendYield || 0
  const currency = detectCurrency(input.ticker, input.currency)

  // Analyze sentiment
  const sentiment = analyzeSentiment(input.newsHeadlines || [])

  // Calculate support/resistance
  const sr = calculateSupportResistance(price, high52, low52, beta)

  // Mean reversion factor
  const meanReversion = meanReversionAdjustment(price, high52, low52, pe, eps)

  // Trend analysis
  const trend = analyzeTrend(price, high52, low52, sentiment.momentum)

  // Valuation score (0-1, higher = more overvalued)
  const fairPE = 20
  const valuationScore = Math.min(1, Math.max(0, (pe - fairPE) / 40))

  // Growth probability model with more factors
  const growthFactors = [
    { weight: 0.20, value: 1 - valuationScore },
    { weight: 0.15, value: (price - low52) / (high52 - low52 || 1) },
    { weight: 0.20, value: sentiment.score },
    { weight: 0.10, value: eps > 0 ? 0.7 : 0.3 },
    { weight: 0.10, value: beta < 1.5 ? 0.7 : 0.4 },
    { weight: 0.10, value: dividendYield > 0 ? Math.min(1, dividendYield / 5) : 0.3 },
    { weight: 0.15, value: trend.supportBounce ? 0.8 : (trend.trend === 'Uptrend' ? 0.7 : 0.4) },
  ]

  const growthProb = growthFactors.reduce((sum, f) => sum + f.weight * f.value, 0)

  // Risk assessment
  const volatilityPenalty = Math.max(0, (beta - 1) * 0.15)
  const valuationPenalty = valuationScore * 0.2
  const meanReversionPenalty = Math.abs(meanReversion) * 0.15
  const riskScore = Math.min(1, volatilityPenalty + valuationPenalty + meanReversionPenalty + (1 - sentiment.score) * 0.2)

  // Base drift and volatility for simulation
  const baseDrift = (growthProb - 0.5) * 0.003 * beta + meanReversion * 0.001
  const baseVol = beta * 0.022

  // Monte Carlo simulations for each timeframe (powerful engine: 2000 iters, GBM).
  const projections = [30, 60, 90].map(days => {
    const mc = monteCarloSimulation(price, baseDrift, baseVol, days, { iterations: 2000 })
    
    // Adjust for support/resistance
    const supportDistance = (price - sr.support) / price
    const resistanceDistance = (sr.resistance - price) / price
    
    // If near support, lower bound is limited
    const adjustedLow = Math.max(mc.p25, sr.support * 0.98)
    // If near resistance, upper bound is limited
    const adjustedHigh = Math.min(mc.p75, sr.resistance * 1.02)
    
    return {
      days,
      low: Math.round(adjustedLow * 100) / 100,
      mid: Math.round(mc.mean * 100) / 100,
      high: Math.round(adjustedHigh * 100) / 100,
      p5: Math.round(mc.p5 * 100) / 100,
      p95: Math.round(mc.p95 * 100) / 100,
      p25: Math.round(mc.p25 * 100) / 100,
      p75: Math.round(mc.p75 * 100) / 100,
      p50: Math.round(mc.p50 * 100) / 100,
      median: Math.round(mc.median * 100) / 100,
      probAboveStart: Math.round(mc.probAboveStart * 100) / 100,
      stdDev: Math.round(mc.stdDev * 100) / 100,
    }
  })

  // Verdict with confidence
  let verdict: string
  let confidence: number
  if (growthProb > 0.6 && riskScore < 0.5) {
    verdict = 'BUY'
    confidence = Math.round(60 + growthProb * 20)
  } else if (growthProb < 0.4 || riskScore > 0.6) {
    verdict = 'SELL'
    confidence = Math.round(50 + (1 - growthProb) * 20)
  } else {
    verdict = 'HOLD'
    confidence = Math.round(45 + (1 - Math.abs(growthProb - 0.5)) * 20)
  }

  // Chart data
  const chartData = {
    currency,
    labels: ['Current', '30 Days', '60 Days', '90 Days'],
    values: [price, projections[0].mid, projections[1].mid, projections[2].mid],
    lowValues: [price, projections[0].low, projections[1].low, projections[2].low],
    highValues: [price, projections[0].high, projections[1].high, projections[2].high],
    p5Values: [price, projections[0].p5, projections[1].p5, projections[2].p5],
    p25Values: [price, projections[0].p25, projections[1].p25, projections[2].p25],
    p75Values: [price, projections[0].p75, projections[1].p75, projections[2].p75],
    p95Values: [price, projections[0].p95, projections[1].p95, projections[2].p95],
  }

  // Risk-adjusted expected return
  const expectedReturn90 = ((projections[2].mid - price) / price * 100)
  const riskAdjustedReturn = (expectedReturn90 / (projections[2].stdDev / price * 100)).toFixed(2)

  return {
    ticker: input.ticker,
    currentPrice: price,
    currency,
    valuation: {
      pe: pe,
      eps: eps,
      fairPE: fairPE,
      assessment: valuationScore > 0.6 ? 'Overvalued' : valuationScore < 0.3 ? 'Undervalued' : 'Fairly Valued',
    },
    sentiment: {
      score: Math.round(sentiment.score * 100) + '%',
      label: sentiment.label,
      momentum: sentiment.momentum.toFixed(2),
      headlinesAnalyzed: (input.newsHeadlines || []).length,
    },
    technical: {
      trend: trend.trend,
      trendStrength: Math.round(trend.strength * 100) + '%',
      support: { price: sr.support, strength: Math.round(sr.supportStrength * 100) + '%' },
      resistance: { price: sr.resistance, strength: Math.round(sr.resistanceStrength * 100) + '%' },
      meanReversion: meanReversion.toFixed(3),
      supportBounce: trend.supportBounce,
    },
    risk: {
      score: Math.round(riskScore * 100) + '%',
      level: riskScore > 0.6 ? 'High' : riskScore < 0.3 ? 'Low' : 'Medium',
      beta: beta,
      volatility: (baseVol * Math.sqrt(90) * 100).toFixed(1) + '% (90d)',
    },
    projections,
    expectedReturn90d: expectedReturn90 + '%',
    riskAdjustedReturn: riskAdjustedReturn,
    verdict,
    confidence: confidence + '%',
    chartData,
    summary: `${input.ticker} is ${valuationScore > 0.5 ? 'trading at a premium' : 'reasonably valued'} with ${sentiment.label.toLowerCase()} sentiment. ${trend.trend === 'Near Support' ? 'Trading near support levels, potential bounce expected.' : trend.trend === 'Near Resistance' ? 'Trading near resistance, watch for breakout or pullback.' : ''} ${verdict === 'BUY' ? 'Growth indicators are favorable.' : verdict === 'SELL' ? 'Risk factors outweigh growth potential.' : 'Mixed signals suggest waiting for clearer data.'}`,
  }
}

export const simulateStockTool: AgentTool = {
  name: 'simulate_stock',
  description: 'Advanced Monte Carlo stock simulation with support/resistance, mean reversion, and trend analysis. Returns price projections (30/60/90 days), risk assessment, and BUY/SELL/HOLD verdict.',
  parameters: {
    type: 'object',
    properties: {
      ticker: { type: 'string', description: 'Stock ticker symbol (e.g., AAPL, RELIANCE)' },
      currentPrice: { type: 'number', description: 'Current stock price' },
      pe: { type: 'number', description: 'P/E ratio (TTM)' },
      eps: { type: 'number', description: 'EPS (TTM)' },
      marketCap: { type: 'string', description: 'Market cap (e.g., "2.5T", "450B")' },
      high52w: { type: 'number', description: '52-week high price' },
      low52w: { type: 'number', description: '52-week low price' },
      beta: { type: 'number', description: 'Beta (volatility vs market)' },
      dividendYield: { type: 'number', description: 'Dividend yield percentage' },
      sentiment: { type: 'string', enum: ['bullish', 'neutral', 'bearish'], description: 'Overall sentiment from news' },
      newsHeadlines: { type: 'array', items: { type: 'string' }, description: 'Recent news headlines' },
      currency: { type: 'string', description: 'Currency symbol. Auto-detected from ticker.' },
    },
    required: ['ticker'],
  },
  execute: async (args) => {
    try {
      const input: SimInput = {
        ticker: (args.ticker as string) || 'UNKNOWN',
        currentPrice: args.currentPrice as number | undefined,
        pe: args.pe as number | undefined,
        eps: args.eps as number | undefined,
        marketCap: args.marketCap as string | undefined,
        high52w: args.high52w as number | undefined,
        low52w: args.low52w as number | undefined,
        beta: args.beta as number | undefined,
        dividendYield: args.dividendYield as number | undefined,
        sentiment: args.sentiment as string | undefined,
        newsHeadlines: args.newsHeadlines as string[] | undefined,
        currency: args.currency as string | undefined,
      }
      const result = simulate(input)
      return JSON.stringify(result)
    } catch (err: any) {
      return JSON.stringify({ error: err.message || 'Simulation failed' })
    }
  },
}
