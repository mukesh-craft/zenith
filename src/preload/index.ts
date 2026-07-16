import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

const api = {
  // Chat
  sendMessage: (payload: { message: string; conversationId?: string; mode?: string; fileIds?: string[]; analysisMode?: string }): Promise<any> =>
    ipcRenderer.invoke('chat:send', payload),

  onStreamChunk: (callback: (chunk: string) => void): void => {
    ipcRenderer.on('chat:chunk', (_event, chunk) => callback(chunk))
  },
  onStreamEnd: (callback: () => void): void => {
    ipcRenderer.on('chat:end', () => callback())
  },
  removeStreamListeners: (): void => {
    ipcRenderer.removeAllListeners('chat:chunk')
    ipcRenderer.removeAllListeners('chat:end')
  },

  // History
  getConversations: (limit?: number, offset?: number): Promise<Conversation[]> =>
    ipcRenderer.invoke('history:list', { limit, offset }),

  getMessages: (conversationId: string): Promise<Message[]> =>
    ipcRenderer.invoke('history:messages', { conversationId }),

  searchHistory: (query: string): Promise<Conversation[]> =>
    ipcRenderer.invoke('history:search', { query }),

  deleteConversation: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('history:delete', { id }),

  getStats: (): Promise<{ conversations: number; messages: number; sources: number }> =>
    ipcRenderer.invoke('history:stats'),

  // Settings
  getProviders: (): Promise<ProviderConfig[]> =>
    ipcRenderer.invoke('settings:getProviders'),

  saveApiKey: (provider: string, key: string): Promise<boolean> =>
    ipcRenderer.invoke('settings:saveKey', { provider, key }),

  validateApiKey: (provider: string, key: string): Promise<boolean> =>
    ipcRenderer.invoke('settings:validateKey', { provider, key }),

  getModels: (provider: string): Promise<ModelInfo[]> =>
    ipcRenderer.invoke('settings:getModels', { provider }),

  getMode: (): Promise<'managed' | 'byok'> =>
    ipcRenderer.invoke('settings:getMode'),

  setMode: (mode: 'managed' | 'byok'): Promise<boolean> =>
    ipcRenderer.invoke('settings:setMode', { mode }),

  clearAllData: (): Promise<boolean> =>
    ipcRenderer.invoke('settings:clearAll'),

  setSetting: (key: string, value: string): Promise<boolean> =>
    ipcRenderer.invoke('settings:setSetting', { key, value }),

  getSetting: (key: string): Promise<string | null> =>
    ipcRenderer.invoke('settings:getSetting', { key }),

  testConnection: (provider: string, baseUrl: string, apiKey: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('settings:testConnection', { provider, baseUrl, apiKey }),

  fetchRemoteModels: (baseUrl: string, apiKey: string): Promise<{ models: string[]; error?: string }> =>
    ipcRenderer.invoke('settings:fetchRemoteModels', { baseUrl, apiKey }),

  // File workspace (data uploads)
  uploadFiles: (conversationId?: string): Promise<{ files: { id: string; originalName: string; sizeBytes: number; summary: string }[]; cancelled: boolean; error?: string }> =>
    ipcRenderer.invoke('files:upload', { conversationId }),

  // Dashboard command agent
  runAgent: (command: string, mode?: string): Promise<{ content: string; toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[]; error?: string }> =>
    ipcRenderer.invoke('agent:run', { command, mode }),

  // Agent management (Agent Creator)
  getAgents: (): Promise<AgentInfo[]> => ipcRenderer.invoke('agent:getAgents', {}),
  createAgent: (input: { name: string; description?: string; system_prompt: string; tools?: string[] }): Promise<{ success?: boolean; agent?: { id: string; name: string }; error?: string }> =>
    ipcRenderer.invoke('agent:createAgent', input),
  updateAgent: (input: { id: string; name?: string; description?: string; system_prompt?: string; tools?: string[] }): Promise<{ success?: boolean; agent?: { id: string; name: string }; error?: string }> =>
    ipcRenderer.invoke('agent:updateAgent', input),
  deleteAgent: (id: string): Promise<{ success?: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:deleteAgent', { id }),
  setActiveAgent: (id: string): Promise<{ success?: boolean; active_id?: string; name?: string; error?: string }> =>
    ipcRenderer.invoke('agent:setActiveAgent', { id }),
  getAgentHistory: (limit?: number): Promise<AgentCommandInfo[]> => ipcRenderer.invoke('agent:history', { limit }),
  clearAgentHistory: (): Promise<{ success?: boolean; error?: string }> => ipcRenderer.invoke('agent:clearHistory', {}),
  getNewsGraph: (payload?: { live?: boolean; symbol?: string }): Promise<NewsGraphInfo> => ipcRenderer.invoke('news:getGraph', payload || {}),
  explainNewsNode: (payload: { node: { title: string; summary?: string; source?: string; tickers?: string[]; sector?: string; sentiment?: string }; neighbors: { title: string; reason: string }[] }): Promise<{ story: string; connections: string; error?: string }> =>
    ipcRenderer.invoke('news:explainNode', payload),
  analyzeBacktest: (symbol: string, strategy: string, config?: any): Promise<any> =>
    ipcRenderer.invoke('backtest:analyze', { symbol, strategy, config }),
  runStrategyLoop: (symbol: string, baseStrategy?: string, iterations?: number): Promise<any> =>
    ipcRenderer.invoke('agent:strategyLoop', { symbol, baseStrategy, iterations }),
  listFiles: (conversationId?: string): Promise<FileMeta[]> =>
    ipcRenderer.invoke('files:list', { conversationId }),
  getFile: (id: string): Promise<FileContent | null> =>
    ipcRenderer.invoke('files:get', { id }),
  deleteFile: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('files:delete', { id }),

  // Agent status streaming
  onAgentStatus: (callback: (status: { phase: string; message: string; detail?: string; ts: number }) => void): void => {
    ipcRenderer.on('agent:status', (_event, status) => callback(status))
  },
  removeAgentStatusListener: (): void => void ipcRenderer.removeAllListeners('agent:status'),

  // App
  getVersion: (): Promise<string> =>
    ipcRenderer.invoke('app:getVersion'),

  // Auth
  register: (username: string, password: string, displayName: string): Promise<{ user?: User; error?: string }> =>
    ipcRenderer.invoke('auth:register', { username, password, displayName }),

  login: (username: string, password: string, rememberMe: boolean): Promise<{ user?: User; error?: string }> =>
    ipcRenderer.invoke('auth:login', { username, password, rememberMe }),

  logout: (): Promise<boolean> =>
    ipcRenderer.invoke('auth:logout'),

  getCurrentUser: (): Promise<User | null> =>
    ipcRenderer.invoke('auth:currentUser'),

  checkSession: (): Promise<User | null> =>
    ipcRenderer.invoke('auth:checkSession'),

  changePassword: (userId: string, oldPassword: string, newPassword: string): Promise<{ success?: boolean; error?: string }> =>
    ipcRenderer.invoke('auth:changePassword', { userId, oldPassword, newPassword }),

  updateDisplayName: (userId: string, displayName: string): Promise<{ success?: boolean; error?: string }> =>
    ipcRenderer.invoke('auth:updateDisplayName', { userId, displayName }),

  // Portfolio
  addHolding: (ticker: string, assetType: string, quantity: number, price: number, currency?: string): Promise<any> =>
    ipcRenderer.invoke('portfolio:addHolding', { ticker, assetType, quantity, price, currency }),
  getHoldings: (): Promise<any[]> =>
    ipcRenderer.invoke('portfolio:getHoldings'),
  updateHolding: (id: string, quantity?: number, avg_buy_price?: number): Promise<boolean> =>
    ipcRenderer.invoke('portfolio:updateHolding', { id, quantity, avg_buy_price }),
  removeHolding: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('portfolio:removeHolding', { id }),
  addTransaction: (holdingId: string, type: string, quantity: number, price: number, fees?: number): Promise<any> =>
    ipcRenderer.invoke('portfolio:addTransaction', { holdingId, type, quantity, price, fees }),
  getTransactions: (holdingId: string): Promise<any[]> =>
    ipcRenderer.invoke('portfolio:getTransactions', { holdingId }),
  fetchPrices: (tickers: { ticker: string; assetType: string }[]): Promise<any> =>
    ipcRenderer.invoke('portfolio:fetchPrices', { tickers }),
  importCsv: (csvText: string): Promise<any> =>
    ipcRenderer.invoke('portfolio:importCsv', { csvText }),
  resolveTicker: (query: string): Promise<any> =>
    ipcRenderer.invoke('portfolio:resolveTicker', { query }),
  resolveAsset: (query: string): Promise<any> =>
    ipcRenderer.invoke('portfolio:resolveAsset', { query }),
  getExchangeRates: (baseCurrency?: string): Promise<any> =>
    ipcRenderer.invoke('portfolio:getExchangeRates', { baseCurrency }),

  // Benchmark
  getBenchmarkQuestions: (): Promise<any[]> =>
    ipcRenderer.invoke('benchmark:getQuestions'),
  getBenchmarkRuns: (): Promise<any[]> =>
    ipcRenderer.invoke('benchmark:getRuns'),
  saveBenchmarkRun: (modelName: string, provider: string, results: any[]): Promise<any> =>
    ipcRenderer.invoke('benchmark:saveRun', { modelName, provider, results }),
  runBenchmarkQuestion: (question: string, provider: string, model: string): Promise<any> =>
    ipcRenderer.invoke('benchmark:runQuestion', { question, provider, model }),

  getMarketQuote: (symbol: string): Promise<any> =>
    ipcRenderer.invoke('market:quote', { symbol }),
  getMarketQuotes: (symbols: string[]): Promise<any> =>
    ipcRenderer.invoke('market:quotes', { symbols }),
  getMarketChart: (symbol: string, range?: string, interval?: string): Promise<any> =>
    ipcRenderer.invoke('market:chart', { symbol, range, interval }),
  searchMarketSymbols: (query: string): Promise<any> =>
    ipcRenderer.invoke('market:search', { query }),
  getMarketIndices: (): Promise<any> =>
    ipcRenderer.invoke('market:indices'),
  getMarketCrypto: (): Promise<any> =>
    ipcRenderer.invoke('market:crypto'),
  getMarketCryptoChart: (coinId: string, days?: number): Promise<any> =>
    ipcRenderer.invoke('market:cryptoChart', { coinId, days }),
  getMarketCurrencies: (): Promise<any> =>
    ipcRenderer.invoke('market:currencies'),
  getStockQuoteForSearch: (symbol: string): Promise<any> =>
    ipcRenderer.invoke('market:stockQuote', { symbol }),
  getStockDetail: (symbol: string): Promise<any> =>
    ipcRenderer.invoke('market:stockDetail', { symbol }),
  getStockDetailEnhanced: (symbol: string): Promise<any> =>
    ipcRenderer.invoke('market:stockDetailEnhanced', { symbol }),
  getStockNews: (symbol: string, name?: string): Promise<any> =>
    ipcRenderer.invoke('market:stockNews', { symbol, name }),
  getCoinDetail: (coinId: string): Promise<any> =>
    ipcRenderer.invoke('market:coinDetail', { coinId }),
  getCoinChart: (coinId: string, days?: number): Promise<any> =>
    ipcRenderer.invoke('market:coinChart', { coinId, days }),
  aiSearchTickers: (query: string): Promise<any> =>
    ipcRenderer.invoke('market:aiSearch', { query }),

  // Options Lab
  getOptionChain: (symbol: string, expiration?: string): Promise<any> =>
    ipcRenderer.invoke('options:chain', { symbol, expiration }),
  priceOption: (S: number, K: number, T: number, r: number, sigma: number, type: 'call' | 'put'): Promise<any> =>
    ipcRenderer.invoke('options:price', { S, K, T, r, sigma, type }),
  getOptionPayoff: (legs: any[], S: number): Promise<any> =>
    ipcRenderer.invoke('options:payoff', { legs, S }),

  // Alerts
  listAlerts: (activeOnly?: boolean): Promise<any[]> =>
    ipcRenderer.invoke('alerts:list', { activeOnly }),
  createAlert: (input: { symbol: string; type: string; value: number; keyword?: string; note?: string }): Promise<any> =>
    ipcRenderer.invoke('alerts:create', input),
  deleteAlert: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('alerts:delete', { id }),
  toggleAlert: (id: string, active: number): Promise<any> =>
    ipcRenderer.invoke('alerts:toggle', { id, active }),
  checkAlerts: (): Promise<any> =>
    ipcRenderer.invoke('alerts:check'),

  runBacktest: (symbol: string, strategy: string, initialCapital?: number, range?: string, interval?: string, config?: any): Promise<any> =>
    ipcRenderer.invoke('backtest:run', { symbol, strategy, initialCapital, range, interval, config }),
  runPortfolioBacktest: (symbols: string[], strategy: string, initialCapital?: number, weights?: number[], range?: string, interval?: string, config?: any): Promise<any> =>
    ipcRenderer.invoke('backtest:runPortfolio', { symbols, strategy, initialCapital, weights, range, interval, config }),
  saveBacktest: (result: any, label?: string): Promise<any> =>
    ipcRenderer.invoke('backtest:save', { result, label }),
  getSavedBacktests: (): Promise<any[]> =>
    ipcRenderer.invoke('backtest:getSaved'),
  deleteSavedBacktest: (id: string): Promise<any> =>
    ipcRenderer.invoke('backtest:deleteSaved', { id }),
  summarizeBacktest: (result: any, mode?: string): Promise<any> =>
    ipcRenderer.invoke('backtest:summarize', { result, mode }),
  optimizeBacktest: (input: { symbol: string; strategy: string; grid: { param: string; values: number[] }[]; initialCapital?: number; range?: string; interval?: string; config?: any }): Promise<any> =>
    ipcRenderer.invoke('backtest:optimize', input),
  runWalkForward: (symbol: string, strategy: string, config?: any): Promise<any> =>
    ipcRenderer.invoke('backtest:walkforward', { symbol, strategy, config }),
}

// Types
interface Conversation {
  id: string
  title: string
  created_at: string
  updated_at: string
  mode: string
}

interface Message {
  id: string
  conversation_id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  created_at: string
  sources?: Source[]
}

interface Source {
  id: string
  message_id: string
  url: string
  title: string
  excerpt: string
  fetched_at: string
}

interface ProviderConfig {
  id: string
  name: string
  base_url: string
  models: string[]
  requires_api_key: boolean
  has_key: boolean
}

interface ModelInfo {
  id: string
  name: string
  contextLength?: number
  description?: string
}

interface FileMeta {
  id: string
  conversation_id: string | null
  original_name: string
  mime_type: string
  size_bytes: number
  summary: string
  created_at: string
}

interface AgentInfo {
  id: string
  name: string
  description: string
  system_prompt: string
  tools: string[]
  is_default: boolean
  active: boolean
}

interface AgentCommandInfo {
  id: string
  command: string
  response: string
  model: string
  provider: string
  tool_calls: number
  created_at: string
}

interface NewsGraphInfo {
  nodes: {
    id: string
    title: string
    url: string
    source: string
    summary: string
    publishedAt: string
    tickers?: string[]
    sector?: string
  }[]
  links: { source: string; target: string; reason: string; strength: number }[]
  error?: string
}

interface FileContent extends FileMeta {
  content: string
}

interface User {
  id: string
  username: string
  display_name: string
  created_at: string
  last_login: string | null
}

interface AgentStatusPayload {
  phase: string
  message: string
  detail?: string
  ts: number
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore
  window.electron = electronAPI
  // @ts-ignore
  window.api = api
}

export type { Conversation, Message, Source, ProviderConfig, ModelInfo, FileMeta, FileContent, User }
