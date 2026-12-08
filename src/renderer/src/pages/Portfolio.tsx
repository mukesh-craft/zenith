import { useState, useEffect, useCallback, useRef } from 'react'
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, AreaChart, Area, XAxis, YAxis, CartesianGrid } from 'recharts'
import { useChatStore } from '@/state/useChatStore'
import { cacheGetStale, cacheSet, cacheInvalidate } from '@/utils/pageCache'
import { getCurrencySymbol } from '@/utils/currency'


interface EnrichedHolding {
  id: string
  ticker: string
  asset_type: string
  quantity: number
  avg_buy_price: number
  currency: string
  current_price: number
  market_value: number
  unrealized_pnl: number
  pnl_percent: number
  day_change: number
  day_change_percent: number
}

function fmt(val?: number, decimals = 2): string {
  if (val == null || isNaN(val)) return '—'
  return val.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

const PIE_COLORS = ['#3CD1C6', '#2a9d8f', '#57c4ad', '#1f7a6d', '#7dd3c8', '#14655a', '#a7e8e0', '#0d4f45']

export default function Portfolio() {
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const [holdings, setHoldings] = useState<EnrichedHolding[]>([])
  const [loading, setLoading] = useState(true)
  const [showAddForm, setShowAddForm] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [importText, setImportText] = useState('')
  const [importResult, setImportResult] = useState<any>(null)
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null)
  const [brokerSyncing, setBrokerSyncing] = useState(false)
  const [brokerSyncError, setBrokerSyncError] = useState('')
  const [baseCurrency, setBaseCurrency] = useState('INR')
  const [exchangeRates, setExchangeRates] = useState<Record<string, number>>({})
  const [resolving, setResolving] = useState(false)

  // Add form state
  const [newTicker, setNewTicker] = useState('')
  const [newType, setNewType] = useState('stock')
  const [newQty, setNewQty] = useState('')
  const [newPrice, setNewPrice] = useState('')
  const [newCurrency, setNewCurrency] = useState('USD')

  const refreshRef = useRef<ReturnType<typeof setInterval>>()
  const tickerDebounceRef = useRef<ReturnType<typeof setTimeout>>()
  const [resolvedInfo, setResolvedInfo] = useState<{ symbol: string; name: string; price: number; currency: string; assetType: string } | null>(null)

  // Auto-resolve ticker when user types (debounced) — Yahoo search, ranked by best match
  useEffect(() => {
    if (tickerDebounceRef.current) clearTimeout(tickerDebounceRef.current)
    if (!newTicker.trim() || newTicker.trim().length < 2) {
      setResolvedInfo(null)
      return
    }
    let cancelled = false
    tickerDebounceRef.current = setTimeout(async () => {
      try {
        const resolved = await window.api.resolveAsset(newTicker.trim())
        if (cancelled) return
        if (resolved && resolved.price > 0) {
          setResolvedInfo(resolved)
          setNewPrice(String(resolved.price))
          setNewCurrency(resolved.currency || 'USD')
          setNewType(resolved.assetType || 'stock')
        } else {
          setResolvedInfo(null)
        }
      } catch {
        if (!cancelled) setResolvedInfo(null)
      }
    }, 800)
    return () => { cancelled = true; if (tickerDebounceRef.current) clearTimeout(tickerDebounceRef.current) }
  }, [newTicker])

  const loadHoldings = useCallback(async (force = false) => {
    try {
      const cached = cacheGetStale<EnrichedHolding[]>('portfolio-holdings')
      if (cached && !force) {
        setHoldings(cached.data)
        setLoading(false)
        if (cached.ageMs < 30_000) return
      }
      // Rates and holdings are independent — fetch together, then prices.
      const [rates, raw] = await Promise.all([
        window.api.getExchangeRates(baseCurrency),
        window.api.getHoldings(),
      ])
      setExchangeRates(rates || {})

      if (!raw || raw.length === 0) {
        setHoldings([])
        cacheSet('portfolio-holdings', [])
        setLoading(false)
        setLastRefresh(new Date())
        return
      }

      // Fetch live prices
      const tickers = raw.map((h: any) => ({ ticker: h.ticker, assetType: h.asset_type }))
      const prices = await window.api.fetchPrices(tickers)

      // Enrich holdings with live data
      const enriched: EnrichedHolding[] = raw.map((h: any) => {
        const priceData = prices?.get?.(h.ticker) || prices?.[h.ticker] || {}
        const currentPrice = priceData.price || 0
        const dayChange = priceData.dayChange || 0
        const dayChangePercent = priceData.dayChangePercent || 0
        const currency = priceData.currency || h.currency || 'USD'
        const marketValue = currentPrice * h.quantity
        const costBasis = h.avg_buy_price * h.quantity
        const unrealizedPnl = marketValue - costBasis
        const pnlPercent = costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0

        return {
          id: h.id,
          ticker: h.ticker,
          asset_type: h.asset_type,
          quantity: h.quantity,
          avg_buy_price: h.avg_buy_price,
          currency,
          current_price: currentPrice,
          market_value: marketValue,
          unrealized_pnl: unrealizedPnl,
          pnl_percent: pnlPercent,
          day_change: dayChange * h.quantity,
          day_change_percent: dayChangePercent,
        }
      })

      setHoldings(enriched)
      cacheSet('portfolio-holdings', enriched)
      setLastRefresh(new Date())
    } catch (e) { console.error(e) }
    setLoading(false)
  }, [baseCurrency])

  // Initial load + auto-refresh every 60s
  useEffect(() => {
    loadHoldings()
    refreshRef.current = setInterval(() => { if ((useChatStore.getState() as any).currentPage === 'portfolio') loadHoldings() }, 60_000)
    return () => { if (refreshRef.current) clearInterval(refreshRef.current) }
  }, [loadHoldings])

  const handleAdd = async () => {
    if (!newTicker.trim() || !newQty) return
    const qty = parseFloat(newQty)
    if (isNaN(qty) || qty <= 0) return

    setResolving(true)
    try {
      let symbol: string
      let price: number
      let currency: string
      let assetType: string

      if (resolvedInfo) {
        symbol = resolvedInfo.symbol
        price = resolvedInfo.price
        currency = resolvedInfo.currency || 'USD'
        assetType = resolvedInfo.assetType || 'stock'
      } else {
        const resolved = await window.api.resolveAsset(newTicker.trim())
        if (!resolved) {
          alert(`Could not find "${newTicker}". Please try a different name or ticker.`)
          setResolving(false)
          return
        }
        symbol = resolved.symbol
        price = resolved.price || 0
        currency = resolved.currency || 'USD'
        assetType = resolved.assetType || 'stock'
      }

      await window.api.addHolding(symbol, assetType, qty, price, currency)
      setNewTicker(''); setNewQty(''); setNewPrice(''); setResolvedInfo(null)
      loadHoldings(true)
    } catch (e) {
      console.error(e)
      alert('Failed to add holding. Please try again.')
    }
    setResolving(false)
  }

  const handleRemove = async (id: string) => {
    try {
      cacheInvalidate('portfolio-holdings')
      await window.api.removeHolding(id)
      await loadHoldings(true)
    } catch (e) {
      console.error(e)
      alert('Failed to remove holding. Please try again.')
    }
  }

  const handleImport = async () => {
    if (!importText.trim()) return
    const result = await window.api.importCsv(importText)
    setImportResult(result)
    if (result?.imported > 0) {
      cacheInvalidate('portfolio-holdings')
      loadHoldings(true)
    }
  }

  const handleFileImport = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.csv,.tsv,.txt'
    input.onchange = (e: any) => {
      const file = e.target.files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = (ev) => {
        setImportText(ev.target?.result as string)
      }
      reader.readAsText(file)
    }
    input.click()
  }

  // Convert value from one currency to base currency
  const convertToBase = (value: number, fromCurrency: string): number => {
    if (!value || value === 0) return 0
    if (fromCurrency === baseCurrency) return value
    const fromRate = exchangeRates[fromCurrency]
    const toRate = exchangeRates[baseCurrency]
    if (fromRate && toRate && fromRate > 0) {
      return value * (toRate / fromRate)
    }
    if (fromRate && fromRate > 0) return value / fromRate
    return value
  }

  // Summary calculations — convert all to base currency
  const totalValue = holdings.reduce((sum, h) => sum + convertToBase(h.market_value, h.currency), 0)
  const totalCost = holdings.reduce((sum, h) => sum + convertToBase(h.avg_buy_price * h.quantity, h.currency), 0)
  const totalPnl = totalValue - totalCost
  const totalDayChange = holdings.reduce((sum, h) => sum + convertToBase(h.day_change, h.currency), 0)

  // Pie chart data — convert to base currency
  const pieData = holdings.map(h => ({
    id: h.id,
    name: h.ticker,
    value: convertToBase(h.market_value, h.currency),
    currency: h.currency,
  })).filter(d => d.value > 0)

  // Asset type breakdown — convert to base currency
  const typeBreakdown = holdings.reduce((acc, h) => {
    acc[h.asset_type] = (acc[h.asset_type] || 0) + convertToBase(h.market_value, h.currency)
    return acc
  }, {} as Record<string, number>)

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto text-center py-16">
        <div className="w-8 h-8 border-2 border-accent/30 border-t-accent rounded-full animate-spin mx-auto mb-4" />
        <p className="text-fog text-[13px]">Loading portfolio...</p>
      </div>
    )
  }

  return (
    <div className="max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6 flex-wrap gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-3 mt-1">
            <span className="text-[12px] text-ash font-body">
              {holdings.length} holding{holdings.length !== 1 ? 's' : ''}
            </span>
            {lastRefresh && (
              <span className="text-[11px] text-fog font-body">
                Updated {lastRefresh.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
              </span>
            )}
            <button onClick={() => loadHoldings(true)} className="text-[11px] text-accent hover:text-ivory transition-colors">
              Refresh
            </button>
            {brokerSyncError && <span className="text-[11px] text-loss font-body">{brokerSyncError}</span>}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={async () => { setBrokerSyncing(true); setBrokerSyncError(''); try { await window.api.brokerSync(); await loadHoldings(true) } catch (e: any) { setBrokerSyncError(e?.message || 'Broker sync failed — connect Zerodha in Settings') } finally { setBrokerSyncing(false) } }}
            disabled={brokerSyncing}
            title="Sync holdings from Zerodha Kite (connect in Settings)"
            className="px-3 py-1.5 rounded-[6px] text-[12px] font-body text-ash hover:text-ivory border border-hairline hover:border-accent/40 transition-colors flex items-center gap-1.5 disabled:opacity-40"
          >
            <span className="material-symbols-outlined" style={{ fontSize: 14 }}>sync</span>
            {brokerSyncing ? 'Syncing…' : 'Sync Broker'}
          </button>
          <button
            onClick={() => setShowImport(!showImport)}
            className="px-3 py-1.5 rounded-[6px] text-[12px] font-body text-ash hover:text-ivory border border-hairline hover:border-accent/40 transition-colors flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined" style={{ fontSize: 14 }}>upload</span>
            Import CSV
          </button>
          <button
            onClick={() => setShowAddForm(!showAddForm)}
            className="px-3 py-1.5 rounded-[6px] text-[12px] font-body bg-accent/15 text-accent border border-accent/30 hover:bg-accent/25 transition-colors flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined" style={{ fontSize: 14 }}>add</span>
            Add Holding
          </button>
          <button
            onClick={() => { useChatStore.setState({ pendingBacktestPortfolio: true }); setCurrentPage('backtester') }}
            className="px-3 py-1.5 rounded-[6px] text-[12px] font-body border border-accent/30 text-accent hover:bg-accent/10 transition-colors flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined" style={{ fontSize: 14 }}>insights</span>
            Backtest Portfolio
          </button>
        </div>
      </div>

      {/* CSV Import */}
      {showImport && (
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
          <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Import from Trading App</h3>
          <p className="text-[12px] text-fog font-body mb-3">
            Paste CSV data with columns: ticker, quantity, avg_price (and optionally type, currency). Or upload a file.
          </p>
          <div className="flex gap-2 mb-3">
            <button
              onClick={handleFileImport}
              className="px-3 py-1.5 rounded-[6px] text-[12px] font-body text-ash hover:text-ivory border border-hairline hover:border-accent/40 transition-colors"
            >
              Upload CSV File
            </button>
            <span className="text-[12px] text-fog self-center">or paste below</span>
          </div>
          <textarea
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={"ticker,quantity,avg_price,type,currency\nRELIANCE.NS,10,2500.00,stock,INR\nTCS.NS,5,3800.00,stock,INR\nBTC,0.5,45000,crypto,USD"}
            className="w-full h-32 rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2 text-[12px] text-ivory font-mono placeholder:text-ash/50 outline-none focus:border-accent/70 resize-none"
          />
          <div className="flex items-center gap-2 mt-3">
            <button
              onClick={handleImport}
              className="px-4 py-1.5 rounded-[6px] text-[12px] font-body bg-accent/15 text-accent border border-accent/30 hover:bg-accent/25 transition-colors"
            >
              Import
            </button>
            <button
              onClick={() => { setShowImport(false); setImportText(''); setImportResult(null) }}
              className="px-4 py-1.5 rounded-[6px] text-[12px] font-body text-ash hover:text-ivory transition-colors"
            >
              Cancel
            </button>
          </div>
          {importResult && (
            <div className={`mt-3 p-3 rounded-[6px] text-[12px] font-body ${importResult.error ? 'bg-loss/10 text-loss' : 'bg-gain/10 text-gain'}`}>
              {importResult.error
                ? importResult.error
                : `Imported ${importResult.imported} of ${importResult.total} holdings${importResult.errors?.length ? ` (${importResult.errors.length} errors)` : ''}`
              }
            </div>
          )}
        </div>
      )}

      {/* Add Form */}
      {showAddForm && (
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
          <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-2">Add Holding</h3>
          <p className="text-[11px] text-fog font-body mb-3">Type a name or ticker — price &amp; currency auto-detected</p>

          {/* Search box */}
          <input
            value={newTicker}
            onChange={(e) => setNewTicker(e.target.value)}
            placeholder="Search any asset (e.g. AAPL, gold, bitcoin, Reliance)..."
            className="rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2.5 text-[13px] text-ivory font-mono placeholder:text-ash/50 outline-none focus:border-accent/70 w-full"
            disabled={resolving}
          />

          {/* Resolved info — inline banner, never overlaps */}
          {resolvedInfo && (
            <div className="flex items-center gap-3 bg-gain/5 border border-gain/20 rounded-[6px] px-3 py-2 mt-2">
              <span className="text-[13px] text-gain font-mono font-medium">{resolvedInfo.symbol}</span>
              <span className="text-[9px] px-1.5 py-0.5 rounded bg-accent/20 text-accent font-body uppercase">{resolvedInfo.assetType}</span>
              <span className="text-[12px] text-ivory">{resolvedInfo.name}</span>
              <span className="text-[12px] text-accent ml-auto font-mono">{getCurrencySymbol(resolvedInfo.currency)}{fmt(resolvedInfo.price)}</span>
            </div>
          )}

          {/* Quantity + Price + Add */}
          <div className="flex items-center gap-3 mt-3">
            <input
              value={newQty}
              onChange={(e) => setNewQty(e.target.value)}
              placeholder="Quantity"
              type="number"
              className="rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2 text-[13px] text-ivory font-mono placeholder:text-ash/50 outline-none focus:border-accent/70 w-32"
            />
            <input
              value={newPrice}
              onChange={(e) => setNewPrice(e.target.value)}
              placeholder="Buy Price"
              type="number"
              className={`rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2 text-[13px] text-ivory font-mono placeholder:text-ash/50 outline-none w-40 focus:border-accent/70 ${resolvedInfo ? 'border-gain/40' : ''}`}
            />
            <button
              onClick={handleAdd}
              disabled={resolving || !resolvedInfo}
              className="px-5 py-2 rounded-[6px] text-[12px] font-body bg-accent/15 text-accent border border-accent/30 hover:bg-accent/25 transition-colors disabled:opacity-50 shrink-0"
            >
              {resolving ? 'Searching...' : 'Add'}
            </button>
          </div>
        </div>
      )}

      {/* Summary Cards — in base currency */}
      <div className="flex items-center gap-3 mb-4">
        <span className="text-[11px] text-fog font-body">Display in:</span>
        <select
          value={baseCurrency}
          onChange={(e) => setBaseCurrency(e.target.value)}
          className="min-w-[132px] rounded-[8px] border border-white/[0.08] bg-black/40 px-2 py-1 pr-8 text-[12px] text-ivory outline-none focus:border-accent/70"
        >
          <option value="INR">INR (₹)</option>
          <option value="USD">USD ($)</option>
          <option value="EUR">EUR (€)</option>
          <option value="GBP">GBP (£)</option>
          <option value="JPY">JPY (¥)</option>
        </select>
        <button onClick={() => loadHoldings(true)} className="text-[11px] text-accent hover:text-ivory transition-colors">
          Convert
        </button>
      </div>

      <div className="resp-stats-4 mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4">
          <p className="text-[11px] text-fog font-body uppercase tracking-wider mb-1">Total Value</p>
          <p className="text-[15px] resp-stat-value text-ivory font-display font-bold tabular-nums">{getCurrencySymbol(baseCurrency)}{fmt(totalValue)}</p>
        </div>
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4">
          <p className="text-[11px] text-fog font-body uppercase tracking-wider mb-1">Total Cost</p>
          <p className="text-[15px] resp-stat-value text-ivory font-display font-bold tabular-nums">{getCurrencySymbol(baseCurrency)}{fmt(totalCost)}</p>
        </div>
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4">
          <p className="text-[11px] text-fog font-body uppercase tracking-wider mb-1">Unrealized P&L</p>
          <p className={`text-[15px] resp-stat-value font-display font-bold tabular-nums ${totalPnl >= 0 ? 'text-gain' : 'text-loss'}`}>
            {totalPnl >= 0 ? '+' : ''}{getCurrencySymbol(baseCurrency)}{fmt(totalPnl)}
          </p>
        </div>
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4">
          <p className="text-[11px] text-fog font-body uppercase tracking-wider mb-1">Return</p>
          <p className={`text-[15px] resp-stat-value font-display font-bold tabular-nums ${totalPnl >= 0 ? 'text-gain' : 'text-loss'}`}>
            {totalCost > 0 ? `${totalPnl >= 0 ? '+' : ''}${((totalPnl / totalCost) * 100).toFixed(2)}%` : '—'}
          </p>
        </div>
      </div>

      {/* Charts */}
      {holdings.length > 0 && (
        <div className="resp-stack-2 grid grid-cols-2 gap-4 mb-5">
          {/* Allocation Pie */}
          <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
            <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Allocation</h3>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieData}
                    cx="50%"
                    cy="50%"
                    innerRadius={50}
                    outerRadius={80}
                    paddingAngle={2}
                    dataKey="value"
                  >
                    {pieData.map((_entry, index) => (
                      <Cell key={`cell-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null
                      const d = payload[0].payload
                      const convertedVal = convertToBase(d.value, d.currency || 'USD')
                      return (
                        <div className="bg-[#1a1a1a] border border-[#444] rounded px-3 py-2 text-[12px] shadow-lg">
                          <p className="text-ivory font-mono">{d.name}</p>
                          <p className="text-ash">{getCurrencySymbol(baseCurrency)}{fmt(convertedVal)} ({totalValue > 0 ? ((convertedVal / totalValue) * 100).toFixed(1) : 0}%)</p>
                        </div>
                      )
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            {/* Legend */}
            <div className="flex flex-wrap gap-2 mt-2">
              {pieData.map((d, i) => (
                <span key={d.id || `${d.name}-${i}`} className="flex items-center gap-1 text-[11px] text-ash">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: PIE_COLORS[i % PIE_COLORS.length] }} />
                  {d.name}
                </span>
              ))}
            </div>
          </div>

          {/* Asset Type Breakdown */}
          <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
            <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">By Asset Type</h3>
            <div className="space-y-3">
              {Object.entries(typeBreakdown).sort((a, b) => b[1] - a[1]).map(([type, value]) => {
                return (
                  <div key={type}>
                    <div className="resp-asset-row flex justify-between items-center gap-2 mb-1">
                      <span className="text-[12px] text-ivory font-body capitalize">{type.replace('_', ' ')}</span>
                      <span className="text-[12px] text-ash font-mono min-w-0 truncate text-right">{getCurrencySymbol(baseCurrency)}{fmt(value)} ({totalValue > 0 ? ((value / totalValue) * 100).toFixed(1) : 0}%)</span>
                    </div>
                  <div className="w-full bg-white/[0.06] rounded-full h-1.5">
                    <div
                      className="bg-accent rounded-full h-1.5 transition-all"
                      style={{ width: `${totalValue > 0 ? (value / totalValue) * 100 : 0}%` }}
                    />
                  </div>
                </div>
              )
              })}
            </div>
          </div>
        </div>
      )}

      {/* Holdings Table */}
      {holdings.length === 0 ? (
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-12 text-center">
          <span className="material-symbols-outlined text-[48px] text-ash/30 mb-3 block">account_balance</span>
          <p className="text-[14px] text-fog font-body mb-2">No holdings yet</p>
          <p className="text-[12px] text-ash font-body mb-4">Add your first holding or import from a CSV file</p>
          <div className="flex justify-center gap-2">
            <button
              onClick={() => setShowImport(true)}
              className="px-4 py-2 rounded-[6px] text-[12px] font-body text-ash hover:text-ivory border border-hairline hover:border-accent/40 transition-colors"
            >
              Import CSV
            </button>
            <button
              onClick={() => setShowAddForm(true)}
              className="px-4 py-2 rounded-[6px] text-[12px] font-body bg-accent/15 text-accent border border-accent/30 hover:bg-accent/25 transition-colors"
            >
              Add Holding
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[10px] border border-white/[0.08] bg-white/[0.02]">
          <table className="w-full min-w-[560px]">
            <thead>
              <tr className="border-b border-hairline">
                <th className="text-left px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">Ticker</th>
                <th className="text-left px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">Type</th>
                <th className="text-right px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">Qty</th>
                <th className="text-right px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">Avg Cost</th>
                <th className="text-right px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">Current</th>
                <th className="text-right px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">Market Value</th>
                <th className="text-right px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">P&L</th>
                <th className="text-right px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider">Day Chg</th>
                <th className="text-right px-4 py-3 text-[11px] text-ash font-body uppercase tracking-wider"></th>
              </tr>
            </thead>
            <tbody>
              {holdings.map(h => {
                const sym = getCurrencySymbol(h.currency)
                return (
                  <tr key={h.id} className="border-b border-hairline/50 hover:bg-white/[0.02] transition-colors">
                    <td className="px-4 py-3">
                      <span className="text-[13px] text-ivory font-mono font-medium">{h.ticker}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-[11px] text-fog bg-white/[0.06] px-2 py-0.5 rounded capitalize">{h.asset_type.replace('_', ' ')}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className="text-[13px] text-ivory font-mono tabular-nums">{h.quantity}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className="text-[13px] text-ivory font-mono tabular-nums">{sym}{fmt(h.avg_buy_price)}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className="text-[13px] text-ivory font-mono tabular-nums">{sym}{fmt(h.current_price)}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className="text-[13px] text-ivory font-mono tabular-nums font-medium">{sym}{fmt(h.market_value)}</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-col items-end">
                        <span className={`text-[13px] font-mono tabular-nums ${h.unrealized_pnl >= 0 ? 'text-gain' : 'text-loss'}`}>
                          {h.unrealized_pnl >= 0 ? '+' : ''}{sym}{fmt(Math.abs(h.unrealized_pnl))}
                        </span>
                        <span className={`text-[11px] font-mono ${h.pnl_percent >= 0 ? 'text-gain' : 'text-loss'}`}>
                          {h.pnl_percent >= 0 ? '+' : ''}{h.pnl_percent.toFixed(2)}%
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span className={`text-[12px] font-mono tabular-nums ${h.day_change >= 0 ? 'text-gain' : 'text-loss'}`}>
                        {h.day_change >= 0 ? '+' : ''}{sym}{fmt(Math.abs(h.day_change))}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => handleRemove(h.id)}
                        className="text-ash hover:text-loss transition-colors"
                        title="Remove holding"
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 16 }}>delete</span>
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
