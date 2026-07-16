import { ipcMain, BrowserWindow, dialog } from 'electron'
import { readFileSync } from 'fs'
import { validateChannel, validatePayload } from '../security/ipcValidation'
import {
  createConversation,
  getConversations,
  getMessages,
  addMessage,
  addSource,
  deleteConversation,
  searchConversations,
  getConversationFull,
  clearAllHistory,
  getStats,
} from '../storage/history'
import {
  encryptAndStoreKey,
  getDecryptedKey,
  clearAllKeys,
  setSetting,
  getSetting,
  getAllProviderConfigs,
  registerUser,
  loginUser,
  getUserById,
  changeUserPassword,
  updateUserDisplayName,
  createSession,
  getSessionUser,
  clearSession,
  type User,
} from '../storage/secrets'
import { getProvider, getProviderForChat, NIM_MODEL } from '../providers'
import type { ChatMessage } from '../providers/ModelProvider'
import { runOrchestrator } from '../agent/orchestrator'
import { runSwarm } from '../agent/swarm'
import { runAgentCommand } from '../agent/agentCommand'
import { getActiveAgent, getActiveAgentId, parseAgentTools, getAgents, createAgent, updateAgent, deleteAgent, setActiveAgentId, ensureDefaultAgent } from '../storage/agents'
import { addAgentCommand, getAgentCommands, clearAgentCommands } from '../storage/agentCommands'
import { fetchFinanceNews, fetchCompanyNews } from '../news/fetcher'
import { connectNews, buildHeuristicGraph } from '../news/connect'
import {
  saveUploadedFile,
  listUploadedFiles,
  getUploadedFileContent,
  deleteUploadedFile,
  updateFileSummary,
} from '../storage/files'
import {
  addHolding,
  getHoldings,
  updateHolding,
  removeHolding,
  addTransaction,
  getTransactions,
} from '../storage/holdings'
import {
  saveBenchmarkRun,
  getBenchmarkRuns,
  ZENITH_BENCHMARK,
} from '../storage/benchmark'
import { fetchBatchPrices } from '../agent/tools/fetchBatchPrices'
import { runBacktest, runPortfolioBacktest, saveBacktest, getSavedBacktests, deleteSavedBacktest, analyzeBacktest, optimizeBacktest, runWalkForward } from '../market/backtester'
import { runStrategyLoop } from '../agent/strategyLoop'
import { getStockDetailAggregated, getStockDetailEnhanced } from '../market/stockSources'
import { getOptionChain, priceOption, strategyPayoffCurve, blackScholes, impliedVol } from '../market/options'
import { createAlert, listAlerts, deleteAlert, toggleAlert, evaluateAlerts } from '../market/alerts'

function validateOrReject(channel: string, payload: any): boolean {
  if (!validateChannel(channel)) {
    console.warn(`[Zenith] Rejected invalid channel: ${channel}`)
    return false
  }
  if (payload !== undefined && !validatePayload(channel, payload)) {
    console.warn(`[Zenith] Rejected invalid payload for channel: ${channel}`)
    return false
  }
  return true
}

function getCurrentUserId(): string | undefined {
  const session = getSessionUser()
  return session?.id
}

