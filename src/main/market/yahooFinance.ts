import { net } from 'electron'

export interface YahooQuote {
  symbol: string
  name: string
  price: number
  change: number
  changePercent: number
  marketCap?: number
  volume?: number
  high52Week?: number
  low52Week?: number
  exchange?: string
  currency?: string
  region?: string
}

export interface YahooChartPoint {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

const YAHOO_BASE = 'https://query1.finance.yahoo.com'
const YAHOO_BASE2 = 'https://query2.finance.yahoo.com'

export { YAHOO_BASE, YAHOO_BASE2 }

// Yahoo now requires a "crumb" cookie for quoteSummary (fundamental) endpoints.
// The chart endpoint works without it, but quoteSummary returns {"error":"Invalid Crumb"}
// without the crumb + session cookie. The crumb is tied to the session cookie, so we
// always return them as a MATCHED pair and refresh on "Invalid Crumb".
interface CrumbSession { crumb: string; cookie: string }
let _crumbSession: CrumbSession | null = null
let _crumbTs = 0
const CRUMB_TTL_MS = 2 * 60 * 1000

// Raw GET via Node's global fetch (undici). We deliberately avoid Electron's
// net.request for the crumb / quoteSummary calls: net.request routes through
// Chromium's network delegate, which cancels the request with
// net::ERR_BLOCKED_BY_CLIENT when a custom Origin/Referer header is set
// ("invalid referrer"). globalThis.fetch is independent of that delegate and
// surfaces the Set-Cookie header so we can carry the session cookie manually.
function fetchViaNode(url: string, cookie?: string, headers?: Record<string, string>): Promise<{ body: string; setCookie?: string }> {
  const h: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    ...(headers || {}),
  }
  if (cookie) h['Cookie'] = cookie
  return (async () => {
    const res = await fetch(url, { headers: h, redirect: 'follow' })
    const body = await res.text()
    const sc = res.headers.get('set-cookie')
    return { body, setCookie: sc || undefined }
  })()
}

export { fetchViaNode }

async function getCrumbSessionImpl(force = false): Promise<CrumbSession | null> {
  if (!force && _crumbSession && Date.now() - _crumbTs < CRUMB_TTL_MS) return _crumbSession
  try {
    // Prime the consent/session cookies (GUCE). The real quote page and fc.yahoo.com
    // set the session cookie set that query1/query2 require for the crumb.
    const primeHeaders = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }
    const primeHtml = await fetchViaNode('https://finance.yahoo.com/quote/AAPL', undefined, primeHeaders)
      .catch(() => ({ body: '', setCookie: undefined as string | undefined }))
    const primeFc = await fetchViaNode('https://fc.yahoo.com', undefined, primeHeaders)
      .catch(() => ({ body: '', setCookie: undefined as string | undefined }))
    const primeCookie = [primeHtml.setCookie, primeFc.setCookie].filter(Boolean).join('; ')

    // Fetch the crumb. No custom Origin/Referer header — those are exactly what
    // triggered Chromium's referrer validation (ERR_BLOCKED_BY_CLIENT) under net.request.
    const crumbRes = await fetchViaNode(
      'https://query1.finance.yahoo.com/v1/test/getcrumb',
      primeCookie || undefined,
      { accept: '*/*' },
    )
    console.log('[getCrumb] raw crumb response:', JSON.stringify((crumbRes.body || '').slice(0, 80)))
    const c = crumbRes.body
    if (c && c.trim() && !/<|error/i.test(c)) {
      const cookie = [primeCookie, crumbRes.setCookie].filter(Boolean).join('; ')
      _crumbSession = { crumb: c.trim(), cookie }
      _crumbTs = Date.now()
      return _crumbSession
    }
    console.warn('[getCrumb] crumb endpoint returned no valid crumb; snippet:', (crumbRes.body || '').slice(0, 120))
  } catch (e) {
    console.error('[getCrumb] failed:', e instanceof Error ? e.message : e)
  }
  _crumbSession = null
  return null
}

