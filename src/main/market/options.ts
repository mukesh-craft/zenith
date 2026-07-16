import { fetchViaNode, getCrumbSession, YAHOO_BASE, YAHOO_BASE2 } from './yahooFinance'

function cdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x))
  const d = 0.3989423 * Math.exp(-(x * x) / 2)
  let p =
    d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))))
  if (x > 0) p = 1 - p
  return p
}

function pdf(x: number): number {
  return Math.exp(-(x * x) / 2) / Math.sqrt(2 * Math.PI)
}

export interface Greeks {
  delta: number
  gamma: number
  vega: number
  theta: number
  rho: number
}

export interface OptionPrice {
  price: number
  greeks: Greeks
}

// Black-Scholes price + Greeks. type: 'call' | 'put'. T in years, r annual rate, sigma annual vol.
export function blackScholes(
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number,
  type: 'call' | 'put',
): OptionPrice {
  if (T <= 0 || sigma <= 0 || S <= 0 || K <= 0) {
    const intrinsic = type === 'call' ? Math.max(S - K, 0) : Math.max(K - S, 0)
    return { price: intrinsic, greeks: { delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0 } }
  }
  const sqrtT = Math.sqrt(T)
  const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / (sigma * sqrtT)
  const d2 = d1 - sigma * sqrtT
  const disc = Math.exp(-r * T)
  const vegaUnit = S * pdf(d1) * sqrtT

  let price: number
  let delta: number
  let theta: number
  let rho: number
  if (type === 'call') {
    price = S * cdf(d1) - K * disc * cdf(d2)
    delta = cdf(d1)
    theta = (-(S * pdf(d1) * sigma) / (2 * sqrtT) - r * K * disc * cdf(d2)) / 365
    rho = (K * T * disc * cdf(d2)) / 100
  } else {
    price = K * disc * cdf(-d2) - S * cdf(-d1)
    delta = cdf(d1) - 1
    theta = (-(S * pdf(d1) * sigma) / (2 * sqrtT) + r * K * disc * cdf(-d2)) / 365
    rho = (-K * T * disc * cdf(-d2)) / 100
  }
  const gamma = pdf(d1) / (S * sigma * sqrtT)
  const vega = vegaUnit / 100
  return { price, greeks: { delta: Math.round(delta * 1e4) / 1e4, gamma: Math.round(gamma * 1e4) / 1e4, vega: Math.round(vega * 1e4) / 1e4, theta: Math.round(theta * 1e4) / 1e4, rho: Math.round(rho * 1e4) / 1e4 } }
}

// Implied volatility via bisection.
export function impliedVol(marketPrice: number, S: number, K: number, T: number, r: number, type: 'call' | 'put'): number {
  let lo = 0.0001
  let hi = 5
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    const p = blackScholes(S, K, T, r, mid, type).price
    if (Math.abs(p - marketPrice) < 1e-4) return Math.round(mid * 1e4) / 1e4
    if (p > marketPrice) hi = mid
    else lo = mid
  }
  return Math.round(((lo + hi) / 2) * 1e4) / 1e4
}

export interface OptionLeg {
  type: 'call' | 'put'
  side: 'buy' | 'sell'
  strike: number
  premium: number
  quantity: number
}

// Payoff of a multi-leg strategy at a given underlying price at expiry.
export function strategyPayoffAtExpiry(legs: OptionLeg[], underlying: number): number {
  let pnl = 0
  for (const leg of legs) {
    const intrinsic = leg.type === 'call' ? Math.max(underlying - leg.strike, 0) : Math.max(leg.strike - underlying, 0)
    const sign = leg.side === 'buy' ? 1 : -1
    pnl += sign * (intrinsic - leg.premium) * leg.quantity * 100
  }
  return Math.round(pnl * 100) / 100
}

export function strategyPayoffCurve(legs: OptionLeg[], S: number, width = 0.4): { underlying: number; pnl: number }[] {
  const min = Math.max(0, S * (1 - width))
  const max = S * (1 + width)
  const pts: { underlying: number; pnl: number }[] = []
  const steps = 80
  for (let i = 0; i <= steps; i++) {
    const u = min + ((max - min) * i) / steps
    pts.push({ underlying: Math.round(u * 100) / 100, pnl: strategyPayoffAtExpiry(legs, u) })
  }
  return pts
}

export interface OptionContract {
  strike: number
  lastPrice: number
  bid: number
  ask: number
  volume: number
  openInterest: number
  impliedVolatility: number
  delta: number
  gamma: number
  vega: number
  theta: number
  rho: number
  inTheMoney: boolean
}

export interface OptionChain {
  symbol: string
  underlyingPrice: number
  expirations: string[]
  expiration: string
  calls: OptionContract[]
  puts: OptionContract[]
}

function safeParseJson(body: string): any {
  try { return JSON.parse(body) } catch { return null }
}

export async function getOptionChain(symbol: string, expiration?: string): Promise<OptionChain | null> {
  try {
    const session = await getCrumbSession().catch(() => null)
    const cookie = session?.cookie
    const expTs = expiration ? Math.floor(new Date(expiration).getTime() / 1000) : undefined
    const buildUrl = (base: string) =>
      `${base}/v7/finance/options/${encodeURIComponent(symbol)}` + (expTs ? `?date=${expTs}` : '')

    // Yahoo commonly 302-redirects query1 -> query2 and now requires a session cookie.
    // net.request (used elsewhere) does not follow redirects automatically, so we use
    // fetchViaNode (global fetch, follows redirects) and fall back across both hosts.
    let data: any = null
    for (const base of [YAHOO_BASE, YAHOO_BASE2]) {
      try {
        const { body } = await fetchViaNode(buildUrl(base), cookie || undefined, { accept: '*/*' })
        const parsed = safeParseJson(body)
        if (parsed?.optionChain?.result?.[0]) { data = parsed; break }
      } catch { /* try next host */ }
    }
    if (!data) return null

    const res = data.optionChain.result[0]
    const expirations: string[] = res.expirationDates?.map((ts: number) => new Date(ts * 1000).toISOString().slice(0, 10)) || []
    const quote = res.quote
    const underlyingPrice = quote?.regularMarketPrice ?? quote?.strikePrice ?? 0

    const exp = expiration || expirations[0]
    const expTsFinal = expTs ?? (exp ? Math.floor(new Date(exp).getTime() / 1000) : undefined)
    const opt = res.options?.find((o: any) => (expTsFinal ? o.expirationDate === expTsFinal : true)) || res.options?.[0]
    if (!opt) return { symbol, underlyingPrice, expirations, expiration: exp, calls: [], puts: [] }

    const mapContract = (c: any): OptionContract => ({
      strike: c.strike,
      lastPrice: c.lastPrice ?? 0,
      bid: c.bid ?? 0,
      ask: c.ask ?? 0,
      volume: c.volume ?? 0,
      openInterest: c.openInterest ?? 0,
      impliedVolatility: c.impliedVolatility ?? 0,
      delta: c.delta ?? 0,
      gamma: c.gamma ?? 0,
      vega: c.vega ?? 0,
      theta: c.theta ?? 0,
      rho: c.rho ?? 0,
      inTheMoney: c.inTheMoney ?? false,
    })

    return {
      symbol,
      underlyingPrice,
      expirations,
      expiration: exp,
      calls: (opt.calls || []).map(mapContract),
      puts: (opt.puts || []).map(mapContract),
    }
  } catch {
    return null
  }
}

// Convenience: price a single European option without a live chain.
export function priceOption(
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number,
  type: 'call' | 'put',
): OptionPrice {
  return blackScholes(S, K, T, r, sigma, type)
}
