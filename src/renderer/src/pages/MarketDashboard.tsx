import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { ComposedChart, Line, Area, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import { useChatStore } from '@/state/useChatStore'


interface MarketQuote {
  symbol: string
  name: string
  price: number
  change: number
  changePercent: number
  marketCap?: number
  volume?: number
  exchange?: string
  currency?: string
}

interface CryptoQuote {
  id: string
  symbol: string
  name: string
  price: number
  change24h: number
  changePercent24h: number
  marketCap: number
  volume24h: number
}

interface ChartPoint {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

function sma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = []
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += values[i]
    if (i >= n) sum -= values[i - n]
    out.push(i >= n - 1 ? sum / n : null)
  }
  return out
}

function ema(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = []
  const k = 2 / (n + 1)
  let prev = values[0] ?? 0
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k)
    out.push(i >= n - 1 ? prev : null)
  }
  return out
}

function bollinger(values: number[], n: number, k: number): { upper: (number | null)[]; lower: (number | null)[]; mid: (number | null)[] } {
  const mid = sma(values, n)
  const upper: (number | null)[] = []
  const lower: (number | null)[] = []
  for (let i = 0; i < values.length; i++) {
    if (i >= n - 1 && mid[i] != null) {
      let variance = 0
      for (let j = i - n + 1; j <= i; j++) variance += (values[j] - (mid[i] as number)) ** 2
      const sd = Math.sqrt(variance / n)
      upper.push((mid[i] as number) + k * sd)
      lower.push((mid[i] as number) - k * sd)
    } else {
      upper.push(null)
      lower.push(null)
    }
  }
  return { upper, lower, mid }
}

const TIME_RANGES = [
  { label: '1D', range: '1d', interval: '5m' },
  { label: '5D', range: '5d', interval: '15m' },
  { label: '1M', range: '1mo', interval: '1d' },
  { label: '3M', range: '3mo', interval: '1d' },
  { label: '6M', range: '6mo', interval: '1d' },
  { label: '1Y', range: '1y', interval: '1d' },
  { label: '5Y', range: '5y', interval: '1wk' },
]

function getCurrencySymbol(currency?: string): string {
  if (!currency) return '$'
  const c = currency.toUpperCase()
  if (c === 'INR' || c === 'USDINR=X') return '₹'
  if (c === 'EUR' || c === 'EURUSD=X' || c === 'EURINR=X') return '€'
  if (c === 'GBP' || c === 'GBPUSD=X' || c === 'GBPINR=X') return '£'
  if (c === 'JPY' || c === 'USDJPY=X' || c === 'JPYINR=X') return '¥'
  return '$'
}

