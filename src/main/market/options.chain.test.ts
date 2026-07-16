import { describe, it, expect, vi, beforeEach } from 'vitest'

// Hoist the mock functions so the vi.mock factory can reference them.
const h = vi.hoisted(() => {
  const fetchViaNode = vi.fn()
  const getCrumbSession = vi.fn()
  return { fetchViaNode, getCrumbSession }
})

vi.mock('./yahooFinance', () => ({
  fetchViaNode: (...args: any[]) => h.fetchViaNode(...args),
  getCrumbSession: (...args: any[]) => h.getCrumbSession(...args),
  YAHOO_BASE: 'https://query1.finance.yahoo.com',
  YAHOO_BASE2: 'https://query2.finance.yahoo.com',
}))

import { getOptionChain } from './options'

const toTs = (date: string) => Math.floor(new Date(date).getTime() / 1000)

function contract(strike: number, delta: number) {
  return {
    strike,
    lastPrice: 10,
    bid: 9,
    ask: 11,
    volume: 100,
    openInterest: 200,
    impliedVolatility: 0.3,
    delta,
    gamma: 0.01,
    vega: 0.2,
    theta: -0.5,
    rho: 0.1,
    inTheMoney: delta > 0.5,
  }
}

function payload(exps: number[], options: any[], underlying = 2500) {
  return {
    optionChain: {
      result: [
        {
          expirationDates: exps,
          strikes: [2400, 2500, 2600],
          quote: { regularMarketPrice: underlying },
          options,
        },
      ],
      error: null,
    },
  }
}

describe('getOptionChain (Options Lab data layer)', () => {
  beforeEach(() => {
    h.fetchViaNode.mockReset()
    h.getCrumbSession.mockResolvedValue({ cookie: 'sess=1' })
  })

  it('returns null when both Yahoo hosts fail to respond', async () => {
    h.fetchViaNode.mockRejectedValue(new Error('network down'))
    const chain = await getOptionChain('RELIANCE.NS')
    expect(chain).toBeNull()
  })

  it('returns null when Yahoo returns an Unauthorized / error envelope', async () => {
    h.fetchViaNode.mockResolvedValue({ body: JSON.stringify({ finance: { error: { code: 'Unauthorized' } } }) })
    const chain = await getOptionChain('RELIANCE.NS')
    expect(chain).toBeNull()
  })

  it('parses expirations, underlying price, and Greeks when no expiration requested', async () => {
    const e1 = '2024-01-01'
    const body = payload([toTs(e1)], [{ expirationDate: toTs(e1), calls: [contract(2400, 0.6)], puts: [contract(2600, 0.4)] }])
    h.fetchViaNode.mockResolvedValue({ body: JSON.stringify(body) })

    const chain = await getOptionChain('RELIANCE.NS')
    expect(chain).not.toBeNull()
    expect(chain!.symbol).toBe('RELIANCE.NS')
    expect(chain!.expirations).toEqual([e1])
    expect(chain!.expiration).toBe(e1) // defaults to first expiration
    expect(chain!.underlyingPrice).toBe(2500)
    expect(chain!.calls).toHaveLength(1)
    expect(chain!.calls[0].delta).toBe(0.6)
    expect(chain!.calls[0].inTheMoney).toBe(true)
    expect(chain!.puts).toHaveLength(1)
  })

  it('pins a specific expiration via ?date= and selects the matching option leg', async () => {
    const e1 = '2024-01-01'
    const e2 = '2024-02-01'
    const ts1 = toTs(e1)
    const ts2 = toTs(e2)
    const body = payload(
      [ts1, ts2],
      [
        { expirationDate: ts1, calls: [contract(2400, 0.6)], puts: [] },
        { expirationDate: ts2, calls: [contract(2450, 0.7)], puts: [] },
      ],
    )
    h.fetchViaNode.mockResolvedValue({ body: JSON.stringify(body) })

    const chain = await getOptionChain('RELIANCE.NS', e2)
    expect(chain!.expiration).toBe(e2)
    expect(chain!.calls[0].strike).toBe(2450)

    const calledUrl = h.fetchViaNode.mock.calls[0][0] as string
    expect(calledUrl).toContain(`?date=${ts2}`)
  })

  it('returns an empty (but non-null) chain when expirations exist but no option legs', async () => {
    const e1 = '2024-01-01'
    const body = payload([toTs(e1)], [])
    h.fetchViaNode.mockResolvedValue({ body: JSON.stringify(body) })

    const chain = await getOptionChain('RELIANCE.NS')
    expect(chain).not.toBeNull()
    expect(chain!.expirations).toEqual([e1])
    expect(chain!.calls).toEqual([])
    expect(chain!.puts).toEqual([])
  })
})