export async function getCrumbSession(force = false): Promise<CrumbSession | null> {
  return getCrumbSessionImpl(force)
}

export async function getCrumb(): Promise<string | null> {
  return (await getCrumbSession())?.crumb ?? null
}

function fetchYahoo(url: string, cookie?: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const request = net.request(url)
    request.setHeader('User-Agent', 'Mozilla/5.0')
    if (cookie) request.setHeader('Cookie', cookie)
    request.on('response', (response) => {
      let data = ''
      response.on('data', (chunk) => { data += chunk.toString() })
      response.on('end', () => {
        try { resolve(JSON.parse(data)) } catch { reject(new Error('Invalid JSON')) }
      })
    })
    request.on('error', reject)
    request.end()
  })
}

export { fetchYahoo }
export { fetchText }

function fetchText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = net.request(url)
    request.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    request.on('response', (response) => {
      let data = ''
      response.on('data', (chunk) => { data += chunk.toString() })
      response.on('end', () => resolve(data))
    })
    request.on('error', reject)
    request.end()
  })
}

function fetchHttpsJson(url: string): Promise<any> {
  return globalThis.fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
  }).then(r => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return r.json()
  })
}

export async function getQuote(symbol: string): Promise<YahooQuote | null> {
  // Primary path: v8 chart endpoint (most reliable for price history + change).
  try {
    const url = `${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`
    const data = await fetchYahoo(url)
    const result = data?.chart?.result?.[0]
    if (result) {
      const meta = result.meta
      const price = meta.regularMarketPrice || 0

      // Calculate change from chart data (more reliable than meta fields)
      const timestamps = result.timestamp || []
      const closes = result.indicators?.quote?.[0]?.close || []
      let change = 0
      let changePercent = 0
      if (closes.length >= 2) {
        // Find previous trading day close (second to last non-null close)
        let prevClose = 0
        for (let i = closes.length - 2; i >= 0; i--) {
          if (closes[i] != null) { prevClose = closes[i]; break }
        }
        if (prevClose > 0) {
          change = price - prevClose
          changePercent = (change / prevClose) * 100
        }
      }
      // Fallback to meta if chart data unavailable
      if (change === 0 && changePercent === 0) {
        const prevClose = meta.regularMarketPreviousClose || meta.previousClose || meta.chartPreviousClose || 0
        if (prevClose > 0) {
          change = price - prevClose
          changePercent = (change / prevClose) * 100
        }
      }

      const quote: YahooQuote = {
        symbol: meta.symbol || symbol,
        name: meta.shortName || meta.longName || meta.symbol || symbol,
        price,
        change,
        changePercent,
        marketCap: meta.marketCap,
        volume: meta.regularMarketVolume,
        exchange: meta.exchangeName,
        currency: meta.currency,
      }
      return quote
    }
  } catch {
    // fall through to the secondary endpoint below
  }

  // Secondary path: v7 quote endpoint — used only if the chart request
  // failed or returned no result. Stays within Yahoo Finance hosts, no new
  // dependencies or keys.
  try {
    const url = `${YAHOO_BASE}/v7/finance/quote?symbols=${encodeURIComponent(symbol)}`
    const data = await fetchYahoo(url)
    const q = data?.quoteResponse?.result?.[0]
    if (!q) return null
    const price = q.regularMarketPrice || 0
    const change = q.regularMarketChange || 0
    const changePercent = q.regularMarketChangePercent || 0
    const quote: YahooQuote = {
      symbol: q.symbol || symbol,
      name: q.shortName || q.longName || q.symbol || symbol,
      price,
      change,
      changePercent,
      marketCap: q.marketCap,
      volume: q.regularMarketVolume,
      high52Week: q.fiftyTwoWeekHigh,
      low52Week: q.fiftyTwoWeekLow,
      exchange: q.exchangeName,
      currency: q.currency,
    }
    return quote
  } catch {
    return null
  }
}

