import { getDb } from './db'

export interface Holding {
  id: string
  user_id: string | null
  ticker: string
  asset_type: string
  quantity: number
  avg_buy_price: number
  currency: string
  created_at: string
  updated_at: string
}

export interface Transaction {
  id: string
  holding_id: string
  type: string
  quantity: number
  price: number
  fees: number
  date: string
}

export interface HoldingWithValue extends Holding {
  current_price: number
  market_value: number
  unrealized_pnl: number
  pnl_percent: number
  day_change: number
  day_change_percent: number
}

function randomId(): string {
  return crypto.randomUUID()
}

export function addHolding(userId: string, ticker: string, assetType: string, quantity: number, avgBuyPrice: number, currency: string = 'USD'): Holding {
  const db = getDb()
  const id = randomId()
  db.prepare(`
    INSERT INTO holdings (id, user_id, ticker, asset_type, quantity, avg_buy_price, currency)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, ticker.toUpperCase(), assetType, quantity, avgBuyPrice, currency)
  return db.prepare('SELECT * FROM holdings WHERE id = ?').get(id) as Holding
}

export function getHoldings(userId: string): Holding[] {
  const db = getDb()
  return db.prepare('SELECT * FROM holdings WHERE user_id = ? ORDER BY created_at DESC').all(userId) as Holding[]
}

export function updateHolding(holdingId: string, updates: { quantity?: number; avg_buy_price?: number }): void {
  const db = getDb()
  const setClauses: string[] = []
  const params: any[] = []
  if (updates.quantity !== undefined) { setClauses.push('quantity = ?'); params.push(updates.quantity) }
  if (updates.avg_buy_price !== undefined) { setClauses.push('avg_buy_price = ?'); params.push(updates.avg_buy_price) }
  if (setClauses.length === 0) return
  setClauses.push("updated_at = datetime('now')")
  params.push(holdingId)
  db.prepare(`UPDATE holdings SET ${setClauses.join(', ')} WHERE id = ?`).run(...params)
}

export function removeHolding(holdingId: string): boolean {
  const db = getDb()
  const result = db.prepare('DELETE FROM holdings WHERE id = ?').run(holdingId)
  return result.changes > 0
}

export function addTransaction(holdingId: string, type: string, quantity: number, price: number, fees: number = 0): Transaction {
  const db = getDb()
  const id = randomId()
  db.prepare(`
    INSERT INTO transactions (id, holding_id, type, quantity, price, fees)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, holdingId, type, quantity, price, fees)

  // Update holding quantity
  const holding = db.prepare('SELECT * FROM holdings WHERE id = ?').get(holdingId) as Holding | undefined
  if (holding) {
    let newQty = holding.quantity
    if (type === 'buy') newQty += quantity
    else if (type === 'sell') newQty -= quantity

    if (newQty <= 0) {
      db.prepare('DELETE FROM holdings WHERE id = ?').run(holdingId)
    } else {
      const totalCost = holding.avg_buy_price * holding.quantity + price * quantity
      db.prepare('UPDATE holdings SET quantity = ?, avg_buy_price = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
        newQty,
        type === 'buy' ? totalCost / newQty : holding.avg_buy_price,
        holdingId
      )
    }
  }

  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as Transaction
}

export function getTransactions(holdingId: string): Transaction[] {
  const db = getDb()
  return db.prepare('SELECT * FROM transactions WHERE holding_id = ? ORDER BY date DESC').all(holdingId) as Transaction[]
}

export function getHoldingsWithValue(userId: string): HoldingWithValue[] {
  const holdings = getHoldings(userId)
  return holdings.map(h => ({
    ...h,
    current_price: h.avg_buy_price, // Will be updated by live price fetch
    market_value: h.quantity * h.avg_buy_price,
    unrealized_pnl: 0,
    pnl_percent: 0,
    day_change: 0,
    day_change_percent: 0,
  }))
}

export function getPortfolioSummary(userId: string): { totalValue: number; totalCost: number; totalPnl: number; holdings: HoldingWithValue[] } {
  const holdings = getHoldingsWithValue(userId)
  const totalValue = holdings.reduce((sum, h) => sum + h.market_value, 0)
  const totalCost = holdings.reduce((sum, h) => sum + h.avg_buy_price * h.quantity, 0)
  const totalPnl = totalValue - totalCost
  return { totalValue, totalCost, totalPnl, holdings }
}
