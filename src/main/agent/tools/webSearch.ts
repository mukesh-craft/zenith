import type { AgentTool } from '../types'

const DDG_URL = 'https://html.duckduckgo.com/html/'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

function parseResults(html: string): { title: string; url: string; snippet: string }[] {
  const results: { title: string; url: string; snippet: string }[] = []
  const resultRegex = /<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi

  let match
  while ((match = resultRegex.exec(html)) !== null) {
    const rawUrl = match[1]
    const uddg = rawUrl.match(/uddg=([^&]+)/)
    const url = uddg ? decodeURIComponent(uddg[1]) : rawUrl
    const title = match[2].replace(/<[^>]+>/g, '').trim()
    const snippet = match[3].replace(/<[^>]+>/g, '').trim()

    if (title && url && url.startsWith('http')) {
      results.push({ title, url, snippet })
    }
  }

  if (results.length === 0) {
    const linkRegex = /<a[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/gi
    const hrefRegex = /<a[^>]*class="result__url"[^>]*href="([^"]*)"/i
    const snippetRegex = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i

    const links: string[] = []
    let m
    while ((m = linkRegex.exec(html)) !== null) {
      links.push(m[1].replace(/<[^>]+>/g, '').trim())
    }

    const hrefs: string[] = []
    while ((m = hrefRegex.exec(html)) !== null) {
      hrefs.push(m[1])
    }

    const snippets: string[] = []
    while ((m = snippetRegex.exec(html)) !== null) {
      snippets.push(m[1].replace(/<[^>]+>/g, '').trim())
    }

    for (let i = 0; i < Math.min(links.length, hrefs.length, snippets.length, 10); i++) {
      const uddg = hrefs[i].match(/uddg=([^&]+)/)
      const url = uddg ? decodeURIComponent(uddg[1]) : hrefs[i]
      if (url.startsWith('http')) {
        results.push({ title: links[i], url, snippet: snippets[i] || '' })
      }
    }
  }

  return results.slice(0, 10)
}

export const webSearchTool: AgentTool = {
  name: 'web_search',
  description: 'Search the web for current information. Returns a list of relevant results with titles, URLs, and snippets. Use this to find up-to-date financial data, news, and analysis.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The search query'
      }
    },
    required: ['query']
  },
  execute: async (args) => {
    const query = args.query as string
    if (!query) return JSON.stringify({ error: 'Query is required' })

    try {
      const formData = new URLSearchParams()
      formData.append('q', query)
      formData.append('b', '')
      formData.append('kl', 'us-en')

      const response = await fetch(DDG_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
        },
        body: formData.toString(),
        signal: AbortSignal.timeout(15000),
      })

      if (!response.ok) {
        return JSON.stringify({ error: `Search failed: HTTP ${response.status}` })
      }

      const html = await response.text()
      const results = parseResults(html)

      if (results.length === 0) {
        return JSON.stringify({ results: [], message: 'No results found for this query.' })
      }

      return JSON.stringify({
        query,
        results: results.map(r => ({
          title: r.title,
          url: r.url,
          snippet: r.snippet
        })),
        resultCount: results.length
      })
    } catch (err: any) {
      return JSON.stringify({ error: err.message || 'Search failed' })
    }
  }
}
