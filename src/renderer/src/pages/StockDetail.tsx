import { useState, useEffect } from 'react'
import { ComposedChart, Area, Line, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import { useChatStore } from '@/state/useChatStore'
import { getCurrencySymbol } from '@/utils/currency'


const TIME_RANGES = [
  { label: '1D', range: '1d', interval: '5m', coinDays: 1 },
  { label: '5D', range: '5d', interval: '15m', coinDays: 7 },
  { label: '1M', range: '1mo', interval: '1d', coinDays: 30 },
  { label: '6M', range: '6mo', interval: '1d', coinDays: 180 },
  { label: 'YTD', range: 'ytd', interval: '1d', coinDays: Math.max(1, Math.ceil((Date.now() - new Date(new Date().getFullYear(), 0, 1).getTime()) / 86400000)) },
  { label: '1Y', range: '1y', interval: '1d', coinDays: 365 },
  { label: '5Y', range: '5y', interval: '1wk', coinDays: 1825 },
  { label: 'Max', range: 'max', interval: '1mo', coinDays: 3650 },
]

const RANGE_CAPTIONS: Record<string, string> = {
  '1d': 'today',
  '5d': 'past 5 days',
  '1mo': 'past month',
  '6mo': 'past 6 months',
  ytd: 'year to date',
  '1y': 'past year',
  '5y': 'past 5 years',
  max: 'all time',
}

function fmt(val?: number, decimals = 2): string {
  if (val == null || isNaN(val)) return '—'
  return val.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function fmtPct(val?: number): string {
  if (val == null || isNaN(val)) return '—'
  return (val * 100).toFixed(1) + '%'
}

function fmtBig(val?: number, sym = '$'): string {
  if (val == null || isNaN(val)) return '—'
  if (Math.abs(val) >= 1e12) return sym + (val / 1e12).toFixed(2) + 'T'
  if (Math.abs(val) >= 1e9) return sym + (val / 1e9).toFixed(2) + 'B'
  if (Math.abs(val) >= 1e6) return sym + (val / 1e6).toFixed(2) + 'M'
  return sym + val.toLocaleString('en-US', { maximumFractionDigits: 0 })
}



interface StockData {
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
  profitMargin?: number
  returnOnEquity?: number
  returnOnAssets?: number
  revenue?: number
  netIncome?: number
  sharesOutstanding?: number
  debtToEquity?: number
  currentRatio?: number
  quickRatio?: number
  grossMargin?: number
  operatingMargin?: number
  sector?: string
  industry?: string
}

interface CoinData {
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

interface NewsItem {
  title: string
  link: string
  publisher: string
  publishedAt: string
  thumbnail?: string
  publishedTimestamp?: number
}

interface ChartPoint {
  timestamp: number
  close?: number
  price?: number
  open?: number
  high?: number
  low?: number
  volume?: number
}

export default function StockDetail() {
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const setSelectedStock = useChatStore((s) => s.setSelectedStock)
  const selectedStock = useChatStore((s) => s.selectedStock)

  const [stockData, setStockData] = useState<StockData | null>(null)
  const [coinData, setCoinData] = useState<CoinData | null>(null)
  const [news, setNews] = useState<NewsItem[]>([])
  const [chartData, setChartData] = useState<ChartPoint[]>([])
  const [selectedRange, setSelectedRange] = useState('1mo')
  const [selectedInterval, setSelectedInterval] = useState('1d')
  const [selectedCoinDays, setSelectedCoinDays] = useState(30)
  const [loading, setLoading] = useState(true)
  const [verifying, setVerifying] = useState(false)
  const [enhanced, setEnhanced] = useState<any>(null)


  const symbol = selectedStock?.symbol
  const name = selectedStock?.name
  const assetType = selectedStock?.assetType || 'stock'
  const isCrypto = assetType === 'crypto'
  const isStock = assetType === 'stock'

  const price = isCrypto ? coinData?.price : stockData?.price
  const change = isCrypto ? coinData?.change24h : stockData?.change
  const changePercent = isCrypto ? coinData?.changePercent24h : stockData?.changePercent
  const displaySym = isCrypto ? '$' : getCurrencySymbol(stockData?.currency)
  const chartVals = chartData.map((d: any) => Number(isCrypto ? d.price : d.close)).filter((v: number) => Number.isFinite(v))
  const priceDomain: [number, number] = (() => {
    if (!chartVals.length) return [0, 100]
    const min = Math.min(...chartVals)
    const max = Math.max(...chartVals)
    const pad = (max - min) * 0.06 || Math.abs(max) * 0.01 || 1
    return [min - pad, max + pad]
  })()
  const periodStats = (() => {
    // 1D mirrors Google: quote day change vs previous close.
    if (selectedRange === '1d' && change != null && changePercent != null) {
      return { points: change, pct: changePercent }
    }
    if (!chartVals.length) return null
    const firstPt: any = chartData.find((d: any) => Number.isFinite(Number(isCrypto ? d.price : d.close)))
    const base = Number(firstPt?.prevClose ?? firstPt?.open ?? (isCrypto ? firstPt?.price : firstPt?.close))
    const last = chartVals[chartVals.length - 1]
    if (!base) return null
    return { points: last - base, pct: (last / base - 1) * 100 }
  })()
  const periodColor = periodStats ? (periodStats.pct >= 0 ? '#22c55e' : '#ef4444') : (change != null && change >= 0 ? '#22c55e' : '#ef4444')

  useEffect(() => {
    if (!symbol) return
    setLoading(true)
    setStockData(null)
    setCoinData(null)
    setChartData([])
    setNews([])

    if (isCrypto) {
      Promise.all([
        window.api.getCoinDetail(symbol),
        window.api.getCoinChart(symbol, 30),
        window.api.getStockNews(symbol, name || undefined),
      ]).then(([coin, chart, newsData]) => {
        setCoinData(coin)
        const points = (chart || []).map((p: any) => ({
          timestamp: p.timestamp,
          price: p.price,
          volume: p.volume,
        }))
        setChartData(points)
        setNews(newsData || [])
        setLoading(false)
      }).catch(() => setLoading(false))
    } else {
      Promise.all([
        window.api.getStockDetail(symbol),
        window.api.getStockNews(symbol, name || undefined),
        window.api.getMarketChart(symbol, '1mo', '1d'),
      ]).then(async ([detail, newsData, chart]) => {
        setStockData(detail)
        setNews(newsData || [])
        setChartData(chart || [])
        setLoading(false)
        // Trigger AI verification and gap-fill asynchronously
        setVerifying(true)
        try {
          const enh = await window.api.getStockDetailEnhanced(symbol)
          if (enh && enh.detail) {
            setStockData(prev => ({ ...prev, ...enh.detail }))
            setEnhanced(enh)
          }
        } catch {}
        setVerifying(false)
      }).catch(() => setLoading(false))
    }
  }, [symbol, isCrypto])

  const changeRange = async (range: string, interval: string, coinDays: number) => {
    setSelectedRange(range)
    setSelectedInterval(interval)
    setSelectedCoinDays(coinDays)
    if (!symbol) return
    try {
      if (isCrypto) {
        const data = await window.api.getCoinChart(symbol, coinDays)
        setChartData((data || []).map((p: any) => ({ timestamp: p.timestamp, price: p.price, volume: p.volume })))
      } else {
        const data = await window.api.getMarketChart(symbol, range, interval)
        setChartData(data || [])
      }
    } catch {}
  }

  const handleBack = () => {
    setSelectedStock(null)
    setCurrentPage('market')
  }

  if (!symbol) {
    return (
      <div className="max-w-5xl mx-auto text-center py-16">
        <p className="text-fog text-[14px]">No asset selected.</p>
        <button onClick={handleBack} className="mt-4 text-brass text-[13px] hover:underline">Go back to Market</button>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto text-center py-16">
        <div className="w-8 h-8 border-2 border-brass/30 border-t-brass rounded-full animate-spin mx-auto mb-4" />
        <p className="text-fog text-[13px]">Loading {symbol}...</p>
      </div>
    )
  }

  return (
    <div className="max-w-5xl mx-auto">
      {/* Back button */}
      <button
        onClick={handleBack}
        className="flex items-center gap-2 text-[13px] text-ash hover:text-ivory transition-colors mb-5"
      >
        <span className="material-symbols-outlined" style={{ fontSize: 18 }}>arrow_back</span>
        Back to Market
      </button>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <h2 className="font-display text-[24px] font-bold text-ivory tracking-tight">{name || symbol}</h2>
           <div className="flex items-center gap-3 mt-1">
             <span className="text-[13px] text-ash font-mono">{isCrypto ? coinData?.symbol || symbol : symbol}</span>
             {stockData?.exchange && <span className="text-[11px] text-fog bg-slate px-2 py-0.5 rounded">{stockData.exchange}</span>}
             {stockData?.sector && <span className="text-[11px] text-fog bg-slate px-2 py-0.5 rounded">{stockData.sector}</span>}
             {isCrypto && <span className="text-[11px] text-fog bg-slate px-2 py-0.5 rounded">Crypto</span>}
             {assetType === 'index' && <span className="text-[11px] text-fog bg-slate px-2 py-0.5 rounded">Index</span>}
              {assetType === 'currency' && <span className="text-[11px] text-fog bg-slate px-2 py-0.5 rounded">Currency</span>}
            </div>
        </div>
        <div className="text-right">
          <div className="text-[28px] text-ivory font-display font-bold tabular-nums">{displaySym}{fmt(price)}</div>
          <div className={`text-[14px] font-body tabular-nums ${periodStats ? (periodStats.pct >= 0 ? 'text-gain' : 'text-loss') : (change != null && change >= 0 ? 'text-gain' : 'text-loss')}`}>
            {periodStats ? (periodStats.points >= 0 ? '+' : '') + fmt(periodStats.points) + ' (' + (periodStats.pct >= 0 ? '+' : '') + fmt(periodStats.pct) + '%)' + (RANGE_CAPTIONS[selectedRange] ? ' · ' + RANGE_CAPTIONS[selectedRange] : '') : (change != null && change >= 0 ? '+' : '') + fmt(change) + ' (' + (changePercent != null && changePercent >= 0 ? '+' : '') + fmt(changePercent) + '%)'}
          </div>
        </div>
      </div>

      {/* Chart */}
      <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5">
        <div className="flex items-center gap-1 mb-4">
          {TIME_RANGES.map(r => (
            <button
              key={r.label}
              onClick={() => changeRange(r.range, r.interval, r.coinDays)}
              className={`px-3 py-1.5 rounded text-[12px] font-body transition-colors ${
                isCrypto
                  ? selectedCoinDays === r.coinDays ? 'bg-brass/20 text-brass border border-brass/30' : 'text-ash hover:text-ivory border border-transparent'
                  : selectedRange === r.range ? 'bg-brass/20 text-brass border border-brass/30' : 'text-ash hover:text-ivory border border-transparent'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="h-72">
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 5, right: 5, left: 5, bottom: 5 }}>
                <defs>
                  <linearGradient id="sdPriceFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={periodColor} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={periodColor} stopOpacity={0} />
                  </linearGradient>
                </defs>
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
                  minTickGap={60} tickMargin={10}
                />
                <YAxis
                  domain={priceDomain}
                  tickCount={5}
                  tick={{ fontSize: 10, fill: '#6b7280' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) => v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 })}
                  width={56}
                />
                <Tooltip
                  cursor={{ stroke: '#525252', strokeDasharray: '4 4' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null
                    const raw = payload[0]
                    if (!raw || raw.value == null) return null
                    const val = typeof raw.value === 'number' ? raw.value : Number(raw.value)
                    if (isNaN(val)) return null
                    const dp = raw.payload as any
                    const dt = dp?.timestamp ? new Date(dp.timestamp) : null
                    const isIntra = selectedRange === '1d' || selectedRange === '5d'
                    const dateStr = dt
                      ? isIntra
                        ? dt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                        : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                      : ''
                    return (
                      <div style={{ background: '#1a1a1a', border: '1px solid #444', borderRadius: 6, padding: '8px 12px', fontSize: 12, boxShadow: '0 4px 12px rgba(0,0,0,0.5)' }}>
                        <p style={{ color: '#9ca3af', marginBottom: 4 }}>{dateStr}</p>
                        <p style={{ color: '#fff', fontFamily: 'monospace', fontWeight: 600 }}>{displaySym}{val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                      </div>
                    )
                  }}
                />
                <Area
                  type="linear"
                  dataKey={isCrypto ? 'price' : 'close'}
                  stroke={periodColor}
                  strokeWidth={2}
                  fill="url(#sdPriceFill)"
                  fillOpacity={1}
                  dot={false}
                  isAnimationActive={false}
                  activeDot={{ r: 5, fill: periodColor, stroke: '#1a1a1a', strokeWidth: 2 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center">
              <p className="text-[13px] text-ash">No chart data available</p>
            </div>
          )}
        </div>
      </div>

      {/* === CRYPTO-SPECIFIC === */}
      {isCrypto && coinData && (
        <>
          {/* Crypto quick stats */}
          <div className="grid grid-cols-3 gap-4 mb-5">
            <div className="bg-obsidian border border-hairline rounded-[10px] p-4">
              <p className="text-[11px] text-fog font-body uppercase tracking-wider mb-1">Market Cap</p>
              <p className="text-[15px] text-ivory font-mono tabular-nums">{fmtBig(coinData.marketCap)}</p>
            </div>
            <div className="bg-obsidian border border-hairline rounded-[10px] p-4">
              <p className="text-[11px] text-fog font-body uppercase tracking-wider mb-1">24h Volume</p>
              <p className="text-[15px] text-ivory font-mono tabular-nums">{fmtBig(coinData.volume24h)}</p>
            </div>
            <div className="bg-obsidian border border-hairline rounded-[10px] p-4">
              <p className="text-[11px] text-fog font-body uppercase tracking-wider mb-1">24h High / Low</p>
              <p className="text-[15px] text-ivory font-mono tabular-nums">${fmt(coinData.high24h)} / ${fmt(coinData.low24h)}</p>
            </div>
          </div>

          {/* Crypto detailed */}
          <div className="grid grid-cols-2 gap-4 mb-5">
            <div className="bg-obsidian border border-hairline rounded-[10px] p-5">
              <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-4">Price Data</h3>
              <div className="space-y-3">
                {[
                  ['24h Change', coinData.change24h != null ? `${coinData.change24h >= 0 ? '+' : ''}$${fmt(coinData.change24h)} (${coinData.changePercent24h >= 0 ? '+' : ''}${coinData.changePercent24h?.toFixed(2)}%)` : '—', coinData.change24h >= 0 ? 'text-gain' : 'text-loss'],
                  ['7d Change', coinData.priceChange7d != null ? `${coinData.priceChange7d >= 0 ? '+' : ''}${coinData.priceChange7d?.toFixed(2)}%` : '—', coinData.priceChange7d != null ? (coinData.priceChange7d >= 0 ? 'text-gain' : 'text-loss') : ''],
                  ['30d Change', coinData.priceChange30d != null ? `${coinData.priceChange30d >= 0 ? '+' : ''}${coinData.priceChange30d?.toFixed(2)}%` : '—', coinData.priceChange30d != null ? (coinData.priceChange30d >= 0 ? 'text-gain' : 'text-loss') : ''],
                  ['1y Change', coinData.priceChange1y != null ? `${coinData.priceChange1y >= 0 ? '+' : ''}${coinData.priceChange1y?.toFixed(2)}%` : '—', coinData.priceChange1y != null ? (coinData.priceChange1y >= 0 ? 'text-gain' : 'text-loss') : ''],
                  ['All-Time High', coinData.ath != null ? `$${fmt(coinData.ath)}` : '—', ''],
                  ['ATH Date', coinData.athDate || '—', ''],
                  ['From ATH', coinData.athChangePercent != null ? `${coinData.athChangePercent?.toFixed(2)}%` : '—', ''],
                ].map(([label, value, color]) => (
                  <div key={label} className="flex justify-between items-center">
                    <span className="text-[12px] text-fog font-body">{label}</span>
                    <span className={`text-[12px] font-mono tabular-nums ${color || 'text-ivory'}`}>{value}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-obsidian border border-hairline rounded-[10px] p-5">
              <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-4">Supply</h3>
              <div className="space-y-3">
                {[
                  ['Circulating', coinData.circulatingSupply != null ? coinData.circulatingSupply.toLocaleString() : '—'],
                  ['Total', coinData.totalSupply != null ? coinData.totalSupply.toLocaleString() : '—'],
                  ['Max', coinData.maxSupply != null ? coinData.maxSupply.toLocaleString() : '—'],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between items-center">
                    <span className="text-[12px] text-fog font-body">{label}</span>
                    <span className="text-[12px] text-ivory font-mono tabular-nums">{value}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* === STOCK-SPECIFIC === */}
      {isStock && stockData && (
        <>
          {/* Waiting state — resolve every ratio before showing the panel */}
          {verifying && !enhanced && (
            <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5 flex items-center gap-3">
              <span className="material-symbols-outlined text-[18px] text-brass animate-spin">sync</span>
               <p className="text-[13px] text-ivory font-body">Resolving all financial ratios…</p>
            </div>
          )}

          {/* AI verification summary */}
          {enhanced && (
            <div className="bg-obsidian border border-hairline rounded-[10px] p-4 mb-5 flex items-center gap-3">
              <span className="material-symbols-outlined text-[18px] text-gain">verified</span>
              <div className="flex-1">
                <p className="text-[13px] text-ivory font-body">
                  {enhanced.verification || 'All key financial ratios populated.'}
                </p>
                <p className="text-[11px] text-fog font-body mt-0.5">
                  {enhanced.present} of {enhanced.totalExpected} key ratios populated
                </p>
              </div>
            </div>
          )}

          {/* Key Financial Ratios — rendered dynamically from all sources */}
          {enhanced?.ratios && enhanced.ratios.length > 0 && (
            <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5">
              <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-4">Key Financial Ratios</h3>
              <div className="grid grid-cols-2 gap-x-8 gap-y-3">
                {enhanced.ratios
                  .filter((r: any) => r.kind === 'ratio' || r.kind === 'percent' || r.kind === 'currency')
                  .map((r: any) => {
                    const val =
                      r.value == null ? '—'
                        : r.kind === 'percent' ? (r.value * 100).toFixed(1) + '%'
                        : r.kind === 'currency' ? displaySym + r.value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                        : r.value.toFixed(2)
                    return (
                      <div key={r.field} className="flex justify-between items-center">
                        <span className="text-[12px] text-fog font-body">{r.label}</span>
                        <span className="text-[12px] text-ivory font-mono tabular-nums">{val}</span>
                      </div>
                    )
                  })}
              </div>
            </div>
          )}

          {/* Size & Volume */}
          <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5">
            <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-4">Size &amp; Volume</h3>
            <div className="grid grid-cols-2 gap-x-8 gap-y-3">
              {([
                ['Market Cap', fmtBig(stockData.marketCap, displaySym)],
                ['Revenue', fmtBig(stockData.revenue, displaySym)],
                ['Net Income', fmtBig(stockData.netIncome, displaySym)],
                ['Shares Out', stockData.sharesOutstanding != null ? stockData.sharesOutstanding.toLocaleString() : '—'],
                ['Volume', stockData.volume != null ? stockData.volume.toLocaleString() : '—'],
                ['Avg Volume', stockData.avgVolume != null ? stockData.avgVolume.toLocaleString() : '—'],
                ['52W High', stockData.high52Week != null ? displaySym + fmt(stockData.high52Week) : '—'],
                ['52W Low', stockData.low52Week != null ? displaySym + fmt(stockData.low52Week) : '—'],
              ] as [string, string][]).map(([label, value]) => (
                <div key={label} className="flex justify-between items-center">
                  <span className="text-[12px] text-fog font-body">{label}</span>
                  <span className="text-[12px] text-ivory font-mono tabular-nums">{value}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Price Data */}
          <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5">
            <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-4">Price Data</h3>
            <div className="grid grid-cols-2 gap-x-8 gap-y-3">
              {([
                ['Open', stockData.open != null ? displaySym + fmt(stockData.open) : '—'],
                ['Previous Close', stockData.previousClose != null ? displaySym + fmt(stockData.previousClose) : '—'],
                ['Day High', stockData.dayHigh != null ? displaySym + fmt(stockData.dayHigh) : '—'],
                ['Day Low', stockData.dayLow != null ? displaySym + fmt(stockData.dayLow) : '—'],
              ] as [string, string][]).map(([label, value]) => (
                <div key={label} className="flex justify-between items-center">
                  <span className="text-[12px] text-fog font-body">{label}</span>
                  <span className="text-[12px] text-ivory font-mono tabular-nums">{value}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* === INDEX / CURRENCY — price data only === */}
      {(assetType === 'index' || assetType === 'currency') && stockData && (
        <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5">
          <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-4">Price Data</h3>
          <div className="grid grid-cols-3 gap-4">
            {[
              ['Open', stockData.open != null ? displaySym + fmt(stockData.open) : '—'],
              ['Previous Close', stockData.previousClose != null ? displaySym + fmt(stockData.previousClose) : '—'],
              ['Day High', stockData.dayHigh != null ? displaySym + fmt(stockData.dayHigh) : '—'],
              ['Day Low', stockData.dayLow != null ? displaySym + fmt(stockData.dayLow) : '—'],
              ['52W High', stockData.high52Week != null ? displaySym + fmt(stockData.high52Week) : '—'],
              ['52W Low', stockData.low52Week != null ? displaySym + fmt(stockData.low52Week) : '—'],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between items-center">
                <span className="text-[12px] text-fog font-body">{label}</span>
                <span className="text-[12px] text-ivory font-mono tabular-nums">{value}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Company Info — stock only */}
      {isStock && stockData?.industry && (
        <div className="bg-obsidian border border-hairline rounded-[10px] p-5 mb-5">
          <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Company Info</h3>
          <div className="flex items-center gap-4">
            <div>
              <span className="text-[11px] text-fog font-body">Sector</span>
              <p className="text-[13px] text-ivory font-body">{stockData.sector || '—'}</p>
            </div>
            <div>
              <span className="text-[11px] text-fog font-body">Industry</span>
              <p className="text-[13px] text-ivory font-body">{stockData.industry}</p>
            </div>
          </div>
        </div>
      )}

      {/* Latest News — for all asset types */}
      {news.length > 0 && (
        <div className="bg-obsidian border border-hairline rounded-[10px] p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-[13px] text-ash font-body uppercase tracking-wider">Latest News</h3>
            <span className="text-[11px] text-fog font-body">
              {news.length} articles · Updated {new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </span>
          </div>
          <div className="space-y-3">
            {news.map((item, i) => {
              // Calculate freshness
              const now = Date.now()
              const newsTime = item.publishedTimestamp ? item.publishedTimestamp * 1000 : 0
              const hoursAgo = newsTime ? Math.floor((now - newsTime) / (1000 * 60 * 60)) : null
              const freshness = hoursAgo === null ? null : hoursAgo < 1 ? 'Just now' : hoursAgo < 24 ? `${hoursAgo}h ago` : `${Math.floor(hoursAgo / 24)}d ago`
              const isFresh = hoursAgo !== null && hoursAgo < 24

              return (
                <a
                  key={i}
                  href={item.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block p-3 rounded-[6px] hover:bg-white/[0.03] transition-colors border border-transparent hover:border-hairline"
                >
                  <div className="flex items-start gap-3">
                    {item.thumbnail && (
                      <img src={item.thumbnail} alt="" className="w-16 h-12 object-cover rounded flex-shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] text-ivory font-body leading-snug line-clamp-2">{item.title}</p>
                      <div className="flex items-center gap-2 mt-1.5">
                        <span className="text-[11px] text-brass font-body">{item.publisher}</span>
                        <span className="text-[11px] text-ash">·</span>
                        <span className="text-[11px] text-ash font-body">{item.publishedAt}</span>
                        {freshness && (
                          <>
                            <span className="text-[11px] text-ash">·</span>
                            <span className={`text-[11px] font-body ${isFresh ? 'text-gain' : 'text-ash'}`}>{freshness}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </a>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
