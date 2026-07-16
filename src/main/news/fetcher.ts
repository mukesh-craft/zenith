import { BrowserWindow } from 'electron'
import { SEED_NEWS, withSectors, type NewsArticle } from './seed'
import { NEWS_SOURCES, type NewsSource } from './sources'

// Finance-only keyword filter: every fetched item must look finance-related.
const FINANCE_HINTS = [
  'stock', 'market', 'share', 'sensex', 'nifty', 'reliance', 'tcs', 'infosys', 'hdfc',
  'rbi', 'fed', 'reserve bank', 'inflation', 'cpi', 'gdp', 'earnings', 'profit', 'revenue',
  'crude', 'oil', 'brent', 'gold', 'dollar', 'rupee', 'inr', 'usd', 'forex', 'currency',
  'crypto', 'bitcoin', 'btc', 'ethereum', 'bond', 'yield', 'ipo', 'mutual fund', 'equity',
  'bank', 'sebi', 'trade', 'tariff', 'economy', 'finance', 'investor', 'fund', 'portfolio',
  'nasdaq', 'dow', 's&p', 'commodit', 'nvidia', 'apple', 'tech', 'semiconductor', 'fii',
]

const MAX_PER_SOURCE = 4
const MAX_TOTAL = 60
const FETCH_TIMEOUT_MS = 12000

// Load a URL with the bundled Chromium (hidden window) and return raw HTML/XML.
function loadWithChromium(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let win: BrowserWindow | null = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: { contextIsolation: true, sandbox: true, webSecurity: false },
    })
    const timer = setTimeout(() => {
      try { win?.destroy() } catch { /* noop */ }
      win = null
      reject(new Error('chromium load timeout'))
    }, FETCH_TIMEOUT_MS)

    win.webContents.on('did-finish-load', async () => {
      try {
        const html = await win!.webContents.executeJavaScript(
          'document.documentElement.outerHTML || document.body.innerText || ""',
        )
        clearTimeout(timer)
        win?.destroy()
        win = null
        resolve(html as string)
      } catch (e) {
        clearTimeout(timer)
        try { win?.destroy() } catch { /* noop */ }
        win = null
        reject(e as Error)
      }
    })
    win.webContents.on('did-fail-load', () => {
      clearTimeout(timer)
      try { win?.destroy() } catch { /* noop */ }
      win = null
      reject(new Error('chromium load failed'))
    })
    win.loadURL(url)
  })
}

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .trim()
}

// Parse a generic RSS feed into article records tagged with the source name.
function parseRss(xml: string, source: NewsSource): NewsArticle[] {
  const items: NewsArticle[] = []
  const itemRe = /<item>([\s\S]*?)<\/item>/g
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g
  let m: RegExpExecArray | null
  let n = 0
  const pushBlock = (block: string) => {
    if (n >= MAX_PER_SOURCE) return
    const titleMatch = /<title>([\s\S]*?)<\/title>/.exec(block)
    const linkMatch = /<link[^>]*href="([^"]+)"/.exec(block) || /<link>([\s\S]*?)<\/link>/.exec(block)
    const pubMatch = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(block) || /<updated>([\s\S]*?)<\/updated>/.exec(block)
    const srcMatch = /<source[^>]*>([\s\S]*?)<\/source>/.exec(block)
    if (!titleMatch) return
    const rawTitle = decodeXml(titleMatch[1])
    const dash = rawTitle.lastIndexOf(' - ')
    const title = dash > 0 ? rawTitle.slice(0, dash) : rawTitle
    const sourceName = srcMatch ? decodeXml(srcMatch[1]) : source.name
    items.push({
      id: `${source.category[0]}${Math.random().toString(36).slice(2, 10)}`,
      title,
      url: linkMatch ? linkMatch[1].trim() : source.url,
      source: sourceName,
      summary: '',
      publishedAt: pubMatch ? new Date(decodeXml(pubMatch[1])).toISOString() : new Date().toISOString(),
    })
    n++
  }
  while ((m = itemRe.exec(xml))) pushBlock(m[1])
  if (items.length === 0) {
    while ((m = entryRe.exec(xml))) pushBlock(m[1])
  }
  return items
}

function isFinance(text: string): boolean {
  const t = text.toLowerCase()
  return FINANCE_HINTS.some((h) => t.includes(h))
}

async function fetchFromSource(source: NewsSource): Promise<NewsArticle[]> {
  let xml = ''
  try {
    xml = await loadWithChromium(source.url)
  } catch {
    try {
      const res = await fetch(source.url, { headers: { 'User-Agent': 'Mozilla/5.0' } })
      if (res.ok) xml = await res.text()
    } catch {
      /* skip */
    }
  }
  if (!xml) return []
  const parsed = parseRss(xml, source).filter((a) => isFinance(a.title))
  return parsed
}

