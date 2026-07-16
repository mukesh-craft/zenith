import { getDb } from './db'
import { cosineSimilarity } from '../agent/embeddings'

export interface MemoryEntry {
  id: string
  conversation_id: string | null
  question: string
  conclusion: string
  sources_used: string
  credibility_score: number
  user_feedback: string | null
  created_at: string
  expires_at: string | null
  // Self-improvement fields
  ticker: string | null
  recommendation: string | null  // BUY, SELL, HOLD
  price_at_recommendation: number | null
  intent_type: string | null
}

export async function writeMemory(
  question: string,
  conclusion: string,
  sources: string[],
  credibilityScore: number,
  conversationId?: string,
  extra?: {
    ticker?: string
    recommendation?: string
    priceAtRecommendation?: number
    intentType?: string
    embedding?: number[]
  }
): Promise<void> {
  const db = getDb()
  const id = crypto.randomUUID()
  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString()

  let recommendation = extra?.recommendation || null
  if (!recommendation && conclusion) {
    if (/✅\s*BUY/i.test(conclusion)) recommendation = 'BUY'
    else if (/❌\s*SELL/i.test(conclusion)) recommendation = 'SELL'
    else if (/⏸\s*HOLD/i.test(conclusion)) recommendation = 'HOLD'
  }

  let ticker = extra?.ticker || null
  if (!ticker && question) {
    const tickerMatch = question.match(/\b([A-Z]{2,6})\b/)
    if (tickerMatch && !['NYSE', 'NASDAQ', 'NSE', 'BSE'].includes(tickerMatch[1])) {
      ticker = tickerMatch[1]
    }
  }

  let priceAtRecommendation = extra?.priceAtRecommendation || null
  if (!priceAtRecommendation && conclusion) {
    const priceMatch = conclusion.match(/[₹$€£¥]\s*([\d,]+\.?\d*)/)
    if (priceMatch) {
      priceAtRecommendation = parseFloat(priceMatch[1].replace(/,/g, ''))
    }
  }

  const embeddingBlob = extra?.embedding ? Buffer.from(new Float64Array(extra.embedding).buffer) : null

  db.prepare(`
    INSERT INTO memory (id, conversation_id, question, conclusion, sources_used, credibility_score, expires_at, ticker, recommendation, price_at_recommendation, intent_type, embedding)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    conversationId || null,
    question,
    conclusion.substring(0, 2000),
    JSON.stringify(sources),
    credibilityScore,
    expiresAt,
    ticker,
    recommendation,
    priceAtRecommendation,
    extra?.intentType || null,
    embeddingBlob
  )
}

export async function retrieveRelevantMemories(
  query: string,
  limit: number = 5,
  queryEmbedding?: number[] | null
): Promise<MemoryEntry[]> {
  const db = getDb()
  const now = new Date().toISOString()

  // If we have a query embedding, do cosine similarity search
  if (queryEmbedding && queryEmbedding.length > 0) {
    const rows = db.prepare(`
      SELECT *, CAST(embedding AS BLOB) as emb_blob FROM memory
      WHERE expires_at > ? AND embedding IS NOT NULL
    `).all(now) as (MemoryEntry & { emb_blob: Buffer })[]

    if (rows.length > 0) {
      const scored = rows.map(row => {
        const arr = new Float64Array(row.emb_blob.buffer, row.emb_blob.byteOffset, row.emb_blob.byteLength / 8)
        const memEmb = Array.from(arr)
        return { entry: row, score: cosineSimilarity(queryEmbedding, memEmb) }
      })

      scored.sort((a, b) => b.score - a.score)
      const top = scored.slice(0, limit).filter(s => s.score > 0.3).map(s => {
        const { emb_blob, ...rest } = s.entry
        return rest as MemoryEntry
      })
      if (top.length > 0) return top
    }
  }

  // Fallback: keyword search
  const keywords = query
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .split(/\s+/)
    .filter(w => w.length > 2)

  if (keywords.length === 0) return []

  const likeConditions = keywords.map(() => 'LOWER(question) LIKE ?').join(' OR ')
  const likeParams = keywords.map(k => `%${k}%`)

  const rows = db.prepare(`
    SELECT * FROM memory
    WHERE expires_at > ? AND (${likeConditions})
    ORDER BY credibility_score DESC, created_at DESC
    LIMIT ?
  `).all(now, ...likeParams, limit) as MemoryEntry[]

  return rows
}

export function getRecommendationHistory(ticker: string): MemoryEntry[] {
  const db = getDb()
  const now = new Date().toISOString()

  const rows = db.prepare(`
    SELECT * FROM memory
    WHERE ticker = ? AND recommendation IS NOT NULL AND expires_at > ?
    ORDER BY created_at DESC
    LIMIT 20
  `).all(ticker.toUpperCase(), now) as MemoryEntry[]

  return rows
}

export function getPerformanceStats(): {
  totalRecommendations: number
  buyCount: number
  sellCount: number
  holdCount: number
  avgCredibility: number
  recentRecommendations: MemoryEntry[]
} {
  const db = getDb()
  const now = new Date().toISOString()

  const stats = db.prepare(`
    SELECT 
      COUNT(*) as total,
      SUM(CASE WHEN recommendation = 'BUY' THEN 1 ELSE 0 END) as buy_count,
      SUM(CASE WHEN recommendation = 'SELL' THEN 1 ELSE 0 END) as sell_count,
      SUM(CASE WHEN recommendation = 'HOLD' THEN 1 ELSE 0 END) as hold_count,
      AVG(credibility_score) as avg_credibility
    FROM memory
    WHERE recommendation IS NOT NULL AND expires_at > ?
  `).get(now) as any

  const recent = db.prepare(`
    SELECT * FROM memory
    WHERE recommendation IS NOT NULL AND expires_at > ?
    ORDER BY created_at DESC
    LIMIT 5
  `).all(now) as MemoryEntry[]

  return {
    totalRecommendations: stats?.total || 0,
    buyCount: stats?.buy_count || 0,
    sellCount: stats?.sell_count || 0,
    holdCount: stats?.hold_count || 0,
    avgCredibility: Math.round(stats?.avg_credibility || 0),
    recentRecommendations: recent,
  }
}

export function getAccuracyInsights(ticker?: string): string {
  const stats = getPerformanceStats()
  
  if (stats.totalRecommendations === 0) {
    return 'No previous recommendations to learn from yet.'
  }

  let insights = `Based on ${stats.totalRecommendations} past recommendations:\n`
  insights += `• BUY calls: ${stats.buyCount} | SELL calls: ${stats.sellCount} | HOLD calls: ${stats.holdCount}\n`
  insights += `• Average credibility: ${stats.avgCredibility}%\n`

  if (stats.recentRecommendations.length > 0) {
    insights += '\nRecent calls:\n'
    for (const rec of stats.recentRecommendations.slice(0, 3)) {
      const date = new Date(rec.created_at).toLocaleDateString()
      insights += `• ${rec.ticker || 'Unknown'}: ${rec.recommendation} at ${rec.price_at_recommendation ? '₹' + rec.price_at_recommendation : 'N/A'} (${date})\n`
    }
  }

  return insights
}

export function cleanExpiredMemories(): number {
  const db = getDb()
  const now = new Date().toISOString()
  const result = db.prepare('DELETE FROM memory WHERE expires_at < ?').run(now)
  return result.changes
}

export function getMemoryStats(): { total: number; active: number; expired: number } {
  const db = getDb()
  const now = new Date().toISOString()
  const total = (db.prepare('SELECT COUNT(*) as c FROM memory').get() as any).c
  const expired = (db.prepare('SELECT COUNT(*) as c FROM memory WHERE expires_at < ?').get(now) as any).c
  return { total, active: total - expired, expired }
}
