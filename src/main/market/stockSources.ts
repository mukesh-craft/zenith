import { fetchYahoo, fetchViaNode, getCrumbSession, YAHOO_BASE, YAHOO_BASE2 } from './yahooFinance'
import { webSearchTool } from '../agent/tools/webSearch'

export interface StockDetailEnhanced {
  detail: Record<string, any>
  sources: string[]
  gapsFilled: { field: string; value: number; source: string }[]
  verification: string
  present: number
  totalExpected: number
  /** Per-field origin: which source produced each value. */
  provenance: Record<string, string>
  /** Ordered, render-ready list of every ratio (present or not). */
  ratios: RatioRow[]
}

export interface RatioRow {
  field: string
  label: string
  kind: RatioKind
  value: number | null
  source: string | null
}

// Every ratio we try to surface. `kind` drives formatting + how we parse web hits.
type RatioKind = 'number' | 'percent' | 'currency' | 'big' | 'ratio'

interface RatioMeta {
  field: string
  label: string
  kind: RatioKind
  /** Optional unit suffix in web snippets (e.g. 'B' for billions). */
  unit?: string
}

const RATIO_META: RatioMeta[] = [
  { field: 'pe', label: 'P/E (TTM)', kind: 'ratio' },
  { field: 'eps', label: 'EPS (TTM)', kind: 'currency' },
  { field: 'forwardPE', label: 'Forward P/E', kind: 'ratio' },
  { field: 'priceToBook', label: 'Price/Book', kind: 'ratio' },
  { field: 'dividendYield', label: 'Dividend Yield', kind: 'percent' },
  { field: 'beta', label: 'Beta', kind: 'ratio' },
  { field: 'profitMargin', label: 'Profit Margin', kind: 'percent' },
  { field: 'operatingMargin', label: 'Operating Margin', kind: 'percent' },
  { field: 'grossMargin', label: 'Gross Margin', kind: 'percent' },
  { field: 'returnOnEquity', label: 'Return on Equity', kind: 'percent' },
  { field: 'returnOnAssets', label: 'Return on Assets', kind: 'percent' },
  { field: 'debtToEquity', label: 'Debt/Equity', kind: 'ratio' },
  { field: 'currentRatio', label: 'Current Ratio', kind: 'ratio' },
  { field: 'quickRatio', label: 'Quick Ratio', kind: 'ratio' },
  { field: 'revenue', label: 'Revenue', kind: 'big' },
  { field: 'netIncome', label: 'Net Income', kind: 'big' },
  { field: 'marketCap', label: 'Market Cap', kind: 'big' },
  { field: 'volume', label: 'Volume', kind: 'big' },
  { field: 'avgVolume', label: 'Avg Volume', kind: 'big' },
  { field: 'high52Week', label: '52W High', kind: 'big' },
  { field: 'low52Week', label: '52W Low', kind: 'big' },
  { field: 'sharesOutstanding', label: 'Shares Out', kind: 'big' },
]

const RATIO_FIELDS = RATIO_META.map((m) => m.field)
const META_BY_FIELD: Record<string, RatioMeta> = Object.fromEntries(RATIO_META.map((m) => [m.field, m]))
const FIELD_LABELS: Record<string, string> = Object.fromEntries(RATIO_META.map((m) => [m.field, m.label]))

const BIG_SUFFIX: Record<string, number> = { T: 1e12, B: 1e9, M: 1e6, K: 1e3 }

/** Parse "4.63T", "451.44B", "1,234" → number. */
function parseNum(s: string | number | null | undefined): number | null {
  if (s == null) return null
  if (typeof s === 'number') return isFinite(s) ? s : null
  const cleaned = s.replace(/,/g, '').trim()
  const m = cleaned.match(/([\d.]+)\s*(T|B|M|K)?/i)
  if (!m) return null
  const n = parseFloat(m[1])
  if (!isFinite(n)) return null
  const suffix = (m[2] || '').toUpperCase()
  return suffix ? n * (BIG_SUFFIX[suffix] || 1) : n
}

function isMissing(v: any): boolean {
  return v == null || v === '' || (typeof v === 'number' && (isNaN(v) || v === 0 && false))
}

