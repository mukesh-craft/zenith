const VALID_CHANNELS = new Set([
  'chat:send',
  'chat:cancel',
  'history:list',
  'history:messages',
  'history:search',
  'history:delete',
  'history:stats',
  'settings:getProviders',
  'settings:saveKey',
  'settings:validateKey',
  'settings:getModels',
  'settings:getMode',
  'settings:setMode',
  'settings:clearAll',
  'settings:setSetting',
  'settings:getSetting',
  'settings:testConnection',
  'settings:fetchRemoteModels',
  'files:upload',
  'files:list',
  'files:get',
  'files:delete',
  'app:getVersion',
  'auth:register',
  'auth:login',
  'auth:logout',
  'auth:currentUser',
  'auth:checkSession',
  'auth:changePassword',
  'auth:updateDisplayName',
  'portfolio:addHolding',
  'portfolio:getHoldings',
  'portfolio:updateHolding',
  'portfolio:removeHolding',
  'portfolio:addTransaction',
  'portfolio:getTransactions',
  'portfolio:fetchPrices',
  'portfolio:importCsv',
  'portfolio:resolveTicker',
  'portfolio:resolveAsset',
  'portfolio:getExchangeRates',
  'benchmark:getQuestions',
  'benchmark:getRuns',
  'benchmark:saveRun',
  'benchmark:runQuestion',
  'market:quote',
  'market:quotes',
  'market:chart',
  'market:search',
  'market:indices',
  'market:crypto',
  'market:cryptoChart',
  'market:currencies',
  'market:stockQuote',
  'market:stockDetail',
  'market:stockDetailEnhanced',
  'market:stockNews',
  'market:coinDetail',
  'market:coinChart',
  'market:aiSearch',
  'backtest:run',
  'backtest:runPortfolio',
  'backtest:save',
  'backtest:getSaved',
  'backtest:deleteSaved',
  'backtest:summarize',
  'backtest:analyze',
  'backtest:optimize',
  'backtest:walkforward',
  'options:chain',
  'options:price',
  'options:payoff',
  'alerts:list',
  'alerts:create',
  'alerts:delete',
  'alerts:toggle',
  'alerts:check',
  'agent:run',
  'agent:getAgents',
  'agent:createAgent',
  'agent:updateAgent',
  'agent:deleteAgent',
  'agent:setActiveAgent',
  'agent:strategyLoop',
  'agent:history',
  'agent:clearHistory',
  'news:getGraph',
  'news:explainNode',
])

export function validateChannel(channel: string): boolean {
  return VALID_CHANNELS.has(channel)
}

