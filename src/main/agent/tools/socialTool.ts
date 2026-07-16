import type { AgentTool } from '../types'
import { webSearchTool } from './webSearch'

function trim(s: string | undefined, max: number): string {
  if (!s) return ''
  return s.length > max ? s.slice(0, max) + '…' : s
}

export const socialSentimentTool: AgentTool = {
  name: 'social_sentiment',
  description:
    "Gauge social-media sentiment for a ticker or topic (StockTwits, Reddit, Twitter/X) using the existing key-free web search. Returns a short briefing with a bullish/bearish/neutral signal and a few representative snippets. Use for \"what is the social sentiment on RELIANCE\", \"is AAPL bullish on reddit\", or \"twitter buzz about TCS\".",
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Ticker or topic to gauge sentiment for, e.g. "RELIANCE", "AAPL", "bitcoin".',
      },
    },
    required: ['query'],
  },
  execute: async (args: any) => {
    const query = args.query ? String(args.query).trim() : ''
    if (!query) return JSON.stringify({ error: 'query is required' })

    try {
      const raw = await webSearchTool.execute({
        query: `${query} stocktwits OR reddit OR twitter sentiment recent`,
      })

      let parsed: any
      try {
        parsed = JSON.parse(raw)
      } catch {
        return 'No social signal available — the search returned an unreadable response.'
      }

      if (parsed.error) {
        return `No social signal available (search error: ${parsed.error}).`
      }

      const results: { title: string; url: string; snippet: string }[] =
        parsed.results || []
      if (results.length === 0) {
        return 'No social signal available — no recent social-media results found.'
      }

      const text = results
        .map((r) => `${r.title} ${r.snippet}`)
        .join(' ')
        .toLowerCase()
      const bullish = ['bullish', 'buy', 'moon', 'rally', 'soar', 'breakout', 'long', 'up', 'gain', 'calls', 'optimistic']
      const bearish = ['bearish', 'sell', 'dump', 'crash', 'drop', 'short', 'down', 'loss', 'puts', 'pessimistic', 'fear']

      let bull = 0
      let bear = 0
      for (const w of bullish) if (text.includes(w)) bull++
      for (const w of bearish) if (text.includes(w)) bear++

      let signal = 'neutral'
      if (bull > bear) signal = 'bullish'
      else if (bear > bull) signal = 'bearish'

      const snippets = results
        .slice(0, 4)
        .map((r) => ({ title: trim(r.title, 120), snippet: trim(r.snippet, 160), url: r.url }))

      return JSON.stringify({
        query,
        signal,
        score: { bullishHits: bull, bearishHits: bear },
        summary: `Social sentiment for "${query}" skews ${signal} based on ${results.length} recent posts/threads.`,
        snippets,
      })
    } catch (err: any) {
      return JSON.stringify({ error: `social_sentiment failed: ${err.message || 'unknown error'}` })
    }
  },
}