// Fetch across many reliable finance sources (Chromium-based, node fallback).
export async function fetchAllFinanceNews(useLive = true): Promise<NewsArticle[]> {
  if (!useLive) return SEED_NEWS
  const seen = new Set<string>()
  const out: NewsArticle[] = []
  // Round-robin a few items from each source so no single feed dominates.
  for (const source of NEWS_SOURCES) {
    if (out.length >= MAX_TOTAL) break
    try {
      const items = await fetchFromSource(source)
      for (const it of items) {
        const key = it.title.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(it)
      }
    } catch {
      /* skip this source */
    }
  }
  const classified = withSectors(out)
  return classified.length > 0 ? classified.slice(0, MAX_TOTAL) : SEED_NEWS
}

export async function fetchFinanceNews(useLive = true): Promise<NewsArticle[]> {
  return fetchAllFinanceNews(useLive)
}

// ── Company-specific news ──
function heuristicSentiment(title: string): 'pos' | 'neg' | 'neu' {
  const t = title.toLowerCase()
  const pos = ['rise', 'rises', 'rose', 'gain', 'gains', 'surge', 'surges', 'jump', 'jumps', 'record', 'profit', 'beat', 'beats', 'higher', 'growth', 'rally', 'boost', 'upgrade', 'soar', 'outperform']
  const neg = ['fall', 'falls', 'fell', 'drop', 'drops', 'slump', 'plunge', 'loss', 'miss', 'misses', 'lower', 'cut', 'cuts', 'decline', 'weak', 'sell', 'downgrade', 'lawsuit', 'probe', 'fraud', 'underperform', 'warning']
  if (pos.some((w) => t.includes(w))) return 'pos'
  if (neg.some((w) => t.includes(w))) return 'neg'
  return 'neu'
}

function parseCompanyRss(xml: string, symbol: string): NewsArticle[] {
  const items: NewsArticle[] = []
  const itemRe = /<item>([\s\S]*?)<\/item>/g
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g
  let m: RegExpExecArray | null
  const pushBlock = (block: string) => {
    const titleMatch = /<title>([\s\S]*?)<\/title>/.exec(block)
    if (!titleMatch) return
    const linkMatch = /<link[^>]*href="([^"]+)"/.exec(block) || /<link>([\s\S]*?)<\/link>/.exec(block)
    const pubMatch = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(block) || /<updated>([\s\S]*?)<\/updated>/.exec(block)
    const srcMatch = /<source[^>]*>([\s\S]*?)<\/source>/.exec(block)
    const rawTitle = decodeXml(titleMatch[1])
    const dash = rawTitle.lastIndexOf(' - ')
    const title = dash > 0 ? rawTitle.slice(0, dash) : rawTitle
    const sourceName = srcMatch ? decodeXml(srcMatch[1]) : 'News'
    items.push({
      id: `c${Math.random().toString(36).slice(2, 10)}`,
      title,
      url: linkMatch ? linkMatch[1].trim() : '',
      source: sourceName,
      summary: '',
      publishedAt: pubMatch ? new Date(decodeXml(pubMatch[1])).toISOString() : new Date().toISOString(),
      tickers: [symbol],
      sector: 'equities',
      sentiment: heuristicSentiment(title),
    })
  }
  while ((m = itemRe.exec(xml))) pushBlock(m[1])
  if (items.length === 0) {
    while ((m = entryRe.exec(xml))) pushBlock(m[1])
  }
  return items
}

// Fetch >= count company-specific news via Google News RSS search. No finance filter
// and no per-source cap (the query already scopes to the company). Several scoped queries
// are paginated and combined + deduped to comfortably reach the target count.
export async function fetchCompanyNews(symbol: string, count = 120): Promise<NewsArticle[]> {
  const base = (q: string) =>
    `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`
  const queries = [
    `${symbol} stock`,
    `${symbol} earnings`,
    `${symbol} company news`,
    `${symbol} shares`,
  ]
  const seen = new Set<string>()
  const out: NewsArticle[] = []
  for (const q of queries) {
    if (out.length >= count) break
    for (let start = 0; start < count; start += 100) {
      if (out.length >= count) break
      let xml = ''
      try {
        const res = await fetch(`${base(q)}&start=${start}`, { headers: { 'User-Agent': 'Mozilla/5.0' } })
        if (res.ok) xml = await res.text()
      } catch {
        /* skip */
      }
      if (!xml) break
      const items = parseCompanyRss(xml, symbol)
      if (items.length === 0) break
      for (const it of items) {
        const key = it.title.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(it)
      }
    }
  }
  return out.length > 0 ? out : SEED_NEWS
}