export function validatePayload(channel: string, payload: any): boolean {
  if (!payload || typeof payload !== 'object') return false

  switch (channel) {
    case 'chat:send':
      return typeof payload.message === 'string' && payload.message.length > 0 && payload.message.length <= 50000
    case 'history:messages':
      return typeof payload.conversationId === 'string' && payload.conversationId.length > 0
    case 'history:search':
      return typeof payload.query === 'string' && payload.query.length > 0
    case 'history:delete':
      return typeof payload.id === 'string' && payload.id.length > 0
    case 'settings:saveKey':
      return (
        typeof payload.provider === 'string' &&
        typeof payload.key === 'string' &&
        payload.key.length > 0 &&
        payload.key.length <= 1000
      )
    case 'settings:validateKey':
      return typeof payload.provider === 'string' && typeof payload.key === 'string'
    case 'settings:getModels':
      return typeof payload.provider === 'string'
    case 'settings:setMode':
      return payload.mode === 'managed' || payload.mode === 'byok'
    case 'settings:testConnection':
      return (
        typeof payload.provider === 'string' &&
        typeof payload.baseUrl === 'string' &&
        typeof payload.apiKey === 'string'
      )
    case 'settings:fetchRemoteModels':
      return typeof payload.baseUrl === 'string' && typeof payload.apiKey === 'string'
    case 'files:upload':
    case 'files:list':
      return true
    case 'files:get':
    case 'files:delete':
      return typeof payload.id === 'string' && payload.id.length > 0
    case 'auth:register':
      return (
        typeof payload.username === 'string' &&
        typeof payload.password === 'string' &&
        typeof payload.displayName === 'string'
      )
    case 'auth:login':
      return (
        typeof payload.username === 'string' &&
        typeof payload.password === 'string' &&
        typeof payload.rememberMe === 'boolean'
      )
    case 'auth:changePassword':
      return (
        typeof payload.userId === 'string' &&
        typeof payload.oldPassword === 'string' &&
        typeof payload.newPassword === 'string'
      )
    case 'auth:updateDisplayName':
      return typeof payload.userId === 'string' && typeof payload.displayName === 'string'
    case 'portfolio:addHolding':
      return typeof payload.ticker === 'string' && typeof payload.quantity === 'number' && typeof payload.price === 'number'
    case 'portfolio:updateHolding':
      return typeof payload.id === 'string'
    case 'portfolio:removeHolding':
      return typeof payload.id === 'string'
    case 'portfolio:addTransaction':
      return typeof payload.holdingId === 'string' && typeof payload.type === 'string' && typeof payload.quantity === 'number' && typeof payload.price === 'number'
    case 'portfolio:getTransactions':
      return typeof payload.holdingId === 'string'
    case 'portfolio:fetchPrices':
      return Array.isArray(payload.tickers)
    case 'portfolio:importCsv':
      return typeof payload.csvText === 'string' && payload.csvText.length > 0 && payload.csvText.length <= 500000
    case 'portfolio:resolveTicker':
      return typeof payload.query === 'string' && payload.query.length > 0
    case 'portfolio:resolveAsset':
      return typeof payload.query === 'string' && payload.query.length > 0
    case 'portfolio:getExchangeRates':
      return true
    case 'benchmark:saveRun':
      return typeof payload.modelName === 'string' && typeof payload.provider === 'string' && Array.isArray(payload.results)
    case 'benchmark:runQuestion':
      return typeof payload.question === 'string' && typeof payload.provider === 'string' && typeof payload.model === 'string'
    case 'market:quote':
      return typeof payload.symbol === 'string'
    case 'market:quotes':
      return Array.isArray(payload.symbols)
    case 'market:chart':
      return typeof payload.symbol === 'string'
    case 'market:search':
      return typeof payload.query === 'string'
    case 'market:cryptoChart':
      return typeof payload.coinId === 'string'
    case 'market:stockQuote':
      return typeof payload.symbol === 'string'
    case 'market:stockDetail':
    case 'market:stockDetailEnhanced':
      return typeof payload.symbol === 'string'
    case 'market:stockNews':
      return typeof payload.symbol === 'string'
    case 'market:coinDetail':
      return typeof payload.coinId === 'string'
    case 'market:coinChart':
      return typeof payload.coinId === 'string'
    case 'market:aiSearch':
      return typeof payload.query === 'string'
    case 'backtest:run':
      return typeof payload.symbol === 'string' && typeof payload.strategy === 'string'
    case 'backtest:runPortfolio':
      return Array.isArray(payload.symbols) && payload.symbols.length > 0 && typeof payload.strategy === 'string'
    case 'backtest:save':
      return payload.result && typeof payload.result === 'object'
    case 'backtest:deleteSaved':
      return typeof payload.id === 'string'
    case 'backtest:summarize':
      return payload.result && typeof payload.result === 'object'
    case 'backtest:analyze':
      return typeof payload.symbol === 'string' && typeof payload.strategy === 'string'
    case 'backtest:optimize':
      return typeof payload.symbol === 'string' && Array.isArray(payload.grid)
    case 'backtest:walkforward':
      return typeof payload.symbol === 'string' && typeof payload.strategy === 'string'
    case 'options:chain':
      return typeof payload.symbol === 'string'
    case 'options:price':
      return typeof payload.S === 'number' && typeof payload.K === 'number' && typeof payload.T === 'number'
    case 'options:payoff':
      return Array.isArray(payload.legs)
    case 'alerts:list':
      return true
    case 'alerts:create':
      return typeof payload.symbol === 'string' && typeof payload.type === 'string'
    case 'alerts:delete':
      return typeof payload.id === 'string'
    case 'alerts:toggle':
      return typeof payload.id === 'string'
    case 'alerts:check':
      return true
    case 'agent:run':
      return payload === undefined || (typeof payload === 'object' && (payload.command === undefined || typeof payload.command === 'string'))
    case 'agent:getAgents':
      return true
    case 'agent:setActiveAgent':
      return typeof payload.id === 'string' && payload.id.length > 0
    case 'agent:createAgent':
      return typeof payload.name === 'string' && typeof payload.system_prompt === 'string'
    case 'agent:updateAgent':
      return typeof payload.id === 'string' && payload.id.length > 0
    case 'agent:deleteAgent':
      return typeof payload.id === 'string' && payload.id.length > 0
    case 'agent:history':
      return true
    case 'agent:clearHistory':
      return true
    case 'agent:strategyLoop':
      return typeof payload.symbol === 'string'
    case 'news:getGraph':
    case 'news:explainNode':
      return true
    default:
      return true
  }
}
