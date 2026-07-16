import type { ModelProvider } from '../providers/ModelProvider'
import { NewsArticle, NewsLink, NewsGraph } from './seed'

const STOP = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'for', 'with', 'as', 'at', 'by', 'from', 'is', 'are',
  'be', 'this', 'that', 'its', 'amid', 'after', 'over', 'into', 'up', 'down', 'per', 'via', 'than', 'but',
  'has', 'have', 'will', 'said', 'says', 'new', 'now', 'out', 'off', 'their', 'his', 'her', 'our', 'us',
])

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9.\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
}

// Heuristic graph: connect articles that share tickers or strong keyword overlap.
export function buildHeuristicGraph(articles: NewsArticle[]): NewsGraph {
  const links: NewsLink[] = []
  const maxPerNode = 4

  for (let i = 0; i < articles.length; i++) {
    const a = articles[i]
    const aTok = new Set(tokens(a.title + ' ' + (a.tickers?.join(' ') || '')))
    const aTk = new Set((a.tickers || []).map((t) => t.toUpperCase()))
    const scored: { j: number; strength: number; reason: string }[] = []

    for (let j = i + 1; j < articles.length; j++) {
      const b = articles[j]
      const sharedTk = (a.tickers || []).filter((t) => (b.tickers || []).map((x) => x.toUpperCase()).includes(t.toUpperCase()))
      const bTok = new Set(tokens(b.title + ' ' + (b.tickers?.join(' ') || '')))
      let inter = 0
      aTok.forEach((t) => { if (bTok.has(t)) inter++ })
      const union = new Set([...aTok, ...bTok]).size || 1
      const jaccard = inter / union
      const shared = [...new Set(sharedTk)]

      let strength = 0
      let reason = ''
      if (shared.length > 0) {
        strength = Math.min(1, 0.55 + 0.15 * shared.length)
        reason = `Both reference ${shared.slice(0, 3).join(', ')}`
      } else if (jaccard >= 0.28) {
        strength = Math.min(0.8, 0.3 + jaccard)
        reason = 'Strong thematic overlap'
      }
      if (strength > 0) scored.push({ j, strength, reason })
    }

    scored.sort((x, y) => y.strength - x.strength)
    for (const s of scored.slice(0, maxPerNode)) {
      links.push({ source: a.id, target: articles[s.j].id, reason: s.reason, strength: Math.round(s.strength * 100) / 100 })
    }
  }
  return { nodes: articles, links }
}

function extractJson(text: string): any {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

// LLM-powered connection: asks the model for per-article summaries + links.
export async function connectNewsWithLLM(
  articles: NewsArticle[],
  provider: ModelProvider,
  apiKey: string,
  model: string,
): Promise<NewsGraph | null> {
  const list = articles.map((a) => ({ id: a.id, title: a.title, source: a.source }))
  const prompt = `You are a financial-news analyst. Given these finance headlines, do two things:
1) Write a one-sentence neutral summary for each (field: summaries[{id, summary}]).
2) Connect headlines that are about the SAME company, SAME event, SAME policy, or a related market move (field: links[{source, target, reason, strength}]). strength is 0..1.
Only output strict JSON: {"summaries":[{"id":"","summary":""}],"links":[{"source":"","target":"","reason":"","strength":0.8}]}.

HEADLINES:
${JSON.stringify(list, null, 0)}`

  try {
    const res = await provider.chatComplete(
      {
        model,
        messages: [{ role: 'system', content: 'You output only valid JSON. No commentary.' }, { role: 'user', content: prompt }],
        temperature: 0.2,
        maxTokens: 2500,
      },
      apiKey,
    )
    const parsed = extractJson(res.content || '')
    if (!parsed) return null
    const summaryMap = new Map<string, string>()
    ;(parsed.summaries || []).forEach((s: any) => { if (s.id && s.summary) summaryMap.set(s.id, s.summary) })
    const nodes = articles.map((a) => ({ ...a, summary: summaryMap.get(a.id) || a.summary }))
    const validIds = new Set(nodes.map((n) => n.id))
    const links: NewsLink[] = (parsed.links || [])
      .filter((l: any) => validIds.has(l.source) && validIds.has(l.target) && l.source !== l.target)
      .map((l: any) => ({
        source: l.source,
        target: l.target,
        reason: String(l.reason || 'Related'),
        strength: Math.max(0, Math.min(1, Number(l.strength) || 0.5)),
      }))
    if (links.length === 0) return null
    return { nodes, links }
  } catch {
    return null
  }
}

export async function connectNews(
  articles: NewsArticle[],
  provider: ModelProvider | null,
  apiKey: string,
  model: string,
): Promise<NewsGraph> {
  if (provider && apiKey) {
    const g = await connectNewsWithLLM(articles, provider, apiKey, model)
    if (g) return g
  }
  return buildHeuristicGraph(articles)
}
