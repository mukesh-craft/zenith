import * as https from 'https'
import * as http from 'http'

interface PriceData {
  ticker: string
  price: number
  dayChange: number
  dayChangePercent: number
  currency: string
  name?: string
  assetType?: string
}

const priceCache = new Map<string, { data: PriceData; ts: number }>()
const CACHE_TTL = 60_000

function fetchJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http
    const req = client.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchJson(res.headers.location).then(resolve).catch(reject)
        return
      }
      let data = ''
      res.on('data', (chunk) => { data += chunk.toString() })
      res.on('end', () => {
        try { resolve(JSON.parse(data)) } catch { reject(new Error('Invalid JSON')) }
      })
    })
    req.on('error', reject)
    req.setTimeout(10000, () => { req.destroy(); reject(new Error('Timeout')) })
  })
}

function getCurrencyForTicker(ticker: string): string {
  const t = ticker.toUpperCase()
  if (t.endsWith('.NS') || t.endsWith('.BO') || t.includes(':NSE') || t.includes(':BSE')) return 'INR'
  if (t.endsWith('.L')) return 'GBP'
  if (t.endsWith('.T')) return 'JPY'
  if (t.endsWith('.DE')) return 'EUR'
  if (t.endsWith('.HK')) return 'HKD'
  if (t.endsWith('.SS') || t.endsWith('.SZ')) return 'CNY'
  if (t.startsWith('^') || t.endsWith('=X')) return 'USD'
  return 'USD'
}

async function fetchYahooPrice(sym: string): Promise<{ price: number; prevClose: number; currency: string; name: string; symbol: string; assetType: string } | null> {
  const chartUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5d`
  const data = await fetchJson(chartUrl)
  const result = data?.chart?.result?.[0]
  if (!result) return null
  const meta = result.meta || {}
  const price = meta.regularMarketPrice ?? 0
  if (price <= 0) return null
  const instType = (meta.instrumentType || '').toUpperCase()
  let assetType = 'stock'
  if (instType === 'CRYPTOCURRENCY') assetType = 'crypto'
  else if (instType === 'FUTURE') assetType = 'commodity'
  else if (instType === 'ETF') assetType = 'etf'
  else if (instType === 'INDEX') assetType = 'index'
  return {
    price,
    prevClose: meta.regularMarketPreviousClose ?? meta.chartPreviousClose ?? meta.previousClose ?? 0,
    currency: meta.currency || '',
    name: meta.shortName || meta.longName || sym,
    symbol: meta.symbol || sym,
    assetType,
  }
}

async function fetchCryptoFromCoinGecko(tickers: string[]): Promise<Map<string, PriceData>> {
  const results = new Map<string, PriceData>()
  const COINGECKO_MAP: Record<string, string> = {
    'btc': 'bitcoin', 'bitcoin': 'bitcoin',
    'eth': 'ethereum', 'ethereum': 'ethereum', 'ether': 'ethereum',
    'sol': 'solana', 'solana': 'solana',
    'doge': 'dogecoin', 'dogecoin': 'dogecoin',
    'ada': 'cardano', 'cardano': 'cardano',
    'xrp': 'ripple', 'ripple': 'ripple',
    'dot': 'polkadot', 'polkadot': 'polkadot',
    'matic': 'matic-network', 'polygon': 'matic-network',
    'bnb': 'binancecoin', 'binancecoin': 'binancecoin',
    'usdt': 'tether', 'tether': 'tether',
    'usdc': 'usd-coin', 'usd-coin': 'usd-coin',
    'ltc': 'litecoin', 'litecoin': 'litecoin',
    'link': 'chainlink', 'chainlink': 'chainlink',
    'avax': 'avalanche-2', 'avalanche': 'avalanche-2',
    'atom': 'cosmos', 'cosmos': 'cosmos',
    'trx': 'tron', 'tron': 'tron',
    'uni': 'uniswap', 'uniswap': 'uniswap',
  }

  const ids = tickers.map(t => {
    const key = t.toLowerCase().split('-')[0].split('.')[0]
    return COINGECKO_MAP[key] || key
  }).join(',')

  try {
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`
    const data = await fetchJson(url) as Record<string, { usd: number; usd_24h_change?: number }>
    for (let i = 0; i < tickers.length; i++) {
      const t = tickers[i]
      const key = t.toLowerCase().split('-')[0].split('.')[0]
      const cgId = COINGECKO_MAP[key] || key
      const d = data[cgId]
      if (d) {
        const pd: PriceData = { ticker: t, price: d.usd, dayChange: 0, dayChangePercent: d.usd_24h_change || 0, currency: 'USD', assetType: 'crypto' }
        pd.dayChange = pd.price * pd.dayChangePercent / 100
        results.set(t, pd)
      }
    }
  } catch {}
  return results
}

