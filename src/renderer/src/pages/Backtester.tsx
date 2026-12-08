import { useState, useEffect, useCallback, useRef } from 'react'
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, LineChart, Line, Legend, BarChart, Bar, Cell } from 'recharts'
import { useChatStore } from '../state/useChatStore'


interface TradeRow {
  type: string
  date: string
  price: number
  quantity: number
  value: number
  fees?: number
}

interface BacktestResult {
  symbol: string
  strategy: string
  startDate: string
  endDate: string
  initialCapital: number
  finalValue: number
  totalReturn: number
  totalReturnPercent: number
  annualizedReturn: number
  maxDrawdown: number
  sharpeRatio: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  winRate: number
  trades: TradeRow[]
  equityCurve: { date: string; value: number }[]
  buyHoldReturn: number
  buyHoldReturnPercent: number
  totalFees?: number
  monthlyReturns?: { month: string; value: number; returnPct: number }[]
  bestMonthPct?: number
  worstMonthPct?: number
  exposurePct?: number
  maxDrawdownDurationDays?: number
  error?: string
}

interface PortfolioBacktestResult {
  symbols: string[]
  strategy: string
  startDate: string
  endDate: string
  initialCapital: number
  finalValue: number
  totalReturn: number
  totalReturnPercent: number
  annualizedReturn: number
  maxDrawdown: number
  sharpeRatio: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  winRate: number
  equityCurve: { date: string; value: number }[]
  assetResults: BacktestResult[]
  allocation: { symbol: string; weight: number }[]
  totalFees?: number
}

interface SavedItem {
  id: string
  savedAt: string
  result: BacktestResult | PortfolioBacktestResult
  label?: string
}

const STRATEGIES = [
  {
    id: 'sma_crossover',
    name: 'SMA Crossover',
    description: 'Buy when short SMA crosses above long SMA, sell on cross below',
    icon: 'show_chart',
    params: [
      { key: 'shortPeriod', label: 'Short Period', default: 20, min: 5, max: 100 },
      { key: 'longPeriod', label: 'Long Period', default: 50, min: 20, max: 200 },
    ],
  },
  {
    id: 'rsi_reversal',
    name: 'RSI Reversal',
    description: 'Buy on oversold RSI bounce, sell on overbought reversal',
    icon: 'speed',
    params: [
      { key: 'rsiPeriod', label: 'RSI Period', default: 14, min: 5, max: 50 },
      { key: 'rsiOversold', label: 'Oversold Level', default: 30, min: 10, max: 45 },
      { key: 'rsiOverbought', label: 'Overbought Level', default: 70, min: 55, max: 90 },
    ],
  },
  {
    id: 'bollinger_breakout',
    name: 'Bollinger Breakout',
    description: 'Buy on upper band breakout, sell on lower band touch',
    icon: 'graphic_eq',
    params: [
      { key: 'bbPeriod', label: 'BB Period', default: 20, min: 10, max: 50 },
      { key: 'bbStdDev', label: 'Std Dev', default: 2, min: 1, max: 4 },
    ],
  },
  {
    id: 'macd_signal',
    name: 'MACD Signal',
    description: 'Buy on MACD bullish crossover, sell on bearish crossover',
    icon: 'moving',
    params: [],
  },
  {
    id: 'vwap_reversion',
    name: 'VWAP Reversion',
    description: 'Mean-revert to VWAP using Bollinger envelope on intraday volume',
    icon: 'water_drop',
    params: [
      { key: 'vwapDeviation', label: 'Band Std Dev', default: 2, min: 1, max: 4 },
    ],
  },
  {
    id: 'ichimoku_cloud',
    name: 'Ichimoku Cloud',
    description: 'Trade breakouts above/below the Kumo (cloud)',
    icon: 'filter_center_focus',
    params: [
      { key: 'ichimokuTenkan', label: 'Tenkan (9)', default: 9, min: 5, max: 20 },
      { key: 'ichimokuKijun', label: 'Kijun (26)', default: 26, min: 10, max: 52 },
      { key: 'ichimokuSenkou', label: 'Senkou (52)', default: 52, min: 20, max: 104 },
    ],
  },
  {
    id: 'mean_reversion',
    name: 'Mean Reversion',
    description: 'Buy when price deviates below mean, sell above',
    icon: 'autorenew',
    params: [
      { key: 'meanRevPeriod', label: 'Mean Period', default: 20, min: 5, max: 100 },
      { key: 'meanRevThreshold', label: 'Deviation %', default: 2, min: 1, max: 10 },
    ],
  },
  {
    id: 'supertrend',
    name: 'Supertrend',
    description: 'Trend-following based on ATR and price flips',
    icon: 'trending_up',
    params: [
      { key: 'supertrendPeriod', label: 'ATR Period', default: 10, min: 5, max: 50 },
      { key: 'supertrendMultiplier', label: 'Multiplier', default: 3, min: 1, max: 6 },
    ],
  },
  {
    id: 'triple_ema',
    name: 'Triple EMA',
    description: 'Alignment of fast/mid/slow EMAs for trend confirmation',
    icon: 'stacked_line_chart',
    params: [
      { key: 'tripleEmaShort', label: 'Fast EMA', default: 9, min: 3, max: 30 },
      { key: 'tripleEmaMid', label: 'Mid EMA', default: 21, min: 10, max: 50 },
      { key: 'tripleEmaLong', label: 'Slow EMA', default: 55, min: 30, max: 100 },
    ],
  },
  {
    id: 'donchian_breakout',
    name: 'Donchian Breakout',
    description: 'Buy on breakout above the N-bar high, sell below the N-bar low (Turtle system)',
    icon: 'trending_up',
    params: [
      { key: 'donchianPeriod', label: 'Channel Period', default: 20, min: 5, max: 100 },
    ],
  },
  {
    id: 'stochastic_reversal',
    name: 'Stochastic Reversal',
    description: 'Buy when %K crosses up from oversold, sell when it crosses down from overbought',
    icon: 'show_chart',
    params: [
      { key: 'stochPeriod', label: 'Stochastic Period', default: 14, min: 5, max: 50 },
      { key: 'stochOversold', label: 'Oversold Level', default: 20, min: 5, max: 40 },
      { key: 'stochOverbought', label: 'Overbought Level', default: 80, min: 60, max: 95 },
    ],
  },
  {
    id: 'buy_and_hold',
    name: 'Buy & Hold',
    description: 'Simple buy and hold benchmark strategy',
    icon: 'savings',
    params: [],
  },
]