export function registerIpcHandlers(): void {
  ipcMain.handle('chat:send', async (event, payload: { message: string; conversationId?: string; mode?: string; fileIds?: string[]; analysisMode?: string }) => {
    if (!validateOrReject('chat:send', payload)) return { error: 'Invalid request' }
    const { message, conversationId: existingConvId, mode = 'managed', fileIds, analysisMode = 'expert' } = payload
    const userId = getCurrentUserId()

    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { error: 'No window' }

    let conversationId = existingConvId
    if (!conversationId) {
      const conv = createConversation(message.slice(0, 80), mode, userId)
      conversationId = conv.id
    }

    addMessage(conversationId, 'user', message)

    const userScoped = userId ? `user:${userId}:` : ''
    const providerId = mode === 'managed' ? 'nim' : (getSetting(`${userScoped}selectedProvider`) || 'openai')
    const selectedModel = mode === 'managed' ? NIM_MODEL : (getSetting(`${userScoped}selectedModel`) || 'gpt-4o')
    const apiKey = getDecryptedKey(providerId, userId) || ''

    const provider = getProviderForChat(providerId, getSetting(`${userScoped}customBaseUrl`) || undefined)
    if (!provider) {
      return { error: 'Provider not found', conversationId }
    }

    let fullResponse = ''
    let sources: { url: string; title: string; excerpt: string }[] = []
    let toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[] = []
    let confidence = 0.5

    const chatAgentMode = getSetting(`${userScoped}chatAgentMode`) || 'swarm'

    const runOrchestratorPath = async (): Promise<void> => {
      const result = await runOrchestrator(
        provider,
        apiKey,
        selectedModel,
        message,
        (chunk) => {
          fullResponse += chunk
          win.webContents.send('chat:chunk', chunk)
        },
        conversationId,
        fileIds,
        (statusEvent: any) => {
          win.webContents.send('agent:status', statusEvent)
        },
        analysisMode as 'expert' | 'novice'
      )
      fullResponse = result.content
      sources = result.sources
      toolCalls = result.toolCalls
      confidence = result.confidence
    }

    try {
      if (chatAgentMode === 'swarm') {
        let swarmOk = false
        try {
          const swarmResult = await runSwarm({
            provider,
            apiKey,
            model: selectedModel,
            message,
            userId,
            onStatus: (e) => event.sender.send('agent:status', e),
            onChunk: (c) => {
              fullResponse += c
              win.webContents.send('chat:chunk', c)
            },
          })
          if (swarmResult.error && !swarmResult.content) {
            throw new Error(swarmResult.error)
          }
          fullResponse = swarmResult.content
          swarmOk = true
        } catch (swarmErr: any) {
          console.error('[Zenith] Swarm failed, falling back to orchestrator:', swarmErr?.message)
          await runOrchestratorPath()
        }

        if (!swarmOk && !fullResponse) {
          fullResponse = 'I was unable to generate a response. Please try rephrasing your question.'
          win.webContents.send('chat:chunk', fullResponse)
        }
      } else {
        await runOrchestratorPath()

        if (!fullResponse) {
          fullResponse = 'I was unable to generate a response. Please try rephrasing your question.'
          win.webContents.send('chat:chunk', fullResponse)
        }
      }
    } catch (err: any) {
      let errorMsg = err.message || 'Failed to get response from AI provider'
      if (errorMsg.includes('403') || errorMsg.includes('Forbidden')) {
        errorMsg = `API Error (403 Forbidden): Your API key doesn't have permission for this model.\n\nFor NVIDIA NIM: Go to build.nvidia.com → Settings → API Keys → Enable "Inference" permission.\n\nFor BYOK: Check that your API key is valid and has credits.`
      } else if (errorMsg.includes('401') || errorMsg.includes('Unauthorized')) {
        errorMsg = 'API Error (401): Invalid API key. Please check your key in Settings.'
      } else if (errorMsg.includes('429')) {
        errorMsg = 'API Error (429): Rate limit exceeded. Please wait a moment and try again.'
      } else if (errorMsg.includes('ECONNREFUSED') || errorMsg.includes('fetch failed')) {
        errorMsg = 'Connection Error: Could not reach the API server. Check your internet connection.'
      }
      fullResponse = errorMsg
      win.webContents.send('chat:chunk', errorMsg)
    }

    const assistantMsg = addMessage(conversationId, 'assistant', fullResponse)

    for (const source of sources) {
      addSource(assistantMsg.id, source.url, source.title, source.excerpt)
    }

    win.webContents.send('chat:end')

    return {
      conversationId,
      messageId: assistantMsg.id,
      content: fullResponse,
      sources,
      toolCalls,
      confidence,
    }
  })

  ipcMain.handle('chat:cancel', () => {
    return true
  })

  // ── Dashboard command agent ──
  ipcMain.handle('agent:run', async (event, payload: { command: string; mode?: string }) => {
    if (!validateOrReject('agent:run', payload)) return { error: 'Invalid request' }
    const { command, mode = 'byok' } = payload
    const userId = getCurrentUserId()
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { error: 'No window' }

    const userScoped = userId ? `user:${userId}:` : ''
    const providerId = mode === 'managed' ? 'nim' : (getSetting(`${userScoped}selectedProvider`) || 'openai')
    const selectedModel = mode === 'managed' ? NIM_MODEL : (getSetting(`${userScoped}selectedModel`) || 'gpt-4o')
    const apiKey = getDecryptedKey(providerId, userId) || ''
    const provider = getProviderForChat(providerId, getSetting(`${userScoped}customBaseUrl`) || undefined)
    if (!provider) return { error: 'Provider not found' }

    const activeAgent = getActiveAgent()
    const agentPrompt = activeAgent.system_prompt || undefined
    const agentToolNames = parseAgentTools(activeAgent)

    let fullResponse = ''
    let toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[] = []

    try {
      const result = await runAgentCommand(
        provider,
        apiKey,
        selectedModel,
        command,
        (chunk) => { win.webContents.send('chat:chunk', chunk) },
        (statusEvent) => { win.webContents.send('agent:status', statusEvent) },
        agentPrompt,
        agentToolNames,
      )
      fullResponse = result.content
      toolCalls = result.toolCalls

      if (!fullResponse) {
        fullResponse = 'I was unable to complete that request.'
        win.webContents.send('chat:chunk', fullResponse)
      }
    } catch (err: any) {
      let errorMsg = err.message || 'Failed to get response from AI provider'
      if (errorMsg.includes('403') || errorMsg.includes('Forbidden')) {
        errorMsg = 'API Error (403 Forbidden): Your API key doesn\'t have permission for this model. Check your key in Settings.'
      } else if (errorMsg.includes('401') || errorMsg.includes('Unauthorized')) {
        errorMsg = 'API Error (401): Invalid API key. Please check your key in Settings.'
      } else if (errorMsg.includes('429')) {
        errorMsg = 'API Error (429): Rate limit exceeded. Please wait a moment and try again.'
      } else if (errorMsg.includes('ECONNREFUSED') || errorMsg.includes('fetch failed')) {
        errorMsg = 'Connection Error: Could not reach the API server. Check your internet connection.'
      }
      fullResponse = errorMsg
      win.webContents.send('chat:chunk', errorMsg)
    }

    win.webContents.send('chat:end')

    try {
      addAgentCommand({
        command,
        response: fullResponse,
        model: selectedModel,
        provider: providerId,
        toolCalls: toolCalls.length,
      })
    } catch {
      /* non-fatal */
    }

    return { content: fullResponse, toolCalls }
  })

  // ── Agent management (Agent Creator page) ──
  ipcMain.handle('agent:getAgents', () => {
    if (!validateOrReject('agent:getAgents', {})) return []
    ensureDefaultAgent()
    return getAgents().map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description,
      system_prompt: a.system_prompt,
      tools: JSON.parse(a.tools || '[]'),
      is_default: !!a.is_default,
      active: getActiveAgentId() === a.id,
    }))
  })

  ipcMain.handle('agent:createAgent', (_event, payload: { name: string; description?: string; system_prompt: string; tools?: string[] }) => {
    if (!validateOrReject('agent:createAgent', payload)) return { error: 'Invalid request' }
    try {
      const created = createAgent({
        name: payload.name,
        description: payload.description,
        system_prompt: payload.system_prompt,
        tools: payload.tools || [],
      })
      return { success: true, agent: { id: created.id, name: created.name } }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('agent:updateAgent', (_event, payload: { id: string; name?: string; description?: string; system_prompt?: string; tools?: string[] }) => {
    if (!validateOrReject('agent:updateAgent', payload)) return { error: 'Invalid request' }
    try {
      const updated = updateAgent(payload.id, {
        name: payload.name,
        description: payload.description,
        system_prompt: payload.system_prompt,
        tools: payload.tools,
      })
      if (!updated) return { error: 'Agent not found' }
      return { success: true, agent: { id: updated.id, name: updated.name } }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('agent:deleteAgent', (_event, payload: { id: string }) => {
    if (!validateOrReject('agent:deleteAgent', payload)) return { error: 'Invalid request' }
    try {
      const ok = deleteAgent(payload.id)
      if (!ok) return { error: 'Cannot delete the default agent' }
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('agent:setActiveAgent', (_event, payload: { id: string }) => {
    if (!validateOrReject('agent:setActiveAgent', payload)) return { error: 'Invalid request' }
    try {
      const agent = getAgents().find((a) => a.id === payload.id)
      if (!agent) return { error: 'Agent not found' }
      setActiveAgentId(payload.id)
      return { success: true, active_id: payload.id, name: agent.name }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('agent:history', (_event, payload?: { limit?: number }) => {
    if (!validateOrReject('agent:history', payload || {})) return []
    try {
      return getAgentCommands(payload?.limit || 50)
    } catch {
      return []
    }
  })

  ipcMain.handle('agent:clearHistory', () => {
    if (!validateOrReject('agent:clearHistory', {})) return { success: false }
    try {
      clearAgentCommands()
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  // ── Finance news globe ──
  ipcMain.handle('news:getGraph', async (_event, payload?: { live?: boolean; symbol?: string }) => {
    if (!validateOrReject('news:getGraph', payload || {})) return { nodes: [], links: [], meta: {} }
    try {
      const symbol = payload?.symbol?.trim()
      // Company-specific mode: fetch >=100 company news and connect heuristically
      // (no LLM — keeps it fast and reliable at scale).
      if (symbol) {
        const articles = await fetchCompanyNews(symbol, 120)
        const graph = buildHeuristicGraph(articles)
        return { nodes: graph.nodes, links: graph.links, meta: { symbol: symbol.toUpperCase(), count: graph.nodes.length, mode: 'company' } }
      }
      const useLive = payload?.live ?? false
      const articles = await fetchFinanceNews(useLive)
      const userId = getCurrentUserId()
      const userScoped = userId ? `user:${userId}:` : ''
      const providerId = getSetting(`${userScoped}selectedProvider`) || 'openai'
      const model = getSetting(`${userScoped}selectedModel`) || 'gpt-4o'
      const apiKey = getDecryptedKey(providerId, userId) || ''
      const provider = getProviderForChat(providerId, getSetting(`${userScoped}customBaseUrl`) || undefined)
      const graph = await connectNews(articles, provider, apiKey, model)
      return { ...graph, meta: { count: graph.nodes.length, mode: 'general' } }
    } catch (err: any) {
      return { nodes: [], links: [], error: err.message }
    }
  })

  ipcMain.handle('news:explainNode', async (_event, payload?: {
    node?: { title?: string; summary?: string; source?: string; tickers?: string[]; sector?: string; sentiment?: string }
    neighbors?: { title: string; reason: string }[]
  }) => {
    if (!validateOrReject('news:explainNode', payload || {})) return { story: '', connections: '', error: 'Invalid request' }
    try {
      const node = payload?.node
      const neighbors = Array.isArray(payload?.neighbors) ? payload!.neighbors! : []
      if (!node || !node.title) return { story: '', connections: '', error: 'Missing story' }
      const userId = getCurrentUserId()
      const userScoped = userId ? `user:${userId}:` : ''
      const providerId = getSetting(`${userScoped}selectedProvider`) || 'openai'
      const model = getSetting(`${userScoped}selectedModel`) || 'gpt-4o'
      const apiKey = getDecryptedKey(providerId, userId) || ''
      if (!apiKey) return { story: '', connections: '', error: 'Add an API key in Settings to enable AI explanations.' }
      const provider = getProviderForChat(providerId, getSetting(`${userScoped}customBaseUrl`) || undefined)

      const nodeSummary = (node.summary || '').slice(0, 1200)
      const neighborLines = neighbors
        .slice(0, 8)
        .map((n, i) => `${i + 1}. "${n.title}" — connected because: ${n.reason}`)
        .join('\n')

      const systemPrompt = `You are a concise financial-news analyst. Given one news story and the other stories it is linked to in a knowledge graph, produce TWO short sections.
- "story": 2-4 sentences in plain language explaining what THIS story is about (the event, company, or market move). Do not invent figures not implied by the title or summary.
- "connections": 2-4 sentences explaining how and why this story connects to the linked stories, referencing the link reasons. Be specific but brief.
Respond ONLY with a JSON object: {"story": string, "connections": string}. No markdown, no extra text.`

      const userPrompt = `STORY TITLE: ${node.title}
${nodeSummary ? `STORY SUMMARY: ${nodeSummary}\n` : ''}${node.source ? `SOURCE: ${node.source}\n` : ''}${node.tickers && node.tickers.length ? `TICKERS: ${node.tickers.join(', ')}\n` : ''}${node.sector ? `SECTOR: ${node.sector}\n` : ''}
LINKED STORIES (why they connect):
${neighborLines || 'None'}`

      const response = await provider.chatComplete({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3,
        maxTokens: 600,
      }, apiKey)

      const text = (response.content || '').trim()
      let parsed: { story?: string; connections?: string } = {}
      try {
        const jsonStr = text.replace(/^```json/, '').replace(/^```/, '').replace(/```$/, '').trim()
        parsed = JSON.parse(jsonStr)
      } catch {
        parsed = { story: text }
      }
      return {
        story: parsed.story || text || 'No summary available.',
        connections: parsed.connections || '',
      }
    } catch (err: any) {
      return { story: '', connections: '', error: err.message }
    }
  })

  ipcMain.handle('history:list', (_event, payload?: { limit?: number; offset?: number }) => {
    return getConversations(payload?.limit, payload?.offset, getCurrentUserId())
  })

  ipcMain.handle('history:messages', (_event, payload: { conversationId: string }) => {
    if (!validateOrReject('history:messages', payload)) return []
    const full = getConversationFull(payload.conversationId)
    return full?.messages || []
  })

  ipcMain.handle('history:search', (_event, payload: { query: string }) => {
    if (!validateOrReject('history:search', payload)) return []
    return searchConversations(payload.query, 20, getCurrentUserId())
  })

  ipcMain.handle('history:delete', (_event, payload: { id: string }) => {
    if (!validateOrReject('history:delete', payload)) return false
    deleteConversation(payload.id)
    return true
  })

  ipcMain.handle('history:stats', () => {
    return getStats(getCurrentUserId())
  })

  ipcMain.handle('settings:getProviders', () => {
    return getAllProviderConfigs(getCurrentUserId())
  })

  ipcMain.handle('settings:saveKey', (_event, payload: { provider: string; key: string }) => {
    if (!validateOrReject('settings:saveKey', payload)) return false
    try {
      encryptAndStoreKey(payload.provider, payload.key, getCurrentUserId())
      return true
    } catch (err: any) {
      console.error(`[Zenith] IPC saveKey FAILED:`, err.message)
      return false
    }
  })

  ipcMain.handle('settings:validateKey', async (_event, payload: { provider: string; key: string }) => {
    if (!validateOrReject('settings:validateKey', payload)) return false
    const provider = getProvider(payload.provider)
    if (!provider) return false
    return provider.validateKey(payload.key)
  })

  ipcMain.handle('settings:getModels', async (_event, payload: { provider: string }) => {
    if (!validateOrReject('settings:getModels', payload)) return []
    const provider = getProvider(payload.provider)
    if (!provider) return []
    const key = getDecryptedKey(payload.provider)
    return provider.listModels(key || undefined)
  })

  ipcMain.handle('settings:getMode', () => {
    const userId = getCurrentUserId()
    const key = userId ? `user:${userId}:accessMode` : 'accessMode'
    return getSetting(key) || 'managed'
  })

  ipcMain.handle('settings:setMode', (_event, payload: { mode: string }) => {
    if (!validateOrReject('settings:setMode', payload)) return false
    const userId = getCurrentUserId()
    const key = userId ? `user:${userId}:accessMode` : 'accessMode'
    setSetting(key, payload.mode)
    return true
  })

  ipcMain.handle('settings:clearAll', () => {
    clearAllHistory(getCurrentUserId())
    clearAllKeys()
    return true
  })

  ipcMain.handle('settings:setSetting', (_event, payload: { key: string; value: string }) => {
    const userId = getCurrentUserId()
    const key = userId ? `user:${userId}:${payload.key}` : payload.key
    setSetting(key, payload.value)
    return true
  })

  ipcMain.handle('settings:getSetting', (_event, payload: { key: string }) => {
    const userId = getCurrentUserId()
    const key = userId ? `user:${userId}:${payload.key}` : payload.key
    return getSetting(key) || null
  })

  ipcMain.handle('settings:testConnection', async (_event, payload: { provider: string; baseUrl: string; apiKey: string }) => {
    if (!validateOrReject('settings:testConnection', payload)) return { success: false, error: 'Invalid request' }
    const provider = getProvider(payload.provider)
    if (!provider) return { success: false, error: 'Unknown provider' }

    try {
      const valid = await provider.validateKey(payload.apiKey)
      return { success: valid, error: valid ? null : 'Invalid API key' }
    } catch (err: any) {
      return { success: false, error: err.message || 'Connection failed' }
    }
  })

  ipcMain.handle('settings:fetchRemoteModels', async (_event, payload: { baseUrl: string; apiKey: string }) => {
    if (!validateOrReject('settings:fetchRemoteModels', payload)) return { models: [], error: 'Invalid request' }
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (payload.apiKey) headers['Authorization'] = `Bearer ${payload.apiKey}`

      const response = await fetch(`${payload.baseUrl}/models`, { headers })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const data = await response.json() as any
      const models = data.data?.map((m: { id: string }) => m.id).filter(Boolean) || []
      return { models, error: null }
    } catch (err: any) {
      return { models: [], error: err.message || 'Failed to fetch models' }
    }
  })

  ipcMain.handle('app:getVersion', () => {
    return require('../../../package.json').version
  })

  // ── Portfolio / Holdings ─────────────────────────────────────

  ipcMain.handle('portfolio:addHolding', (_event, payload: { ticker: string; assetType: string; quantity: number; price: number; currency?: string }) => {
    if (!validateOrReject('portfolio:addHolding', payload)) return { error: 'Invalid request' }
    const userId = getCurrentUserId()
    if (!userId) return { error: 'Not logged in' }
    const holding = addHolding(userId, payload.ticker, payload.assetType, payload.quantity, payload.price, payload.currency || 'USD')
    return { success: true, holding }
  })

  ipcMain.handle('portfolio:getHoldings', () => {
    const userId = getCurrentUserId()
    if (!userId) return []
    return getHoldings(userId)
  })

  ipcMain.handle('portfolio:updateHolding', (_event, payload: { id: string; quantity?: number; avg_buy_price?: number }) => {
    if (!validateOrReject('portfolio:updateHolding', payload)) return false
    updateHolding(payload.id, { quantity: payload.quantity, avg_buy_price: payload.avg_buy_price })
    return true
  })

  ipcMain.handle('portfolio:removeHolding', (_event, payload: { id: string }) => {
    if (!validateOrReject('portfolio:removeHolding', payload)) return false
    return removeHolding(payload.id)
  })

  ipcMain.handle('portfolio:addTransaction', (_event, payload: { holdingId: string; type: string; quantity: number; price: number; fees?: number }) => {
    if (!validateOrReject('portfolio:addTransaction', payload)) return { error: 'Invalid request' }
    const tx = addTransaction(payload.holdingId, payload.type, payload.quantity, payload.price, payload.fees || 0)
    return { success: true, transaction: tx }
  })

  ipcMain.handle('portfolio:getTransactions', (_event, payload: { holdingId: string }) => {
    if (!validateOrReject('portfolio:getTransactions', payload)) return []
    return getTransactions(payload.holdingId)
  })

  ipcMain.handle('portfolio:fetchPrices', async (_event, payload: { tickers: { ticker: string; assetType: string }[] }) => {
    if (!payload?.tickers) return {}
    const map = await fetchBatchPrices(payload.tickers)
    const obj: Record<string, any> = {}
    map.forEach((val, key) => { obj[key] = val })
    return obj
  })

  ipcMain.handle('portfolio:resolveTicker', async (_event, payload: { query: string }) => {
    if (!validateOrReject('portfolio:resolveTicker', payload)) return null
    const { resolveTicker } = await import('../market/yahooFinance')
    return resolveTicker(payload.query)
  })

  ipcMain.handle('portfolio:resolveAsset', async (_event, payload: { query: string }) => {
    if (!validateOrReject('portfolio:resolveAsset', payload)) return null
    const { resolveTicker } = await import('../market/yahooFinance')
    return resolveTicker(payload.query)
  })

  ipcMain.handle('portfolio:getExchangeRates', async (_event, payload: { baseCurrency?: string }) => {
    const { getExchangeRates } = await import('../market/yahooFinance')
    return getExchangeRates(payload?.baseCurrency || 'USD')
  })

  ipcMain.handle('portfolio:importCsv', async (_event, payload: { csvText: string }) => {
    if (!payload?.csvText) return { error: 'No data', imported: 0 }
    const userId = getCurrentUserId()
    if (!userId) return { error: 'Not logged in', imported: 0 }

    const lines = payload.csvText.split('\n').filter(l => l.trim())
    if (lines.length === 0) return { error: 'Empty file', imported: 0 }

    // Detect format: check header row
    const header = lines[0].toLowerCase()
    let tickerIdx = -1, qtyIdx = -1, priceIdx = -1, typeIdx = -1, currencyIdx = -1

    // Common CSV formats from brokers
    const knownFormats: Record<string, number[]> = {
      'ticker': [0], 'symbol': [0], 'stock': [0], 'instrument': [0], 'scrip': [0],
      'quantity': [0], 'qty': [0], 'units': [0], 'holdings': [0], 'shares': [0],
      'avg price': [0], 'avgprice': [0], 'buy price': [0], 'buyprice': [0], 'price': [0], 'cost': [0], 'ltp': [0], 'last price': [0],
      'type': [0], 'asset type': [0], 'assettype': [0], 'class': [0],
      'currency': [0], 'ccy': [0],
    }

    const headerParts = header.split(/[,\t;|]/).map(h => h.trim().replace(/"/g, ''))
    for (let i = 0; i < headerParts.length; i++) {
      const h = headerParts[i]
      if (['ticker', 'symbol', 'stock', 'instrument', 'scrip', 'name', 'company'].includes(h)) tickerIdx = i
      if (['quantity', 'qty', 'units', 'holdings', 'shares', 'qty held', 'quantity held'].includes(h)) qtyIdx = i
      if (['avg price', 'avgprice', 'avg buy price', 'buy price', 'buyprice', 'price', 'cost', 'cost price', 'ltp', 'last price', 'current price'].includes(h)) priceIdx = i
      if (['type', 'asset type', 'assettype', 'class', 'instrument type'].includes(h)) typeIdx = i
      if (['currency', 'ccy', 'cur'].includes(h)) currencyIdx = i
    }

    // Fallback: if header detection fails, try positional (ticker, qty, price)
    if (tickerIdx === -1) tickerIdx = 0
    if (qtyIdx === -1) qtyIdx = headerParts.length > 1 ? 1 : -1
    if (priceIdx === -1) priceIdx = headerParts.length > 2 ? 2 : -1

    let imported = 0
    const errors: string[] = []

    for (let i = 1; i < lines.length; i++) {
      try {
        const cols = lines[i].split(/[,\t;|]/).map(c => c.trim().replace(/"/g, ''))
        const ticker = cols[tickerIdx]?.toUpperCase().trim()
        if (!ticker) continue

        const qty = qtyIdx >= 0 ? parseFloat(cols[qtyIdx]) : 1
        const price = priceIdx >= 0 ? parseFloat(cols[priceIdx]) : 0
        const type = typeIdx >= 0 ? cols[typeIdx]?.toLowerCase().trim() : 'stock'
        const currency = currencyIdx >= 0 ? cols[currencyIdx]?.toUpperCase().trim() : 'USD'

        if (isNaN(qty) || qty <= 0) { errors.push(`Row ${i + 1}: invalid quantity`); continue }

        // Detect asset type from ticker if not specified
        let assetType = 'stock'
        if (type === 'crypto' || type === 'cryptocurrency') assetType = 'crypto'
        else if (type === 'etf' || type === 'mutual fund' || type === 'mf') assetType = type === 'mutual fund' || type === 'mf' ? 'mutual_fund' : 'etf'
        else if (ticker.startsWith('BITCOIN') || ticker.startsWith('ETH') || ticker === 'BTC' || ticker === 'ETH') assetType = 'crypto'

        addHolding(userId, ticker, assetType, qty, price || 0, currency)
        imported++
      } catch (err: any) {
        errors.push(`Row ${i + 1}: ${err.message}`)
      }
    }

    return { imported, errors, total: lines.length - 1 }
  })

  // ── AI Benchmark ─────────────────────────────────────────────

  ipcMain.handle('benchmark:getQuestions', () => {
    return ZENITH_BENCHMARK
  })

  ipcMain.handle('benchmark:getRuns', () => {
    return getBenchmarkRuns(getCurrentUserId())
  })

  ipcMain.handle('benchmark:saveRun', (_event, payload: { modelName: string; provider: string; results: any[] }) => {
    if (!validateOrReject('benchmark:saveRun', payload)) return { error: 'Invalid request' }
    const run = saveBenchmarkRun(getCurrentUserId() ?? null, payload.modelName, payload.provider, payload.results)
    return run
  })

  ipcMain.handle('benchmark:runQuestion', async (_event, payload: { question: string; provider: string; model: string }) => {
    if (!validateOrReject('benchmark:runQuestion', payload)) return { error: 'Invalid request' }
    const userId = getCurrentUserId()
    const userScoped = userId ? `user:${userId}:` : ''
    const providerId = payload.provider || getSetting(`${userScoped}selectedProvider`) || 'openai'
    const model = payload.model || getSetting(`${userScoped}selectedModel`) || 'gpt-4o'
    const apiKey = getDecryptedKey(providerId, userId) || ''
    const customBaseUrl = getSetting(`${userScoped}customBaseUrl`) || undefined
    const provider = getProviderForChat(providerId, customBaseUrl)
    if (!provider) return { error: 'Provider not found', answer: '' }

    try {
      const response = await provider.chatComplete({
        model,
        messages: [
          { role: 'system', content: 'You are a finance expert. Answer the following question precisely and concisely. Show your work and calculations where applicable. Be direct and factual.' },
          { role: 'user', content: payload.question },
        ],
        temperature: 0.3,
        maxTokens: 1024,
      }, apiKey)
      return { answer: response.content || '', error: null }
    } catch (err: any) {
      return { answer: '', error: err.message || 'Failed to get response' }
    }
  })

  // -------- File upload / Data workspace --------

  ipcMain.handle('files:upload', async (event, payload: { conversationId?: string }) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { error: 'No window' }

    const result = await dialog.showOpenDialog(win, {
      title: 'Upload financial data',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Data files', extensions: ['csv', 'json', 'txt', 'md', 'tsv'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { files: [], cancelled: true }
    }

    const saved: { id: string; originalName: string; sizeBytes: number; summary: string }[] = []
    for (const filePath of result.filePaths) {
      try {
        const raw = readFileSync(filePath, 'utf-8')
        const originalName = filePath.replace(/\\/g, '/').split('/').pop() || filePath
        const lower = originalName.toLowerCase()
        const ext = lower.includes('.') ? lower.split('.').pop()! : ''
        const mime =
          ext === 'csv' ? 'text/csv' :
          ext === 'json' ? 'application/json' :
          ext === 'md' ? 'text/markdown' :
          ext === 'tsv' ? 'text/tab-separated-values' :
          'text/plain'

        const { text, summary } = normalizeFileContent(raw, mime, originalName)

        const row = saveUploadedFile({
          conversationId: payload?.conversationId || null,
          originalName,
          mimeType: mime,
          content: text,
          userId: getCurrentUserId(),
        })
        updateFileSummary(row.id, summary)
        saved.push({
          id: row.id,
          originalName: row.original_name,
          sizeBytes: row.size_bytes,
          summary,
        })
      } catch (err: any) {
        console.error('[Zenith] file upload failed:', err.message)
      }
    }

    return { files: saved, cancelled: false }
  })

  ipcMain.handle('files:list', (_event, payload?: { conversationId?: string }) => {
    if (!validateOrReject('files:list', payload || {})) return []
    return listUploadedFiles(payload?.conversationId, getCurrentUserId())
  })

  ipcMain.handle('files:get', (_event, payload: { id: string }) => {
    if (!validateOrReject('files:get', payload)) return null
    const f = getUploadedFileContent(payload.id)
    if (!f) return null
    return {
      id: f.id,
      original_name: f.original_name,
      mime_type: f.mime_type,
      size_bytes: f.size_bytes,
      summary: f.summary,
      created_at: f.created_at,
      content: f.content,
    }
  })

  ipcMain.handle('files:delete', (_event, payload: { id: string }) => {
    if (!validateOrReject('files:delete', payload)) return false
    return deleteUploadedFile(payload.id)
  })

  // ── Auth Handlers ─────────────────────────────────────────────
  ipcMain.handle('auth:register', (_event, payload: { username: string; password: string; displayName: string }) => {
    if (!validateOrReject('auth:register', payload)) return { error: 'Invalid request' }
    const { username, password, displayName } = payload
    if (!username || username.length < 3) return { error: 'Username must be at least 3 characters' }
    if (!password || password.length < 4) return { error: 'Password must be at least 4 characters' }
    if (!displayName || displayName.length < 1) return { error: 'Display name is required' }
    return registerUser(username, password, displayName)
  })

  ipcMain.handle('auth:login', (_event, payload: { username: string; password: string; rememberMe: boolean }) => {
    if (!validateOrReject('auth:login', payload)) return { error: 'Invalid request' }
    const { username, password, rememberMe } = payload
    const result = loginUser(username, password)
    if (result.user && rememberMe) {
      createSession(result.user.id)
    }
    return result
  })

  ipcMain.handle('auth:logout', () => {
    clearSession()
    return true
  })

  ipcMain.handle('auth:currentUser', () => {
    return getSessionUser()
  })

  ipcMain.handle('auth:checkSession', () => {
    return getSessionUser()
  })

  ipcMain.handle('auth:changePassword', (_event, payload: { userId: string; oldPassword: string; newPassword: string }) => {
    if (!validateOrReject('auth:changePassword', payload)) return { error: 'Invalid request' }
    const { userId, oldPassword, newPassword } = payload
    if (!newPassword || newPassword.length < 4) return { error: 'New password must be at least 4 characters' }
    return changeUserPassword(userId, oldPassword, newPassword)
  })

  ipcMain.handle('auth:updateDisplayName', (_event, payload: { userId: string; displayName: string }) => {
    if (!validateOrReject('auth:updateDisplayName', payload)) return { error: 'Invalid request' }
    updateUserDisplayName(payload.userId, payload.displayName)
    return { success: true }
  })

  ipcMain.handle('market:quote', async (_event, payload: { symbol: string }) => {
    if (!validateOrReject('market:quote', payload)) return { error: 'Invalid request' }
    const { getQuote } = await import('../market/yahooFinance')
    return getQuote(payload.symbol)
  })

  ipcMain.handle('market:quotes', async (_event, payload: { symbols: string[] }) => {
    if (!validateOrReject('market:quotes', payload)) return { error: 'Invalid request' }
    const { getQuotes } = await import('../market/yahooFinance')
    return getQuotes(payload.symbols)
  })

  ipcMain.handle('market:chart', async (_event, payload: { symbol: string; range?: string; interval?: string }) => {
    if (!validateOrReject('market:chart', payload)) return { error: 'Invalid request' }
    const { getChart } = await import('../market/yahooFinance')
    return getChart(payload.symbol, payload.range, payload.interval)
  })

  ipcMain.handle('market:search', async (_event, payload: { query: string }) => {
    if (!validateOrReject('market:search', payload)) return { error: 'Invalid request' }
    const { searchSymbols } = await import('../market/yahooFinance')
    return searchSymbols(payload.query)
  })

  ipcMain.handle('market:indices', async () => {
    const { getQuotes, WORLD_INDICES } = await import('../market/yahooFinance')
    return getQuotes(WORLD_INDICES.map(i => i.symbol))
  })

  ipcMain.handle('market:crypto', async () => {
    const { getCryptoQuotes } = await import('../market/yahooFinance')
    return getCryptoQuotes()
  })

  ipcMain.handle('market:cryptoChart', async (_event, payload: { coinId: string; days?: number }) => {
    if (!validateOrReject('market:cryptoChart', payload)) return { error: 'Invalid request' }
    const { getCryptoChart } = await import('../market/yahooFinance')
    return getCryptoChart(payload.coinId, payload.days)
  })

  ipcMain.handle('market:currencies', async () => {
    const { getCurrencies } = await import('../market/yahooFinance')
    return getCurrencies()
  })

  ipcMain.handle('market:stockQuote', async (_event, payload: { symbol: string }) => {
    if (!validateOrReject('market:stockQuote', payload)) return { error: 'Invalid request' }
    const { getStockQuoteForSearch } = await import('../market/yahooFinance')
    return getStockQuoteForSearch(payload.symbol)
  })

  ipcMain.handle('market:stockDetail', async (_event, payload: { symbol: string }) => {
    if (!validateOrReject('market:stockDetail', payload)) return { error: 'Invalid request' }
    try {
      return await getStockDetailAggregated(payload.symbol)
    } catch (err: any) {
      return { error: err.message || 'Failed to fetch stock details' }
    }
  })

  ipcMain.handle('market:stockDetailEnhanced', async (_event, payload: { symbol: string }) => {
    if (!validateOrReject('market:stockDetailEnhanced', payload)) return { error: 'Invalid request' }
    try {
      return await getStockDetailEnhanced(payload.symbol)
    } catch (err: any) {
      return { error: err.message || 'Verification failed' }
    }
  })

  ipcMain.handle('market:stockNews', async (_event, payload: { symbol: string; name?: string }) => {
    if (!validateOrReject('market:stockNews', payload)) return { error: 'Invalid request' }
    const { getStockNews } = await import('../market/yahooFinance')
    return getStockNews(payload.symbol, payload.name)
  })

  ipcMain.handle('market:coinDetail', async (_event, payload: { coinId: string }) => {
    if (!validateOrReject('market:coinDetail', payload)) return { error: 'Invalid request' }
    const { getCoinDetail } = await import('../market/yahooFinance')
    return getCoinDetail(payload.coinId)
  })

  ipcMain.handle('market:coinChart', async (_event, payload: { coinId: string; days?: number }) => {
    if (!validateOrReject('market:coinChart', payload)) return { error: 'Invalid request' }
    const { getCryptoChart } = await import('../market/yahooFinance')
    return getCryptoChart(payload.coinId, payload.days)
  })

  ipcMain.handle('market:aiSearch', async (_event, payload: { query: string }) => {
    if (!validateOrReject('market:aiSearch', payload)) return { error: 'Invalid request' }
    const userId = getCurrentUserId()
    const userScoped = userId ? `user:${userId}:` : ''
    const providerId = getSetting(`${userScoped}selectedProvider`) || 'openai'
    const model = getSetting(`${userScoped}selectedModel`) || 'gpt-4o'
    const apiKey = getDecryptedKey(providerId, userId) || ''
    const customBaseUrl = getSetting(`${userScoped}customBaseUrl`) || undefined
    const provider = getProviderForChat(providerId, customBaseUrl)
    if (!provider) return { error: 'Provider not found', tickers: [] }
    try {
      const response = await provider.chatComplete({
        model,
        messages: [
          { role: 'system', content: 'You are a financial ticker resolver. Given a company name or description, return ONLY a JSON array of matching stock ticker symbols with their exchanges. Example: [{"symbol":"RELIANCE.NS","name":"Reliance Industries","exchange":"NSE"},{"symbol":"RELIANCE.BO","name":"Reliance Industries","exchange":"BSE"}]. Return at most 5 results. If you cannot find any match, return an empty array []. Do NOT explain anything, return ONLY valid JSON.' },
          { role: 'user', content: `Find stock ticker symbols for: ${payload.query}` },
        ],
        temperature: 0.1,
        maxTokens: 300,
      }, apiKey)
      const text = response.content || '[]'
      const match = text.match(/\[[\s\S]*\]/)
      if (!match) return { tickers: [], error: null }

      const rawTickers = JSON.parse(match[0])
      if (!Array.isArray(rawTickers) || rawTickers.length === 0) return { tickers: [], error: null }

      // Guardrail: validate each ticker actually exists on Yahoo Finance
      const { getQuote } = await import('../market/yahooFinance')
      const validated: { symbol: string; name: string; exchange: string }[] = []
      const validationPromises = rawTickers.slice(0, 5).map(async (t: any) => {
        try {
          const quote = await getQuote(t.symbol)
          if (quote && quote.price > 0) {
            validated.push({
              symbol: t.symbol,
              name: quote.name || t.name || t.symbol,
              exchange: t.exchange || quote.exchange || '',
            })
          }
        } catch {}
      })
      await Promise.allSettled(validationPromises)

      return { tickers: validated, error: null }
    } catch (err: any) {
      return { tickers: [], error: err.message }
    }
  })

  ipcMain.handle('backtest:run', async (_event, payload: { symbol: string; strategy: string; initialCapital?: number; range?: string; interval?: string; config?: any }) => {
    if (!validateOrReject('backtest:run', payload)) return { error: 'Invalid request' }
    try {
      return await runBacktest(
        payload.symbol,
        { type: payload.strategy as any, ...payload.config },
        payload.initialCapital || 100000,
        undefined,
        undefined,
        payload.range || '1y',
        payload.interval || '1d'
      )
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('backtest:runPortfolio', async (_event, payload: { symbols: string[]; strategy: string; initialCapital?: number; weights?: number[]; range?: string; interval?: string; config?: any }) => {
    if (!validateOrReject('backtest:runPortfolio', payload)) return { error: 'Invalid request' }
    try {
      return await runPortfolioBacktest(
        payload.symbols,
        { type: payload.strategy as any, ...payload.config },
        payload.initialCapital || 100000,
        payload.weights,
        undefined,
        undefined,
        payload.range || '1y',
        payload.interval || '1d'
      )
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('backtest:optimize', async (_event, payload: { symbol: string; strategy: string; grid: { param: string; values: number[] }[]; initialCapital?: number; range?: string; interval?: string; config?: any }) => {
    if (!validateOrReject('backtest:optimize', payload)) return { error: 'Invalid request' }
    try {
      return await optimizeBacktest(
        payload.symbol,
        payload.strategy,
        payload.grid,
        payload.initialCapital || 100000,
        payload.range || '1y',
        payload.interval || '1d',
        payload.config || {}
      )
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('backtest:walkforward', async (_event, payload: { symbol: string; strategy: string; config?: any }) => {
    if (!validateOrReject('backtest:walkforward', payload)) return { error: 'Invalid request' }
    try {
      return await runWalkForward(payload.symbol, payload.strategy, payload.config || {})
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('backtest:analyze', async (_event, payload: { symbol: string; strategy: string; config?: any }) => {
    if (!validateOrReject('backtest:analyze', payload)) return { error: 'Invalid request' }
    try {
      const a = await analyzeBacktest(payload.symbol, { type: payload.strategy as any, ...payload.config })
      return {
        metrics: {
          total_return_pct: Math.round(a.result.totalReturnPercent * 100) / 100,
          sharpe: Math.round(a.result.sharpeRatio * 100) / 100,
          sortino: Math.round((a.result.sortinoRatio || 0) * 100) / 100,
          calmar: Math.round((a.result.calmarRatio || 0) * 100) / 100,
          max_drawdown_pct: Math.round(a.result.maxDrawdown * 100) / 100,
          cvar95: Math.round((a.result.cvar95 || 0) * 100) / 100,
          deflated_sharpe: Math.round((a.result.deflatedSharpe || 0) * 100) / 100,
          probabilistic_sharpe: Math.round((a.result.probabilisticSharpe || 0) * 100) / 100,
        },
        monteCarlo: a.monteCarlo,
        walkForward: a.walkForward,
        optimization: a.optimization ? { best_score: a.optimization.bestScore, best_return_pct: a.optimization.bestReturnPct, evaluated: a.optimization.evaluated, best_config: a.optimization.best } : null,
        explain: a.explain,
      }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('agent:strategyLoop', async (_event, payload: { symbol: string; baseStrategy?: string; iterations?: number }) => {
    if (!validateOrReject('agent:strategyLoop', payload)) return { error: 'Invalid request' }
    try {
      const result = await runStrategyLoop({
        symbol: payload.symbol,
        baseStrategy: (payload.baseStrategy as any) || 'sma_crossover',
        iterations: payload.iterations || 3,
      })
      return {
        symbol: result.symbol,
        best_config: result.bestConfig,
        best_metrics: result.bestMetrics,
        steps: result.steps.map((s) => ({ iteration: s.iteration, role: s.role, critique: s.critique, metrics: s.metrics })),
        report: result.report,
      }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  // ─── OPTIONS LAB ───
  ipcMain.handle('options:chain', async (_event, payload: { symbol: string; expiration?: string }) => {
    if (!validateOrReject('options:chain', payload)) return { error: 'Invalid request' }
    try {
      return await getOptionChain(payload.symbol, payload.expiration)
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('options:price', async (_event, payload: { S: number; K: number; T: number; r: number; sigma: number; type: 'call' | 'put' }) => {
    if (!validateOrReject('options:price', payload)) return { error: 'Invalid request' }
    try {
      const priced = blackScholes(payload.S, payload.K, payload.T, payload.r, payload.sigma, payload.type)
      const iv = payload.T > 0 ? impliedVol(priced.price, payload.S, payload.K, payload.T, payload.r, payload.type) : 0
      return { ...priced, impliedVol: iv }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('options:payoff', async (_event, payload: { legs: any[]; S: number }) => {
    if (!validateOrReject('options:payoff', payload)) return { error: 'Invalid request' }
    try {
      return strategyPayoffCurve(payload.legs || [], payload.S || 100)
    } catch (err: any) {
      return { error: err.message }
    }
  })

  // ─── ALERTS ───
  ipcMain.handle('alerts:list', async (_event, payload: { activeOnly?: boolean }) => {
    try {
      return listAlerts(payload?.activeOnly || false)
    } catch (err: any) {
      return []
    }
  })

  ipcMain.handle('alerts:create', async (_event, payload: any) => {
    if (!validateOrReject('alerts:create', payload)) return { error: 'Invalid request' }
    try {
      return createAlert({ symbol: payload.symbol, type: payload.type, value: payload.value, keyword: payload.keyword, note: payload.note })
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('alerts:delete', async (_event, payload: { id: string }) => {
    if (!validateOrReject('alerts:delete', payload)) return { error: 'Invalid request' }
    try {
      return deleteAlert(payload.id)
    } catch (err: any) {
      return false
    }
  })

  ipcMain.handle('alerts:toggle', async (_event, payload: { id: string; active: number }) => {
    if (!validateOrReject('alerts:toggle', payload)) return { error: 'Invalid request' }
    try {
      return toggleAlert(payload.id, payload.active)
    } catch (err: any) {
      return null
    }
  })

  ipcMain.handle('alerts:check', async () => {
    try {
      return await evaluateAlerts()
    } catch (err: any) {
      return { fired: [], checked: 0, error: err.message }
    }
  })

  ipcMain.handle('backtest:save', async (_event, payload: { result: any; label?: string }) => {
    if (!validateOrReject('backtest:save', payload)) return { error: 'Invalid request' }
    try {
      return saveBacktest(payload.result, payload.label)
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('backtest:getSaved', async () => {
    try {
      return getSavedBacktests()
    } catch (err: any) {
      return []
    }
  })

  ipcMain.handle('backtest:deleteSaved', async (_event, payload: { id: string }) => {
    if (!validateOrReject('backtest:deleteSaved', payload)) return { error: 'Invalid request' }
    try {
      deleteSavedBacktest(payload.id)
      return { success: true }
    } catch (err: any) {
      return { error: err.message }
    }
  })

  ipcMain.handle('backtest:summarize', async (_event, payload: { result: any; mode?: string }) => {
    if (!validateOrReject('backtest:summarize', payload)) return { error: 'Invalid request' }
    try {
      const userId = getCurrentUserId()
      const userScoped = userId ? `user:${userId}:` : ''
      const mode = payload.mode || getSetting(`${userScoped}accessMode`) || 'managed'
      const providerId = mode === 'managed' ? 'nim' : (getSetting(`${userScoped}selectedProvider`) || 'openai')
      const selectedModel = mode === 'managed' ? NIM_MODEL : (getSetting(`${userScoped}selectedModel`) || 'gpt-4o')
      const apiKey = getDecryptedKey(providerId, userId) || ''
      const provider = getProviderForChat(providerId, getSetting(`${userScoped}customBaseUrl`) || undefined)
      if (!provider) return { error: 'Provider not found' }

      const r = payload.result
      const isPort = Array.isArray(r.symbols)
      const stratLabel = String(r.strategy || '').replace(/_/g, ' ').replace(/\b\w/g, (l: string) => l.toUpperCase())
      const metrics = isPort
        ? `Portfolio backtest across [${r.symbols.join(', ')}] using the ${stratLabel} strategy.
Period: ${r.startDate} to ${r.endDate}.
Initial capital: $${Number(r.initialCapital).toLocaleString()}.
Final value: $${Number(r.finalValue).toLocaleString()}.
Total return: ${r.totalReturnPercent?.toFixed(2)}% (${r.totalReturn >= 0 ? 'profit' : 'loss'} of $${Math.abs(r.totalReturn).toLocaleString()}).
Annualized return: ${r.annualizedReturn?.toFixed(2)}%.
Max drawdown: ${r.maxDrawdown?.toFixed(2)}%.
Sharpe ratio: ${r.sharpeRatio?.toFixed(2)}.
Total trades: ${r.totalTrades}. Winning: ${r.winningTrades}. Losing: ${r.losingTrades}. Win rate: ${r.winRate?.toFixed(1)}%.
Total fees paid: $${Number(r.totalFees || 0).toFixed(2)}.
Per-asset returns: ${r.assetResults?.map((a: any) => `${a.symbol} ${a.totalReturnPercent?.toFixed(2)}%`).join(', ')}.`
        : `Single-asset backtest of ${r.symbol} using the ${stratLabel} strategy.
Period: ${r.startDate} to ${r.endDate}.
Initial capital: $${Number(r.initialCapital).toLocaleString()}.
Final value: $${Number(r.finalValue).toLocaleString()}.
Strategy return: ${r.totalReturnPercent?.toFixed(2)}%.
Buy & hold return: ${r.buyHoldReturnPercent?.toFixed(2)}%.
Annualized return: ${r.annualizedReturn?.toFixed(2)}%.
Max drawdown: ${r.maxDrawdown?.toFixed(2)}%.
Sharpe ratio: ${r.sharpeRatio?.toFixed(2)}.
Total trades: ${r.totalTrades}. Winning: ${r.winningTrades}. Losing: ${r.losingTrades}. Win rate: ${r.winRate?.toFixed(1)}%.
Profit factor: ${r.profitFactor === Infinity ? 'infinite' : r.profitFactor?.toFixed(2)}.
Total fees paid: $${Number(r.totalFees || 0).toFixed(2)}.`

      const systemPrompt = `You are explaining a stock-market test result to a 7-year-old child who knows nothing about investing. Use only very simple words a small child can understand. Explain numbers with everyday examples (like toys, allowance, or candy). Avoid all jargon — if you must mention a tricky word like "drawdown" or "Sharpe", explain it in one short kid-friendly sentence (e.g. "the biggest drop is like when your ice cream melts a little before you finish it"). Use fun, gentle comparisons. Keep it to 4-6 short, simple sentences. Mention if the plan made money or lost money, if it was bumpy or smooth, and whether just holding would have been better — but say it like a story. Never give advice; just describe what happened like telling a bedtime story about money.`

      const resp = await provider.chatComplete({
        model: selectedModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: metrics },
        ],
        temperature: 0.3,
        maxTokens: 400,
      }, apiKey)
      const summary = resp.content?.trim()
      if (!summary) return { error: 'Empty summary from model' }
      return { summary }
    } catch (err: any) {
      return { error: err?.message || 'Summary generation failed' }
    }
  })
}

function normalizeFileContent(raw: string, mime: string, name: string): { text: string; summary: string } {
  const trimmed = raw.length > 800000 ? raw.substring(0, 800000) : raw

  if (mime === 'application/json') {
    try {
      const obj = JSON.parse(trimmed)
      const asText = JSON.stringify(obj, null, 2)
      const summary = summarizeJson(obj, name)
      return { text: asText, summary }
    } catch {
      return { text: trimmed, summary: `${name} (invalid JSON parsed as text, ${trimmed.length} chars)` }
    }
  }

  if (mime === 'text/csv' || mime === 'text/tab-separated-values') {
    const sep = mime === 'text/tab-separated-values' ? '\t' : ','
    const rows = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map((line) => splitCsv(line, sep))
    if (rows.length === 0) return { text: trimmed, summary: `${name}: empty` }
    const header = rows[0]
    const body = rows.slice(1)
    const maxCols = Math.max(...rows.map((r) => r.length))
    const norm = rows.map((r) => {
      const o = r.slice()
      while (o.length < maxCols) o.push('')
      return o
    })
    const out: string[] = []
    out.push(norm[0].join(' | '))
    out.push(norm[0].map(() => '---').join(' | '))
    for (let i = 1; i < norm.length; i++) out.push(norm[i].join(' | '))
    const summary = `${name}: CSV with ${body.length} data rows × ${maxCols} columns (header: ${header.slice(0, 8).join(', ')}...)`
    return { text: out.join('\n'), summary }
  }

  return { text: trimmed, summary: `${name}: ${trimmed.length} characters of plain text` }
}

function summarizeJson(obj: any, name: string): string {
  if (Array.isArray(obj)) {
    const first = obj[0]
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      const keys = Object.keys(first).join(', ')
      return `${name}: JSON array with ${obj.length} records. Sample fields: ${keys.substring(0, 200)}`
    }
    return `${name}: JSON array with ${obj.length} items`
  }
  if (obj && typeof obj === 'object') {
    const keys = Object.keys(obj).join(', ')
    return `${name}: JSON object with keys: ${keys.substring(0, 200)}`
  }
  return `${name}: JSON value`
}

function splitCsv(line: string, sep: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === sep && !inQuotes) {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out
}
