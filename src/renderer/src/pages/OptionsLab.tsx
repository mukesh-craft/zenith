import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'

interface ChainRow { strike: number; lastPrice: number; bid: number; ask: number; volume: number; openInterest: number; impliedVolatility: number; delta: number; gamma: number; vega: number; theta: number; rho: number; inTheMoney: boolean }
interface Chain { symbol: string; underlyingPrice: number; expirations: string[]; expiration: string; calls: ChainRow[]; puts: ChainRow[] }

interface Leg { type: 'call' | 'put'; side: 'buy' | 'sell'; strike: number; premium: number; quantity: number }

export default function OptionsLab() {
  const [symbol, setSymbol] = useState('RELIANCE.NS')
  const [symbolInput, setSymbolInput] = useState('RELIANCE.NS')
  const [suggestions, setSuggestions] = useState<any[]>([])
  const [searching, setSearching] = useState(false)
  const [chain, setChain] = useState<Chain | null>(null)
  const chainRef = useRef<Chain | null>(null)
  const [expirations, setExpirations] = useState<string[]>([])
  const [expiration, setExpiration] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Single-option pricer
  const [S, setS] = useState(100)
  const [K, setK] = useState(100)
  const [days, setDays] = useState(30)
  const [r, setR] = useState(0.06)
  const [sigma, setSigma] = useState(0.25)
  const [otype, setOtype] = useState<'call' | 'put'>('call')
  const [priced, setPriced] = useState<any>(null)

  // Strategy builder
  const [legs, setLegs] = useState<Leg[]>([])
  const [payoff, setPayoff] = useState<{ underlying: number; pnl: number }[]>([])

  const loadChain = useCallback(async (sym: string, exp?: string) => {
    setLoading(true)
    setError(null)
    try {
      const c = await window.api.getOptionChain(sym.trim(), exp || undefined)
      if (c && !c.error) {
        setChain(c)
        chainRef.current = c
        if (c.expirations?.length) setExpirations(c.expirations)
        if (!exp && c.expirations?.length) setExpiration(c.expiration)
        setS(c.underlyingPrice || 100)
      } else {
        // keep previous chain visible on transient errors
        setError((chainRef.current ? 'Showing the previous chain. ' : '') + (c?.error ? String(c.error) : `No option chain for "${sym}". Try a symbol with listed options (e.g. RELIANCE.NS, INFY.NS, AAPL).`))
      }
    } catch (e: any) {
      // keep previous chain visible on transient errors
      setError((chainRef.current ? 'Showing the previous chain. ' : '') + (e?.message || 'Failed to load option chain'))
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { loadChain(symbol, expiration) }, [loadChain])

  useEffect(() => {
    const qtext = symbolInput.trim()
    if (qtext.length < 2 || qtext === symbol) { setSuggestions([]); return }
    let cancelled = false
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        let results: any[] = []
        try { results = await window.api.searchMarketSymbols(qtext) } catch {}
        if (!cancelled && (!results || results.length === 0)) {
          try {
            const ai = await window.api.aiSearchTickers(qtext)
            const tick = ai?.tickers || []
            results = tick.map((x: any) => ({ symbol: x.symbol || '', name: x.name || x.symbol || '', exchange: x.exchange || '', type: x.assetType || 'EQUITY' }))
          } catch {}
        }
        if (cancelled) return
        const filtered = (results || []).filter((r: any) => r?.symbol && r.type !== 'CRYPTOCURRENCY' && r.type !== 'CURRENCY')
        setSuggestions(filtered.slice(0, 8))
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 350)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [symbolInput, symbol])

  const pickSymbol = (ticker: string) => {
    const t = ticker.trim()
    if (!t) return
    setSymbol(t)
    setSymbolInput(t)
    setSuggestions([])
    setExpiration('')
    loadChain(t, '')
  }

  const submitSymbol = () => {
    if (suggestions.length > 0) { pickSymbol(suggestions[0].symbol); return }
    const t = symbolInput.trim()
    if (!t || t === symbol) { setSuggestions([]); return }
    setSymbol(t)
    setExpiration('')
    loadChain(t, '')
  }

  const priceSingle = useCallback(async () => {
    if (![S, K, days, r, sigma].every((v) => Number.isFinite(v))) { setPriced(null); return }
    const r2 = await window.api.priceOption(S, K, Math.max(0, days) / 365, r, Math.max(0.0001, sigma), otype)
    if (r2 && !r2.error) setPriced(r2)
    else setPriced({ error: (r2 as any)?.error || 'Pricing failed' } as any)
  }, [S, K, days, r, sigma, otype])

  useEffect(() => { priceSingle() }, [priceSingle])

  const recomputePayoff = useCallback(async () => {
    if (!legs.length) { setPayoff([]); return }
    const pts = await window.api.getOptionPayoff(legs, S || 100)
    if (Array.isArray(pts)) setPayoff(pts)
  }, [legs, S])

  useEffect(() => { recomputePayoff() }, [recomputePayoff])

  const addLeg = (type: 'call' | 'put') => {
    setLegs([...legs, { type, side: 'buy', strike: K, premium: 0, quantity: 1 }])
  }
  const updateLeg = (i: number, patch: Partial<Leg>) => {
    setLegs(legs.map((l, idx) => idx === i ? { ...l, ...patch } : l))
  }
  const removeLeg = (i: number) => setLegs(legs.filter((_, idx) => idx !== i))

  const payoffStats = useMemo(() => {
    const bes: number[] = []
    let hi = -Infinity
    let lo = Infinity
    for (let i = 0; i < payoff.length; i++) {
      hi = Math.max(hi, payoff[i].pnl)
      lo = Math.min(lo, payoff[i].pnl)
      if (i > 0) {
        const a = payoff[i - 1]
        const b = payoff[i]
        if ((a.pnl < 0 && b.pnl >= 0) || (a.pnl > 0 && b.pnl <= 0)) {
          const x = a.underlying + (0 - a.pnl) * (b.underlying - a.underlying) / Math.max(1e-9, b.pnl - a.pnl)
          bes.push(Math.round(x * 100) / 100)
        }
      }
    }
    return { breakevens: bes, maxProfit: payoff.length ? hi : 0, maxLoss: payoff.length ? lo : 0 }
  }, [payoff])

  const card = 'bg-slate border border-hairline rounded-[10px] p-5'
  const label = 'text-[11px] uppercase tracking-wide text-ash font-body'
  const inputCls = 'bg-ink border border-hairline rounded-md px-2 py-1.5 text-sm text-ivory font-body outline-none focus:border-brass w-full'

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-[22px] font-semibold text-ivory tracking-tight">Options Lab</h2>
          <p className="text-[12px] text-ash font-body mt-0.5">Black-Scholes pricing, live option chains, Greeks, and multi-leg strategy payoff modeling.</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-brass" style={{ fontSize: 20 }}>candlestick_chart</span>
          <span className="text-[11px] text-fog font-body">Greeks backfilled from Black-Scholes when a feed omits them</span>
        </div>
      </div>

      <div className="resp-stack-12 grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Pricer */}
        <div className={card}>
          <h3 className="text-[14px] font-semibold text-ivory font-body mb-3">Option Pricer (Black-Scholes)</h3>
          <div className="grid grid-cols-2 gap-3">
            <div><div className={label}>Spot (S)</div><input className={inputCls} type="number" value={S} onChange={(e) => setS(+e.target.value)} /></div>
            <div><div className={label}>Strike (K)</div><input className={inputCls} type="number" value={K} onChange={(e) => setK(+e.target.value)} /></div>
            <div><div className={label}>Days to expiry</div><input className={inputCls} type="number" value={days} onChange={(e) => setDays(+e.target.value)} /></div>
            <div><div className={label}>Risk-free r</div><input className={inputCls} type="number" step="0.01" value={r} onChange={(e) => setR(+e.target.value)} /></div>
            <div><div className={label}>Volatility σ</div><input className={inputCls} type="number" step="0.01" value={sigma} onChange={(e) => setSigma(+e.target.value)} /></div>
            <div><div className={label}>Type</div>
              <select className={inputCls} value={otype} onChange={(e) => setOtype(e.target.value as any)}>
                <option value="call">Call</option><option value="put">Put</option>
              </select>
            </div>
          </div>
          {priced?.error && (
            <div className="mt-4 text-[12px] text-loss bg-loss/10 border border-loss/30 rounded-md px-3 py-2 font-body">{priced.error}</div>
          )}
          {priced && !priced.error && (
            <div className="resp-greeks mt-4 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-brass/10 p-2"><div className={label}>Price</div><div className="text-lg font-semibold text-brass tabular-nums">{priced.price?.toFixed(2)}</div></div>
              <div className="rounded-lg bg-ink/60 border border-hairline p-2"><div className={label}>Sigma (vol)</div><div className="text-lg text-ivory tabular-nums">{priced.impliedVol?.toFixed(3)}</div></div>
              <div className="rounded-lg bg-ink/60 border border-hairline p-2"><div className={label}>Delta</div><div className="text-lg text-ivory tabular-nums">{priced.greeks?.delta?.toFixed(3)}</div></div>
              <div className="rounded-lg bg-ink/60 border border-hairline p-2"><div className={label}>Gamma</div><div className="text-lg text-ivory tabular-nums">{priced.greeks?.gamma?.toFixed(4)}</div></div>
              <div className="rounded-lg bg-ink/60 border border-hairline p-2"><div className={label}>Vega</div><div className="text-lg text-ivory tabular-nums">{priced.greeks?.vega?.toFixed(3)}</div></div>
              <div className="rounded-lg bg-ink/60 border border-hairline p-2"><div className={label}>Theta</div><div className="text-lg text-ivory tabular-nums">{priced.greeks?.theta?.toFixed(3)}</div></div>
              <div className="rounded-lg bg-ink/60 border border-hairline p-2"><div className={label}>Rho</div><div className="text-lg text-ivory tabular-nums">{priced.greeks?.rho?.toFixed(3)}</div></div>
            </div>
          )}
          {priced && !priced.error && typeof priced.breakeven === 'number' && (
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] font-body">
              <span className="text-fog">Intrinsic <b className="text-ivory tabular-nums">{priced.intrinsicValue?.toFixed(2)}</b></span>
              <span className="text-fog">Time value <b className="text-ivory tabular-nums">{priced.extrinsicValue?.toFixed(2)}</b></span>
              <span className="text-fog">Breakeven <b className="text-brass tabular-nums">{priced.breakeven?.toFixed(2)}</b></span>
              <span className="text-fog">Moneyness <b className="text-ivory tabular-nums">{priced.moneynessPct?.toFixed(1)}%</b></span>
            </div>
          )}
        </div>

        {/* Strategy builder */}
        <div className={card}>
          <h3 className="text-[14px] font-semibold text-ivory font-body mb-3">Strategy Builder</h3>
          <div className="flex gap-2 mb-3">
            <button onClick={() => addLeg('call')} className="px-3 py-1.5 rounded-md bg-gain/15 text-gain text-xs font-body">+ Long Call</button>
            <button onClick={() => addLeg('put')} className="px-3 py-1.5 rounded-md bg-loss/15 text-loss text-xs font-body">+ Long Put</button>
          </div>
          <div className="space-y-2 max-h-44 overflow-auto">
            {legs.map((l, i) => (
              <div key={i} className="grid grid-cols-5 gap-1 items-center text-xs">
                <select className={inputCls} value={l.type} onChange={(e) => updateLeg(i, { type: e.target.value as any })}>
                  <option value="call">Call</option><option value="put">Put</option>
                </select>
                <select className={inputCls} value={l.side} onChange={(e) => updateLeg(i, { side: e.target.value as any })}>
                  <option value="buy">Buy</option><option value="sell">Sell</option>
                </select>
                <input className={inputCls} type="number" value={l.strike} onChange={(e) => updateLeg(i, { strike: +e.target.value })} title="Strike" />
                <input className={inputCls} type="number" value={l.premium} onChange={(e) => updateLeg(i, { premium: +e.target.value })} title="Premium" />
                <button onClick={() => removeLeg(i)} className="text-rose-400 text-center">✕</button>
              </div>
            ))}
            {!legs.length && <div className="text-fog/40 text-xs">Add legs to model a payoff diagram.</div>}
          </div>
          {payoff.length > 0 && (
            <div className="h-56 mt-3">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={payoff} margin={{ top: 10, right: 10, bottom: 0, left: -20 }}>
                  <XAxis dataKey="underlying" tick={{ fill: '#9aa0a6', fontSize: 10 }} />
                  <YAxis tick={{ fill: '#9aa0a6', fontSize: 10 }} />
                  <Tooltip contentStyle={{ background: '#1c1c1e', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, fontSize: 12 }} />
                  <ReferenceLine y={0} stroke="#666" />
                  <ReferenceLine x={S} stroke="#3CD1C6" strokeDasharray="3 3" />
                  <Line type="monotone" dataKey="pnl" stroke="#3CD1C6" dot={false} strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
          {payoff.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px] font-body">
              {payoffStats.breakevens.length > 0 && (
                <span className="text-fog">{payoffStats.breakevens.length > 1 ? 'Breakevens' : 'Breakeven'} <b className="text-brass tabular-nums">{payoffStats.breakevens.map((b) => b.toFixed(2)).join(' · ')}</b></span>
              )}
              <span className="text-fog">Max profit <b className="text-gain tabular-nums">{payoffStats.maxProfit.toFixed(0)}</b></span>
              <span className="text-fog">Max loss <b className="text-loss tabular-nums">{payoffStats.maxLoss.toFixed(0)}</b></span>
              <span className="text-ash text-[10px]">At expiry, per contract (100-unit multiplier)</span>
            </div>
          )}
        </div>
      </div>

      {/* Live chain */}
      <div className={card + ' mt-5'}>
        <div className="flex flex-wrap items-end gap-3 mb-3">
          <div className="relative w-56">
            <div className={label}>Symbol <span className="normal-case text-[10px]">(type a company name)</span></div>
            <input className={inputCls} value={symbolInput} placeholder="Reliance, AAPL, TCS…" onChange={(e) => setSymbolInput(e.target.value)} onBlur={submitSymbol} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitSymbol() } }} />
            {searching && <div className="absolute right-2 top-9 text-[10px] text-ash font-body">Searching…</div>}
            {suggestions.length > 0 && (
              <div className="mac-popover absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto p-1">
                {suggestions.map((r, i) => (
                  <button key={i} onMouseDown={(e) => { e.preventDefault(); pickSymbol(r.symbol) }} className="w-full px-3 py-2 flex items-center justify-between hover:bg-white/[0.04] rounded text-left">
                    <span className="min-w-0"><span className="text-[12px] text-ivory font-mono font-medium">{r.symbol}</span><span className="text-[11px] text-ash ml-2">{r.name}</span></span>
                    <span className="text-[10px] text-fog bg-slate px-1.5 py-0.5 rounded shrink-0 ml-2">{r.exchange || r.type || ''}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="w-44"><div className={label}>Expiration</div>
            <select className={inputCls + ' [color-scheme:dark]'} value={expiration} onChange={(e) => { setExpiration(e.target.value); loadChain(symbol, e.target.value) }}>
              {(expirations.length ? expirations : chain?.expirations || []).map((e) => <option key={e} value={e}>{e}</option>)}
              {expiration && !(expirations.length ? expirations : chain?.expirations || []).includes(expiration) && <option value={expiration}>{expiration}</option>}
            </select>
          </div>
          <button onClick={() => loadChain(symbol, expiration)} className="btn-brass px-3 py-1.5 text-xs font-body">{loading ? 'Loading…' : 'Refresh'}</button>
          {chain && <span className="text-xs text-fog/60">Spot: <b className="text-fog">{chain.underlyingPrice?.toFixed(2)}</b></span>}
        </div>
        {error && !loading && (
          <div className="mb-3 text-[12px] text-loss bg-loss/10 border border-loss/30 rounded-md px-3 py-2 font-body">{error}</div>
        )}
        {!chain && !loading && !error && (
          <div className="mb-3 text-[12px] text-fog/60 font-body">Enter a symbol with listed options and press Enter to load its chain.</div>
        )}
        <div className="text-[11px] text-ash font-body mb-2">Click any strike to load it into the pricer. ITM strikes are highlighted.</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {['calls', 'puts'].map((side) => (
            <div key={side}>
              <h3 className="text-xs font-semibold uppercase text-ash font-body mb-2">{side === 'calls' ? 'Calls' : 'Puts'}</h3>
              <div className="overflow-auto max-h-80 rounded-lg border border-hairline">
                <table className="w-full text-xs font-mono tabular-nums">
                  <thead className="text-ash sticky top-0 bg-slateRaised">
                    <tr><th className="text-left p-2">Strike</th><th className="text-right p-2">Last</th><th className="text-right p-2">Bid</th><th className="text-right p-2">Ask</th><th className="text-right p-2">IV</th><th className="text-right p-2">Δ</th><th className="text-right p-2">γ</th><th className="text-right p-2">Vega</th><th className="text-right p-2">Θ</th><th className="text-right p-2">OI</th></tr>
                  </thead>
                  <tbody>
                    {(chain?.[side as 'calls' | 'puts'] || []).map((row, i) => (
                      <tr key={i} className="border-t border-hairline/50 hover:bg-white/[0.04] cursor-pointer" onClick={() => { setK(row.strike); setS(chain!.underlyingPrice); }}>
                        <td className={row.inTheMoney ? 'p-2 text-brass font-semibold' : 'p-2 text-ivory'}>{row.strike}</td>
                        <td className="p-2 text-right text-ivory">{row.lastPrice?.toFixed(2)}</td>
                        <td className="p-2 text-right text-fog">{row.bid?.toFixed(2)}</td>
                        <td className="p-2 text-right text-fog">{row.ask?.toFixed(2)}</td>
                        <td className="p-2 text-right text-fog">{row.impliedVolatility ? (row.impliedVolatility * 100).toFixed(1) + '%' : '—'}</td>
                        <td className="p-2 text-right text-fog">{row.delta?.toFixed(2)}</td>
                        <td className="p-2 text-right text-fog">{row.gamma?.toFixed(3)}</td>
                        <td className="p-2 text-right text-fog">{row.vega?.toFixed(2)}</td>
                        <td className="p-2 text-right text-fog">{row.theta?.toFixed(2)}</td>
                        <td className="p-2 text-right text-fog">{row.openInterest}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