export async function getQuotes(symbols: string[]): Promise<YahooQuote[]> {
  const results = await Promise.allSettled(symbols.map(s => getQuote(s)))
  return results.filter((r): r is PromiseFulfilledResult<YahooQuote> => r.status === 'fulfilled' && r.value !== null).map(r => r.value)
}

export async function getChart(symbol: string, range: string = '1mo', interval: string = '1d'): Promise<YahooChartPoint[]> {
  try {
    let effectiveInterval = interval
    let effectiveRange = range
    if (range === '1d') { effectiveInterval = '5m'; effectiveRange = '5d' }
    else if (range === '5d') { effectiveInterval = '15m'; effectiveRange = '1mo' }
    const url = `${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${effectiveInterval}&range=${effectiveRange}`
    const data = await fetchYahoo(url)
    const result = data?.chart?.result?.[0]
    if (!result) return []
    const timestamps = result.timestamp || []
    const ohlcv = result.indicators?.quote?.[0] || {}
    const points: YahooChartPoint[] = []
    for (let i = 0; i < timestamps.length; i++) {
      const o = ohlcv.open?.[i]
      const h = ohlcv.high?.[i]
      const l = ohlcv.low?.[i]
      const c = ohlcv.close?.[i]
      const v = ohlcv.volume?.[i]
      if (c != null) {
        points.push({
          timestamp: timestamps[i] * 1000,
          open: o ?? c,
          high: h ?? c,
          low: l ?? c,
          close: c,
          volume: v || 0,
        })
      }
    }
    return points
  } catch { return [] }
}

function normalize(s: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
}

