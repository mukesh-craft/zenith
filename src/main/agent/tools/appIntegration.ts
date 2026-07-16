import type { AgentTool } from '../types'
import { getSetting, setSetting, getAllProviderConfigs, getSessionUser } from '../../storage/secrets'
import { getConversations, searchConversations, getConversationFull } from '../../storage/history'
import { getHoldings, getPortfolioSummary, getTransactions, addHolding, updateHolding, removeHolding } from '../../storage/holdings'
import { fetchBatchPrices } from './fetchBatchPrices'

export const getSettingsTool: AgentTool = {
  name: 'get_settings',
  description: "Retrieve the user's current app settings including selected provider, model, access mode, and custom provider configurations. Use this when the user asks about their current settings or wants to know what provider/model they're using.",
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  execute: async (_args) => {
    const user = getSessionUser()
    const userId = user?.id
    const providers = getAllProviderConfigs(userId)
    const selectedProvider = getSetting(userId ? `user:${userId}:selectedProvider` : 'selectedProvider') || 'openai'
    const selectedModel = getSetting(userId ? `user:${userId}:selectedModel` : 'selectedModel') || 'gpt-4o'
    const accessMode = getSetting(userId ? `user:${userId}:accessMode` : 'accessMode') || 'managed'
    const customBaseUrl = getSetting(userId ? `user:${userId}:customBaseUrl` : 'customBaseUrl') || ''

    return JSON.stringify({
      selected_provider: selectedProvider,
      selected_model: selectedModel,
      access_mode: accessMode,
      custom_base_url: customBaseUrl,
      available_providers: providers.map(p => ({
        id: p.id,
        name: p.name,
        has_key: p.has_key,
        models_count: p.models.length,
      })),
    })
  },
}

export const updateSettingsTool: AgentTool = {
  name: 'update_settings',
  description: "Update the user's app settings. Can change selected provider, model, access mode, or custom base URL. The user must explicitly ask to change a setting.",
  parameters: {
    type: 'object',
    properties: {
      setting_key: {
        type: 'string',
        description: "The setting to update: 'selectedProvider', 'selectedModel', 'accessMode', or 'customBaseUrl'",
      },
      setting_value: {
        type: 'string',
        description: "The new value for the setting",
      },
    },
    required: ['setting_key', 'setting_value'],
  },
  execute: async (args) => {
    const user = getSessionUser()
    const userId = user?.id
    const key = args.setting_key as string
    const value = args.setting_value as string
    const validKeys = ['selectedProvider', 'selectedModel', 'accessMode', 'customBaseUrl']
    if (!validKeys.includes(key)) return JSON.stringify({ error: `Invalid setting key. Valid: ${validKeys.join(', ')}` })
    if (key === 'accessMode' && !['managed', 'byok'].includes(value)) return JSON.stringify({ error: 'accessMode must be managed or byok' })

    const fullKey = userId ? `user:${userId}:${key}` : key
    setSetting(fullKey, value)
    return JSON.stringify({ success: true, message: `Updated ${key} to ${value}` })
  },
}

export const getHistoryTool: AgentTool = {
  name: 'get_conversation_history',
  description: "Retrieve the user's conversation history. Can list recent conversations, search by keyword, or get full messages from a specific conversation. Use when the user asks about past analyses or wants to reference previous research.",
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: "Action: 'list' (recent conversations), 'search' (search by keyword), or 'get' (get messages from specific conversation)",
      },
      query: {
        type: 'string',
        description: "Search keyword (required if action is 'search')",
      },
      conversation_id: {
        type: 'string',
        description: "Conversation ID (required if action is 'get')",
      },
      limit: {
        type: 'number',
        description: "Max conversations to return (default 10)",
      },
    },
    required: ['action'],
  },
  execute: async (args) => {
    const user = getSessionUser()
    const userId = user?.id
    const action = args.action as string

    if (action === 'list') {
      const limit = (args.limit as number) || 10
      const convs = getConversations(limit, 0, userId)
      return JSON.stringify({ conversations: convs.map(c => ({ id: c.id, title: c.title, date: c.created_at, mode: c.mode })) })
    }

    if (action === 'search') {
      const query = args.query as string
      if (!query) return JSON.stringify({ error: 'query is required for search' })
      const results = searchConversations(query, 10, userId)
      return JSON.stringify({ conversations: results.map(c => ({ id: c.id, title: c.title, date: c.created_at })) })
    }

    if (action === 'get') {
      const convId = args.conversation_id as string
      if (!convId) return JSON.stringify({ error: 'conversation_id is required for get' })
      const full = getConversationFull(convId)
      if (!full) return JSON.stringify({ error: 'Conversation not found' })
      return JSON.stringify({
        title: full.title,
        messages: full.messages.slice(-20).map(m => ({ role: m.role, content: m.content.substring(0, 500), date: m.created_at })),
      })
    }

    return JSON.stringify({ error: 'Invalid action. Use list, search, or get' })
  },
}

