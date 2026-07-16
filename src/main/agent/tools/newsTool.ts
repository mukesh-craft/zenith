import type { AgentTool } from '../types'
import { fetchCompanyNews, fetchAllFinanceNews } from '../../news/fetcher'

function trim(s: string | undefined, max: number): string {
  if (!s) return ''
  return s.length > max ? s.slice(0, max) + '…' : s
}

export const getNewsTool: AgentTool = {
  name: 'get_news',
  description:
    'Pull the latest finance news. With a `symbol` it fetches company-specific headlines (Google News). Without a symbol it aggregates ALL ~50 configured RSS finance sources into a broad market-news feed. Use for "latest news on RELIANCE", "what is happening in the markets", or "market news today". Each item returns title, source, url, publishedAt, sector, and sentiment.',
  parameters: {
    type: 'object',
    properties: {
      symbol: {
        type: 'string',
        description: 'Optional ticker or keyword to fetch company-specific news (e.g. RELIANCE.NS, AAPL). Omit to aggregate all RSS sources.',
      },
      live: {
        type: 'boolean',
        description: 'Optional. When true, force a live fetch; otherwise use cached/aggregated data when available. Default true.',
      },
    },
  },
  execute: async (args: any) => {
    try {
      const symbol = args.symbol ? String(args.symbol).trim() : undefined
      const live = args.live === undefined ? true : Boolean(args.live)

      let articles
      if (symbol) {
        articles = await fetchCompanyNews(symbol, 60)
      } else {
        articles = await fetchAllFinanceNews(live)
      }

      if (!articles || articles.length === 0) {
        return JSON.stringify({
          message:
            symbol
              ? `No news found for ${symbol}.`
              : 'No finance news available right now.',
        })
      }

      const items = articles.slice(0, 15).map((a) => ({
        title: trim(a.title, 160),
        source: trim(a.source, 60),
        url: a.url,
        publishedAt: a.publishedAt,
        sector: a.sector || 'macro',
        sentiment: a.sentiment || 'neu',
      }))

      return JSON.stringify({
        scope: symbol ? `company:${symbol}` : 'all-sources',
        count: items.length,
        items,
      })
    } catch (err: any) {
      return JSON.stringify({ error: `get_news failed: ${err.message || 'unknown error'}` })
    }
  },
}
