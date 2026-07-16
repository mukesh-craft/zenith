import { getDb } from '../storage/db'
import { getQuote, getStockNews } from './yahooFinance'
import { Notification } from 'electron'

export type AlertType = 'price_above' | 'price_below' | 'percent_change' | 'keyword'

export interface Alert {
  id: string
  symbol: string
  type: AlertType
  value: number
  keyword: string
  note: string
  active: number
  triggered: number
  created_at: string
  last_checked?: string
}

export interface CreateAlertInput {
  symbol: string
  type: AlertType
  value: number
  keyword?: string
  note?: string
}

function genId(): string {
  return 'al_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

export function createAlert(input: CreateAlertInput): Alert {
  const db = getDb()
  const id = genId()
  db.prepare(
    `INSERT INTO alerts (id, symbol, type, value, keyword, note, active, triggered)
     VALUES (?, ?, ?, ?, ?, ?, 1, 0)`,
  ).run(id, input.symbol.toUpperCase(), input.type, input.value, input.keyword || '', input.note || '')
  return getAlert(id)!
}

export function getAlert(id: string): Alert | null {
  const db = getDb()
  return (db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as Alert) || null
}

export function listAlerts(onlyActive = false): Alert[] {
  const db = getDb()
  const rows = onlyActive
    ? (db.prepare('SELECT * FROM alerts WHERE active = 1 ORDER BY created_at DESC').all() as Alert[])
    : (db.prepare('SELECT * FROM alerts ORDER BY created_at DESC').all() as Alert[])
  return rows
}

export function deleteAlert(id: string): boolean {
  const db = getDb()
  const r = db.prepare('DELETE FROM alerts WHERE id = ?').run(id)
  return r.changes > 0
}

export function toggleAlert(id: string, active: number): Alert | null {
  const db = getDb()
  db.prepare('UPDATE alerts SET active = ? WHERE id = ?').run(active ? 1 : 0, id)
  return getAlert(id)
}

function notify(alert: Alert, message: string): void {
  try {
    new Notification({ title: `Alert: ${alert.symbol}`, body: message }).show()
  } catch {
    /* notifications unsupported in some environments */
  }
}

interface EvalResult {
  fired: Alert[]
  checked: number
}

export async function evaluateAlerts(): Promise<EvalResult> {
  const active = listAlerts(true)
  const fired: Alert[] = []
  const db = getDb()
  for (const a of active) {
    let hit = false
    let msg = ''
    try {
      if (a.type === 'keyword') {
        const news = await getStockNews(a.symbol)
        const kw = (a.keyword || '').toLowerCase()
        const match = news.find((n) => (n.title || '').toLowerCase().includes(kw))
        if (match) {
          hit = true
          msg = `Keyword "${a.keyword}" mentioned in: ${match.title}`
        }
      } else {
        const q = await getQuote(a.symbol)
        if (q && q.price > 0) {
          if (a.type === 'price_above' && q.price >= a.value) {
            hit = true
            msg = `${a.symbol} crossed above ${a.value} (now ${q.price.toFixed(2)})`
          } else if (a.type === 'price_below' && q.price <= a.value) {
            hit = true
            msg = `${a.symbol} dropped below ${a.value} (now ${q.price.toFixed(2)})`
          } else if (a.type === 'percent_change' && Math.abs(q.changePercent) >= a.value) {
            hit = true
            msg = `${a.symbol} moved ${q.changePercent.toFixed(2)}% (threshold ${a.value}%)`
          }
        }
      }
    } catch {
      /* skip on fetch error */
    }
    db.prepare("UPDATE alerts SET last_checked = datetime('now') WHERE id = ?").run(a.id)
    if (hit) {
      db.prepare('UPDATE alerts SET triggered = 1, active = 0 WHERE id = ?').run(a.id)
      fired.push(a)
      notify(a, msg)
    }
  }
  return { fired, checked: active.length }
}

let timer: NodeJS.Timeout | null = null

export function startAlertEngine(intervalMs = 60_000): void {
  if (timer) return
  // Run once shortly after start, then on interval.
  timer = setInterval(() => {
    evaluateAlerts().catch(() => {})
  }, intervalMs)
}

export function stopAlertEngine(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
