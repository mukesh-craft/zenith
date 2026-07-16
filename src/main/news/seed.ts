export type Sector =
  | 'banks_regulators'
  | 'commodities'
  | 'crypto'
  | 'fx_macro'
  | 'tech'
  | 'equities'
  | 'macro'

export interface NewsArticle {
  id: string
  title: string
  url: string
  source: string
  summary: string
  publishedAt: string
  tickers?: string[]
  sector?: Sector
  sentiment?: 'pos' | 'neg' | 'neu'
}

export interface SectorMeta {
  id: Sector
  label: string
  color: string
}

// Palette used by the globe's "sector color mode".
export const SECTORS: SectorMeta[] = [
  { id: 'banks_regulators', label: 'Banks & Regulators', color: '#4f9dff' },
  { id: 'commodities', label: 'Commodities', color: '#e0a93a' },
  { id: 'crypto', label: 'Crypto', color: '#b06bff' },
  { id: 'fx_macro', label: 'FX & Rates', color: '#37c2a8' },
  { id: 'tech', label: 'Technology', color: '#ff6b9d' },
  { id: 'equities', label: 'Equities', color: '#d4af6a' },
  { id: 'macro', label: 'Macro & Policy', color: '#9aa3b2' },
]

const SECTOR_RULES: { sector: Sector; words: string[] }[] = [
  { sector: 'banks_regulators', words: ['rbi', 'sebi', 'bank', 'hdfc', 'psu', 'nbfc', 'fed', 'reserve bank', 'ecb', 'fii', 'fpi'] },
  { sector: 'commodities', words: ['crude', 'oil', 'brent', 'gold', 'silver', 'commodit', 'copper', 'natural gas', 'wheat'] },
  { sector: 'crypto', words: ['bitcoin', 'btc', 'crypto', 'ethereum', 'eth', 'blockchain', 'coin', 'token'] },
  { sector: 'fx_macro', words: ['dollar', 'usd', 'rupee', 'inr', 'euro', 'yen', 'forex', 'fx', 'currency', 'yield', 'bond'] },
  { sector: 'tech', words: ['tech', 'nvidia', 'apple', 'aapl', 'semiconductor', 'ai data', 'software', 'infosys', 'tcs', 'it stock', 'nvda'] },
  { sector: 'equities', words: ['reliance', 'sensex', 'nifty', 'stock', 'share', 'equity', 'bull', 'bear', 'rally', 'ipo', 'earnings'] },
  { sector: 'macro', words: ['cpi', 'inflation', 'gdp', 'economy', 'growth', 'recession', 'policy', 'budget', 'fiscal', 'trade deficit'] },
]

export function classifySector(a: NewsArticle): Sector {
  const text = `${a.title} ${a.summary} ${(a.tickers || []).join(' ')}`.toLowerCase()
  let best: Sector = 'macro'
  let bestScore = 0
  for (const rule of SECTOR_RULES) {
    let score = 0
    for (const w of rule.words) if (text.includes(w)) score++
    if (score > bestScore) { bestScore = score; best = rule.sector }
  }
  return best
}

export function withSectors(articles: NewsArticle[]): NewsArticle[] {
  return articles.map((a) => (a.sector ? a : { ...a, sector: classifySector(a) }))
}

export interface NewsLink {
  source: string
  target: string
  reason: string
  strength: number
}

export interface NewsGraph {
  nodes: NewsArticle[]
  links: NewsLink[]
}