const TIME_RANGES = [
  { label: '3M', value: '3mo', interval: '1d' },
  { label: '6M', value: '6mo', interval: '1d' },
  { label: '1Y', value: '1y', interval: '1d' },
  { label: '2Y', value: '2y', interval: '1d' },
  { label: '5Y', value: '5y', interval: '1wk' },
]

const OPT_GRIDS: Record<string, { param: string; label: string; values: number[] }[]> = {
  sma_crossover: [
    { param: 'shortPeriod', label: 'Fast', values: [5, 10, 15] },
    { param: 'longPeriod', label: 'Slow', values: [20, 30, 50] },
  ],
  rsi_reversal: [{ param: 'rsiPeriod', label: 'RSI Period', values: [7, 14, 21] }],
  bollinger_breakout: [{ param: 'bbPeriod', label: 'BB Period', values: [15, 20, 25] }],
  vwap_reversion: [{ param: 'vwapDeviation', label: 'Band Std Dev', values: [1.5, 2, 2.5] }],
  ichimoku_cloud: [{ param: 'ichimokuTenkan', label: 'Tenkan', values: [7, 9, 13] }],
  mean_reversion: [{ param: 'meanRevPeriod', label: 'Mean Period', values: [15, 20, 30] }],
  supertrend: [{ param: 'supertrendPeriod', label: 'ATR Period', values: [7, 10, 14] }],
  triple_ema: [{ param: 'tripleEmaShort', label: 'Fast EMA', values: [5, 9, 12] }],
}

function strategyLabel(id: string): string {
  return id.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())
}