export async function fetchBatchPrices(tickers: { ticker: string; assetType: string }[]): Promise<Map<string, PriceData>> {
  const results = new Map<string, PriceData>()
  const toFetch: { ticker: string; assetType: string }[] = []

  for (const t of tickers) {
    const cached = priceCache.get(`${t.ticker}:${t.assetType}`)
    if (cached && Date.now() - cached.ts < CACHE_TTL) {
      results.set(t.ticker, cached.data)
    } else {
      toFetch.push(t)
    }
  }

  if (toFetch.length === 0) return results

  // Try Yahoo Finance for EVERYTHING first (stocks, crypto BTC-USD, futures GC=F, etc.)
  const notCached = toFetch.filter(t => !results.has(t.ticker))
  for (const item of notCached) {
    try {
      const fetched = await fetchYahooPrice(item.ticker)
      if (fetched) {
        const pd: PriceData = {
          ticker: item.ticker,
          price: fetched.price,
          dayChange: fetched.price - fetched.prevClose,
          dayChangePercent: fetched.prevClose > 0 ? ((fetched.price - fetched.prevClose) / fetched.prevClose) * 100 : 0,
          currency: fetched.currency || getCurrencyForTicker(item.ticker),
          name: fetched.name,
          assetType: fetched.assetType,
        }
        results.set(item.ticker, pd)
        priceCache.set(`${item.ticker}:${item.assetType}`, { data: pd, ts: Date.now() })
      } else {
        console.warn(`[Zenith] fetchYahooPrice returned null for ${item.ticker}`)
      }
    } catch (e) {
      console.warn(`[Zenith] fetchYahooPrice failed for ${item.ticker}:`, e)
    }
  }

  // Fallback: crypto not found on Yahoo → try CoinGecko
  const missingCrypto = notCached.filter(t => t.assetType === 'crypto' && !results.has(t.ticker))
  if (missingCrypto.length > 0) {
    const cgResults = await fetchCryptoFromCoinGecko(missingCrypto.map(t => t.ticker))
    cgResults.forEach((pd, key) => {
      results.set(key, pd)
      const item = missingCrypto.find(t => t.ticker === key)
      if (item) priceCache.set(`${key}:${item.assetType}`, { data: pd, ts: Date.now() })
    })
  }

  // Fallback for anything still missing: try .NS/.BO for bare tickers
  const stillMissing = notCached.filter(t => !results.has(t.ticker))
  for (const item of stillMissing) {
    try {
      if (!item.ticker.includes('.') && !item.ticker.startsWith('^')) {
        let fetched = await fetchYahooPrice(`${item.ticker}.NS`)
        if (!fetched) fetched = await fetchYahooPrice(`${item.ticker}.BO`)
        if (fetched) {
          const pd: PriceData = {
            ticker: item.ticker,
            price: fetched.price,
            dayChange: fetched.price - fetched.prevClose,
            dayChangePercent: fetched.prevClose > 0 ? ((fetched.price - fetched.prevClose) / fetched.prevClose) * 100 : 0,
            currency: fetched.currency || getCurrencyForTicker(item.ticker),
            name: fetched.name,
            assetType: fetched.assetType,
          }
          results.set(item.ticker, pd)
          priceCache.set(`${item.ticker}:${item.assetType}`, { data: pd, ts: Date.now() })
        }
      }
    } catch {}
  }

  // Final fallback: price = 0
  for (const s of toFetch) {
    if (!results.has(s.ticker)) {
      results.set(s.ticker, { ticker: s.ticker, price: 0, dayChange: 0, dayChangePercent: 0, currency: getCurrencyForTicker(s.ticker) })
    }
  }

  return results
}