// Curated, fully finance-related seed news. Used when live fetch is unavailable
// so the globe is always interactive. Connections are real relationships
// (shared tickers / events / policy) so the graph is meaningful offline.
export const SEED_NEWS: NewsArticle[] = [
  {
    id: 's1',
    title: 'RBI holds repo rate at 6.5%, signals data-dependent stance',
    url: 'https://example.com/rbi-repo',
    source: 'Zenith Wire',
    summary: 'The Reserve Bank of India kept the policy repo rate unchanged, citing sticky core inflation and global uncertainty.',
    publishedAt: '2026-07-13T09:00:00Z',
    tickers: ['RBI', 'INR'],
  },
  {
    id: 's2',
    title: 'HDFC Bank Q1 profit rises 15% on strong loan growth',
    url: 'https://example.com/hdfc-q1',
    source: 'Zenith Wire',
    summary: 'HDFC Bank reported a 15% year-on-year rise in net profit, driven by retail credit expansion and stable margins.',
    publishedAt: '2026-07-13T10:30:00Z',
    tickers: ['HDFCBANK.NS'],
  },
  {
    id: 's3',
    title: 'Reliance Industries to invest $5B in green energy arm',
    url: 'https://example.com/ril-green',
    source: 'Zenith Wire',
    summary: 'Reliance announced a $5B capital allocation to its new energy subsidiary, targeting solar and hydrogen by 2028.',
    publishedAt: '2026-07-12T18:00:00Z',
    tickers: ['RELIANCE.NS'],
  },
  {
    id: 's4',
    title: 'Sensex slips 300 pts as IT stocks drag on weak US cues',
    url: 'https://example.com/sensex',
    source: 'Zenith Wire',
    summary: 'Indian benchmarks fell as global tech selloff and weak US earnings guidance weighed on Infosys and TCS.',
    publishedAt: '2026-07-13T11:00:00Z',
    tickers: ['SENSEX', 'INFY.NS', 'TCS.NS'],
  },
  {
    id: 's5',
    title: 'Infosys cuts FY guidance, flags slowdown in BFSI deals',
    url: 'https://example.com/infy-guide',
    source: 'Zenith Wire',
    summary: 'Infosys trimmed its annual revenue forecast, pointing to deferred banking and financial-services projects in the US and Europe.',
    publishedAt: '2026-07-13T08:15:00Z',
    tickers: ['INFY.NS'],
  },
  {
    id: 's6',
    title: 'TCS wins $2B deal with European bank for core modernization',
    url: 'https://example.com/tcs-deal',
    source: 'Zenith Wire',
    summary: 'Tata Consultancy Services secured a multi-year transformation contract, cushioning near-term demand concerns.',
    publishedAt: '2026-07-12T14:00:00Z',
    tickers: ['TCS.NS'],
  },
  {
    id: 's7',
    title: 'US Fed minutes show split on timing of next rate cut',
    url: 'https://example.com/fed-minutes',
    source: 'Zenith Wire',
    summary: 'Minutes revealed division among policymakers over inflation progress and when to begin easing.',
    publishedAt: '2026-07-12T20:00:00Z',
    tickers: ['FED', 'USD'],
  },
  {
    id: 's8',
    title: 'Dollar firms as Fed caution dims rate-cut bets',
    url: 'https://example.com/dollar',
    source: 'Zenith Wire',
    summary: 'The greenback strengthened after the Fed minutes, pressuring emerging-market currencies including the rupee.',
    publishedAt: '2026-07-13T06:30:00Z',
    tickers: ['USD', 'INR'],
  },
  {
    id: 's9',
    title: 'Rupee weakens past 83.6/$ on foreign outflows',
    url: 'https://example.com/rupee',
    source: 'Zenith Wire',
    summary: 'The Indian rupee hit a fresh low as offshore investors pulled money from domestic equities and debt.',
    publishedAt: '2026-07-13T07:45:00Z',
    tickers: ['INR', 'USD'],
  },
  {
    id: 's10',
    title: 'Crude oil climbs on Middle East supply jitters',
    url: 'https://example.com/crude',
    source: 'Zenith Wire',
    summary: 'Brent rose above $85 as geopolitical risk revived concerns over shipments through key chokepoints.',
    publishedAt: '2026-07-12T22:00:00Z',
    tickers: ['CRUDE', 'BRENT'],
  },
  {
    id: 's11',
    title: 'Reliance retail arm posts record festive-quarter sales',
    url: 'https://example.com/ril-retail',
    source: 'Zenith Wire',
    summary: 'Reliance Retail reported its highest quarterly revenue, lifting group sentiment despite energy margin pressure.',
    publishedAt: '2026-07-11T16:00:00Z',
    tickers: ['RELIANCE.NS'],
  },
  {
    id: 's12',
    title: 'SEBI tightens related-party norms for listed firms',
    url: 'https://example.com/sebi',
    source: 'Zenith Wire',
    summary: 'The regulator introduced stricter disclosure rules aimed at improving corporate governance at large caps.',
    publishedAt: '2026-07-10T12:00:00Z',
    tickers: ['SEBI'],
  },
  {
    id: 's13',
    title: 'Bitcoin retreats below $60K as risk appetite fades',
    url: 'https://example.com/btc',
    source: 'Zenith Wire',
    summary: 'Crypto majors sold off alongside equities as the stronger dollar and Fed caution reduced risk demand.',
    publishedAt: '2026-07-13T05:00:00Z',
    tickers: ['BTC', 'USD'],
  },
  {
    id: 's14',
    title: 'Zerodha sees 20% drop in active traders amid market volatility',
    url: 'https://example.com/zerodha',
    source: 'Zenith Wire',
    summary: 'India’s largest broker reported fewer daily active clients as choppy markets and weak returns hit retail.',
    publishedAt: '2026-07-12T11:00:00Z',
    tickers: ['NSE', 'BSE'],
  },
  {
    id: 's15',
    title: 'Nifty PSU bank index rallies on privatisation hopes',
    url: 'https://example.com/psu',
    source: 'Zenith Wire',
    summary: 'Public-sector bank stocks jumped on reports of a renewed disinvestment roadmap from the government.',
    publishedAt: '2026-07-11T10:00:00Z',
    tickers: ['NIFTY', 'PSU'],
  },
  {
    id: 's16',
    title: 'Globally, Apple supplier stocks slip on demand fears',
    url: 'https://example.com/apple',
    source: 'Zenith Wire',
    summary: 'Shares of contract manufacturers fell after cautious guidance from a major US tech hardware maker.',
    publishedAt: '2026-07-12T09:00:00Z',
    tickers: ['AAPL', 'TECH'],
  },
  {
    id: 's17',
    title: 'India’s June CPI eases to 4.8%, within RBI target band',
    url: 'https://example.com/cpi',
    source: 'Zenith Wire',
    summary: 'Retail inflation cooled on softer food prices, giving the central bank room to stay patient on rates.',
    publishedAt: '2026-07-12T13:00:00Z',
    tickers: ['RBI', 'INR', 'CPI'],
  },
  {
    id: 's18',
    title: 'FIIs net sellers of ₹4,200cr in financials this week',
    url: 'https://example.com/fii',
    source: 'Zenith Wire',
    summary: 'Foreign institutional investors trimmed exposure to banks and NBFCs, weighing on rate-sensitive sectors.',
    publishedAt: '2026-07-13T12:00:00Z',
    tickers: ['FII', 'NSE'],
  },
  {
    id: 's19',
    title: 'Gold hits record as haven demand builds',
    url: 'https://example.com/gold',
    source: 'Zenith Wire',
    summary: 'Bullion surged to an all-time high as investors hedged against currency weakness and geopolitical risk.',
    publishedAt: '2026-07-13T04:00:00Z',
    tickers: ['GOLD', 'USD'],
  },
  {
    id: 's20',
    title: 'Nvidia-backed AI data-center stocks lift US semis',
    url: 'https://example.com/nvda',
    source: 'Zenith Wire',
    summary: 'Semiconductor equities rallied on upbeat AI capex commentary, lifting broader tech after a weak start.',
    publishedAt: '2026-07-12T19:00:00Z',
    tickers: ['NVDA', 'TECH', 'AAPL'],
  },
]
