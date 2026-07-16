import { randomUUID } from 'crypto'
import { getDb } from './db'

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024

export interface UploadedFileRow {
  id: string
  conversation_id: string | null
  original_name: string
  mime_type: string
  size_bytes: number
  summary: string
  created_at: string
}

export interface UploadedFileContent extends UploadedFileRow {
  content: string
}

export function saveUploadedFile(input: {
  conversationId?: string | null
  originalName: string
  mimeType: string
  content: string
  userId?: string
}): UploadedFileRow {
  const db = getDb()
  const id = randomUUID()
  const size = Buffer.byteLength(input.content, 'utf-8')
  if (size > MAX_FILE_SIZE_BYTES) {
    throw new Error(`File too large (max ${MAX_FILE_SIZE_BYTES / 1024 / 1024} MB)`)
  }
  db.prepare(
    `INSERT INTO uploaded_files (id, conversation_id, original_name, mime_type, size_bytes, content, user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, input.conversationId || null, input.originalName, input.mimeType || 'text/plain', size, input.content, input.userId || null)

  const row = db
    .prepare(
      `SELECT id, conversation_id, original_name, mime_type, size_bytes, summary, created_at
       FROM uploaded_files WHERE id = ?`
    )
    .get(id) as any
  return mapRow(row)
}

export function getUploadedFileContent(id: string): UploadedFileContent | null {
  const db = getDb()
  const row = db.prepare('SELECT * FROM uploaded_files WHERE id = ?').get(id) as any
  if (!row) return null
  const meta = mapRow(row) as any
  return { ...meta, content: row.content as string }
}

export function listUploadedFiles(conversationId?: string | null, userId?: string): UploadedFileRow[] {
  const db = getDb()
  let rows: any[]
  if (conversationId) {
    rows = db
      .prepare(
        `SELECT id, conversation_id, original_name, mime_type, size_bytes, summary, created_at
         FROM uploaded_files WHERE (conversation_id = ? OR conversation_id IS NULL)
         ${userId ? 'AND (user_id = ? OR user_id IS NULL)' : ''}
         ORDER BY created_at DESC`
      )
      .all(...(userId ? [conversationId, userId] : [conversationId])) as any[]
  } else {
    rows = db
      .prepare(
        `SELECT id, conversation_id, original_name, mime_type, size_bytes, summary, created_at
         FROM uploaded_files ${userId ? 'WHERE user_id = ? OR user_id IS NULL' : ''}
         ORDER BY created_at DESC LIMIT 100`
      )
      .all(...(userId ? [userId] : [])) as any[]
  }
  return rows.map(mapRow)
}

export function deleteUploadedFile(id: string): boolean {
  const db = getDb()
  const r = db.prepare('DELETE FROM uploaded_files WHERE id = ?').run(id)
  return r.changes > 0
}

export function updateFileSummary(id: string, summary: string): void {
  const db = getDb()
  db.prepare('UPDATE uploaded_files SET summary = ? WHERE id = ?').run(summary, id)
}

function mapRow(row: any): UploadedFileRow {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    original_name: row.original_name,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    summary: row.summary,
    created_at: row.created_at,
  }
}
