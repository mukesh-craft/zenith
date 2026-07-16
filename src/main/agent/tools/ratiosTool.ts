import type { AgentTool } from '../types'
import { getStockDetail } from '../../market/yahooFinance'

export const getRatiosTool: AgentTool = {
  name: 'get_ratios',
  description:
    'Fetch company fundamentals / valuation ratios for a ticker from the market-data path (Yahoo Finance). Returns PE, EPS, market cap, price-to-book, return on equity, dividend yield, profit margins, forward PE, beta, and more. Use for "what are the ratios for RELIANCE", "show me AAPL fundamentals", or "is TCS fairly valued".',
  parameters: {
    type: 'object',
    properties: {
      symbol: {
        type: 'string',
        description: 'Ticker symbol, e.g. RELIANCE.NS, AAPL, TCS.NS',
      },
    },
    required: ['symbol'],
  },
  execute: async (args: any) => {
    const symbol = args.symbol ? String(args.symbol).trim() : ''
    if (!symbol) return JSON.stringify({ error: 'symbol is required' })

    try {
      const detail = await getStockDetail(symbol)
      if (!detail) {
        return JSON.stringify({ error: `No fundamentals found for ${symbol}` })
      }

      return JSON.stringify({
        symbol: detail.symbol,
        name: detail.name,
        price: detail.price,
        currency: detail.currency,
        marketCap: detail.marketCap,
        pe: detail.pe,
        forwardPE: detail.forwardPE,
        eps: detail.eps,
        priceToBook: detail.priceToBook,
        returnOnEquity: detail.returnOnEquity,
        dividendYield: detail.dividendYield,
        profitMargins: detail.profitMargin,
        beta: detail.beta,
        enterpriseValue: detail.enterpriseValue,
        revenue: detail.revenue,
        sector: detail.sector,
        industry: detail.industry,
        earningsDate: detail.earningsDate,
      })
    } catch (err: any) {
      return JSON.stringify({ error: `get_ratios failed for ${symbol}: ${err.message || 'unknown error'}` })
    }
  },
}
