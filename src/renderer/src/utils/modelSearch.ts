// Shared model-picker search: matches the query tokens against the model
// id (and its provider-supplied name), plus attribute tags like "free"
// so typing just `free` surfaces every free model the provider lists.

export interface ModelLike {
  id: string
  name?: string
  free?: boolean
}

export function modelIdOf(m: ModelLike | string): string {
  return typeof m === 'string' ? m : m.id
}

export function isFreeModel(m: ModelLike | string): boolean {
  if (typeof m !== 'string' && m.free === true) return true
  const id = modelIdOf(m).toLowerCase()
  return id.endsWith(':free') || id.startsWith('free/')
}

export function modelMatches(query: string, m: ModelLike | string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const id = modelIdOf(m).toLowerCase()
  const name = typeof m !== 'string' && m.name ? m.name.toLowerCase() : ''
  const tags = isFreeModel(m) ? ' free' : ''
  const haystack = id + ' ' + name + tags
  return q.split(/\s+/).every((t) => haystack.includes(t))
}
