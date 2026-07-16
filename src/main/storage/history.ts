import { getDb } from './db'
import { randomUUID } from 'crypto'

export interface Conversation {
  id: string
  title: string
  mode: string
  created_at: string
  updated_at: string
}

export interface Message {
  id: string
  conversation_id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  created_at: string
}

export interface Source {
  id: string
  message_id: string
  url: string
  title: string
  excerpt: string
  fetched_at: string
}

export interface ToolCall {
  id: string
  message_id: string
  tool_name: string
  input: string
  output_summary: string
  created_at: string
}

export function createConversation(title: string, mode: string = 'managed', userId?: string): Conversation {
  const db = getDb()
  const id = randomUUID()
  const now = new Date().toISOString()

  db.prepare(
    'INSERT INTO conversations (id, title, mode, created_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, title, mode, now, now, userId || null)

  return { id, title, mode, created_at: now, updated_at: now }
}

export function getConversations(limit: number = 50, offset: number = 0, userId?: string): Conversation[] {
  const db = getDb()
  if (userId) {
    return db
      .prepare('SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?')
      .all(userId, limit, offset) as Conversation[]
  }
  return db
    .prepare('SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ? OFFSET ?')
    .all(limit, offset) as Conversation[]
}

export function getConversation(id: string): Conversation | undefined {
  const db = getDb()
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Conversation | undefined
}

export function updateConversationTitle(id: string, title: string): void {
  const db = getDb()
  db.prepare('UPDATE conversations SET title = ?, updated_at = datetime(\'now\') WHERE id = ?').run(title, id)
}

export function deleteConversation(id: string): void {
  const db = getDb()
  db.prepare('DELETE FROM conversations WHERE id = ?').run(id)
}

export function searchConversations(query: string, limit: number = 20, userId?: string): Conversation[] {
  const db = getDb()
  let sql = `
    SELECT DISTINCT c.* FROM conversations c
    JOIN messages m ON m.conversation_id = c.id
    JOIN messages_fts f ON f.rowid = m.rowid
    WHERE messages_fts MATCH ?
  `
  const params: any[] = [query]
  if (userId) {
    sql += ' AND c.user_id = ?'
    params.push(userId)
  }
  sql += ' ORDER BY c.updated_at DESC LIMIT ?'
  params.push(limit)
  return db.prepare(sql).all(...params) as Conversation[]
}

export function addMessage(
  conversationId: string,
  role: Message['role'],
  content: string
): Message {
  const db = getDb()
  const id = randomUUID()
  const now = new Date().toISOString()

  db.prepare(
    'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, conversationId, role, content, now)

  db.prepare(
    'UPDATE conversations SET updated_at = ? WHERE id = ?'
  ).run(now, conversationId)

  return { id, conversation_id: conversationId, role, content, created_at: now }
}

export function getMessages(conversationId: string): Message[] {
  const db = getDb()
  return db
    .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC')
    .all(conversationId) as Message[]
}

export function addSource(
  messageId: string,
  url: string,
  title: string,
  excerpt: string
): Source {
  const db = getDb()
  const id = randomUUID()
  const now = new Date().toISOString()

  db.prepare(
    'INSERT INTO sources (id, message_id, url, title, excerpt, fetched_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, messageId, url, title, excerpt, now)

  return { id, message_id: messageId, url, title, excerpt, fetched_at: now }
}

export function getSources(messageId: string): Source[] {
  const db = getDb()
  return db
    .prepare('SELECT * FROM sources WHERE message_id = ?')
    .all(messageId) as Source[]
}

export function addToolCall(
  messageId: string,
  toolName: string,
  input: string,
  outputSummary: string
): ToolCall {
  const db = getDb()
  const id = randomUUID()
  const now = new Date().toISOString()

  db.prepare(
    'INSERT INTO tool_calls (id, message_id, tool_name, input, output_summary, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, messageId, toolName, input, outputSummary, now)

  return { id, message_id: messageId, tool_name: toolName, input, output_summary: outputSummary, created_at: now }
}

export function getMessageWithSources(messageId: string): Message & { sources: Source[] } | undefined {
  const message = getDb()
    .prepare('SELECT * FROM messages WHERE id = ?')
    .get(messageId) as Message | undefined

  if (!message) return undefined

  return { ...message, sources: getSources(messageId) }
}

export function getConversationFull(id: string): (Conversation & { messages: (Message & { sources: Source[] })[] }) | undefined {
  const conversation = getConversation(id)
  if (!conversation) return undefined

  const messages = getMessages(id).map((msg) => ({
    ...msg,
    sources: getSources(msg.id),
  }))

  return { ...conversation, messages }
}

export function clearAllHistory(userId?: string): void {
  const db = getDb()
  if (userId) {
    db.transaction(() => {
      const convIds = db.prepare('SELECT id FROM conversations WHERE user_id = ?').all(userId) as { id: string }[]
      const ids = convIds.map(c => c.id)
      if (ids.length === 0) return
      const placeholders = ids.map(() => '?').join(',')
      db.prepare(`DELETE FROM tool_calls WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (${placeholders}))`).run(...ids)
      db.prepare(`DELETE FROM sources WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (${placeholders}))`).run(...ids)
      db.prepare(`DELETE FROM messages WHERE conversation_id IN (${placeholders})`).run(...ids)
      db.prepare(`DELETE FROM conversations WHERE user_id = ?`).run(userId)
      db.prepare(`DELETE FROM uploaded_files WHERE user_id = ?`).run(userId)
      db.prepare(`DELETE FROM memory WHERE conversation_id IN (${placeholders})`).run(...ids)
    })()
  } else {
    db.transaction(() => {
      db.exec('DELETE FROM tool_calls')
      db.exec('DELETE FROM sources')
      db.exec('DELETE FROM messages')
      db.exec('DELETE FROM conversations')
      db.exec('DELETE FROM memory')
      db.exec('DELETE FROM uploaded_files')
    })()
  }
}

export function getStats(userId?: string): { conversations: number; messages: number; sources: number } {
  const db = getDb()
  if (userId) {
    const convCount = (db.prepare('SELECT COUNT(*) as c FROM conversations WHERE user_id = ?').get(userId) as { c: number }).c
    const msgCount = (db.prepare('SELECT COUNT(*) as c FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)').get(userId) as { c: number }).c
    const srcCount = (db.prepare('SELECT COUNT(*) as c FROM sources WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?))').get(userId) as { c: number }).c
    return { conversations: convCount, messages: msgCount, sources: srcCount }
  }
  const convCount = (db.prepare('SELECT COUNT(*) as c FROM conversations').get() as { c: number }).c
  const msgCount = (db.prepare('SELECT COUNT(*) as c FROM messages').get() as { c: number }).c
  const srcCount = (db.prepare('SELECT COUNT(*) as c FROM sources').get() as { c: number }).c
  return { conversations: convCount, messages: msgCount, sources: srcCount }
}
