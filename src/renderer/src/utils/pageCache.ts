// Session-scoped stale-while-revalidate cache for page data.
// Survives in-app page switches (instant repeat visits), cleared on restart.
const PREFIX = 'zenith-cache:'

export function cacheGetStale<T>(key: string): { data: T; ageMs: number } | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (typeof parsed?.ts !== 'number') return null
    return { data: parsed.data as T, ageMs: Date.now() - parsed.ts }
  } catch {
    return null
  }
}

export function cacheSet<T>(key: string, data: T): void {
  try {
    sessionStorage.setItem(PREFIX + key, JSON.stringify({ ts: Date.now(), data }))
  } catch {}
}

export function cacheInvalidate(key: string): void {
  try {
    sessionStorage.removeItem(PREFIX + key)
  } catch {}
}