export default function Backtester() {
  const [mode, setMode] = useState<'single' | 'portfolio'>('single')
  const [symbol, setSymbol] = useState('')
  const [portfolioSymbols, setPortfolioSymbols] = useState<string[]>([])
  const [weights, setWeights] = useState<Record<string, number>>({})
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [selectedStrategy, setSelectedStrategy] = useState('sma_crossover')
  const [strategyParams, setStrategyParams] = useState<Record<string, number>>({})
  const [initialCapital, setInitialCapital] = useState(100000)
  const [timeRange, setTimeRange] = useState('1y')
  const [timeInterval, setTimeInterval] = useState('1d')
  const [slippage, setSlippage] = useState(0)
  const [commission, setCommission] = useState(0)
  const [commissionType, setCommissionType] = useState<'flat' | 'percent'>('flat')
  const [result, setResult] = useState<BacktestResult | PortfolioBacktestResult | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<SavedItem[]>([])
  const [showSaved, setShowSaved] = useState(false)
  const [compareIds, setCompareIds] = useState<string[]>([])
  const [summary, setSummary] = useState<string | null>(null)
  const [summarizing, setSummarizing] = useState(false)
  const [optGrid, setOptGrid] = useState<{ param: string; label: string; values: number[] }[]>([])
  const [optResults, setOptResults] = useState<{ params: Record<string, number>; metrics: any }[]>([])
  const [optimizing, setOptimizing] = useState(false)
  const [walkForwardOn, setWalkForwardOn] = useState(false)
  const [oos, setOos] = useState<{ oosReturn: number; oosSharpe: number; folds: number } | null>(null)
  const [evolving, setEvolving] = useState(false)
  const [evolveResult, setEvolveResult] = useState<any>(null)
  const [autoEvolve, setAutoEvolve] = useState(true)
  const searchRef = useRef<HTMLDivElement>(null)
  const savedPanelRef = useRef<HTMLDivElement>(null)

  const currentStrategy = STRATEGIES.find(s => s.id === selectedStrategy)!

  const loadSaved = useCallback(async () => {
    try { setSaved(await window.api.getSavedBacktests()) } catch {}
  }, [])

  useEffect(() => { loadSaved() }, [loadSaved])

  useEffect(() => {
    const pending = useChatStore.getState().pendingBacktestPortfolio
    if (pending) {
      useChatStore.getState().setPendingBacktestPortfolio(false)
      setMode('portfolio')
      loadFromPortfolio()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (showSaved && savedPanelRef.current) {
      savedPanelRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [showSaved])

  useEffect(() => {
    const defaults: Record<string, number> = {}
    currentStrategy.params.forEach(p => { defaults[p.key] = p.default })
    setStrategyParams(defaults)
    setOptGrid(OPT_GRIDS[selectedStrategy] || [])
    setOptResults([])
  }, [selectedStrategy])

  useEffect(() => {
    if (!searchQuery.trim()) { setSearchResults([]); return }
    const t = setTimeout(async () => {
      try { setSearchResults(await window.api.searchMarketSymbols(searchQuery.trim())) } catch {}
    }, 400)
    return () => clearTimeout(t)
  }, [searchQuery])

  const buildConfig = (): any => {
    const config: any = { ...strategyParams }
    if (slippage > 0) config.slippagePercent = slippage
    if (commission > 0) { config.commissionPerTrade = commission; config.commissionType = commissionType }
    return config
  }

  const runEvolve = async () => {
    if (!symbol) { setError('Enter a symbol to evolve'); return }
    setEvolving(true)
    setError('')
    try {
      const rangeConfig = TIME_RANGES.find(r => r.value === timeRange)
      const res: any = await window.api.backtestEvolve(symbol, selectedStrategy, initialCapital, timeRange, rangeConfig?.interval || timeInterval, selectedStrategy === 'buy_and_hold' ? {} : buildConfig())
      setEvolveResult(res)
    } catch (e: any) { setError(e?.message || 'Self-evolution failed') } finally { setEvolving(false) }
  }

  const applyEvolved = () => {
    const cfg = evolveResult?.evolved?.config
    if (!cfg) return
    const params: Record<string, number> = {}
    for (const [k, v] of Object.entries(cfg)) { if (typeof v === 'number') params[k] = v as number }
    if (typeof params.slippagePercent === 'number') setSlippage(params.slippagePercent)
    if (typeof params.commissionPerTrade === 'number') setCommission(params.commissionPerTrade)
    setStrategyParams(prev => ({ ...prev, ...params }))
  }
  const runBacktest = async () => {
    if (mode === 'single' && !symbol) { setError('Enter a symbol to backtest'); return }
    if (mode === 'portfolio' && portfolioSymbols.length === 0) { setError('Add at least one symbol to portfolio'); return }
    setRunning(true)
    setError('')
    setResult(null)
    setSummary(null)
    try {
      const rangeConfig = TIME_RANGES.find(r => r.value === timeRange)
      const config = buildConfig()
      let res: any
      if (mode === 'single') {
        res = await window.api.runBacktest(
          symbol,
          selectedStrategy,
          initialCapital,
          timeRange,
          rangeConfig?.interval || timeInterval,
          selectedStrategy === 'buy_and_hold' ? {} : config
        )
      } else {
        const w = portfolioSymbols.map(s => weights[s] ?? 100 / portfolioSymbols.length)
        res = await window.api.runPortfolioBacktest(
          portfolioSymbols,
          selectedStrategy,
          initialCapital,
          w,
          timeRange,
          rangeConfig?.interval || timeInterval,
          selectedStrategy === 'buy_and_hold' ? {} : config
        )
      }
      if (res?.error) { setError(res.error) } else { setResult(res) }
      let wfSharpe: number | null = null
      if (!res?.error && mode === 'single' && walkForwardOn) {
        try {
          const wf = await window.api.runWalkForward(
            symbol,
            selectedStrategy,
            selectedStrategy === 'buy_and_hold' ? {} : config
          )
          if (wf?.error) setError(`Walk-forward: ${wf.error}`)
          else { setOos(wf); wfSharpe = typeof wf.oosSharpe === 'number' ? wf.oosSharpe : null }
        } catch (e: any) { setError(`Walk-forward: ${e.message || 'failed'}`) }
      }
      if (!res?.error && mode === 'single' && autoEvolve) {
        const failedThresholds = (typeof res.sharpeRatio === 'number' && res.sharpeRatio < 0.3) || (typeof res.maxDrawdown === 'number' && res.maxDrawdown > 25) || (wfSharpe !== null && wfSharpe < 0.3)
        if (failedThresholds) {
          try {
            const rangeConfig = TIME_RANGES.find(r => r.value === timeRange)
            const evo: any = await window.api.backtestEvolve(symbol, selectedStrategy, initialCapital, timeRange, rangeConfig?.interval || timeInterval, selectedStrategy === 'buy_and_hold' ? {} : config)
            if (!evo?.error) setEvolveResult({ ...evo, reason: 'Auto-triggered after failed run: ' + (evo.reason || '') })
          } catch {}
        }
      }
    } catch (e: any) { setError(e.message || 'Backtest failed') }
    setRunning(false)
  }

  const runOptimize = async () => {
    if (mode === 'single' && !symbol) { setError('Enter a symbol to optimize'); return }
    setOptimizing(true)
    setError('')
    setOptResults([])
    try {
      const grid = optGrid.map(g => ({ param: g.param, values: g.values }))
      const res = await window.api.optimizeBacktest({
        symbol,
        strategy: selectedStrategy,
        grid,
        initialCapital,
        range: timeRange,
        interval: timeInterval,
        config: selectedStrategy === 'buy_and_hold' ? {} : buildConfig(),
      })
      if (res?.error) { setError(res.error) } else { setOptResults(res.top || []) }
    } catch (e: any) { setError(e.message || 'Optimization failed') }
    setOptimizing(false)
  }

  const loadOptParams = (combo: Record<string, number>) => {
    setStrategyParams(prev => ({ ...prev, ...combo }))
  }

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchResults([])
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  const addToPortfolio = (sym: string) => {
    if (!portfolioSymbols.includes(sym)) {
      setPortfolioSymbols(prev => [...prev, sym])
      setWeights(prev => ({ ...prev, [sym]: prev[sym] ?? 100 }))
    }
  }

  const removeFromPortfolio = (sym: string) => {
    setPortfolioSymbols(prev => prev.filter(s => s !== sym))
    setWeights(prev => { const n = { ...prev }; delete n[sym]; return n })
  }

  const loadFromPortfolio = async () => {
    try {
      const holdings = await window.api.getHoldings()
      if (!holdings || holdings.length === 0) { setError('No holdings found in your portfolio'); return }
      const syms: string[] = []
      const w: Record<string, number> = {}
      let totalBasis = 0
      const basis: Record<string, number> = {}
      holdings.forEach((h: any) => {
        const sym = h.ticker
        if (!syms.includes(sym)) {
          syms.push(sym)
          const b = (Number(h.quantity) || 0) * (Number(h.avg_buy_price) || 0)
          basis[sym] = b > 0 ? b : 1
          totalBasis += basis[sym]
        }
      })
      syms.forEach(s => { w[s] = totalBasis > 0 ? Math.round((basis[s] / totalBasis) * 100) : Math.round(100 / syms.length) })
      setPortfolioSymbols(syms)
      setWeights(w)
      setError('')
    } catch (e: any) {
      setError(e.message || 'Failed to load portfolio')
    }
  }

  const saveCurrent = async () => {
    if (!result) return
    try {
      await window.api.saveBacktest(result)
      await loadSaved()
    } catch {}
  }

  const generateSummary = async () => {
    if (!result) return
    setSummarizing(true)
    setSummary(null)
    try {
      const res = await window.api.summarizeBacktest(result)
      if (res?.error) { setSummary(`Summary unavailable: ${res.error}`) }
      else { setSummary(res.summary) }
    } catch (e: any) {
      setSummary(`Summary unavailable: ${e.message || 'request failed'}`)
    }
    setSummarizing(false)
  }

  const isPortfolioResult = (r: any): r is PortfolioBacktestResult => Array.isArray(r.symbols)

  const toggleCompare = (id: string) => {
    setCompareIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  const compareData = () => {
    const items = saved.filter(s => compareIds.includes(s.id))
    if (items.length === 0) return null
    const allDates = new Set<string>()
    items.forEach(it => it.result.equityCurve.forEach(p => allDates.add(p.date)))
    const dates = Array.from(allDates).sort()
    return {
      dates,
      series: items.map(it => ({
        id: it.id,
        label: it.label || `${isPortfolioResult(it.result) ? it.result.symbols.join(',') : it.result.symbol}`, strategy: it.result.strategy, data: it.result.equityCurve,
      })),
    }
  }

  const cmp = compareData()
  const compareColors = ['#c9a94e', '#3b82f6', '#22c55e', '#f97316', '#a855f7']

  const buildCompareChartData = () => {
    if (!cmp) return []
    const seriesMap = new Map<string, Map<string, number>>()
    cmp.series.forEach(ser => {
      const m = new Map<string, number>()
      ser.data.forEach(p => m.set(p.date, p.value))
      seriesMap.set(ser.id, m)
    })
    return cmp.dates.map(d => {
      const row: any = { date: d }
      cmp.series.forEach(ser => {
        const v = seriesMap.get(ser.id)!.get(d)
        row[ser.id] = v !== undefined ? v : null
      })
      return row
    })
  }

  const compareChartData = buildCompareChartData()

  return (
    <div className="max-w-7xl mx-auto">
      <div className="flex items-center justify-end mb-5 flex-wrap gap-2">
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setMode('single')}
            className={`shrink-0 px-3 py-1.5 rounded-[6px] text-[12px] font-body transition-colors border ${mode === 'single' ? 'bg-accent/10 border-accent/30 text-accent' : 'border-hairline text-ash hover:text-ivory'}`}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 14, verticalAlign: 'middle' }}>show_chart</span> Single
          </button>
          <button
            onClick={() => setMode('portfolio')}
            className={`shrink-0 px-3 py-1.5 rounded-[6px] text-[12px] font-body transition-colors border ${mode === 'portfolio' ? 'bg-accent/10 border-accent/30 text-accent' : 'border-hairline text-ash hover:text-ivory'}`}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 14, verticalAlign: 'middle' }}>view_module</span> Portfolio
          </button>
          <button
            onClick={() => { setShowSaved(s => !s); loadSaved() }}
            className="shrink-0 px-3 py-1.5 rounded-[6px] text-[12px] font-body transition-colors border border-hairline text-ash hover:text-ivory"
          >
            <span className="material-symbols-outlined" style={{ fontSize: 14, verticalAlign: 'middle' }}>bookmark</span> Saved ({saved.length})
          </button>
        </div>
      </div>

      <div className="resp-stack-12 grid grid-cols-12 gap-5">
        {/* Left: Configuration */}
        <div className="col-span-4">
          {/* Symbol Search */}
          <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-4">
            <label className="text-[12px] text-ash font-body uppercase tracking-wider mb-2 block">
              {mode === 'single' ? 'Asset Symbol' : 'Add to Portfolio'}
            </label>
            <div className="relative" ref={searchRef}>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search symbol (e.g., AAPL, RELIANCE.NS)..."
                className="w-full bg-black/40 border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-body focus:border-accent/60 focus:outline-none transition-colors"
              />
              {searchResults.length > 0 && (
                <div className="mac-popover absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto p-1">
                  {searchResults.slice(0, 6).map((r, i) => (
                    <button
                      key={i}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (mode === 'single') { setSymbol(r.symbol); setSearchQuery(''); setSearchResults([]) }
                        else { addToPortfolio(r.symbol); setSearchQuery(''); setSearchResults([]) }
                      }}
                      className="w-full px-3 py-2 flex items-center gap-2 hover:bg-white/[0.06] text-left border-b border-hairline/40 last:border-0"
                    >
                      <span className="text-[13px] text-ivory font-mono">{r.symbol}</span>
                      <span className="text-[11px] text-ash truncate">{r.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {mode === 'single' && symbol && (
              <div className="mt-2 flex items-center gap-2">
                <span className="text-[13px] text-accent font-mono">{symbol}</span>
                <button onClick={() => { setSymbol(''); setSearchQuery('') }} className="text-ash hover:text-ivory">
                  <span className="material-symbols-outlined" style={{ fontSize: 14 }}>close</span>
                </button>
              </div>
            )}
            {mode === 'portfolio' && (
              <div className="mt-2 space-y-1.5">
                <button
                  onClick={loadFromPortfolio}
                  className="w-full py-1.5 rounded-[6px] text-[12px] font-body border border-accent/30 text-accent hover:bg-accent/10 transition-colors flex items-center justify-center gap-1.5"
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 14 }}>account_balance_wallet</span>
                  Load My Portfolio
                </button>
                {portfolioSymbols.map(s => (
                  <div key={s} className="flex items-center gap-2 bg-white/[0.04] rounded-[6px] px-2 py-1.5">
                    <span className="text-[12px] text-accent font-mono flex-1">{s}</span>
                    <input
                      type="number"
                      value={weights[s] ?? 100}
                      onChange={(e) => setWeights(prev => ({ ...prev, [s]: Number(e.target.value) }))}
                      className="w-14 bg-black/40 border border-hairline rounded px-1.5 py-1 text-[11px] text-ivory font-mono text-center"
                      title="Weight"
                    />
                    <span className="text-[10px] text-ash">%</span>
                    <button onClick={() => removeFromPortfolio(s)} className="text-ash hover:text-loss">
                      <span className="material-symbols-outlined" style={{ fontSize: 14 }}>close</span>
                    </button>
                  </div>
                ))}
                {portfolioSymbols.length === 0 && (
                  <p className="text-[11px] text-ash font-body">Search and click a result to add it.</p>
                )}
              </div>
            )}
          </div>

          {/* Strategy Selection */}
          <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-4 max-h-72 overflow-y-auto">
            <label className="text-[12px] text-ash font-body uppercase tracking-wider mb-3 block">Strategy</label>
            <div className="resp-text-safe space-y-2">
              {STRATEGIES.map(s => (
                <button
                  key={s.id}
                  onClick={() => setSelectedStrategy(s.id)}
                  className={`w-full max-w-full px-3 py-2.5 rounded-[6px] text-left transition-colors border ${
                    selectedStrategy === s.id
                      ? 'bg-accent/10 border-accent/30 text-ivory'
                      : 'border-transparent text-ash hover:text-ivory hover:bg-white/[0.02]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined" style={{ fontSize: 16, color: selectedStrategy === s.id ? '#c9a94e' : '#6b7280' }}>{s.icon}</span>
                    <span className="text-[13px] font-body">{s.name}</span>
                  </div>
                  <p className="text-[11px] text-ash mt-0.5 ml-6">{s.description}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Strategy Parameters */}
          {currentStrategy.params.length > 0 && (
            <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-4">
              <label className="text-[12px] text-ash font-body uppercase tracking-wider mb-3 block">Parameters</label>
              <div className="space-y-3">
                {currentStrategy.params.map(p => (
                  <div key={p.key}>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[12px] text-fog font-body">{p.label}</span>
                      <span className="text-[12px] text-ivory font-mono">{strategyParams[p.key] ?? p.default}</span>
                    </div>
                    <input
                      type="range"
                      min={p.min}
                      max={p.max}
                      value={strategyParams[p.key] ?? p.default}
                      onChange={(e) => setStrategyParams(prev => ({ ...prev, [p.key]: Number(e.target.value) }))}
                      className="w-full accent-[#3CD1C6]"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Slippage & Fees */}
          <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-4">
            <label className="text-[12px] text-ash font-body uppercase tracking-wider mb-3 block">Slippage & Fees</label>
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[12px] text-fog font-body">Slippage %</span>
                  <span className="text-[12px] text-ivory font-mono">{slippage}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={slippage}
                  onChange={(e) => setSlippage(Number(e.target.value))}
                  className="w-full accent-[#3CD1C6]"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[12px] text-fog font-body">Commission</span>
                  <span className="text-[12px] text-ivory font-mono">{commission}{commissionType === 'flat' ? '$' : '%'}</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={commission}
                    min={0}
                    onChange={(e) => setCommission(Number(e.target.value))}
                    className="flex-1 bg-black/40 border border-hairline rounded-[6px] px-2 py-1.5 text-[12px] text-ivory font-mono focus:border-accent/60 focus:outline-none"
                  />
                  <select
                    value={commissionType}
                    onChange={(e) => setCommissionType(e.target.value as 'flat' | 'percent')}
                    className="bg-black/40 border border-hairline rounded-[6px] px-2 py-1.5 text-[12px] text-ivory font-body focus:border-accent/60 focus:outline-none"
                  >
                    <option value="flat">Flat $</option>
                    <option value="percent">% Value</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          {/* Capital + Range */}
          <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-4">
            <label className="text-[12px] text-ash font-body uppercase tracking-wider mb-3 block">Configuration</label>
            <div className="space-y-3">
              <div>
                <span className="text-[12px] text-fog font-body block mb-1">Initial Capital ($)</span>
                <input
                  type="number"
                  value={initialCapital}
                  onChange={(e) => setInitialCapital(Number(e.target.value))}
                  className="w-full bg-black/40 border border-hairline rounded-[6px] px-3 py-2 text-[13px] text-ivory font-mono focus:border-accent/60 focus:outline-none"
                />
              </div>
              <div>
                <span className="text-[12px] text-fog font-body block mb-1">Time Range</span>
                <div className="flex gap-1">
                  {TIME_RANGES.map(r => (
                    <button
                      key={r.value}
                      onClick={() => { setTimeRange(r.value); setTimeInterval(r.interval) }}
                      className={`flex-1 py-1.5 rounded text-[12px] font-body transition-colors ${
                        timeRange === r.value ? 'bg-accent/15 text-accent border border-accent/30' : 'text-ash hover:text-ivory border border-transparent'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Walk-forward / Out-of-sample toggle */}
          <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={walkForwardOn}
                onChange={(e) => setWalkForwardOn(e.target.checked)}
                className="accent-[#3CD1C6]"
              />
              <span className="text-[12px] text-fog font-body">Out-of-sample / Walk-forward</span>
            </label>
            <p className="text-[11px] text-ash font-body mt-1">After a normal run, validate the strategy on out-of-sample folds.</p>
          </div>

          {/* Parameter optimization */}
          {mode === 'single' && optGrid.length > 0 && (
            <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-4">
              <label className="text-[12px] text-ash font-body uppercase tracking-wider mb-3 block">Optimize Parameters</label>
              <div className="space-y-3">
                {optGrid.map((g, gi) => (
                  <div key={g.param}>
                    <span className="text-[12px] text-fog font-body block mb-1">{g.label}</span>
                    <input
                      type="text"
                      value={g.values.join(', ')}
                      onChange={(e) => {
                        const vals = e.target.value.split(',').map(s => Number(s.trim())).filter(n => !isNaN(n))
                        setOptGrid(prev => prev.map((p, i) => i === gi ? { ...p, values: vals } : p))
                      }}
                      className="w-full bg-black/40 border border-hairline rounded-[6px] px-2 py-1.5 text-[12px] text-ivory font-mono focus:border-accent/60 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
              <button
                onClick={runOptimize}
                disabled={optimizing}
                className="w-full mt-3 py-2 rounded-[6px] border border-accent/30 text-accent text-[12px] font-body hover:bg-accent/10 transition-colors flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {optimizing ? (
                  <>
                    <span className="material-symbols-outlined animate-spin" style={{ fontSize: 14 }}>progress_activity</span>
                    Optimizing...
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined" style={{ fontSize: 14 }}>tune</span>
                    Run Optimization
                  </>
                )}
              </button>

              {optResults.length > 0 && (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-hairline">
                        <th className="text-left text-[10px] text-ash font-body uppercase py-1">Params</th>
                        <th className="text-right text-[10px] text-ash font-body uppercase py-1">Sharpe</th>
                        <th className="text-right text-[10px] text-ash font-body uppercase py-1">Return</th>
                        <th className="text-right text-[10px] text-ash font-body uppercase py-1">DD</th>
                      </tr>
                    </thead>
                    <tbody>
                      {optResults.map((r, i) => (
                        <tr
                          key={i}
                          onClick={() => loadOptParams(r.params)}
                          className="border-b border-hairline/50 cursor-pointer hover:bg-white/[0.04]"
                          title="Click to load these parameters into the backtest"
                        >
                          <td className="text-[11px] text-ivory font-mono py-1.5">
                            {Object.entries(r.params).map(([k, v]) => `${k}=${v}`).join(' ')}
                          </td>
                          <td className="text-[11px] text-ivory font-mono text-right py-1.5">{r.metrics.sharpe.toFixed(2)}</td>
                          <td className={`text-[11px] font-mono text-right py-1.5 ${r.metrics.totalReturnPercent >= 0 ? 'text-gain' : 'text-loss'}`}>
                            {r.metrics.totalReturnPercent >= 0 ? '+' : ''}{r.metrics.totalReturnPercent.toFixed(2)}%
                          </td>
                          <td className="text-[11px] text-loss font-mono text-right py-1.5">-{r.metrics.maxDrawdown.toFixed(2)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Run Button */}
          <button
            onClick={runBacktest}
            disabled={running || (mode === 'single' ? !symbol : portfolioSymbols.length === 0)}
            className="w-full py-3 rounded-[8px] bg-accent text-white font-display font-semibold text-[14px] hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
          >
            {running ? (
              <>
                <span className="material-symbols-outlined animate-spin" style={{ fontSize: 18 }}>progress_activity</span>
                Running Backtest...
              </>
            ) : (
              <>
                <span className="material-symbols-outlined" style={{ fontSize: 18 }}>play_arrow</span>
                Run Backtest
              </>
            )}
          </button>

          {mode === 'single' && (
            <label className="flex items-center gap-2 mt-3 text-[12px] text-fog font-body cursor-pointer select-none">
              <input type="checkbox" checked={autoEvolve} onChange={(e) => setAutoEvolve(e.target.checked)} className="accent-[#3CD1C6]" />
              Auto-evolve when a run fails thresholds (Sharpe &lt; 0.3 · max drawdown &gt; 25% · OOS Sharpe &lt; 0.3)
            </label>
          )}
          {mode === 'single' && (
            <button
              onClick={runEvolve}
              disabled={evolving || running || !symbol}
              title="If walk-forward validation fails, mutate typed risk/period parameters and validate across folds before suggesting a composition"
              className="w-full mt-2 py-2.5 rounded-[8px] border border-accent/40 text-accent font-display font-semibold text-[13px] hover:bg-accent/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>auto_fix_high</span>
              {evolving ? 'Evolving (walk-forward probing)…' : 'Self-Evolve Parameters'}
            </button>
          )}

          {evolveResult && (
            <div className="mt-3 p-4 bg-accent/[0.06] border border-accent/25 rounded-[12px]">
              <div className="flex items-center gap-2 mb-2">
                <span className="material-symbols-outlined text-accent" style={{ fontSize: 16 }}>auto_fix_high</span>
                <h3 className="text-[13px] text-accent font-display">Self-Evolution</h3>
              </div>
              <p className="text-[12px] text-ivory/90 font-body leading-relaxed whitespace-pre-wrap">{evolveResult.reason || evolveResult.error || ''}</p>
              {evolveResult.baseline && (
                <p className="text-[11px] text-fog font-mono mt-2 tabular-nums">Baseline OOS Sharpe {evolveResult.baseline.avgSharpe} · worst fold {evolveResult.baseline.worstSharpe} · avg maxDD {evolveResult.baseline.avgMaxDD}% · score {evolveResult.baseline.score}</p>
              )}
              {evolveResult.evolved && (
                <div className="mt-2">
                  <p className="text-[12px] text-gain font-body">Evolved: {Object.entries(evolveResult.evolved.diff || {}).map(([k, v]: any) => k + ': ' + (Array.isArray(v) ? String(v[0]) + ' → ' + String(v[1]) : String(v))).join(', ')}</p>
                  <button onClick={applyEvolved} className="mt-2 px-3 py-1.5 rounded-md bg-accent text-white text-[12px] font-body font-semibold hover:brightness-110">Apply evolved parameters</button>
                </div>
              )}
            </div>
          )}
          {error && (
            <div className="mt-3 p-3 bg-loss/10 border border-loss/20 rounded-[6px] text-[12px] text-loss font-body">{error}</div>
          )}
        </div>

        {/* Right: Results */}
        <div className="col-span-8">
          {result ? (
            <>
              <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[13px] text-ivory font-body">
                    {isPortfolioResult(result)
                      ? `Portfolio: ${result.symbols.join(', ')}`
                      : result.symbol}
                  </span>
                  <span className="text-[11px] text-accent font-mono px-2 py-0.5 rounded-full bg-accent/10">{strategyLabel(result.strategy)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={generateSummary}
                    disabled={summarizing}
                    className="px-3 py-1.5 rounded-[6px] text-[12px] font-body border border-accent/30 text-accent hover:bg-accent/10 transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {summarizing ? (
                      <span className="material-symbols-outlined animate-spin" style={{ fontSize: 14 }}>progress_activity</span>
                    ) : (
                      <span className="material-symbols-outlined" style={{ fontSize: 14 }}>auto_awesome</span>
                    )}
                    {summarizing ? 'Analyzing...' : 'AI Summary'}
                  </button>
                  <button
                    onClick={saveCurrent}
                    className="px-3 py-1.5 rounded-[6px] text-[12px] font-body border border-accent/30 text-accent hover:bg-accent/10 transition-colors"
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 14, verticalAlign: 'middle' }}>bookmark_add</span> Save
                  </button>
                </div>
              </div>

              {summary && (
                <div className="bg-accent/[0.06] border border-accent/25 rounded-[12px] p-4 mb-5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="material-symbols-outlined text-accent" style={{ fontSize: 16 }}>auto_awesome</span>
                    <h3 className="text-[13px] text-accent font-display">AI Summary</h3>
                  </div>
                  <p className="text-[13px] text-ivory/90 font-body leading-relaxed whitespace-pre-wrap">{summary}</p>
                </div>
              )}

              {/* Summary Cards */}
              <div className="resp-stats-4 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 mb-5">
                <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                  <span className="text-[11px] text-ash font-body uppercase">Total Return</span>
                  <div className={`text-[20px] font-display font-bold tabular-nums ${result.totalReturnPercent >= 0 ? 'text-gain' : 'text-loss'}`}>
                    {result.totalReturnPercent >= 0 ? '+' : ''}{result.totalReturnPercent.toFixed(2)}%
                  </div>
                  <span className="text-[11px] text-fog font-mono">${result.totalReturn.toFixed(0)}</span>
                </div>
                {!isPortfolioResult(result) && (
                  <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                    <span className="text-[11px] text-ash font-body uppercase">Buy & Hold</span>
                    <div className={`text-[20px] font-display font-bold tabular-nums ${result.buyHoldReturnPercent >= 0 ? 'text-gain' : 'text-loss'}`}>
                      {result.buyHoldReturnPercent >= 0 ? '+' : ''}{result.buyHoldReturnPercent.toFixed(2)}%
                    </div>
                    <span className="text-[11px] text-fog font-mono">${result.buyHoldReturn.toFixed(0)}</span>
                  </div>
                )}
                <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                  <span className="text-[11px] text-ash font-body uppercase">Max Drawdown</span>
                  <div className="text-[20px] font-display font-bold tabular-nums text-loss">
                    -{result.maxDrawdown.toFixed(2)}%
                  </div>
                </div>
                <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                  <span className="text-[11px] text-ash font-body uppercase">Sharpe Ratio</span>
                  <div className="text-[20px] font-display font-bold tabular-nums text-ivory">
                    {result.sharpeRatio.toFixed(2)}
                  </div>
                </div>
                {(result as any).totalFees !== undefined && (
                  <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                    <span className="text-[11px] text-ash font-body uppercase">Total Fees</span>
                    <div className="text-[20px] font-display font-bold tabular-nums text-ivory">
                      ${((result as any).totalFees || 0).toFixed(2)}
                    </div>
                  </div>
                )}
                {!isPortfolioResult(result) && result.exposurePct !== undefined && (
                  <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                    <span className="text-[11px] text-ash font-body uppercase">Exposure</span>
                    <div className="text-[20px] font-display font-bold tabular-nums text-ivory">
                      {(result.exposurePct || 0).toFixed(1)}%
                    </div>
                    <span className="text-[11px] text-fog font-body">time invested</span>
                  </div>
                )}
              </div>

              {/* Out-of-sample / Walk-forward metrics */}
              {!isPortfolioResult(result) && oos && (
                <div className="bg-accent/[0.06] border border-accent/25 rounded-[12px] p-4 mb-5">
                  <div className="flex items-center gap-2 mb-3">
                    <span className="material-symbols-outlined text-accent" style={{ fontSize: 16 }}>insights</span>
                    <h3 className="text-[13px] text-accent font-display">Out-of-Sample / Walk-forward</h3>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                      <span className="text-[11px] text-ash font-body uppercase">OOS Return</span>
                      <div className={`text-[18px] font-display font-bold tabular-nums ${oos.oosReturn >= 0 ? 'text-gain' : 'text-loss'}`}>
                        {oos.oosReturn >= 0 ? '+' : ''}{oos.oosReturn.toFixed(2)}%
                      </div>
                    </div>
                    <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                      <span className="text-[11px] text-ash font-body uppercase">OOS Sharpe</span>
                      <div className="text-[18px] font-display font-bold tabular-nums text-ivory">
                        {oos.oosSharpe.toFixed(2)}
                      </div>
                    </div>
                    <div className="bg-white/[0.02] border border-hairline rounded-[8px] p-3">
                      <span className="text-[11px] text-ash font-body uppercase">Folds</span>
                      <div className="text-[18px] font-display font-bold tabular-nums text-ivory">
                        {oos.folds}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Equity Curve */}
              <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-5 mb-5">
                <h3 className="text-[14px] text-ivory font-display mb-3">Equity Curve</h3>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={result.equityCurve}>
                      <defs>
                        <linearGradient id="equityGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={result.totalReturnPercent >= 0 ? '#22c55e' : '#ef4444'} stopOpacity={0.3} />
                          <stop offset="95%" stopColor={result.totalReturnPercent >= 0 ? '#22c55e' : '#ef4444'} stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false} domain={['auto', 'auto']} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#1a1a1a', border: '1px solid #333', borderRadius: 6, fontSize: 12 }}
                        formatter={(value: any) => [`$${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`, 'Portfolio']}
                      />
                      <Area type="monotone" dataKey="value" stroke={result.totalReturnPercent >= 0 ? '#22c55e' : '#ef4444'} fill="url(#equityGrad)" strokeWidth={2} dot={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Monthly returns */}
              {!isPortfolioResult(result) && result.monthlyReturns && result.monthlyReturns.length > 0 && (
                <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-5 mb-5">
                  <div className="flex items-baseline justify-between mb-3 flex-wrap gap-2">
                    <h3 className="text-[14px] text-ivory font-display">Monthly Returns</h3>
                    <div className="flex gap-4 text-[11px] font-body">
                      <span className="text-fog">Best month <b className="text-gain tabular-nums">{(result.bestMonthPct || 0).toFixed(2)}%</b></span>
                      <span className="text-fog">Worst month <b className="text-loss tabular-nums">{(result.worstMonthPct || 0).toFixed(2)}%</b></span>
                    </div>
                  </div>
                  <div className="h-48">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={result.monthlyReturns} margin={{ top: 5, right: 10, bottom: 0, left: -10 }}>
                        <XAxis dataKey="month" tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false} tickFormatter={(v: number) => v.toFixed(0) + '%'} />
                        <Tooltip
                          contentStyle={{ backgroundColor: '#1c1c1e', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, fontSize: 12 }}
                          formatter={(value: any) => [value.toFixed(2) + '%', 'Return']}
                        />
                        <Bar dataKey="returnPct" radius={[3, 3, 0, 0]}>
                          {result.monthlyReturns.map((m, i) => (
                            <Cell key={i} fill={m.returnPct >= 0 ? '#30D158' : '#FF453A'} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Portfolio allocation */}
              {isPortfolioResult(result) && (
                <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-5">
                  <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Allocation</h3>
                  <div className="flex flex-wrap gap-2">
                    {result.allocation.map(a => (
                      <div key={a.symbol} className="px-3 py-1.5 rounded-[6px] bg-white/[0.04] border border-hairline">
                        <span className="text-[12px] text-accent font-mono">{a.symbol}</span>
                        <span className="text-[12px] text-fog ml-2">{a.weight.toFixed(1)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Trade Stats */}
              <div className="grid grid-cols-2 gap-4 mb-5">
                <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4">
                  <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Trade Statistics</h3>
                  <div className="space-y-2">
                    {[
                      ['Total Trades', result.totalTrades],
                      ['Winning Trades', result.winningTrades],
                      ['Losing Trades', result.losingTrades],
                      ['Win Rate', `${result.winRate.toFixed(1)}%`],
                      ['Annualized Return', `${result.annualizedReturn.toFixed(2)}%`],
                    ].map(([label, value]) => (
                      <div key={label} className="flex justify-between">
                        <span className="text-[12px] text-fog font-body">{label}</span>
                        <span className="text-[12px] text-ivory font-mono">{value}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4">
                  <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Performance</h3>
                  <div className="space-y-2">
                    {[
                      ['Initial Capital', `$${result.initialCapital.toLocaleString()}`],
                      ['Final Value', `$${result.finalValue.toLocaleString('en-US', { maximumFractionDigits: 0 })}`],
                      ['Total P&L', `$${result.totalReturn.toFixed(0)}`],
                      ['Period', `${result.startDate} to ${result.endDate}`],
                    ].map(([label, value]) => (
                      <div key={label} className="flex justify-between">
                        <span className="text-[12px] text-fog font-body">{label}</span>
                        <span className="text-[12px] text-ivory font-mono">{value}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Per-asset breakdown for portfolio */}
              {isPortfolioResult(result) && result.assetResults.length > 0 && (
                <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4 mb-5">
                  <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Per-Asset Results</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-hairline">
                          <th className="text-left text-[11px] text-ash font-body uppercase py-1.5">Symbol</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Return</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Trades</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Win %</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Max DD</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.assetResults.map(r => (
                          <tr key={r.symbol} className="border-b border-hairline/50">
                            <td className="text-[12px] text-ivory font-mono py-1.5">{r.symbol}</td>
                            <td className={`text-[12px] font-mono text-right py-1.5 ${r.totalReturnPercent >= 0 ? 'text-gain' : 'text-loss'}`}>
                              {r.totalReturnPercent >= 0 ? '+' : ''}{r.totalReturnPercent.toFixed(2)}%
                            </td>
                            <td className="text-[12px] text-ivory font-mono text-right py-1.5">{r.totalTrades}</td>
                            <td className="text-[12px] text-ivory font-mono text-right py-1.5">{r.winRate.toFixed(1)}%</td>
                            <td className="text-[12px] text-loss font-mono text-right py-1.5">-{r.maxDrawdown.toFixed(2)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Trades Log (single asset) */}
              {!isPortfolioResult(result) && result.trades.length > 0 && (
                <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-4">
                  <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Trade Log</h3>
                  <div className="max-h-48 overflow-y-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-hairline">
                          <th className="text-left text-[11px] text-ash font-body uppercase py-1.5">Date</th>
                          <th className="text-left text-[11px] text-ash font-body uppercase py-1.5">Type</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Price</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Qty</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Value</th>
                          <th className="text-right text-[11px] text-ash font-body uppercase py-1.5">Fees</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.trades.map((t, i) => (
                          <tr key={i} className="border-b border-hairline/50">
                            <td className="text-[12px] text-ivory font-mono py-1.5">{t.date}</td>
                            <td className={`text-[12px] font-mono py-1.5 ${t.type === 'buy' ? 'text-gain' : 'text-loss'}`}>
                              {t.type.toUpperCase()}
                            </td>
                            <td className="text-[12px] text-ivory font-mono text-right py-1.5">${t.price.toFixed(2)}</td>
                            <td className="text-[12px] text-ivory font-mono text-right py-1.5">{t.quantity}</td>
                            <td className="text-[12px] text-ivory font-mono text-right py-1.5">${t.value.toLocaleString('en-US', { maximumFractionDigits: 0 })}</td>
                            <td className="text-[12px] text-ash font-mono text-right py-1.5">${(t.fees || 0).toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="bg-white/[0.02] border border-hairline rounded-[12px] p-8 flex flex-col items-center justify-center h-full min-h-[500px]">
              <span className="material-symbols-outlined text-[48px] text-ash/30 mb-4">analytics</span>
              <p className="text-[14px] text-fog font-body text-center">Configure a strategy and run the backtest</p>
              <p className="text-[12px] text-ash font-body text-center mt-1">Results will show equity curve, trade statistics, and performance metrics</p>
            </div>
          )}

          {/* Saved comparisons */}
          {showSaved && (
            <div ref={savedPanelRef} className="mt-5 bg-white/[0.02] border border-hairline rounded-[12px] p-4">
              <h3 className="text-[13px] text-ash font-body uppercase tracking-wider mb-3">Saved Backtests & Compare</h3>
              {saved.length === 0 ? (
                <p className="text-[12px] text-ash font-body">No saved backtests yet. Run one and click Save.</p>
              ) : (
                <>
                  <div className="space-y-2 mb-4">
                    {saved.map(s => {
                      const r = s.result
                      const isPort = isPortfolioResult(r)
                      const sym = isPort ? (r as PortfolioBacktestResult).symbols.join(', ') : (r as BacktestResult).symbol
                      return (
                        <div key={s.id} className="flex items-center gap-2 bg-white/[0.04] rounded-[6px] px-3 py-2">
                          <input
                            type="checkbox"
                            checked={compareIds.includes(s.id)}
                            onChange={() => toggleCompare(s.id)}
                            className="accent-[#3CD1C6]"
                          />
                          <span className="text-[12px] text-ivory font-mono flex-1">{sym}</span>
                          <span className="text-[11px] text-accent">{strategyLabel(r.strategy)}</span>
                          <span className={`text-[12px] font-mono ${r.totalReturnPercent >= 0 ? 'text-gain' : 'text-loss'}`}>
                            {r.totalReturnPercent.toFixed(2)}%
                          </span>
                          <button onClick={() => { window.api.deleteSavedBacktest(s.id); loadSaved() }} className="text-ash hover:text-loss">
                            <span className="material-symbols-outlined" style={{ fontSize: 14 }}>delete</span>
                          </button>
                        </div>
                      )
                    })}
                  </div>
                  {cmp && cmp.series.length > 0 && (
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={compareChartData}>
                          <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} axisLine={false} tickLine={false} />
                          <Tooltip contentStyle={{ backgroundColor: '#1a1a1a', border: '1px solid #333', borderRadius: 6, fontSize: 12 }} />
                          <Legend wrapperStyle={{ fontSize: 11 }} />
                          {cmp.series.map((ser, i) => (
                            <Line
                              key={ser.id}
                              type="monotone"
                              dataKey={ser.id}
                              name={`${ser.label} (${strategyLabel(ser.strategy)})`}
                              stroke={compareColors[i % compareColors.length]}
                              strokeWidth={2}
                              dot={false}
                              connectNulls
                            />
                          ))}
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
