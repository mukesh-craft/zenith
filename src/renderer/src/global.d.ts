interface Api {
  // Chat
  sendMessage: (payload: { message: string; conversationId?: string; mode?: string; fileIds?: string[]; analysisMode?: string; provider?: string; model?: string }) => Promise<any>
  cancelChat?: (conversationId: string) => Promise<any>
  onStreamChunk: (callback: (chunk: string) => void) => void
  onStreamEnd: (callback: () => void) => void
  onReasoning: (callback: (text: string) => void) => void
  onToolActivity: (callback: (activity: any) => void) => void
  removeStreamListeners: () => void

  // History
  getConversations: (limit?: number, offset?: number) => Promise<any[]>
  getMessages: (conversationId: string) => Promise<any[]>
  searchHistory: (query: string) => Promise<any[]>
  deleteConversation: (id: string) => Promise<boolean>
  getStats: () => Promise<{ conversations: number; messages: number; sources: number }>

  // Settings
  getProviders: () => Promise<any[]>
  saveApiKey: (provider: string, key: string) => Promise<boolean>
  validateApiKey: (provider: string, key: string) => Promise<boolean>
  getModels: (provider: string) => Promise<any[]>
  getMode: () => Promise<'byok'>
  setMode: (mode: string) => Promise<boolean>
  setSetting: (key: string, value: string) => Promise<boolean>
  getSetting: (key: string) => Promise<string | null>
  clearAllData: () => Promise<boolean>
  testConnection: (provider: string, baseUrl: string, apiKey: string) => Promise<{ success: boolean; error?: string }>
  fetchRemoteModels: (baseUrl: string, apiKey: string) => Promise<{ models: string[]; error?: string }>

  // Files
  uploadFiles: (conversationId?: string) => Promise<{ files: any[]; cancelled: boolean; error?: string }>
  listFiles: (conversationId?: string) => Promise<any[]>
  getFile: (id: string) => Promise<any>
  deleteFile: (id: string) => Promise<boolean>

  // Agent status
  onAgentStatus: (callback: (status: { phase: string; message: string; detail?: string; ts: number; name?: string; status?: string; callId?: string; durationMs?: number }) => void) => void
  onAgentConfirmRequest: (callback: (req: { id: string; tool: string; detail: string }) => void) => void
  respondAgentConfirm: (id: string, approved: boolean) => Promise<boolean>
  removeAgentStatusListener: () => void

  // Dashboard command agent
  runAgent: (command: string, mode?: string, provider?: string, model?: string) => Promise<{ content: string; toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[]; error?: string; model?: string; provider?: string }>

  // Agent management (Agent Creator)
  getAgents: () => Promise<AgentInfo[]>
  createAgent: (input: { name: string; description?: string; system_prompt: string; tools?: string[] }) => Promise<{ success?: boolean; agent?: { id: string; name: string }; error?: string }>
  updateAgent: (input: { id: string; name?: string; description?: string; system_prompt?: string; tools?: string[] }) => Promise<{ success?: boolean; agent?: { id: string; name: string }; error?: string }>
  deleteAgent: (id: string) => Promise<{ success?: boolean; error?: string }>
  setActiveAgent: (id: string) => Promise<{ success?: boolean; active_id?: string; name?: string; error?: string }>
  getAgentHistory: (limit?: number) => Promise<AgentCommandInfo[]>
  clearAgentHistory: () => Promise<{ success?: boolean; error?: string }>
  getNewsGraph: (payload?: { live?: boolean; symbol?: string }) => Promise<NewsGraphInfo>
  explainNewsNode: (payload: { node: { title: string; summary?: string; source?: string; tickers?: string[]; sector?: string; url?: string; sentiment?: string }; neighbors: { title: string; reason: string }[] }) => Promise<{ story: string; connections: string; error?: string }>
  analyzeBacktest: (symbol: string, strategy: string, config?: any) => Promise<any>
  runStrategyLoop: (symbol: string, baseStrategy?: string, iterations?: number) => Promise<any>

  // App
  getVersion: () => Promise<string>
  openBrowser: (url?: string) => Promise<boolean>
  closeBrowser: () => Promise<boolean>
  browserPanelOpen: (payload: any) => Promise<any>
  browserPanelSetRect: (payload: any) => Promise<any>
  browserPanelHide: () => Promise<any>
  browserPanelNavigate: (url: string) => Promise<any>
  browserPanelClose: () => Promise<any>
  browserPanelState: () => Promise<any>
  browserPanelEval: (script: string) => Promise<any>
  browserPanelNewTab: (payload: any) => Promise<any>
  browserPanelSwitch: (payload: any) => Promise<any>
  browserPanelCloseTab: (payload: any) => Promise<any>
  onBrowserTabsChanged: (callback: (payload: any) => void) => void
  onBrowserHistory: (callback: (payload: any) => void) => void
  onConversationTitle: (callback: (payload: any) => void) => void
  onBrowserAgentOpen: (callback: (payload: { url?: string; action?: string }) => void) => void
  onBrowserAgentAction: (callback: (payload: { url?: string; action?: string }) => void) => void

  // Auth
  register: (username: string, password: string, displayName: string) => Promise<{ user?: any; error?: string }>
  login: (username: string, password: string, rememberMe: boolean) => Promise<{ user?: any; error?: string }>
  logout: () => Promise<boolean>
  getCurrentUser: () => Promise<any | null>
  checkSession: () => Promise<any | null>
  changePassword: (userId: string, oldPassword: string, newPassword: string) => Promise<{ success: boolean; error?: string }>
  updateDisplayName: (userId: string, displayName: string) => Promise<{ success: boolean; error?: string }>

  // Portfolio
  addHolding: (ticker: string, assetType: string, quantity: number, price: number, currency?: string) => Promise<any>
  getHoldings: () => Promise<any[]>
  updateHolding: (id: string, quantity?: number, avg_buy_price?: number) => Promise<boolean>
  removeHolding: (id: string) => Promise<boolean>
  addTransaction: (holdingId: string, type: string, quantity: number, price: number, fees?: number) => Promise<any>
  getTransactions: (holdingId: string) => Promise<any[]>
  fetchPrices: (tickers: { ticker: string; assetType: string }[]) => Promise<any>
  importCsv: (csvText: string) => Promise<any>
  resolveTicker: (query: string) => Promise<any>
  resolveAsset: (query: string) => Promise<any>
  getExchangeRates: (baseCurrency?: string) => Promise<any>

  // Benchmark
  getBenchmarkQuestions: () => Promise<any[]>
  getBenchmarkRuns: () => Promise<any[]>
  saveBenchmarkRun: (modelName: string, provider: string, results: any[]) => Promise<any>
  runBenchmarkQuestion: (question: string, provider: string, model: string, context?: string) => Promise<any>
  brokerSetCredentials: (apiKey: string, apiSecret: string) => Promise<any>
  brokerStatus: () => Promise<any>
  brokerLoginUrl: () => Promise<string>
  brokerExchangeToken: (requestToken: string) => Promise<any>
  brokerSync: () => Promise<any>
  brokerDisconnect: () => Promise<any>
  memoryListSkills: () => Promise<any>
  memoryDeleteSkill: (id: string) => Promise<any>
  memoryClearSkills: () => Promise<any>
  memoryConsolidate: () => Promise<any>
  memoryRestoreBackup: (id: number) => Promise<any>
  cronList: () => Promise<any>
  cronCreate: (payload: any) => Promise<any>
  cronRemove: (id: string) => Promise<any>
  cronRunNow: (id: string) => Promise<any>
  harnessOptimize: () => Promise<any>
  harnessRuns: () => Promise<any>
  harnessRevert: (id: string) => Promise<any>
  backtestEvolve: (symbol: string, strategy: string, initialCapital: number, range: string, interval: string, config: any) => Promise<any>
  localAutodetect: () => Promise<any>
  effortOptions: () => Promise<any>

  // Market
  getMarketQuote: (symbol: string) => Promise<any>
  getMarketQuotes: (symbols: string[]) => Promise<any>
  getMarketChart: (symbol: string, range?: string, interval?: string) => Promise<any>
  searchMarketSymbols: (query: string) => Promise<any>
  getMarketIndices: () => Promise<any>
  getMarketCrypto: () => Promise<any>
  getMarketCryptoChart: (coinId: string, days?: number) => Promise<any>
  getMarketCurrencies: () => Promise<any>
  getStockQuoteForSearch: (symbol: string) => Promise<any>
  getStockDetail: (symbol: string) => Promise<any>
  getStockDetailEnhanced: (symbol: string) => Promise<any>
  getStockNews: (symbol: string, name?: string) => Promise<any>
  getCoinDetail: (coinId: string) => Promise<any>
  getCoinChart: (coinId: string, days?: number) => Promise<any>
  aiSearchTickers: (query: string) => Promise<any>

  // Options Lab
  getOptionChain: (symbol: string, expiration?: string) => Promise<any>
  priceOption: (S: number, K: number, T: number, r: number, sigma: number, type: 'call' | 'put') => Promise<any>
   getOptionPayoff: (legs: any[], S: number) => Promise<any>

  // Alerts
  listAlerts: (activeOnly?: boolean) => Promise<any[]>
  createAlert: (input: { symbol: string; type: string; value: number; keyword?: string; note?: string }) => Promise<any>
  deleteAlert: (id: string) => Promise<boolean>
  toggleAlert: (id: string, active: number) => Promise<any>
  checkAlerts: () => Promise<any>

  // Backtest
  runBacktest: (symbol: string, strategy: string, initialCapital?: number, range?: string, interval?: string, config?: any) => Promise<any>
  runPortfolioBacktest: (symbols: string[], strategy: string, initialCapital?: number, weights?: number[], range?: string, interval?: string, config?: any) => Promise<any>
  saveBacktest: (result: any, label?: string) => Promise<any>
  getSavedBacktests: () => Promise<any[]>
  deleteSavedBacktest: (id: string) => Promise<any>
  summarizeBacktest: (result: any, mode?: string) => Promise<any>
  optimizeBacktest: (input: { symbol: string; strategy: string; grid: { param: string; values: number[] }[]; initialCapital?: number; range?: string; interval?: string; config?: any }) => Promise<any>
  runWalkForward: (symbol: string, strategy: string, config?: any) => Promise<any>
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
    sentiment?: 'pos' | 'neg' | 'neu'
  }[]
  links: { source: string; target: string; reason: string; strength: number }[]
  meta?: { symbol?: string; count?: number; mode?: string }
  error?: string
}

interface Window {
  api: Api
  electron: any
}
