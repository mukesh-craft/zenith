import { getDb } from './db'
import { createHash } from 'crypto'

export interface AuditEntry {
  id: number
  timestamp: string
  event_type: string
  conversation_id: string | null
  tool_name: string | null
  input_summary: string
  output_summary: string
  confidence: number | null
  prev_hash: string
  entry_hash: string
}

function computeHash(prevHash: string, data: string): string {
  return createHash('sha256').update(`${prevHash}:${data}`).digest('hex')
}

export function insertAudit(entry: {
  event_type: string
  conversation_id?: string
  tool_name?: string
  input_summary: string
  output_summary: string
  confidence?: number
}): AuditEntry {
  const db = getDb()
  const prevEntry = db.prepare('SELECT entry_hash FROM audit_log ORDER BY id DESC LIMIT 1').get() as { entry_hash: string } | undefined
  const prevHash = prevEntry?.entry_hash || '0'.repeat(64)

  const data = JSON.stringify({
    t: Date.now(),
    e: entry.event_type,
    i: entry.input_summary.substring(0, 500),
    o: entry.output_summary.substring(0, 500),
    c: entry.confidence,
  })
  const entryHash = computeHash(prevHash, data)

  const result = db.prepare(`
    INSERT INTO audit_log (timestamp, event_type, conversation_id, tool_name, input_summary, output_summary, confidence, prev_hash, entry_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    new Date().toISOString(),
    entry.event_type,
    entry.conversation_id || null,
    entry.tool_name || null,
    entry.input_summary.substring(0, 500),
    entry.output_summary.substring(0, 500),
    entry.confidence ?? null,
    prevHash,
    entryHash
  )

  return db.prepare('SELECT * FROM audit_log WHERE id = ?').get(result.lastInsertRowid) as AuditEntry
}

export function getAudit(limit: number = 50): AuditEntry[] {
  const db = getDb()
  return db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as AuditEntry[]
}

export function auditCount(): number {
  const db = getDb()
  const row = db.prepare('SELECT COUNT(*) as c FROM audit_log').get() as { c: number }
  return row.c
}