function formatPrice(price: number, currency?: string): string {
  if (price == null || isNaN(price)) return '--'
  const prefix = getCurrencySymbol(currency)
  if (Math.abs(price) >= 1e12) return `${prefix}${(price / 1e12).toFixed(2)}T`
  if (Math.abs(price) >= 1e9) return `${prefix}${(price / 1e9).toFixed(2)}B`
  if (Math.abs(price) >= 1e6) return `${prefix}${(price / 1e6).toFixed(2)}M`
  return `${prefix}${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function formatChange(change: number): string {
  const sign = change >= 0 ? '+' : ''
  return `${sign}${change.toFixed(2)}`
}

export default function MarketDashboard() {
  const setSelectedStock = useChatStore((s) => s.setSelectedStock)
  const [watchlist, setWatchlist] = useState<string[]>([])
  const [quotes, setQuotes] = useState<MarketQuote[]>([])
  const [currencies, setCurrencies] = useState<MarketQuote[]>([])
  const [crypto, setCrypto] = useState<CryptoQuote[]>([])
  const [selectedAsset, setSelectedAsset] = useState<string | null>(null)
  const [selectedQuote, setSelectedQuote] = useState<MarketQuote | null>(null)
  const [chartData, setChartData] = useState<ChartPoint[]>([])
  const [showSMA, setShowSMA] = useState(false)
  const [showEMA, setShowEMA] = useState(false)
  const [showBB, setShowBB] = useState(false)
  const [showVolume, setShowVolume] = useState(true)
  const [selectedRange, setSelectedRange] = useState('1mo')
  const [selectedInterval, setSelectedInterval] = useState('1d')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [aiResolving, setAiResolving] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<'indices' | 'crypto' | 'currencies' | 'watchlist'>('indices')
  const [aiSourced, setAiSourced] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>()
  const rangeRef = useRef({ range: selectedRange, interval: selectedInterval })

  // Keep ref in sync
  useEffect(() => {
    rangeRef.current = { range: selectedRange, interval: selectedInterval }
  }, [selectedRange, selectedInterval])

  useEffect(() => {
    loadDashboard()
    loadWatchlist()
  }, [])

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (!searchQuery.trim()) { setSearchResults([]); setSearchError(''); setAiResolving(false); setAiSourced(false); return }
    setIsSearching(true)
    setSearchError('')
    setAiSourced(false)
    debounceRef.current = setTimeout(async () => {
      const query = searchQuery.trim()
      try {
        // Step 1: Try Yahoo Finance search
        const results = await window.api.searchMarketSymbols(query)
        if (results.length > 0) {
          setSearchResults(results.slice(0, 10))
          setIsSearching(false)
          return
        }
        // Step 2: No Yahoo results — fallback to AI resolver
        setAiResolving(true)
        try {
          const aiResult = await window.api.aiSearchTickers(query)
          if (aiResult?.tickers?.length > 0) {
            const mapped = aiResult.tickers.map((t: any) => ({
              symbol: t.symbol || '',
              name: t.name || t.symbol || '',
              exchange: t.exchange || '',
              type: 'equity',
            }))
            setSearchResults(mapped.slice(0, 10))
            setAiSourced(true)
          } else {
            setSearchResults([])
            setSearchError(`No results found for "${query}"`)
          }
        } catch {
          setSearchResults([])
          setSearchError(`No results found for "${query}"`)
        }
        setAiResolving(false)
      } catch {
        setSearchResults([])
        setSearchError('Search failed')
      }
      setIsSearching(false)
    }, 500)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [searchQuery])

  const loadDashboard = async () => {
    setLoading(true)
    try {
      const [indices, cryptoData, currencyData] = await Promise.all([
        window.api.getMarketIndices(),
        window.api.getMarketCrypto(),
        window.api.getMarketCurrencies(),
      ])
      setQuotes(indices || [])
      setCrypto(cryptoData || [])
      setCurrencies(currencyData || [])
    } catch (e) { console.error(e) }
    setLoading(false)
  }

  const loadWatchlist = async () => {
    try {
      const saved = await window.api.getSetting('marketWatchlist')
      if (saved) {
        const parsed = JSON.parse(saved)
        // Clear old default watchlist that was shipped with the app
        const oldDefaults = ['^GSPC', '^DJI', '^IXIC', '^NSEI', '^BSESN', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'RELIANCE.NS', 'TCS.NS']
        const cleaned = parsed.filter((s: string) => !oldDefaults.includes(s))
        if (cleaned.length !== parsed.length) {
          await saveWatchlist(cleaned)
        } else {
          setWatchlist(parsed)
        }
      }
    } catch {}
  }

  const saveWatchlist = async (list: string[]) => {
    setWatchlist(list)
    await window.api.setSetting('marketWatchlist', JSON.stringify(list))
  }

  const selectAsset = useCallback(async (symbol: string, name: string) => {
    setSelectedAsset(symbol)
    // Try to get quote from existing data first
    const existing = [...quotes, ...currencies].find(q => q.symbol === symbol)
    if (existing) {
      setSelectedQuote(existing)
    } else {
      // Fetch quote for search results or unknown symbols
      try {
        const q = await window.api.getStockQuoteForSearch(symbol)
        if (q) setSelectedQuote(q)
        else setSelectedQuote({ symbol, name, price: 0, change: 0, changePercent: 0 })
      } catch {
        setSelectedQuote({ symbol, name, price: 0, change: 0, changePercent: 0 })
      }
    }
    // Fetch chart data using ref to avoid stale closure
    const { range, interval } = rangeRef.current
    try {
      const data = await window.api.getMarketChart(symbol, range, interval)
      setChartData(data || [])
    } catch { setChartData([]) }
  }, [quotes, currencies])

  const changeRange = async (range: string, interval: string) => {
    setSelectedRange(range)
    setSelectedInterval(interval)
    if (selectedAsset) {
      try {
        const data = await window.api.getMarketChart(selectedAsset, range, interval)
        setChartData(data || [])
      } catch {}
    }
  }

  const addToWatchlist = async (symbol: string) => {
    if (!watchlist.includes(symbol)) {
      const newList = [...watchlist, symbol]
      await saveWatchlist(newList)
    }
  }

  const removeFromWatchlist = async (symbol: string) => {
    const newList = watchlist.filter(s => s !== symbol)
    await saveWatchlist(newList)
  }

  const chartCurrency = selectedQuote?.currency

  const enhancedData = useMemo(() => {
    const closes = chartData.map((d) => d.close)
    const sma20 = showSMA ? sma(closes, 20) : null
    const ema50 = showEMA ? ema(closes, 50) : null
    const bb = showBB ? bollinger(closes, 20, 2) : null
    return chartData.map((d, i) => ({
      ...d,
      sma20: sma20 ? sma20[i] : undefined,
      ema50: ema50 ? ema50[i] : undefined,
      bbUpper: bb ? bb.upper[i] : undefined,
      bbLower: bb ? bb.lower[i] : undefined,
      bbMid: bb ? bb.mid[i] : undefined,
    }))
  }, [chartData, showSMA, showEMA, showBB])

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="font-display text-[22px] font-semibold text-ivory tracking-tight">Market Dashboard</h2>
          <span className="text-[12px] text-ash font-body">
            {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
          </span>
        </div>
      </div>

      {/* Search */}
      <div className="relative mb-6">
        <div className="flex items-center gap-2 bg-slate rounded-[8px] px-4 py-3 border border-hairline focus-within:border-brass transition-colors">
          <span className="material-symbols-outlined text-[18px] text-fog">search</span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by ticker or company name (e.g., RELIANCE, Apple, Tata Motors)..."
            className="bg-transparent border-none outline-none text-[14px] text-ivory placeholder:text-ash font-body w-full"
          />
          {isSearching && !aiResolving && <span className="text-[12px] text-brass">Searching...</span>}
          {aiResolving && <span className="text-[12px] text-brass">Resolving with AI...</span>}
        </div>
        {searchResults.length > 0 && (
          <div className="absolute top-full left-0 right-0 mt-1 bg-[#1a1a1a] border border-hairline rounded-[8px] shadow-2xl z-50 max-h-64 overflow-y-auto">
            {searchResults.map((r, i) => (
              <button
                key={i}
                onClick={() => { setSelectedStock({ symbol: r.symbol, name: r.name, assetType: r.type === 'INDEX' ? 'index' : r.type === 'CRYPTOCURRENCY' ? 'crypto' : r.type === 'CURRENCY' ? 'currency' : 'stock' }); setSearchQuery(''); setSearchResults([]) }}
                className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-white/[0.03] transition-colors text-left"
              >
                <div>
                  <span className="text-[13px] text-ivory font-mono font-medium">{r.symbol}</span>
                  <span className="text-[12px] text-ash ml-2">{r.name}</span>
                </div>
                <div className="flex items-center gap-2">
                  {aiSourced && (
                    <span className="text-[10px] text-gain bg-gain/10 px-1.5 py-0.5 rounded font-body" title="Symbol verified against Yahoo Finance">✓ Verified</span>
                  )}
                  <span className="text-[11px] text-fog bg-slate px-2 py-0.5 rounded">{r.exchange}</span>
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => { e.stopPropagation(); addToWatchlist(r.symbol) }}
                    className="text-ash hover:text-brass transition-colors cursor-pointer"
                    title="Add to watchlist"
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 16 }}>add_circle</span>
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
        {searchError && searchResults.length === 0 && !isSearching && (
          <div className="absolute top-full left-0 right-0 mt-1 bg-obsidian border border-hairline rounded-[8px] shadow-2xl z-50 p-4">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[16px] text-ash">info</span>
              <span className="text-[13px] text-ash">{searchError}</span>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-12 gap-5">
        {/* Left: Chart + Selected Asset */}
        <div className="col-span-8">
          {selectedAsset && selectedQuote ? (
            <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-[18px] text-ivory font-display font-semibold">{selectedQuote.name}</h3>
                  <span className="text-[12px] text-ash font-mono">{selectedQuote.symbol}</span>
                  <span className="text-[11px] text-fog font-body ml-2">
                    {new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                    {' · '}
                    {new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                  </span>
                </div>
                <div className="flex items-center gap-4">
                  <button
                    onClick={() => setSelectedStock({ symbol: selectedQuote.symbol, name: selectedQuote.name, assetType: selectedQuote.symbol.startsWith('^') ? 'index' : selectedQuote.symbol.endsWith('=X') ? 'currency' : 'stock' })}
                    className="text-[12px] text-brass hover:text-ivory transition-colors font-body flex items-center gap-1"
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 14 }}>open_in_new</span>
                    View Details
                  </button>
                  <div className="text-right">
                    <div className="text-[22px] text-ivory font-display font-bold tabular-nums">{formatPrice(selectedQuote.price, chartCurrency)}</div>
                    <div className={`text-[13px] font-body tabular-nums ${selectedQuote.change >= 0 ? 'text-gain' : 'text-loss'}`}>
                      {formatChange(selectedQuote.change)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Range buttons */}
              <div className="flex items-center gap-1 mb-4">
                {TIME_RANGES.map(r => (
                  <button
                    key={r.label}
                    onClick={() => changeRange(r.range, r.interval)}
                    className={`px-3 py-1.5 rounded text-[12px] font-body transition-colors ${
                      selectedRange === r.range ? 'bg-brass/20 text-brass border border-brass/30' : 'text-ash hover:text-ivory border border-transparent'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
                <div className="w-px h-5 bg-hairline mx-1" />
                {([
                  ['SMA 20', showSMA, setShowSMA],
                  ['EMA 50', showEMA, setShowEMA],
                  ['Boll', showBB, setShowBB],
                  ['Vol', showVolume, setShowVolume],
                ] as [string, boolean, (v: boolean) => void][]).map(([label, on, set]) => (
                  <button
                    key={label}
                    onClick={() => set(!on)}
                    className={`px-2.5 py-1.5 rounded text-[11px] font-body transition-colors ${
                      on ? 'bg-brass/20 text-brass border border-brass/30' : 'text-ash/70 hover:text-ivory border border-transparent'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Chart */}
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={enhancedData}
                    margin={{ top: 5, right: 5, left: 5, bottom: 5 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#222" vertical={false} />
                    <XAxis
                      dataKey="timestamp"
                      tickFormatter={(ts: number) => {
                        const dt = new Date(ts)
                        const isIntra = selectedRange === '1d' || selectedRange === '5d'
                        return isIntra
                          ? dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
                          : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                      }}
                      tick={{ fontSize: 10, fill: '#6b7280' }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={40}
                    />
                    <YAxis
                      yAxisId="price"
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 10, fill: '#6b7280' }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(v: number) => {
                        if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`
                        return v.toFixed(0)
                      }}
                      width={50}
                    />
                    <YAxis
                      yAxisId="vol"
                      orientation="right"
                      tick={false}
                      axisLine={false}
                      tickLine={false}
                      width={0}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null
                        const raw = payload.find((p) => p.dataKey === 'close') || payload[0]
                        if (!raw || raw.value == null) return null
                        const val = typeof raw.value === 'number' ? raw.value : Number(raw.value)
                        if (isNaN(val)) return null
                        const dataPoint = raw.payload as any
                        const ts = dataPoint?.timestamp
                        const dt = ts ? new Date(ts) : null
                        const isIntra = selectedRange === '1d' || selectedRange === '5d'
                        const dateStr = dt
                          ? isIntra
                            ? dt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                            : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                          : ''
                        const sym = getCurrencySymbol(chartCurrency)
                        const hi = dataPoint?.high
                        const lo = dataPoint?.low
                        const vol = dataPoint?.volume
                        return (
                          <div style={{ background: '#1a1a1a', border: '1px solid #444', borderRadius: 6, padding: '8px 12px', fontSize: 12, boxShadow: '0 4px 12px rgba(0,0,0,0.5)' }}>
                            <p style={{ color: '#9ca3af', marginBottom: 4 }}>{dateStr}</p>
                            <p style={{ color: '#fff', fontFamily: 'monospace', fontWeight: 600 }}>{sym}{val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                            {hi != null && lo != null && (
                              <p style={{ color: '#6b7280', fontFamily: 'monospace', marginTop: 2 }}>
                                H: {sym}{Number(hi).toFixed(2)} &nbsp; L: {sym}{Number(lo).toFixed(2)}
                              </p>
                            )}
                            {vol != null && (
                              <p style={{ color: '#6b7280', fontFamily: 'monospace', marginTop: 2 }}>Vol: {Number(vol).toLocaleString()}</p>
                            )}
                          </div>
                        )
                      }}
                    />
                    {showBB && (
                      <Area
                        yAxisId="price"
                        type="monotone"
                        dataKey="bbUpper"
                        stroke="none"
                        fill="#89ceff"
                        fillOpacity={0.06}
                        dot={false}
                        activeDot={false}
                        legendType="none"
                        isAnimationActive={false}
                      />
                    )}
                    {showBB && (
                      <Area
                        yAxisId="price"
                        type="monotone"
                        dataKey="bbLower"
                        stroke="none"
                        fill="#1a1a1a"
                        fillOpacity={1}
                        dot={false}
                        activeDot={false}
                        legendType="none"
                        isAnimationActive={false}
                      />
                    )}
                    {showEMA && (
                      <Line yAxisId="price" type="monotone" dataKey="ema50" stroke="#f59e0b" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                    )}
                    {showSMA && (
                      <Line yAxisId="price" type="monotone" dataKey="sma20" stroke="#8b5cf6" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                    )}
                    <Line
                      yAxisId="price"
                      type="monotone"
                      dataKey="close"
                      stroke={selectedQuote.change >= 0 ? '#22c55e' : '#ef4444'}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 5, fill: selectedQuote.change >= 0 ? '#22c55e' : '#ef4444', stroke: '#1a1a1a', strokeWidth: 2 }}
                    />
                    {showVolume && (
                      <Bar yAxisId="vol" dataKey="volume" fill="#3b4252" opacity={0.5} isAnimationActive={false} />
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>

              {!watchlist.includes(selectedAsset) && (
                <button
                  onClick={() => addToWatchlist(selectedAsset)}
                  className="mt-3 flex items-center gap-1.5 text-[12px] text-brass hover:text-ivory transition-colors"
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 14 }}>add_circle</span>
                  Add to Watchlist
                </button>
              )}
            </div>
          ) : (
            <div className="bg-obsidian border border-hairline rounded-[10px] p-8 mb-5 flex flex-col items-center justify-center h-80">
              <span className="material-symbols-outlined text-[40px] text-ash/30 mb-3">candlestick_chart</span>
              <p className="text-[14px] text-fog font-body">Search or select an asset to view its chart</p>
              <p className="text-[12px] text-ash font-body mt-1">Click any ticker below, or use AI Find to resolve company names</p>
            </div>
          )}

          {/* Tabs */}
          <div className="flex items-center gap-1 mb-4 border-b border-hairline pb-2">
            {(['indices', 'crypto', 'currencies', 'watchlist'] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`px-4 py-2 rounded-[6px] text-[13px] font-body transition-colors capitalize ${
                  activeTab === tab ? 'bg-brass/10 text-brass border border-brass/20' : 'text-ash hover:text-ivory'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {/* Indices */}
          {activeTab === 'indices' && (
            quotes.length === 0 ? (
              <div className="text-center py-8">
                <span className="material-symbols-outlined text-[32px] text-ash/30 mb-2 block">show_chart</span>
                <p className="text-[13px] text-ash">No indices available.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {quotes.map(q => (
                  <button
                    key={q.symbol}
                    onClick={() => setSelectedStock({ symbol: q.symbol, name: q.name, assetType: 'index' })}
                    className={`flex items-center justify-between px-4 py-3 rounded-[8px] transition-colors border ${
                      selectedAsset === q.symbol ? 'bg-brass/5 border-brass/20' : 'bg-obsidian/50 border-hairline hover:bg-white/[0.02]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-[13px] text-ivory font-mono font-medium w-20">{q.symbol.replace('^', '')}</span>
                      <span className="text-[12px] text-ash font-body">{q.name}</span>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="text-[13px] text-ivory font-mono tabular-nums">{formatPrice(q.price, q.currency)}</span>
                      <span className={`text-[12px] font-mono tabular-nums w-28 text-right ${q.change >= 0 ? 'text-gain' : 'text-loss'}`}>
                        {formatChange(q.change)}
                      </span>
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => { e.stopPropagation(); watchlist.includes(q.symbol) ? removeFromWatchlist(q.symbol) : addToWatchlist(q.symbol) }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); watchlist.includes(q.symbol) ? removeFromWatchlist(q.symbol) : addToWatchlist(q.symbol) } }}
                        className="text-ash hover:text-brass transition-colors"
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                          {watchlist.includes(q.symbol) ? 'bookmark' : 'bookmark_border'}
                        </span>
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )
          )}

          {/* Crypto */}
          {activeTab === 'crypto' && (
            <div className="grid grid-cols-1 gap-2">
              {crypto.map(c => (
                <button
                  key={c.id}
                  onClick={() => setSelectedStock({ symbol: c.id, name: c.name, assetType: 'crypto' })}
                  className={`flex items-center justify-between px-4 py-3 rounded-[8px] transition-colors border ${
                    selectedAsset === c.id ? 'bg-brass/5 border-brass/20' : 'bg-obsidian/50 border-hairline hover:bg-white/[0.02]'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="text-[13px] text-ivory font-mono font-medium w-12">{c.symbol}</span>
                    <span className="text-[12px] text-ash font-body">{c.name}</span>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-[13px] text-ivory font-mono tabular-nums">${c.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    <span className={`text-[12px] font-mono tabular-nums w-28 text-right ${c.changePercent24h >= 0 ? 'text-gain' : 'text-loss'}`}>
                      {c.changePercent24h >= 0 ? '+' : ''}{c.changePercent24h.toFixed(2)}%
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Currencies */}
          {activeTab === 'currencies' && (
            <div className="grid grid-cols-1 gap-2">
              {currencies.length === 0 ? (
                <div className="text-center py-8">
                  <span className="material-symbols-outlined text-[32px] text-ash/30 mb-2 block">currency_exchange</span>
                  <p className="text-[13px] text-ash">Loading currencies...</p>
                </div>
              ) : (
                currencies.map(q => (
                  <button
                    key={q.symbol}
                    onClick={() => setSelectedStock({ symbol: q.symbol, name: q.name, assetType: 'currency' })}
                    className={`flex items-center justify-between px-4 py-3 rounded-[8px] transition-colors border ${
                      selectedAsset === q.symbol ? 'bg-brass/5 border-brass/20' : 'bg-obsidian/50 border-hairline hover:bg-white/[0.02]'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-[13px] text-ivory font-mono font-medium w-20">{q.symbol.replace('=X', '')}</span>
                      <span className="text-[12px] text-ash font-body">{q.name}</span>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="text-[13px] text-ivory font-mono tabular-nums">{formatPrice(q.price, q.currency)}</span>
                      <span className={`text-[12px] font-mono tabular-nums w-28 text-right ${q.change >= 0 ? 'text-gain' : 'text-loss'}`}>
                        {formatChange(q.change)}
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}

          {/* Watchlist */}
          {activeTab === 'watchlist' && (
            <div className="grid grid-cols-1 gap-2">
              {watchlist.length === 0 ? (
                <div className="text-center py-8">
                  <span className="material-symbols-outlined text-[32px] text-ash/30 mb-2 block">bookmark_border</span>
                  <p className="text-[13px] text-ash">Your watchlist is empty.</p>
                  <p className="text-[12px] text-fog mt-1">Click the bookmark icon on any stock to add it here.</p>
                </div>
              ) : (
                watchlist.map(symbol => {
                  const q = [...quotes, ...currencies].find(q => q.symbol === symbol)
                  return (
                    <div key={symbol} className="flex items-center justify-between px-4 py-3 rounded-[8px] bg-obsidian/50 border border-hairline">
                      <button
                        onClick={() => setSelectedStock({ symbol, name: q?.name || symbol, assetType: symbol.startsWith('^') ? 'index' : symbol.endsWith('=X') ? 'currency' : 'stock' })}
                        className="flex items-center gap-3 flex-1 text-left"
                      >
                        <span className="text-[13px] text-ivory font-mono font-medium w-20">{symbol.replace('^', '').replace('=X', '')}</span>
                        <span className="text-[12px] text-ash font-body">{q?.name || symbol}</span>
                      </button>
                      <div className="flex items-center gap-4">
                        {q ? (
                          <>
                            <span className="text-[13px] text-ivory font-mono tabular-nums">{formatPrice(q.price, q.currency)}</span>
                            <span className={`text-[12px] font-mono tabular-nums w-28 text-right ${q.change >= 0 ? 'text-gain' : 'text-loss'}`}>
                              {formatChange(q.change)}
                            </span>
                          </>
                        ) : (
                          <span className="text-[12px] text-ash">Click to load</span>
                        )}
                        <button
                          onClick={() => removeFromWatchlist(symbol)}
                          className="text-ash hover:text-loss transition-colors"
                        >
                          <span className="material-symbols-outlined" style={{ fontSize: 16 }}>close</span>
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          )}
        </div>

        {/* Right sidebar */}
        <div className="col-span-4">
          <div className="bg-obsidian border border-hairline rounded-[10px] p-4">
            <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Market Movers</h3>
            {quotes.length > 0 ? (
              <div className="space-y-2">
                {[...quotes].sort((a, b) => b.changePercent - a.changePercent).slice(0, 5).map(q => (
                  <button
                    key={q.symbol}
                    onClick={() => setSelectedStock({ symbol: q.symbol, name: q.name, assetType: 'index' })}
                    className="w-full flex items-center justify-between py-1.5 hover:bg-white/[0.02] rounded px-2 transition-colors"
                  >
                    <span className="text-[12px] text-ivory font-mono">{q.symbol.replace('^', '')}</span>
                    <span className={`text-[12px] font-mono ${q.changePercent >= 0 ? 'text-gain' : 'text-loss'}`}>
                      {q.change >= 0 ? '+' : ''}{q.change.toFixed(2)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[12px] text-ash">Loading...</p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
