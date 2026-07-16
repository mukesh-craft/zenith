import { describe, it, expect, vi } from 'vitest'
import { blackScholes, impliedVol, strategyPayoffCurve } from './options'

// options.ts transitively imports yahooFinance.ts, which imports 'electron'.
// Stub it so the pure-logic functions can run under vitest's node environment.
vi.mock('electron', () => ({ net: {} }))

describe('blackScholes', () => {
  it('prices an ITM call above zero with delta in (0,1)', () => {
    const { price, greeks } = blackScholes(110, 100, 0.5, 0.05, 0.2, 'call')
    expect(price).toBeGreaterThan(0)
    expect(greeks.delta).toBeGreaterThan(0)
    expect(greeks.delta).toBeLessThan(1)
  })

  it('prices a near-expiry put close to intrinsic value', () => {
    const { price } = blackScholes(90, 100, 0.001, 0.05, 0.2, 'put')
    const intrinsic = Math.max(100 - 90, 0)
    expect(Math.abs(price - intrinsic)).toBeLessThan(0.5)
  })
})

describe('impliedVol', () => {
  it('recovers the original sigma used to price a call', () => {
    const sigma = 0.2
    const marketPrice = blackScholes(100, 100, 0.5, 0.05, sigma, 'call').price
    const recovered = impliedVol(marketPrice, 100, 100, 0.5, 0.05, 'call')
    expect(recovered).toBeCloseTo(sigma, 1)
  })
})

describe('strategyPayoffCurve', () => {
  it('returns 81 points and the payoff at the strike is -premium * 100', () => {
    const legs = [{ type: 'call' as const, side: 'buy' as const, strike: 100, premium: 5, quantity: 1 }]
    const curve = strategyPayoffCurve(legs, 100)
    expect(curve.length).toBe(81)

    const atStrike = curve.find((p) => p.underlying === 100)
    expect(atStrike).toBeDefined()
    expect(atStrike!.pnl).toBeCloseTo(-500, 5)
  })
})
