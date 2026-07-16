import { useState, useEffect, useCallback } from 'react'

type AlertType = 'price_above' | 'price_below' | 'percent_change' | 'keyword'

interface Alert { id: string; symbol: string; type: AlertType; value: number; keyword: string; note: string; active: number; triggered: number; created_at: string }

export default function Alerts() {
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [symbol, setSymbol] = useState('RELIANCE.NS')
  const [type, setType] = useState<AlertType>('price_above')
  const [value, setValue] = useState('')
  const [keyword, setKeyword] = useState('')
  const [note, setNote] = useState('')
  const [log, setLog] = useState<string>('')

  const load = useCallback(async () => {
    const a = await window.api.listAlerts(false)
    setAlerts(Array.isArray(a) ? a : [])
  }, [])

  useEffect(() => { load() }, [load])

  const create = async () => {
    if (!value && type !== 'keyword') return
    if (type === 'keyword' && !keyword) return
    const r = await window.api.createAlert({
      symbol: symbol.toUpperCase(),
      type,
      value: type === 'keyword' ? 0 : +value,
      keyword: type === 'keyword' ? keyword : '',
      note,
    })
    if (r && !r.error) { setLog(`Created alert for ${symbol}.`); load() }
    else setLog('Failed to create alert.')
  }

  const remove = async (id: string) => { await window.api.deleteAlert(id); load() }
  const toggle = async (a: Alert) => { await window.api.toggleAlert(a.id, a.active ? 0 : 1); load() }
  const checkNow = async () => {
    const res = await window.api.checkAlerts()
    setLog(`Checked ${res?.checked ?? 0} alerts; ${res?.fired?.length ?? 0} fired.`)
    load()
  }

  const card = 'bg-ink/60 border border-hairline rounded-xl p-4'
  const label = 'text-[11px] uppercase tracking-wide text-fog/60'
  const inputCls = 'bg-ink border border-hairline rounded-md px-2 py-1 text-sm text-fog outline-none focus:border-brass w-full'

  return (
    <div className="min-h-screen bg-ink text-fog font-body p-4 md:p-6 max-w-[1000px] mx-auto">
      <h1 className="text-2xl font-display text-brass mb-1">Alerts Engine</h1>
      <p className="text-sm text-fog/60 mb-5">Price, percent-move and keyword triggers. The engine evaluates every 60s and fires desktop notifications.</p>

      <div className={card + ' mb-4'}>
        <h2 className="text-sm font-semibold text-brass mb-3">New Alert</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div><div className={label}>Symbol</div><input className={inputCls} value={symbol} onChange={(e) => setSymbol(e.target.value)} /></div>
          <div><div className={label}>Type</div>
            <select className={inputCls} value={type} onChange={(e) => setType(e.target.value as AlertType)}>
              <option value="price_above">Price ≥</option>
              <option value="price_below">Price ≤</option>
              <option value="percent_change">% move ≥</option>
              <option value="keyword">News keyword</option>
            </select>
          </div>
          {type === 'keyword' ? (
            <div><div className={label}>Keyword</div><input className={inputCls} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="results, merger…" /></div>
          ) : (
            <div><div className={label}>{type === 'percent_change' ? 'Percent %' : 'Price'}</div><input className={inputCls} type="number" value={value} onChange={(e) => setValue(e.target.value)} /></div>
          )}
          <div><div className={label}>Note</div><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional" /></div>
        </div>
        <div className="flex gap-2 mt-3">
          <button onClick={create} className="px-3 py-1.5 rounded-md bg-brass/20 text-brass text-xs">Create Alert</button>
          <button onClick={checkNow} className="px-3 py-1.5 rounded-md bg-ink/40 text-fog text-xs">Check Now</button>
        </div>
        {log && <div className="text-xs text-fog/60 mt-2">{log}</div>}
      </div>

      <div className={card}>
        <h2 className="text-sm font-semibold text-brass mb-3">Your Alerts</h2>
        <div className="space-y-2">
          {alerts.map((a) => (
            <div key={a.id} className="flex items-center justify-between rounded-lg bg-ink/40 p-3 text-sm">
              <div>
                <div className="font-semibold">{a.symbol}</div>
                <div className="text-fog/60 text-xs">
                  {a.type === 'keyword' ? `news contains "${a.keyword}"` :
                   a.type === 'price_above' ? `price ≥ ${a.value}` :
                   a.type === 'price_below' ? `price ≤ ${a.value}` :
                   `|% move| ≥ ${a.value}%`}
                  {a.note ? ` · ${a.note}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className={'text-[10px] px-2 py-0.5 rounded-full ' + (a.triggered ? 'bg-rose-500/20 text-rose-300' : a.active ? 'bg-emerald-500/20 text-emerald-300' : 'bg-fog/10 text-fog/50')}>
                  {a.triggered ? 'Triggered' : a.active ? 'Active' : 'Paused'}
                </span>
                <button onClick={() => toggle(a)} className="text-xs text-brass">{a.active ? 'Pause' : 'Resume'}</button>
                <button onClick={() => remove(a.id)} className="text-xs text-rose-400">✕</button>
              </div>
            </div>
          ))}
          {!alerts.length && <div className="text-center text-fog/40 p-4">No alerts yet.</div>}
        </div>
      </div>
    </div>
  )
}
