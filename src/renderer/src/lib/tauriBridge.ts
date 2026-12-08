// Tauri bridge: drop-in replacement for the Electron preload script.
// Implements the same window.api surface (see global.d.ts) on top of
// Tauri invoke()/listen(), so renderer pages need no changes.
// Payload convention: every command receives a single { payload } arg,
// mirroring the existing IPC payload shapes (see MIGRATION.md).
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { isSafeHttpUrl } from '../utils/safeHtml'

type Payload = Record<string, unknown> | null

function call<T>(command: string, payload?: Payload): Promise<T> {
  return invoke<T>(command, { payload: payload ?? null })
}

const streamUnlisteners: UnlistenFn[] = []
const agentUnlisteners: UnlistenFn[] = []
const confirmUnlisteners: UnlistenFn[] = []

const api: Api = {
  // Chat
  sendMessage: (payload) => call('chat_send', payload as Payload),
  cancelChat: (conversationId: string) => call('chat_cancel', { conv: conversationId }),
  onReasoning: (callback) => {
    listen<string>('chat-reasoning', (e) => callback(e.payload)).then((u) => streamUnlisteners.push(u))
  },
  onToolActivity: (callback) => {
    listen<any>('chat-tool-activity', (e) => callback(e.payload)).then((u) => streamUnlisteners.push(u))
  },
  onStreamChunk: (callback) => {
    listen<string>('chat-chunk', (e) => callback(e.payload)).then((u) => streamUnlisteners.push(u))
  },
  onStreamEnd: (callback) => {
    listen('chat-end', () => callback()).then((u) => streamUnlisteners.push(u))
  },
  removeStreamListeners: () => {
    streamUnlisteners.splice(0).forEach((u) => u())
  },

  // History
  getConversations: (limit, offset) => call('history_list', { limit, offset }),
  getMessages: (conversationId) => call('history_messages', { conversationId }),
  searchHistory: (query) => call('history_search', { query }),
  deleteConversation: (id) => call('history_delete', { id }),
  getStats: () => call('history_stats'),

  // Settings
  getProviders: () => call('settings_get_providers'),
  saveApiKey: (provider, key) => call('settings_save_key', { provider, key }),
  validateApiKey: (provider, key) => call('settings_validate_key', { provider, key }),
  getModels: (provider) => call('settings_get_models', { provider }),
  getMode: () => call('settings_get_mode'),
  setMode: (mode) => call('settings_set_mode', { mode }),
  setSetting: (key, value) => call('settings_set_setting', { key, value }),
  getSetting: (key) => call('settings_get_setting', { key }),
  clearAllData: () => call('settings_clear_all'),
  testConnection: (provider, baseUrl, apiKey) =>
    call('settings_test_connection', { provider, baseUrl, apiKey }),
  fetchRemoteModels: (baseUrl, apiKey) =>
    call('settings_fetch_remote_models', { baseUrl, apiKey }),

  // Files
  uploadFiles: (conversationId) => call('files_upload', { conversationId }),
  listFiles: (conversationId) => call('files_list', { conversationId }),
  getFile: (id) => call('files_get', { id }),
  deleteFile: (id) => call('files_delete', { id }),

  // Agent status
  onAgentStatus: (callback) => {
    listen<{ phase: string; message: string; detail?: string; ts: number }>('agent-status', (e) =>
      callback(e.payload)
    ).then((u) => agentUnlisteners.push(u))
  },
  removeAgentStatusListener: () => {
    agentUnlisteners.splice(0).forEach((u) => u())
  },
  onAgentConfirmRequest: (callback) => {
    listen<any>('agent-confirm-request', (e) => callback(e.payload)).then((u) => confirmUnlisteners.push(u))
  },
  respondAgentConfirm: (id, approved) => call('agent_confirm_response', { id, approved }),

  // Dashboard command agent
  runAgent: (command, mode, provider, model) => call('agent_run', { command, mode, provider, model }),

  // Agent management
  getAgents: () => call('agent_get_agents'),
  createAgent: (input) => call('agent_create_agent', input as Payload),
  updateAgent: (input) => call('agent_update_agent', input as Payload),
  deleteAgent: (id) => call('agent_delete_agent', { id }),
  setActiveAgent: (id) => call('agent_set_active_agent', { id }),
  getAgentHistory: (limit) => call('agent_history', { limit }),
  clearAgentHistory: () => call('agent_clear_history'),
  getNewsGraph: (payload) => call('news_get_graph', (payload ?? {}) as Payload),
  explainNewsNode: (payload) => call('news_explain_node', payload as unknown as Payload),
  analyzeBacktest: (symbol, strategy, config) =>
    call('backtest_analyze', { symbol, strategy, config }),
  runStrategyLoop: (symbol, baseStrategy, iterations) =>
    call('agent_strategy_loop', { symbol, baseStrategy, iterations }),

  // App
  getVersion: () => call('app_get_version'),
  openBrowser: (url?: string) => call('browser_open', { url: url || 'https://duckduckgo.com/' }),
  closeBrowser: () => call('browser_close'),
  browserPanelOpen: (payload: any) => call('browser_panel_open', payload),
  browserPanelSetRect: (payload: any) => call('browser_panel_set_rect', payload),
  browserPanelHide: () => call('browser_panel_hide'),
  browserPanelNavigate: (url: string) => call('browser_panel_navigate', { url }),
  browserPanelClose: () => call('browser_panel_close'),
  browserPanelState: () => call('browser_panel_state'),
  browserPanelEval: (script: string) => call('browser_panel_eval', { script }),
  browserPanelNewTab: (payload: any) => call('browser_panel_new_tab', payload),
  browserPanelSwitch: (payload: any) => call('browser_panel_switch', payload),
  browserPanelCloseTab: (payload: any) => call('browser_panel_close_tab', payload),
  onBrowserTabsChanged: (callback) => {
    listen<any>('browser-tabs-changed', (e) => callback(e.payload)).then((u) => agentUnlisteners.push(u))
  },
  onBrowserHistory: (callback) => {
    listen<any>('browser-history', (e) => callback(e.payload)).then((u) => agentUnlisteners.push(u))
  },
  onConversationTitle: (callback) => {
    listen<any>('conversation-title', (e) => callback(e.payload)).then((u) => agentUnlisteners.push(u))
  },
  onBrowserAgentOpen: (callback) => {
    listen<any>('browser-agent-open', (e) => callback(e.payload)).then((u) => agentUnlisteners.push(u))
  },
  onBrowserAgentAction: (callback) => {
    listen<any>('browser-agent-action', (e) => callback(e.payload)).then((u) => agentUnlisteners.push(u))
  },

  // Auth
  register: (username, password, displayName) =>
    call('auth_register', { username, password, displayName }),
  login: (username, password, rememberMe) => call('auth_login', { username, password, rememberMe }),
  logout: () => call('auth_logout'),
  getCurrentUser: () => call('auth_current_user'),
  checkSession: () => call('auth_check_session'),
  changePassword: (userId, oldPassword, newPassword) =>
    call('auth_change_password', { userId, oldPassword, newPassword }),
  updateDisplayName: (userId, displayName) =>
    call('auth_update_display_name', { userId, displayName }),

  // Portfolio
  addHolding: (ticker, assetType, quantity, price, currency) =>
    call('portfolio_add_holding', { ticker, assetType, quantity, price, currency }),
  getHoldings: () => call('portfolio_get_holdings'),
  updateHolding: (id, quantity, avg_buy_price) =>
    call('portfolio_update_holding', { id, quantity, avg_buy_price }),
  removeHolding: (id) => call('portfolio_remove_holding', { id }),
  addTransaction: (holdingId, type, quantity, price, fees) =>
    call('portfolio_add_transaction', { holdingId, type, quantity, price, fees }),
  getTransactions: (holdingId) => call('portfolio_get_transactions', { holdingId }),
  fetchPrices: (tickers) => call('portfolio_fetch_prices', { tickers }),
  importCsv: (csvText) => call('portfolio_import_csv', { csvText }),
  resolveTicker: (query) => call('portfolio_resolve_ticker', { query }),
  resolveAsset: (query) => call('portfolio_resolve_asset', { query }),
  getExchangeRates: (baseCurrency) => call('portfolio_get_exchange_rates', { baseCurrency }),

  // Benchmark
  getBenchmarkQuestions: () => call('benchmark_get_questions'),
  getBenchmarkRuns: () => call('benchmark_get_runs'),
  saveBenchmarkRun: (modelName, provider, results) =>
    call('benchmark_save_run', { modelName, provider, results }),
  runBenchmarkQuestion: (question, provider, model, context) =>
    call('benchmark_run_question', { question, provider, model, context: context || '' }),

  // Broker connection (Zerodha Kite, read-only; credentials in Keychain only)
  brokerSetCredentials: (apiKey, apiSecret) => call('broker_set_credentials', { apiKey, apiSecret }),
  brokerStatus: () => call('broker_status'),
  brokerLoginUrl: () => call('broker_login_url'),
  brokerExchangeToken: (requestToken) => call('broker_exchange_token', { requestToken }),
  brokerSync: () => call('broker_sync'),
  brokerDisconnect: () => call('broker_disconnect'),

  // Hermes memory + Harness^2 optimization + backtest self-evolution
  memoryListSkills: () => call('memory_list_skills'),
  cronList: () => call('cron_list'),
  cronCreate: (payload: any) => call('cron_create', payload),
  cronRemove: (id: string) => call('cron_remove', { id }),
  cronRunNow: (id: string) => call('cron_run_now', { id }),
  memoryDeleteSkill: (id) => call('memory_delete_skill', { id }),
  memoryClearSkills: () => call('memory_clear_skills'),
  memoryConsolidate: () => call('memory_consolidate'),
  memoryRestoreBackup: (id) => call('memory_restore_backup', { id }),
  harnessOptimize: () => call('harness_optimize'),
  harnessRuns: () => call('harness_runs'),
  harnessRevert: (id) => call('harness_revert', { id }),
  backtestEvolve: (symbol, strategy, initialCapital, range, interval, config) =>
    call('backtest_evolve', { symbol, strategy, initialCapital, range, interval, config }),
  localAutodetect: () => call('local_autodetect'),
  effortOptions: () => call('effort_options'),

  // Market
  getMarketQuote: (symbol) => call('market_quote', { symbol }),
  getMarketQuotes: (symbols) => call('market_quotes', { symbols }),
  getMarketChart: (symbol, range, interval) => call('market_chart', { symbol, range, interval }),
  searchMarketSymbols: (query) => call('market_search', { query }),
  getMarketIndices: () => call('market_indices'),
  getMarketCrypto: () => call('market_crypto'),
  getMarketCryptoChart: (coinId, days) => call('market_crypto_chart', { coinId, days }),
  getMarketCurrencies: () => call('market_currencies'),
  getStockQuoteForSearch: (symbol) => call('market_stock_quote', { symbol }),
  getStockDetail: (symbol) => call('market_stock_detail', { symbol }),
  getStockDetailEnhanced: (symbol) => call('market_stock_detail_enhanced', { symbol }),
  getStockNews: (symbol, name) => call('market_stock_news', { symbol, name }),
  getCoinDetail: (coinId) => call('market_coin_detail', { coinId }),
  getCoinChart: (coinId, days) => call('market_coin_chart', { coinId, days }),
  aiSearchTickers: (query) => call('market_ai_search', { query }),

  // Options Lab
  getOptionChain: (symbol, expiration) => call('options_chain', { symbol, expiration }),
  priceOption: (S, K, T, r, sigma, type) => call('options_price', { S, K, T, r, sigma, type }),
  getOptionPayoff: (legs, S) => call('options_payoff', { legs, S }),

  // Alerts
  listAlerts: (activeOnly) => call('alerts_list', { activeOnly }),
  createAlert: (input) => call('alerts_create', input as Payload),
  deleteAlert: (id) => call('alerts_delete', { id }),
  toggleAlert: (id, active) => call('alerts_toggle', { id, active }),
  checkAlerts: () => call('alerts_check'),

  // Backtest
  runBacktest: (symbol, strategy, initialCapital, range, interval, config) =>
    call('backtest_run', { symbol, strategy, initialCapital, range, interval, config }),
  runPortfolioBacktest: (symbols, strategy, initialCapital, weights, range, interval, config) =>
    call('backtest_run_portfolio', { symbols, strategy, initialCapital, weights, range, interval, config }),
  saveBacktest: (result, label) => call('backtest_save', { result, label }),
  getSavedBacktests: () => call('backtest_get_saved'),
  deleteSavedBacktest: (id) => call('backtest_delete_saved', { id }),
  summarizeBacktest: (result, mode) => call('backtest_summarize', { result, mode }),
  optimizeBacktest: (input) => call('backtest_optimize', input as Payload),
  runWalkForward: (symbol, strategy, config) =>
    call('backtest_walkforward', { symbol, strategy, config }),
}

// Only install the bridge inside Tauri; under Electron the preload owns window.api.
if ('__TAURI_INTERNALS__' in window) {
  // External links (target=_blank) open in the system browser via the
  // https-scoped opener, never navigating the app webview away.
  document.addEventListener('click', (e) => {
    const anchor = (e.target as Element | null)?.closest?.('a') as HTMLAnchorElement | null
    if (anchor?.target === '_blank') {
      e.preventDefault()
      if (anchor.href && isSafeHttpUrl(anchor.href)) void openUrl(anchor.href).catch(() => {})
    }
  })
  ;(window as unknown as { api: Api }).api = api
}