// Rank search candidates so the canonical/most-likely listing wins instead of
// blindly trusting results[0] (Yahoo's autocomplete often surfaces an odd security
// first, e.g. "Tata Motors" → TMCV.NS instead of TATAMOTORS.NS).
function rankCandidates(query: string, results: { symbol: string; name: string; exchange: string; type: string }[]): { symbol: string; name: string; exchange: string; type: string }[] {
  const q = normalize(query)
  const qTokens = q.split(' ').filter(Boolean)
  const qConcat = q.replace(/\s/g, '')
  const score = (r: { symbol: string; name: string }) => {
    const n = normalize(r.name)
    const symBase = (r.symbol || '').split('.')[0].toLowerCase()
    let s = 0
    if (n === q) s += 100
    if (qTokens.length && qTokens.every((t) => n.includes(t))) s += 40
    if (n.startsWith(q)) s += 10
    if (symBase && symBase === qConcat) s += 35
    if (symBase && qTokens.length && qTokens.every((t) => symBase.includes(t))) s += 15
    return s
  }
  return [...results]
    .map((r, i) => ({ r, i, s: score(r) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.r)
}

export async function searchSymbols(query: string): Promise<{ symbol: string; name: string; exchange: string; type: string }[]> {
  try {
    const url = `${YAHOO_BASE}/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=10&newsCount=0`
    const data = await fetchYahoo(url)
    const raw = (data?.quotes || []).map((q: any) => ({
      symbol: q.symbol || '',
      name: q.shortname || q.longname || q.symbol || '',
      exchange: q.exchange || '',
      type: q.quoteType || '',
    }))
    return rankCandidates(query, raw)
  } catch { return [] }
}

function quoteTypeToAssetType(quoteType: string): string {
  const t = (quoteType || '').toUpperCase()
  if (t === 'CRYPTOCURRENCY') return 'crypto'
  if (t === 'FUTURE') return 'commodity'
  if (t === 'ETF') return 'etf'
  if (t === 'INDEX') return 'index'
  if (t === 'EQUITY') return 'stock'
  return 'stock'
}

export async function resolveTicker(query: string): Promise<{ symbol: string; name: string; price: number; currency: string; exchange: string; assetType: string } | null> {
  try {
    // Step 1: Try direct ticker
    const quote = await getQuote(query)
    if (quote && quote.price > 0) {
      let assetType = 'stock'
      try {
        const chartData = await fetchYahoo(`${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(quote.symbol)}?interval=1d&range=1d`)
        const instType = (chartData?.chart?.result?.[0]?.meta?.instrumentType || '').toUpperCase()
        if (instType === 'CRYPTOCURRENCY') assetType = 'crypto'
        else if (instType === 'FUTURE') assetType = 'commodity'
        else if (instType === 'ETF') assetType = 'etf'
        else if (instType === 'INDEX') assetType = 'index'
      } catch {}
      return { symbol: quote.symbol, name: quote.name, price: quote.price, currency: quote.currency || 'USD', exchange: quote.exchange || '', assetType }
    }
  } catch {}

  try {
    // Step 2: Search — candidates are ranked so the canonical listing wins.
    const results = await searchSymbols(query)
    for (const best of results) {
      const q = await getQuote(best.symbol)
      if (q && q.price > 0) {
        let assetType = quoteTypeToAssetType(best.type)
        try {
          const chartData = await fetchYahoo(`${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(q.symbol)}?interval=1d&range=1d`)
          const instType = (chartData?.chart?.result?.[0]?.meta?.instrumentType || '').toUpperCase()
          if (instType === 'CRYPTOCURRENCY') assetType = 'crypto'
          else if (instType === 'FUTURE') assetType = 'commodity'
          else if (instType === 'ETF') assetType = 'etf'
          else if (instType === 'INDEX') assetType = 'index'
        } catch {}
        return { symbol: q.symbol, name: q.name || best.name, price: q.price, currency: q.currency || 'USD', exchange: q.exchange || best.exchange, assetType }
      }
    }
  } catch {}

  return null
}

const exchangeRateCache = new Map<string, { rate: number; ts: number; rates: Record<string, number> }>()
const EXCHANGE_RATE_TTL = 300_000 // 5 minutes

export async function getExchangeRates(baseCurrency: string = 'USD'): Promise<Record<string, number>> {
  const cacheKey = baseCurrency
  const cached = exchangeRateCache.get(cacheKey)
  if (cached && Date.now() - cached.ts < EXCHANGE_RATE_TTL) {
    return cached.rates || { [baseCurrency]: 1 }
  }

  const targets = ['USD', 'INR', 'EUR', 'GBP', 'JPY', 'CNY', 'HKD', 'AUD', 'CAD', 'CHF']
    .filter(c => c !== baseCurrency)

  const rates: Record<string, number> = { [baseCurrency]: 1 }

  for (const target of targets) {
    try {
      // Yahoo uses convention: TARGET_BASE=X (e.g. USDINR=X = how many INR per 1 USD)
      // We store: rates[target] = how many target per 1 baseCurrency
      // So if USDINR=X = 95.37, that's "95.37 INR per 1 USD"
      // When baseCurrency=INR, rates[USD] should be 1/95.37 ≈ 0.01047 (how many USD per 1 INR)
      const pair = `${target}${baseCurrency}=X`
      const url = `${YAHOO_BASE}/v8/finance/chart/${pair}?interval=1d&range=1d`
      const data = await fetchYahoo(url)
      const result = data?.chart?.result?.[0]
      const price = result?.meta?.regularMarketPrice
      if (price && price > 0) {
        // Yahoo gives "baseCurrency per 1 target", invert to get "target per 1 baseCurrency"
        rates[target] = 1 / price
      }
    } catch {}
  }

  // If we couldn't get a direct USD rate, try reverse pair
  if (!rates['USD'] && baseCurrency !== 'USD') {
    try {
      const pair = `${baseCurrency}USD=X`
      const url = `${YAHOO_BASE}/v8/finance/chart/${pair}?interval=1d&range=1d`
      const data = await fetchYahoo(url)
      const result = data?.chart?.result?.[0]
      const price = result?.meta?.regularMarketPrice
      if (price && price > 0) {
        rates['USD'] = 1 / price
      }
    } catch {}
  }

  exchangeRateCache.set(cacheKey, { rate: 1, ts: Date.now(), rates })

  console.log(`[ExchangeRates] base=${baseCurrency} →`, JSON.stringify(rates))

  return rates
}

export interface MarketIndex {
  symbol: string
  name: string
  price: number
  change: number
  changePercent: number
}

export const WORLD_INDICES: { symbol: string; name: string }[] = [
  { symbol: '^GSPC', name: 'S&P 500' },
  { symbol: '^DJI', name: 'Dow Jones' },
  { symbol: '^IXIC', name: 'NASDAQ' },
  { symbol: '^NSEI', name: 'NIFTY 50' },
  { symbol: '^NSEBANK', name: 'NIFTY Bank' },
  { symbol: '^BSESN', name: 'SENSEX' },
  { symbol: '^FTSE', name: 'FTSE 100' },
  { symbol: '^GDAXI', name: 'DAX' },
  { symbol: '^N225', name: 'Nikkei 225' },
  { symbol: '000001.SS', name: 'Shanghai Composite' },
  { symbol: '^HSI', name: 'Hang Seng' },
  { symbol: '^KS11', name: 'KOSPI' },
  { symbol: '^STI', name: 'Straits Times' },
  { symbol: '^AXJO', name: 'ASX 200' },
  { symbol: '^GSPTSE', name: 'S&P/TSX' },
]

export const WORLD_CURRENCIES: { symbol: string; name: string }[] = [
  { symbol: 'USDINR=X', name: 'USD/INR' },
  { symbol: 'EURINR=X', name: 'EUR/INR' },
  { symbol: 'GBPINR=X', name: 'GBP/INR' },
  { symbol: 'JPYINR=X', name: 'JPY/INR' },
  { symbol: 'EURUSD=X', name: 'EUR/USD' },
  { symbol: 'GBPUSD=X', name: 'GBP/USD' },
  { symbol: 'USDJPY=X', name: 'USD/JPY' },
]

export const POPULAR_CRYPTO: { id: string; symbol: string; name: string }[] = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'binancecoin', symbol: 'BNB', name: 'BNB' },
  { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
  { id: 'cardano', symbol: 'ADA', name: 'Cardano' },
  { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  { id: 'polkadot', symbol: 'DOT', name: 'Polkadot' },
  { id: 'avalanche-2', symbol: 'AVAX', name: 'Avalanche' },
  { id: 'chainlink', symbol: 'LINK', name: 'Chainlink' },
]

export interface CryptoQuote {
  id: string
  symbol: string
  name: string
  price: number
  change24h: number
  changePercent24h: number
  marketCap: number
  volume24h: number
  high24h: number
  low24h: number
}

export async function getCryptoQuotes(): Promise<CryptoQuote[]> {
  try {
    const ids = POPULAR_CRYPTO.map(c => c.id).join(',')
    const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids}&order=market_cap_desc&per_page=20&page=1&sparkline=false`
    const data = await fetchYahoo(url)
    return (Array.isArray(data) ? data : []).map((c: any) => ({
      id: c.id,
      symbol: (c.symbol || '').toUpperCase(),
      name: c.name || '',
      price: c.current_price || 0,
      change24h: c.price_change_24h || 0,
      changePercent24h: c.price_change_percentage_24h || 0,
      marketCap: c.market_cap || 0,
      volume24h: c.total_volume || 0,
      high24h: c.high_24h || 0,
      low24h: c.low_24h || 0,
    }))
  } catch { return [] }
}

export async function getCryptoChart(coinId: string, days: number = 30): Promise<{ timestamp: number; price: number; volume: number }[]> {
  try {
    const url = `https://api.coingecko.com/api/v3/coins/${coinId}/market_chart?vs_currency=usd&days=${days}`
    const data = await fetchYahoo(url)
    const prices = data?.prices || []
    const volumes = data?.total_volumes || []
    return prices.map((p: any, i: number) => ({
      timestamp: p[0],
      price: p[1],
      volume: volumes[i]?.[1] || 0,
    }))
  } catch { return [] }
}

export interface CoinDetail {
  id: string
  symbol: string
  name: string
  price: number
  change24h: number
  changePercent24h: number
  marketCap: number
  volume24h: number
  high24h: number
  low24h: number
  high52Week?: number
  low52Week?: number
  ath?: number
  athChangePercent?: number
  circulatingSupply?: number
  totalSupply?: number
  maxSupply?: number
  priceChange7d?: number
  priceChange30d?: number
  priceChange1y?: number
  athDate?: string
}

export async function getCoinDetail(coinId: string): Promise<CoinDetail | null> {
  try {
    // Use markets endpoint for basic data
    const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${coinId}&order=market_cap_desc&per_page=1&page=1&sparkline=false&price_change_percentage=7d,30d,1y`
    const data = await fetchYahoo(url)
    const coin = Array.isArray(data) ? data[0] : null
    if (!coin) return null

    return {
      id: coin.id,
      symbol: (coin.symbol || '').toUpperCase(),
      name: coin.name || coinId,
      price: coin.current_price || 0,
      change24h: coin.price_change_24h || 0,
      changePercent24h: coin.price_change_percentage_24h || 0,
      marketCap: coin.market_cap || 0,
      volume24h: coin.total_volume || 0,
      high24h: coin.high_24h || 0,
      low24h: coin.low_24h || 0,
      high52Week: coin.ath || undefined,
      low52Week: coin.atl || undefined,
      ath: coin.ath || undefined,
      athChangePercent: coin.ath_change_percentage || undefined,
      circulatingSupply: coin.circulating_supply || undefined,
      totalSupply: coin.total_supply || undefined,
      maxSupply: coin.max_supply || undefined,
      priceChange7d: coin.price_change_percentage_7d_in_currency || undefined,
      priceChange30d: coin.price_change_percentage_30d_in_currency || undefined,
      priceChange1y: coin.price_change_percentage_1y_in_currency || undefined,
      athDate: coin.ath_date ? new Date(coin.ath_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : undefined,
    }
  } catch { return null }
}

export async function getCurrencies(): Promise<YahooQuote[]> {
  return getQuotes(WORLD_CURRENCIES.map(c => c.symbol))
}

export async function getStockQuoteForSearch(symbol: string): Promise<YahooQuote | null> {
  return getQuote(symbol)
}

export interface StockDetail {
  symbol: string
  name: string
  price: number
  change: number
  changePercent: number
  currency?: string
  exchange?: string
  marketCap?: number
  volume?: number
  avgVolume?: number
  pe?: number
  eps?: number
  dividendYield?: number
  beta?: number
  high52Week?: number
  low52Week?: number
  dayHigh?: number
  dayLow?: number
  open?: number
  previousClose?: number
  forwardPE?: number
  priceToBook?: number
  enterpriseValue?: number
  profitMargin?: number
  returnOnEquity?: number
  revenue?: number
  earningsDate?: string
  sector?: string
  industry?: string
}

export async function getStockDetail(symbol: string): Promise<StockDetail | null> {
  try {
    // Use v8 chart for reliable base data
    const chartUrl = `${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`
    const chartData = await fetchYahoo(chartUrl)
    const result = chartData?.chart?.result?.[0]
    if (!result) return null

    const meta = result.meta || {}
    const currentPrice = meta.regularMarketPrice ?? 0
    const prevClose = meta.regularMarketPreviousClose ?? meta.chartPreviousClose ?? meta.previousClose ?? 0
    const change = currentPrice - prevClose
    const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0

    // Try v10 for extra financial data (may fail for indices)
    let stats: any = {}
    let fin: any = {}
    let summary: any = {}
    let profile: any = {}
    try {
      const detailUrl = `${YAHOO_BASE}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=price,defaultKeyStatistics,financialData,summaryDetail,assetProfile`
      const detailData = await fetchYahoo(detailUrl)
      const detailResult = detailData?.quoteSummary?.result?.[0]
      if (detailResult) {
        stats = detailResult.defaultKeyStatistics || {}
        fin = detailResult.financialData || {}
        summary = detailResult.summaryDetail || {}
        profile = detailResult.assetProfile || {}
      }
    } catch {}

    // Extract high/low from chart data
    const highs = result.indicators?.quote?.[0]?.high || []
    const lows = result.indicators?.quote?.[0]?.low || []
    const volumes = result.indicators?.quote?.[0]?.volume || []
    const opens = result.indicators?.quote?.[0]?.open || []
    const chartHighs = highs.filter((h: number | null) => h != null) as number[]
    const chartLows = lows.filter((l: number | null) => l != null) as number[]
    const chartVolumes = volumes.filter((v: number | null) => v != null) as number[]
    const dayHigh = meta.regularMarketDayHigh ?? (chartHighs.length > 0 ? chartHighs[chartHighs.length - 1] : undefined)
    const dayLow = meta.regularMarketDayLow ?? (chartLows.length > 0 ? chartLows[chartLows.length - 1] : undefined)
    const dayOpen = meta.regularMarketOpen ?? (opens.length > 0 ? opens[opens.length - 1] : undefined)
    const volume = meta.regularMarketVolume ?? (chartVolumes.length > 0 ? chartVolumes[chartVolumes.length - 1] : undefined)

    return {
      symbol: meta.symbol || symbol,
      name: meta.shortName || meta.longName || symbol,
      price: currentPrice,
      change,
      changePercent,
      currency: meta.currency,
      exchange: meta.exchangeName,
      marketCap: meta.marketCap ?? stats.marketCap?.raw,
      volume,
      avgVolume: summary.averageDailyVolume3Month?.raw,
      pe: summary.trailingPE?.raw ?? stats.trailingPE?.raw,
      eps: stats.trailingEps?.raw,
      dividendYield: summary.dividendYield?.raw,
      beta: stats.beta?.raw,
      high52Week: meta.fiftyTwoWeekHigh ?? summary.fiftyTwoWeekHigh?.raw ?? stats.fiftyTwoWeekHigh?.raw,
      low52Week: meta.fiftyTwoWeekLow ?? summary.fiftyTwoWeekLow?.raw ?? stats.fiftyTwoWeekLow?.raw,
      dayHigh,
      dayLow,
      open: dayOpen,
      previousClose: prevClose,
      forwardPE: stats.forwardPE?.raw,
      priceToBook: stats.priceToBook?.raw,
      enterpriseValue: stats.enterpriseValue?.raw,
      profitMargin: fin.profitMargins?.raw,
      returnOnEquity: fin.returnOnEquity?.raw,
      revenue: fin.totalRevenue?.raw,
      earningsDate: summary.earningsTimestamp?.fmt,
      sector: profile.sector,
      industry: profile.industry,
    }
  } catch { return null }
}

export interface NewsItem {
  title: string
  link: string
  publisher: string
  publishedAt: string
  publishedTimestamp: number
  thumbnail?: string
}

export async function getStockNews(symbol: string, name?: string): Promise<NewsItem[]> {
  try {
    // Use Google News RSS which actually filters by query (Yahoo returns generic news)
    const searchQuery = name || symbol
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(searchQuery)}&hl=en-US&gl=US&ceid=US:en`
    const xml = await fetchText(url)

    // Parse RSS XML
    const items: NewsItem[] = []
    const itemMatches = xml.match(/<item>([\s\S]*?)<\/item>/g) || []
    for (const item of itemMatches.slice(0, 10)) {
      const title = item.match(/<title>([\s\S]*?)<\/title>/)?.[1] || ''
      const link = item.match(/<link\/?>\s*([\s\S]*?)\s*(?:<\/link>|<)/)?.[1]?.trim()
        || item.match(/<guid[^>]*>([\s\S]*?)<\/guid>/)?.[1] || ''
      const pubDate = item.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || ''
      const source = item.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || ''

      if (title && link) {
        let publishedTimestamp = 0
        let publishedAt = ''
        if (pubDate) {
          const d = new Date(pubDate)
          if (!isNaN(d.getTime())) {
            publishedTimestamp = Math.floor(d.getTime() / 1000)
            publishedAt = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
          }
        }
        // Decode HTML entities in title
        const cleanTitle = title
          .replace(/&#39;/g, "'")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/ - [^-]+$/, '') // Remove trailing source suffix
          .trim()

        items.push({
          title: cleanTitle,
          link,
          publisher: source || '',
          publishedAt,
          publishedTimestamp,
        })
      }
    }

    // Sort by most recent first
    items.sort((a, b) => b.publishedTimestamp - a.publishedTimestamp)
    return items
  } catch { return [] }
}

// ─── AI-POWERED TICKER RESOLUTION ───
export async function resolveAssetWithAI(
  query: string,
  provider: { chatComplete: (params: any, apiKey: string) => Promise<any> },
  apiKey: string,
  model: string
): Promise<{ symbol: string; name: string; price: number; currency: string; exchange: string; assetType: string } | null> {
  const systemPrompt = `You are a financial asset ticker resolver. Given a user's natural language query, determine the correct Yahoo Finance ticker symbol.

RULES:
- US stocks: ticker directly ("Apple" → "AAPL", "Tesla" → "TSLA")
- Indian stocks: append .NS ("Reliance" → "RELIANCE.NS", "TCS" → "TCS.NS")
- UK stocks: append .L ("HSBC" → "HSBC.L")
- Japanese stocks: append .T ("Toyota" → "7203.T")
- German stocks: append .DE ("SAP" → "SAP.DE")
- Crypto: BTC-USD, ETH-USD, SOL-USD, DOGE-USD
- Commodities: GC=F (Gold), SI=F (Silver), CL=F (Oil), NG=F (Natural Gas)
- ETFs: SPY, QQQ, GLD, VTI, ARKK
- Indices: ^GSPC (S&P 500), ^DJI (Dow), ^NSEI (Nifty), ^NSEBANK (Bank Nifty)
- Currencies: USDINR=X, EURUSD=X, GBPUSD=X
- Bonds: ^TNX (10yr), ^TYX (30yr)

Respond with ONLY valid JSON, no markdown:
{"symbol":"TICKER","name":"Full Name","assetType":"stock|crypto|commodity|etf|index|currency"}`;

  try {
    const response = await provider.chatComplete({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Resolve: "${query}"` },
      ],
      temperature: 0,
      maxTokens: 200,
    }, apiKey)

    const content = response?.content || ''
    const jsonMatch = content.match(/\{[^}]+\}/)
    if (!jsonMatch) return null

    const parsed = JSON.parse(jsonMatch[0])
    if (!parsed.symbol) return null

    // Validate by fetching real quote
    const quote = await getQuote(parsed.symbol)
    if (!quote || quote.price <= 0) return null

    let assetType = parsed.assetType || 'stock'
    try {
      const chartUrl = `${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(quote.symbol)}?interval=1d&range=1d`
      const chartData = await fetchYahoo(chartUrl)
      const instType = (chartData?.chart?.result?.[0]?.meta?.instrumentType || '').toUpperCase()
      if (instType === 'CRYPTOCURRENCY') assetType = 'crypto'
      else if (instType === 'FUTURE') assetType = 'commodity'
      else if (instType === 'ETF') assetType = 'etf'
      else if (instType === 'INDEX') assetType = 'index'
    } catch {}

    return {
      symbol: quote.symbol,
      name: quote.name || parsed.name || query,
      price: quote.price,
      currency: quote.currency || 'USD',
      exchange: quote.exchange || '',
      assetType,
    }
  } catch {
    return null
  }
}
