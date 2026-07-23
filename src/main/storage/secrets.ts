import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'crypto'
import { readFileSync } from 'fs'
import { safeStorage } from 'electron'
import { getDb } from './db'

const KEY_LENGTH = 32

// ── API Key Encryption (using OS keychain via safeStorage) ───────

export function encryptAndStoreKey(providerId: string, apiKey: string, userId?: string): void {
  const db = getDb()

  let encryptedPayload: string
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(apiKey)
    encryptedPayload = `ss:${encrypted.toString('base64')}`
  } else {
    // Fallback: AES-256-GCM with machine-derived key (legacy)
    encryptedPayload = legacyEncrypt(apiKey)
  }

  db.prepare(`
    INSERT INTO providers (id, name, base_url, api_key_encrypted, models, requires_api_key, user_id)
    VALUES (?, ?, '', ?, '[]', 1, ?)
    ON CONFLICT(id) DO UPDATE SET api_key_encrypted = excluded.api_key_encrypted
  `).run(providerId, providerId, encryptedPayload, userId || null)
}

export function getDecryptedKey(providerId: string, userId?: string): string | null {
  const db = getDb()
  let row: { api_key_encrypted: string } | undefined
  if (userId) {
    row = db.prepare('SELECT api_key_encrypted FROM providers WHERE id = ? AND (user_id = ? OR user_id IS NULL)').get(providerId, userId) as any
  } else {
    row = db.prepare('SELECT api_key_encrypted FROM providers WHERE id = ?').get(providerId) as any
  }

  if (!row || !row.api_key_encrypted) return null

  try {
    if (row.api_key_encrypted.startsWith('ss:')) {
      const b64 = row.api_key_encrypted.substring(3)
      return safeStorage.decryptString(Buffer.from(b64, 'base64'))
    }
    return legacyDecrypt(row.api_key_encrypted)
  } catch {
    return null
  }
}

// Legacy encryption (for data written before safeStorage migration)
const ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 16
const TAG_LENGTH = 16
const SALT = 'zenith-finance-v1'

function getMachineId(): string {
  // Derive a machine-unique ID from os.hostname() and a stable system path.
  // This avoids the fallback-to-hardcoded-string problem on Linux/CI hosts
  // where COMPUTERNAME and HOSTNAME may not be set.
  try {
    const os = process.platform
    const hostname = process.env['COMPUTERNAME'] || process.env['HOSTNAME'] || ''
    if (hostname) return hostname

    // Try reading /etc/machine-id (Linux) or a stable system identifier
    if (os === 'linux') {
      try {
        return readFileSync('/etc/machine-id', 'utf-8').trim()
      } catch {}
      try {
        return readFileSync('/var/lib/dbus/machine-id', 'utf-8').trim()
      } catch {}
    }
  } catch {
    // ignore
  }

  // Absolute last-resort fallback — warn loudly
  console.warn('[Zenith] WARNING: No machine identifier found. Legacy encryption uses derived key.')
  return 'zenith-default-key-change-me'
}

function legacyEncrypt(apiKey: string): string {
  const machineId = getMachineId()
  const key = scryptSync(machineId, SALT, KEY_LENGTH)
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(apiKey, 'utf-8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, encrypted]).toString('base64')
}

function legacyDecrypt(payload: string): string {
  const machineId = getMachineId()
  const key = scryptSync(machineId, SALT, KEY_LENGTH)
  const data = Buffer.from(payload, 'base64')
  const iv = data.subarray(0, IV_LENGTH)
  const tag = data.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH)
  const encrypted = data.subarray(IV_LENGTH + TAG_LENGTH)
  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)
  return decipher.update(encrypted, undefined, 'utf-8') + decipher.final('utf-8')
}

export function removeKey(providerId: string): void {
  const db = getDb()
  db.prepare("UPDATE providers SET api_key_encrypted = '' WHERE id = ?").run(providerId)
}

export function hasKey(providerId: string): boolean {
  const db = getDb()
  const row = db.prepare('SELECT api_key_encrypted FROM providers WHERE id = ?').get(providerId) as
    | { api_key_encrypted: string }
    | undefined
  return !!row?.api_key_encrypted
}

export function clearAllKeys(): void {
  const db = getDb()
  db.prepare("UPDATE providers SET api_key_encrypted = ''").run()
}