/**
 * Pull a number for a financial field out of raw text.
 * Handles real web snippet formats like:
 *   "Current Ratio: 1.07", "current ratio is 1.07", "1.07x"
 *   "Debt/Equity 1.78", "debt-to-equity ratio of 1.78", "D/E: 1.78"
 *   "ROE: 147.4%", "Return on Equity 147.4%"
 *   "Revenue $391.03B", "Revenue: 391.03 billion"
 *   "15.1 billion shares outstanding"
 */
function extractNumber(text: string, field: string): number | null {
  if (!text) return null

  // Helper: strip $ and commas, parse number with optional T/B/M/K suffix
  function grab(raw: string): number | null {
    const cleaned = raw.replace(/[$,]/g, '').trim()
    return parseNum(cleaned)
  }

  // Helper: normalize percent — if kind is percent, convert to fraction.
  // If text explicitly has "%" near the number, always divide by 100.
  // Otherwise, if raw value > 1 and <= 500, assume percentage points.
  function normalizePercent(raw: number, textAround?: string): number {
    const meta = META_BY_FIELD[field]
    if (meta?.kind !== 'percent') return raw
    if (textAround && textAround.includes('%')) return raw / 100
    if (raw > 1 && raw <= 500) return raw / 100
    return raw
  }

  let m: RegExpMatchArray | null

  // ── debtToEquity ──
  if (field === 'debtToEquity') {
    if ((m = text.match(/debt.*?equity[^0-9]*\$?([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/\$?([\d.,]+)\s*(?:debt.*?equity|d\/e)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/d\/e[^0-9]*\$?([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── currentRatio ──
  if (field === 'currentRatio') {
    if ((m = text.match(/current\s*ratio\s*(?:of|:|is|=|\s)\s*([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*current\s*ratio/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── quickRatio ──
  if (field === 'quickRatio') {
    if ((m = text.match(/quick\s*ratio\s*(?:of|:|is|=|\s)\s*([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*quick\s*ratio/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/acid[\s\-]*test\s*ratio\s*(?:of|:|is|=|\s)\s*([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── grossMargin ──
  if (field === 'grossMargin') {
    if ((m = text.match(/gross\s*(?:profit\s*)?margin\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    if ((m = text.match(/([\d.,]+)\s*%?\s*gross\s*(?:profit\s*)?margin/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    return null
  }

  // ── operatingMargin ──
  if (field === 'operatingMargin') {
    if ((m = text.match(/operating\s*margin\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    if ((m = text.match(/([\d.,]+)\s*%?\s*operating\s*margin/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    return null
  }

  // ── returnOnEquity ──
  if (field === 'returnOnEquity') {
    if ((m = text.match(/return\s*on\s*equity\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    if ((m = text.match(/roe\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    return null
  }

  // ── returnOnAssets ──
  if (field === 'returnOnAssets') {
    if ((m = text.match(/return\s*on\s*assets\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    if ((m = text.match(/roa\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    return null
  }

  // ── profitMargin ──
  if (field === 'profitMargin') {
    if ((m = text.match(/profit\s*margin\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    if ((m = text.match(/([\d.,]+)\s*%?\s*profit\s*margin/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    return null
  }

  // ── dividendYield ──
  if (field === 'dividendYield') {
    if ((m = text.match(/dividend\s*(?:yield)?\s*(?:of|:|is|=|\s)\s*([\d.,]+)\s*%?/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    if ((m = text.match(/([\d.,]+)\s*%?\s*dividend\s*yield/i))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
    return null
  }

  // ── netIncome ──
  if (field === 'netIncome') {
    if ((m = text.match(/net\s*(?:income|profit|earnings)\s*(?:of|:|is|=|\s)*\$?([\d.,]+\s?[TBMK]?)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/\$([\d.,]+\s?[TBMK]?)\s*net\s*(?:income|profit)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*(?:billion|million)\s*(?:in\s*)?net\s*(?:income|profit)/i))) {
      const n = parseFloat(m[1].replace(/,/g, ''))
      if (!isNaN(n) && n > 0) {
        const lower = text.toLowerCase()
        if (lower.includes('trillion')) return n * 1e12
        if (lower.includes('billion')) return n * 1e9
        if (lower.includes('million')) return n * 1e6
        return n
      }
    }
    return null
  }

  // ── sharesOutstanding ──
  if (field === 'sharesOutstanding') {
    if ((m = text.match(/shares\s*outstanding\s*(?:of|:|is|=|\s)*\$?([\d.,]+\s?[TBMK]?)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*(?:billion|million|trillion)\s*shares/i))) {
      const n = parseFloat(m[1].replace(/,/g, ''))
      if (!isNaN(n) && n > 0) {
        const lower = text.toLowerCase()
        if (lower.match(/trillion\s*shares/)) return n * 1e12
        if (lower.match(/billion\s*shares/)) return n * 1e9
        if (lower.match(/million\s*shares/)) return n * 1e6
        return n
      }
    }
    if ((m = text.match(/([\d.,]+\s?[TBMK]?)\s*shares\s*(?:outstanding)?/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── avgVolume ──
  if (field === 'avgVolume') {
    if ((m = text.match(/average\s*(?:daily\s*)?volume\s*(?:of|:|is|=|\s)\s*\$?([\d.,]+\s?[TBMK]?)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/\$?([\d.,]+\s?[TBMK]?)\s*average\s*(?:daily\s*)?volume/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── revenue ──
  if (field === 'revenue') {
    if ((m = text.match(/revenue\s*(?:of|:|is|=|\s)*\$?([\d.,]+\s?[TBMK]?)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/\$([\d.,]+\s?[TBMK]?)\s*revenue/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*(?:billion|million|trillion)\s*(?:in\s*)?revenue/i))) {
      const n = parseFloat(m[1].replace(/,/g, ''))
      if (!isNaN(n) && n > 0) {
        const lower = text.toLowerCase()
        if (lower.includes('trillion')) return n * 1e12
        if (lower.includes('billion')) return n * 1e9
        if (lower.includes('million')) return n * 1e6
        return n
      }
    }
    return null
  }

  // ── forwardPE ──
  if (field === 'forwardPE') {
    if ((m = text.match(/forward\s*(?:p\/e|pe|p\.e\.?)\s*(?:ratio)?\s*(?:of|:|is|=|\s)\s*([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*forward\s*(?:p\/e|pe|p\.e\.?)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── priceToBook ──
  if (field === 'priceToBook') {
    if ((m = text.match(/(?:p\/b|pb|price[\s/\-]*book)\s*(?:ratio)?\s*(?:of|:|is|=|\s)\s*([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*(?:p\/b|pb|price[\s/\-]*book)\s*ratio/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── pe (generic) ──
  if (field === 'pe') {
    if ((m = text.match(/(?:p\/e|pe|p\.e\.?)\s*(?:ratio)?\s*(?:of|:|is|=|\s)\s*([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*(?:p\/e|pe|p\.e\.?)\s*ratio/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── eps ──
  if (field === 'eps') {
    if ((m = text.match(/eps\s*(?:\(ttm\))?\s*(?:of|:|is|=|\s)*\$?([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/earnings\s*per\s*share\s*(?:of|:|is|=|\s)*\$?([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/\$([\d.,]+)\s*eps/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── beta ──
  if (field === 'beta') {
    if ((m = text.match(/beta\s*(?:of|:|is|=|\s)\s*([\d.,]+)/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    if ((m = text.match(/([\d.,]+)\s*beta/i))) { const n = grab(m[1]); if (n != null && n > 0) return n }
    return null
  }

  // ── Generic fallback ──
  const escaped = FIELD_LABELS[field]?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') || field
  if ((m = text.match(new RegExp(`${escaped}\\s*(?:of|:|is|=|\\s)\\s*([\\d.,]+)`, 'i')))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }
  if ((m = text.match(new RegExp(`([\\d.,]+)\\s*${escaped}`, 'i')))) { const n = grab(m[1]); if (n != null && n > 0) return normalizePercent(n, m[0]) }

  return null
}

/**
 * Search for a ratio using multiple query variations and extract the value.
 * Tries several different search queries to maximize coverage.
 */
async function searchAndExtract(symbol: string, field: string, label: string): Promise<{ value: number; source: string } | null> {
  // Different query strategies per field type
  const queries: string[] = []

  if (field === 'debtToEquity') {
    queries.push(`${symbol} debt to equity ratio`)
    queries.push(`${symbol} D/E ratio`)
  } else if (field === 'currentRatio') {
    queries.push(`${symbol} current ratio`)
    queries.push(`${symbol} liquidity ratio`)
  } else if (field === 'quickRatio') {
    queries.push(`${symbol} quick ratio`)
    queries.push(`${symbol} acid test ratio`)
  } else if (field === 'grossMargin') {
    queries.push(`${symbol} gross margin percentage`)
    queries.push(`${symbol} gross profit margin`)
  } else if (field === 'operatingMargin') {
    queries.push(`${symbol} operating margin percentage`)
    queries.push(`${symbol} operating profit margin`)
  } else if (field === 'returnOnEquity') {
    queries.push(`${symbol} return on equity ROE`)
    queries.push(`${symbol} ROE percentage`)
  } else if (field === 'returnOnAssets') {
    queries.push(`${symbol} return on assets ROA`)
    queries.push(`${symbol} ROA percentage`)
  } else if (field === 'netIncome') {
    queries.push(`${symbol} net income annual`)
    queries.push(`${symbol} net profit`)
  } else if (field === 'sharesOutstanding') {
    queries.push(`${symbol} shares outstanding`)
    queries.push(`${symbol} number of shares`)
  } else {
    queries.push(`${symbol} stock ${label}`)
    queries.push(`${symbol} ${label} value`)
  }

  for (const query of queries) {
    try {
      const res = await webSearchTool.execute({ query })
      let results: { title: string; url: string; snippet: string }[] = []
      try { results = JSON.parse(res)?.results || [] } catch {}
      if (results.length === 0) continue

      // Combine all snippets for better matching
      const text = results.map(r => `${r.title || ''} ${r.snippet || ''}`).join(' ')
      const val = extractNumber(text, field)
      if (val != null) {
        return { value: val, source: results[0]?.url || 'web' }
      }
    } catch {
      continue
    }
  }
  return null
}

// ── Source 1: Yahoo Finance (primary) ───────────────────────────

async function fetchYahooDetail(symbol: string): Promise<Record<string, any>> {
  try {
    const chartUrl = `${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`
    const chartData = await fetchYahoo(chartUrl)
    const result = chartData?.chart?.result?.[0]
    if (!result) return {}
    const meta = result.meta || {}
    const currentPrice = meta.regularMarketPrice ?? 0
    const prevClose = meta.regularMarketPreviousClose ?? meta.chartPreviousClose ?? meta.previousClose ?? 0

    let stats: any = {}, fin: any = {}, summary: any = {}, profile: any = {}, priceMod: any = {}, balance: any = {}, income: any = {}
    try {
      const detailUrl = (host: string, s: { crumb: string; cookie: string }) =>
        `${host}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=price,defaultKeyStatistics,financialData,summaryDetail,assetProfile,balanceSheetHistory,incomeStatementHistory&ssl=true&corsDomain=finance.yahoo.com&crumb=${encodeURIComponent(s.crumb)}`

      // Yahoo returns the crumb error wrapped either as {quoteSummary:{error}} or
      // {finance:{error}} — detect both so we actually retry on "Invalid Crumb".
      const isInvalidCrumb = (d: any) =>
        /invalid crumb|unauthorized/i.test(
          JSON.stringify(d?.quoteSummary?.error || d?.finance?.error || '')
        )

      // Try query1, then query2; refresh the crumb + retry once per host.
      const hosts = [YAHOO_BASE, YAHOO_BASE2]
      let detailData: any = null
      outer: for (const host of hosts) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const session = await getCrumbSession(attempt > 0)
          if (!session) break
          const resText = await fetchViaNode(detailUrl(host, session), session.cookie).then((r) => r.body)
          const res = resText ? JSON.parse(resText) : null
          if (!isInvalidCrumb(res)) { detailData = res; break outer }
          console.warn('[fetchYahooDetail] Invalid Crumb for', symbol, 'on', host, '— refreshing crumb and retrying')
        }
      }

      const dr = detailData?.quoteSummary?.result?.[0]
      if (dr) {
        stats = dr.defaultKeyStatistics || {}
        fin = dr.financialData || {}
        summary = dr.summaryDetail || {}
        profile = dr.assetProfile || {}
        priceMod = dr.price || {}
        balance = dr.balanceSheetHistory?.balanceSheetStatements?.[0] || {}
        income = dr.incomeStatementHistory?.incomeStatementHistory?.[0] || {}
      }
      if (!dr) {
        console.warn('[fetchYahooDetail] quoteSummary no result for', symbol, '| payload:', JSON.stringify(detailData).slice(0, 400))
      }
    } catch (err) {
      console.error('[fetchYahooDetail] quoteSummary FAILED for', symbol, '—', err instanceof Error ? err.message : err)
    }

    const highs = result.indicators?.quote?.[0]?.high || []
    const lows = result.indicators?.quote?.[0]?.low || []
    const vols = result.indicators?.quote?.[0]?.volume || []
    const opens = result.indicators?.quote?.[0]?.open || []
    const ch = highs.filter((h: number | null) => h != null) as number[]
    const cl = lows.filter((l: number | null) => l != null) as number[]
    const cv = vols.filter((v: number | null) => v != null) as number[]
    const chartAvgVolume = cv.length ? cv.reduce((a, b) => a + b, 0) / cv.length : undefined
    // Debt/Equity from the latest balance sheet when defaultKeyStatistics lacks it.
    const debtToEquityFromBS = (() => {
      const td = balance.totalDebt?.raw ?? balance.longTermDebt?.raw
      const eq = balance.totalStockholdersEquity?.raw ?? balance.stockholdersEquity?.raw
      return td && eq && eq !== 0 ? td / eq : undefined
    })()

    return {
      symbol: meta.symbol || symbol,
      name: meta.shortName || meta.longName || symbol,
      price: currentPrice,
      change: currentPrice - prevClose,
      changePercent: prevClose > 0 ? ((currentPrice - prevClose) / prevClose) * 100 : 0,
      currency: meta.currency,
      exchange: meta.exchangeName,
      marketCap: meta.marketCap ?? priceMod.marketCap?.raw ?? stats.marketCap?.raw,
      volume: meta.regularMarketVolume ?? (cv.length ? cv[cv.length - 1] : undefined),
      avgVolume: summary.averageDailyVolume3Month?.raw ?? summary.averageDailyVolume10Day?.raw ?? (chartAvgVolume && chartAvgVolume > 0 ? chartAvgVolume : undefined),
      pe: summary.trailingPE?.raw ?? stats.trailingPE?.raw,
      eps: stats.trailingEps?.raw,
      dividendYield: summary.dividendYield?.raw,
      beta: stats.beta?.raw,
      high52Week: meta.fiftyTwoWeekHigh ?? summary.fiftyTwoWeekHigh?.raw ?? stats.fiftyTwoWeekHigh?.raw,
      low52Week: meta.fiftyTwoWeekLow ?? summary.fiftyTwoWeekLow?.raw ?? stats.fiftyTwoWeekLow?.raw,
      dayHigh: meta.regularMarketDayHigh ?? (ch.length ? ch[ch.length - 1] : undefined),
      dayLow: meta.regularMarketDayLow ?? (cl.length ? cl[cl.length - 1] : undefined),
      open: meta.regularMarketOpen ?? (opens.length ? opens[opens.length - 1] : undefined),
      previousClose: prevClose,
      forwardPE: stats.forwardPE?.raw,
      priceToBook: stats.priceToBook?.raw,
      enterpriseValue: stats.enterpriseValue?.raw,
      profitMargin: fin.profitMargins?.raw,
      returnOnEquity: fin.returnOnEquity?.raw,
      returnOnAssets: fin.returnOnAssets?.raw,
      revenue: fin.totalRevenue?.raw,
      // ── Health / liquidity ratios Yahoo already returns (just weren't read) ──
      debtToEquity: stats.debtToEquity?.raw ?? debtToEquityFromBS,
      currentRatio: fin.currentRatio?.raw,
      quickRatio: fin.quickRatio?.raw,
      grossMargin: fin.grossMargins?.raw,
      operatingMargin: fin.operatingMargins?.raw,
      netIncome: fin.netIncomeToCommon?.raw ?? fin.netIncome?.raw ?? income.netIncome?.raw,
      sharesOutstanding: stats.sharesOutstanding?.raw,
      earningsDate: summary.earningsTimestamp?.fmt,
      sector: profile.sector,
      industry: profile.industry,
    }
  } catch {
    return {}
  }
}



/**
 * Zero-network, instant gap-fill from values we already have.
 * e.g. priceToBook = price / (marketCap / sharesOutstanding), P/E sanity, margins.
 */
function deriveRatios(detail: Record<string, any>, provenance: Record<string, string>): void {
  const price = detail.price

  if (detail.pe == null && price != null && detail.eps != null && detail.eps > 0) {
    detail.pe = price / detail.eps
    provenance.pe = 'derived'
  }
  if (detail.profitMargin == null && detail.netIncome != null && detail.revenue != null && detail.revenue > 0) {
    detail.profitMargin = detail.netIncome / detail.revenue
    provenance.profitMargin = 'derived'
  }
}

/**
 * Fill one missing ratio via web search. Tries multiple query variations
 * and extracts the value from search result snippets using regex.
 */
async function fillGapViaWeb(symbol: string, field: string): Promise<{ field: string; value: number; source: string } | null> {
  const label = FIELD_LABELS[field] || field
  const result = await searchAndExtract(symbol, field, label)
  return result ? { field, value: result.value, source: result.source } : null
}

// ── Public: Yahoo-only aggregate ───────────────────────────────

export async function getStockDetailAggregated(symbol: string): Promise<Record<string, any>> {
  const yahoo = await fetchYahooDetail(symbol)
  const detail: Record<string, any> = { ...yahoo }
  const prov: Record<string, string> = {}
  deriveRatios(detail, prov)
  return detail
}

// ── Public: Yahoo + web search gap-fill ────────────────────────

export async function getStockDetailEnhanced(symbol: string): Promise<StockDetailEnhanced> {
  // 1) Yahoo Finance as the primary source.
  const yahoo = await fetchYahooDetail(symbol)
  const detail: Record<string, any> = { ...yahoo }
  const provenance: Record<string, string> = {}
  for (const f of RATIO_FIELDS) {
    if (!isMissing(detail[f])) provenance[f] = 'Yahoo Finance'
  }

  // 2) Instant local derivation (no network).
  deriveRatios(detail, provenance)

  // 3) Web search gap-fill: for each missing ratio, search the web and
  //    extract the value. All gaps are filled in parallel.
  const gaps = RATIO_FIELDS.filter(f => isMissing(detail[f]))
  const gapFills = gaps.map((f) => fillGapViaWeb(symbol, f))

  const fills = await Promise.race([
    Promise.allSettled(gapFills),
    new Promise<PromiseSettledResult<{ field: string; value: number; source: string } | null>[]>(
      (resolve) => setTimeout(() => resolve([]), 30_000)
    ),
  ])

  const gapsFilled: { field: string; value: number; source: string }[] = []
  for (const r of fills) {
    if (r.status === 'fulfilled' && r.value) {
      detail[r.value.field] = r.value.value
      provenance[r.value.field] = 'web'
      gapsFilled.push({ field: r.value.field, value: r.value.value, source: r.value.source })
    }
  }

  const present = RATIO_FIELDS.filter(f => !isMissing(detail[f])).length

  const sources = ['Yahoo Finance']
  if (gapsFilled.length > 0) sources.push('Web')

  const ratios: RatioRow[] = RATIO_META.map((m) => ({
    field: m.field,
    label: m.label,
    kind: m.kind,
    value: isMissing(detail[m.field]) ? null : (detail[m.field] as number),
    source: provenance[m.field] || null,
  }))

  return {
    detail,
    sources,
    gapsFilled,
    verification: `${present}/${RATIO_FIELDS.length} ratios filled`,
    present,
    totalExpected: RATIO_FIELDS.length,
    provenance,
    ratios,
  }
}