export const getPortfolioTool: AgentTool = {
  name: 'get_portfolio',
  description: "Retrieve the user's portfolio holdings, performance summary, or transaction history. Use when the user asks about their holdings, portfolio value, or wants to see their positions.",
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: "Action: 'holdings' (list all holdings with current prices), 'summary' (portfolio summary with total value and P&L), or 'transactions' (transaction history for a holding)",
      },
      holding_id: {
        type: 'string',
        description: "Holding ID (required if action is 'transactions')",
      },
    },
    required: ['action'],
  },
  execute: async (args) => {
    const user = getSessionUser()
    const userId = user?.id
    if (!userId) return JSON.stringify({ error: 'Must be logged in to access portfolio' })
    const action = args.action as string

    if (action === 'holdings') {
      const holdings = getHoldings(userId)
      if (holdings.length === 0) return JSON.stringify({ holdings: [], message: 'No holdings yet. Add your first stock or crypto to start tracking.' })
      const tickers = holdings.map(h => ({ ticker: h.ticker, assetType: h.asset_type }))
      const prices = await fetchBatchPrices(tickers)
      const enriched = holdings.map(h => {
        const priceData = prices.get(h.ticker)
        const currentPrice = priceData?.price || h.avg_buy_price
        const marketValue = h.quantity * currentPrice
        const costBasis = h.quantity * h.avg_buy_price
        const pnl = marketValue - costBasis
        const pnlPct = costBasis > 0 ? (pnl / costBasis) * 100 : 0
        return {
          ticker: h.ticker, asset_type: h.asset_type, quantity: h.quantity,
          avg_buy_price: h.avg_buy_price, current_price: currentPrice,
          market_value: marketValue, unrealized_pnl: pnl, pnl_percent: pnlPct,
          day_change: priceData?.dayChange || 0, day_change_percent: priceData?.dayChangePercent || 0,
        }
      })
      const totalValue = enriched.reduce((s, h) => s + h.market_value, 0)
      const totalCost = enriched.reduce((s, h) => s + h.avg_buy_price * h.quantity, 0)
      return JSON.stringify({ total_value: totalValue, total_cost: totalCost, total_pnl: totalValue - totalCost, holdings: enriched })
    }

    if (action === 'summary') {
      const summary = getPortfolioSummary(userId)
      return JSON.stringify({ total_value: summary.totalValue, total_cost: summary.totalCost, total_pnl: summary.totalPnl, holdings_count: summary.holdings.length })
    }

    if (action === 'transactions') {
      const holdingId = args.holding_id as string
      if (!holdingId) return JSON.stringify({ error: 'holding_id is required for transactions' })
      const txs = getTransactions(holdingId)
      return JSON.stringify({ transactions: txs })
    }

    return JSON.stringify({ error: 'Invalid action. Use holdings, summary, or transactions' })
  },
}

export const manageHoldingTool: AgentTool = {
  name: 'manage_holding',
  description: "Add, update, or remove a holding in the user's portfolio. The user must explicitly request this action.",
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: "Action: 'add', 'update', or 'remove'",
      },
      ticker: {
        type: 'string',
        description: "Stock ticker symbol (e.g., RELIANCE, TCS, AAPL)",
      },
      asset_type: {
        type: 'string',
        description: "Asset type: 'stock', 'crypto', 'etf', 'mutual_fund'",
      },
      quantity: {
        type: 'number',
        description: "Number of shares/units",
      },
      price: {
        type: 'number',
        description: "Buy price per share (required for add)",
      },
      holding_id: {
        type: 'string',
        description: "Holding ID (required for update/remove)",
      },
    },
    required: ['action'],
  },
  execute: async (args) => {
    const user = getSessionUser()
    const userId = user?.id
    if (!userId) return JSON.stringify({ error: 'Must be logged in to manage holdings' })
    const action = args.action as string

    if (action === 'add') {
      const ticker = (args.ticker as string || '').toUpperCase()
      const assetType = (args.asset_type as string) || 'stock'
      const quantity = args.quantity as number || 0
      const price = args.price as number || 0
      if (!ticker) return JSON.stringify({ error: 'Ticker is required' })
      if (quantity <= 0) return JSON.stringify({ error: 'Quantity must be positive' })
      if (price <= 0) return JSON.stringify({ error: 'Price must be positive' })
      const holding = addHolding(userId, ticker, assetType, quantity, price)
      return JSON.stringify({ success: true, holding, message: `Added ${quantity} ${ticker} at $${price}` })
    }

    if (action === 'update') {
      const holdingId = args.holding_id as string
      if (!holdingId) return JSON.stringify({ error: 'holding_id is required' })
      const updates: any = {}
      if (args.quantity !== undefined) updates.quantity = args.quantity
      if (args.price !== undefined) updates.avg_buy_price = args.price
      updateHolding(holdingId, updates)
      return JSON.stringify({ success: true, message: 'Holding updated' })
    }

    if (action === 'remove') {
      const holdingId = args.holding_id as string
      if (!holdingId) return JSON.stringify({ error: 'holding_id is required' })
      removeHolding(holdingId)
      return JSON.stringify({ success: true, message: 'Holding removed' })
    }

    return JSON.stringify({ error: 'Invalid action. Use add, update, or remove' })
  },
}