export function storeProviderConfig(
  providerId: string,
  name: string,
  baseUrl: string,
  models: string[],
  requiresApiKey: boolean = true
): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO providers (id, name, base_url, models, requires_api_key)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      base_url = excluded.base_url,
      models = excluded.models,
      requires_api_key = excluded.requires_api_key
  `).run(providerId, name, baseUrl, JSON.stringify(models), requiresApiKey ? 1 : 0)
}

export function getProviderConfig(providerId: string): {
  id: string; name: string; base_url: string; models: string[]; requires_api_key: boolean
} | null {
  const db = getDb()
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as any
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    base_url: row.base_url,
    models: JSON.parse(row.models || '[]'),
    requires_api_key: !!row.requires_api_key,
  }
}

export function getAllProviderConfigs(userId?: string): Array<{
  id: string; name: string; base_url: string; models: string[]; requires_api_key: boolean; has_key: boolean
}> {
  const db = getDb()
  let rows: any[]
  if (userId) {
    rows = db.prepare('SELECT * FROM providers WHERE user_id = ? OR user_id IS NULL').all(userId) as any[]
  } else {
    rows = db.prepare('SELECT * FROM providers').all() as any[]
  }
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    base_url: row.base_url,
    models: JSON.parse(row.models || '[]'),
    requires_api_key: !!row.requires_api_key,
    has_key: !!row.api_key_encrypted,
  }))
}

// ── Settings ────────────────────────────────────────────────────

export function getSetting(key: string): string | null {
  const db = getDb()
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setSetting(key: string, value: string): void {
  const db = getDb()
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

// ── User Authentication ──────────────────────────────────────────

export interface User {
  id: string
  username: string
  display_name: string
  created_at: string
  last_login: string | null
}

export function generateSalt(): string {
  return randomBytes(32).toString('hex')
}

export function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, KEY_LENGTH).toString('hex')
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const computedHash = hashPassword(password, salt)
  return computedHash === hash
}

// ── Brute-force protection ──────────────────────────────────────

const loginAttempts = new Map<string, { count: number; lastAttempt: number }>()
const MAX_ATTEMPTS = 5
const LOCKOUT_MS = 30_000

function isLockedOut(username: string): boolean {
  const record = loginAttempts.get(username.toLowerCase())
  if (!record) return false
  if (record.count >= MAX_ATTEMPTS) {
    const elapsed = Date.now() - record.lastAttempt
    if (elapsed < LOCKOUT_MS) return true
    loginAttempts.delete(username.toLowerCase())
  }
  return false
}

function recordFailedAttempt(username: string): void {
  const key = username.toLowerCase()
  const existing = loginAttempts.get(key) || { count: 0, lastAttempt: 0 }
  loginAttempts.set(key, { count: existing.count + 1, lastAttempt: Date.now() })
}

function clearAttempts(username: string): void {
  loginAttempts.delete(username.toLowerCase())
}

// ── Session management ──────────────────────────────────────────

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

export function registerUser(username: string, password: string, displayName: string): { user?: User; error?: string } {
  const db = getDb()

  if (!username || username.length < 3) return { error: 'Username must be at least 3 characters' }
  if (!password || password.length < 8) return { error: 'Password must be at least 8 characters' }
  if (!/[A-Z]/.test(password)) return { error: 'Password must contain at least one uppercase letter' }
  if (!/[0-9]/.test(password)) return { error: 'Password must contain at least one number' }
  if (!displayName || displayName.length < 1) return { error: 'Display name is required' }

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username)
  if (existing) {
    return { error: 'Username already exists' }
  }

  const id = randomBytes(16).toString('hex')
  const salt = generateSalt()
  const passwordHash = hashPassword(password, salt)

  db.prepare(`
    INSERT INTO users (id, username, password_hash, salt, display_name)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, username, passwordHash, salt, displayName)

  const user = db.prepare('SELECT id, username, display_name, created_at, last_login FROM users WHERE id = ?').get(id) as User
  return { user }
}

export function loginUser(username: string, password: string): { user?: User; error?: string } {
  const db = getDb()

  if (isLockedOut(username)) {
    return { error: `Too many failed attempts. Please wait ${LOCKOUT_MS / 1000} seconds.` }
  }

  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as any
  if (!row) {
    recordFailedAttempt(username)
    return { error: 'Invalid username or password' }
  }

  if (!verifyPassword(password, row.password_hash, row.salt)) {
    recordFailedAttempt(username)
    return { error: 'Invalid username or password' }
  }

  clearAttempts(username)
  db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").run(row.id)

  const user: User = {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    created_at: row.created_at,
    last_login: new Date().toISOString(),
  }

  return { user }
}

export function getUserById(userId: string): User | null {
  const db = getDb()
  const row = db.prepare('SELECT id, username, display_name, created_at, last_login FROM users WHERE id = ?').get(userId) as User | undefined
  return row || null
}

export function changeUserPassword(userId: string, oldPassword: string, newPassword: string): { success?: boolean; error?: string } {
  const db = getDb()

  if (!newPassword || newPassword.length < 8) return { error: 'New password must be at least 8 characters' }
  if (!/[A-Z]/.test(newPassword)) return { error: 'New password must contain at least one uppercase letter' }
  if (!/[0-9]/.test(newPassword)) return { error: 'New password must contain at least one number' }

  const row = db.prepare('SELECT password_hash, salt FROM users WHERE id = ?').get(userId) as any
  if (!row) {
    return { error: 'User not found' }
  }

  if (!verifyPassword(oldPassword, row.password_hash, row.salt)) {
    return { error: 'Current password is incorrect' }
  }

  const newSalt = generateSalt()
  const newHash = hashPassword(newPassword, newSalt)

  db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(newHash, newSalt, userId)
  return { success: true }
}

export function updateUserDisplayName(userId: string, displayName: string): void {
  const db = getDb()
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, userId)
}

// ── Session Management ───────────────────────────────────────────

export function createSession(userId: string): string {
  const token = randomBytes(32).toString('hex')
  setSetting('auth_session_token', token)
  setSetting('auth_session_user_id', userId)
  setSetting('auth_session_created', Date.now().toString())
  return token
}

export function getSessionUser(): User | null {
  const token = getSetting('auth_session_token')
  const userId = getSetting('auth_session_user_id')
  const created = getSetting('auth_session_created')

  if (!token || !userId) return null

  // Check session expiry
  if (created) {
    const age = Date.now() - parseInt(created, 10)
    if (age > SESSION_TTL_MS) {
      clearSession()
      return null
    }
  }

  return getUserById(userId)
}

export function clearSession(): void {
  const db = getDb()
  db.prepare('DELETE FROM settings WHERE key IN (?, ?, ?)').run('auth_session_token', 'auth_session_user_id', 'auth_session_created')
}

export function clearAllUserData(): void {
  const db = getDb()
  db.prepare('DELETE FROM users').run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'auth_%'").run()
}
