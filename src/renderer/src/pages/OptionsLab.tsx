import { useState, useEffect, useCallback } from 'react'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'

interface ChainRow { strike: number; lastPrice: number; bid: number; ask: number; volume: number; openInterest: number; impliedVolatility: number; delta: number; gamma: number; vega: number; theta: number; rho: number; inTheMoney: boolean }
interface Chain { symbol: string; underlyingPrice: number; expirations: string[]; expiration: string; calls: ChainRow[]; puts: ChainRow[] }

interface Leg { type: 'call' | 'put'; side: 'buy' | 'sell'; strike: number; premium: number; quantity: number }

export default function OptionsLab() {
  const [symbol, setSymbol] = useState('RELIANCE.NS')
  const [chain, setChain] = useState<Chain | null>(null)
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
        if (!exp && c.expirations?.length) setExpiration(c.expiration)
        setS(c.underlyingPrice || 100)
      } else {
        setChain(null)
        setError(c?.error ? String(c.error) : `No option chain for "${sym}". Try a symbol with listed options (e.g. RELIANCE.NS, INFY.NS, AAPL).`)
      }
    } catch (e: any) {
      setChain(null)
      setError(e?.message || 'Failed to load option chain')
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { loadChain(symbol, expiration) }, [loadChain])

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

  const card = 'bg-ink/60 border border-hairline rounded-xl p-4'
  const label = 'text-[11px] uppercase tracking-wide text-fog/60'
  const inputCls = 'bg-ink border border-hairline rounded-md px-2 py-1 text-sm text-fog outline-none focus:border-brass w-full'

  return (
    <div className="min-h-screen bg-ink text-fog font-body p-4 md:p-6 max-w-[1400px] mx-auto">
      <h1 className="text-2xl font-display text-brass mb-1">Options Lab</h1>
      <p className="text-sm text-fog/60 mb-5">Black-Scholes pricing, live option chains, Greeks, and multi-leg strategy payoff modeling.</p>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Pricer */}
        <div className={card}>
          <h2 className="text-sm font-semibold text-brass mb-3">Option Pricer (Black-Scholes)</h2>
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
            <div className="mt-4 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-brass/10 p-2"><div className={label}>Price</div><div className="text-lg font-semibold text-brass">{priced.price?.toFixed(2)}</div></div>
              <div className="rounded-lg bg-ink/40 p-2"><div className={label}>IV (implied)</div><div className="text-lg">{priced.impliedVol?.toFixed(3)}</div></div>
              <div className="rounded-lg bg-ink/40 p-2"><div className={label}>Delta</div><div className="text-lg">{priced.greeks?.delta?.toFixed(3)}</div></div>
              <div className="rounded-lg bg-ink/40 p-2"><div className={label}>Gamma</div><div className="text-lg">{priced.greeks?.gamma?.toFixed(4)}</div></div>
              <div className="rounded-lg bg-ink/40 p-2"><div className={label}>Vega</div><div className="text-lg">{priced.greeks?.vega?.toFixed(3)}</div></div>
              <div className="rounded-lg bg-ink/40 p-2"><div className={label}>Theta</div><div className="text-lg">{priced.greeks?.theta?.toFixed(3)}</div></div>
            </div>
          )}
        </div>

        {/* Strategy builder */}
        <div className={card}>
          <h2 className="text-sm font-semibold text-brass mb-3">Strategy Builder</h2>
          <div className="flex gap-2 mb-3">
            <button onClick={() => addLeg('call')} className="px-3 py-1.5 rounded-md bg-emerald-500/20 text-emerald-300 text-xs">+ Long Call</button>
            <button onClick={() => addLeg('put')} className="px-3 py-1.5 rounded-md bg-rose-500/20 text-rose-300 text-xs">+ Long Put</button>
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
                  <Tooltip contentStyle={{ background: '#1a1a1a', border: '1px solid #333', fontSize: 12 }} />
                  <ReferenceLine y={0} stroke="#666" />
                  <ReferenceLine x={S} stroke="#d4af37" strokeDasharray="3 3" />
                  <Line type="monotone" dataKey="pnl" stroke="#d4af37" dot={false} strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Live chain */}
      <div className={card + ' mt-5'}>
        <div className="flex flex-wrap items-end gap-3 mb-3">
          <div className="w-44"><div className={label}>Symbol</div>
            <input className={inputCls} value={symbol} onChange={(e) => setSymbol(e.target.value)} onBlur={() => loadChain(symbol, '')} onKeyDown={(e) => { if (e.key === 'Enter') loadChain(symbol, '') }} />
          </div>
          <div className="w-44"><div className={label}>Expiration</div>
            <select className={inputCls} value={expiration} onChange={(e) => { setExpiration(e.target.value); loadChain(symbol, e.target.value) }}>
              {chain?.expirations?.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
          </div>
          <button onClick={() => loadChain(symbol, expiration)} className="px-3 py-1.5 rounded-md bg-brass/20 text-brass text-xs">{loading ? 'Loading…' : 'Refresh'}</button>
          {chain && <span className="text-xs text-fog/60">Spot: <b className="text-fog">{chain.underlyingPrice?.toFixed(2)}</b></span>}
        </div>
        {error && !loading && (
          <div className="mb-3 text-[12px] text-loss bg-loss/10 border border-loss/30 rounded-md px-3 py-2 font-body">{error}</div>
        )}
        {!chain && !loading && !error && (
          <div className="mb-3 text-[12px] text-fog/60 font-body">Enter a symbol with listed options and press Enter to load its chain.</div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {['calls', 'puts'].map((side) => (
            <div key={side}>
              <h3 className="text-xs font-semibold uppercase text-fog/60 mb-2">{side === 'calls' ? 'Calls' : 'Puts'}</h3>
              <div className="overflow-auto max-h-80">
                <table className="w-full text-xs">
                  <thead className="text-fog/50 sticky top-0 bg-ink">
                    <tr><th className="text-left p-1">Strike</th><th className="text-right p-1">Last</th><th className="text-right p-1">IV</th><th className="text-right p-1">Δ</th><th className="text-right p-1">γ</th><th className="text-right p-1">Θ</th><th className="text-right p-1">OI</th></tr>
                  </thead>
                  <tbody>
                    {(chain?.[side as 'calls' | 'puts'] || []).map((row, i) => (
                      <tr key={i} className="border-t border-hairline/50 hover:bg-ink/40 cursor-pointer" onClick={() => { setK(row.strike); setS(chain!.underlyingPrice); }}>
                        <td className="p-1">{row.strike}</td>
                        <td className="p-1 text-right">{row.lastPrice?.toFixed(2)}</td>
                        <td className="p-1 text-right">{row.impliedVolatility ? (row.impliedVolatility * 100).toFixed(1) + '%' : '—'}</td>
                        <td className="p-1 text-right">{row.delta?.toFixed(2)}</td>
                        <td className="p-1 text-right">{row.gamma?.toFixed(3)}</td>
                        <td className="p-1 text-right">{row.theta?.toFixed(2)}</td>
                        <td className="p-1 text-right">{row.openInterest}</td>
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
