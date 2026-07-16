import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'path'
import { mkdirSync, existsSync } from 'fs'

let db: Database.Database | null = null

const CURRENT_VERSION = 10

const MIGRATIONS: Record<number, string[]> = {
  1: [
    `CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'New Conversation',
      mode TEXT NOT NULL DEFAULT 'managed',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system', 'tool')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      excerpt TEXT NOT NULL DEFAULT '',
      fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS tool_calls (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      input TEXT NOT NULL DEFAULT '{}',
      output_summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      api_key_encrypted TEXT NOT NULL DEFAULT '',
      models TEXT NOT NULL DEFAULT '[]',
      requires_api_key INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS memory (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      question TEXT NOT NULL,
      conclusion TEXT NOT NULL DEFAULT '',
      sources_used TEXT NOT NULL DEFAULT '[]',
      credibility_score REAL NOT NULL DEFAULT 0.5,
      user_feedback TEXT,
      embedding BLOB,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
    )`,
    `CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      content,
      content=messages,
      content_rowid=rowid
    )`,
    `CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
    END`,
    `CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
    END`,
    `CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
      INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
    END`,
  ],
  2: [
    `CREATE TABLE IF NOT EXISTS uploaded_files (
      id TEXT PRIMARY KEY,
      conversation_id TEXT,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'text/plain',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_uploaded_files_conv ON uploaded_files(conversation_id)`,
  ],
  3: [
    `ALTER TABLE memory ADD COLUMN ticker TEXT`,
    `ALTER TABLE memory ADD COLUMN recommendation TEXT`,
    `ALTER TABLE memory ADD COLUMN price_at_recommendation REAL`,
    `ALTER TABLE memory ADD COLUMN intent_type TEXT`,
  ],
  4: [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      display_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login TEXT
    )`,
    `ALTER TABLE conversations ADD COLUMN user_id TEXT REFERENCES users(id)`,
    `ALTER TABLE uploaded_files ADD COLUMN user_id TEXT REFERENCES users(id)`,
    `ALTER TABLE providers ADD COLUMN user_id TEXT REFERENCES users(id)`,
    `CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_uploaded_files_user ON uploaded_files(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_providers_user ON providers(user_id)`,
  ],
  5: [
    `CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      event_type TEXT NOT NULL,
      conversation_id TEXT,
      tool_name TEXT,
      input_summary TEXT NOT NULL DEFAULT '',
      output_summary TEXT NOT NULL DEFAULT '',
      confidence REAL,
      prev_hash TEXT NOT NULL DEFAULT '',
      entry_hash TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE INDEX IF NOT EXISTS idx_audit_log_event ON audit_log(event_type)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_log_conv ON audit_log(conversation_id)`,
  ],
  6: [
    `CREATE TABLE IF NOT EXISTS holdings (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      ticker TEXT NOT NULL,
      asset_type TEXT NOT NULL DEFAULT 'stock',
      quantity REAL NOT NULL DEFAULT 0,
      avg_buy_price REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      holding_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('buy', 'sell', 'dividend')),
      quantity REAL NOT NULL DEFAULT 0,
      price REAL NOT NULL DEFAULT 0,
      fees REAL NOT NULL DEFAULT 0,
      date TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (holding_id) REFERENCES holdings(id) ON DELETE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS idx_holdings_user ON holdings(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_transactions_holding ON transactions(holding_id)`,
    `CREATE TABLE IF NOT EXISTS benchmark_runs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      model_name TEXT NOT NULL,
      provider TEXT NOT NULL,
      total_questions INTEGER NOT NULL DEFAULT 0,
      correct INTEGER NOT NULL DEFAULT 0,
      accuracy REAL NOT NULL DEFAULT 0,
      avg_response_time_ms INTEGER NOT NULL DEFAULT 0,
      category_scores TEXT NOT NULL DEFAULT '{}',
      difficulty_scores TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS idx_benchmark_user ON benchmark_runs(user_id)`,
  ],
  7: [
    `ALTER TABLE benchmark_runs ADD COLUMN results_json TEXT`,
  ],
  8: [
    `CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL,
      tools TEXT NOT NULL DEFAULT '[]',
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ],
  9: [
    `CREATE TABLE IF NOT EXISTS agent_commands (
      id TEXT PRIMARY KEY,
      command TEXT NOT NULL,
      response TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT '',
      tool_calls INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ],
  10: [
    `CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('price_above','price_below','percent_change','keyword')),
      value REAL NOT NULL DEFAULT 0,
      keyword TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      triggered INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_checked TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_alerts_active ON alerts(active)`,
  ],
}

export function getDb(): Database.Database {
  if (db) return db

  const userDataPath = app.getPath('userData')
  const dbDir = join(userDataPath, 'data')
  if (!existsSync(dbDir)) mkdirSync(dbDir, { recursive: true })

  const dbPath = join(dbDir, 'zenith.db')
  db = new Database(dbPath)

  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  runMigrations(db)

  return db
}

function runMigrations(database: Database.Database): void {
  const versionRow = database.prepare('PRAGMA user_version').get() as { user_version: number }
  const currentDbVersion = versionRow.user_version

  if (currentDbVersion >= CURRENT_VERSION) return

  database.transaction(() => {
    for (let v = currentDbVersion + 1; v <= CURRENT_VERSION; v++) {
      const statements = MIGRATIONS[v]
      if (statements) {
        for (const sql of statements) {
          database.exec(sql)
        }
      }
      database.exec(`PRAGMA user_version = ${v}`)
    }
  })()
}

export function closeDb(): void {
  if (db) {
    db.close()
    db = null
  }
}
