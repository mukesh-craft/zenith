import type { AgentTool } from '../types'
import { getSetting, getDecryptedKey, getSessionUser } from '../../storage/secrets'
import { getProviderForChat } from '../../providers'
import { ZENITH_BENCHMARK, scoreAnswer, saveBenchmarkRun, getBenchmarkRuns } from '../../storage/benchmark'
import { runBacktest, runPortfolioBacktest, getSavedBacktests, analyzeBacktest, type StrategyConfig, type StrategyType } from '../../market/backtester'
import { runStrategyLoop } from '../strategyLoop'
import { getQuote, getStockNews } from '../../market/yahooFinance'
import {
  getAgents,
  getAgent,
  createAgent,
  updateAgent,
  deleteAgent,
  setActiveAgentId,
  getActiveAgentId,
  type AgentRow,
} from '../../storage/agents'

function resolveProvider() {
  const user = getSessionUser()
  const userId = user?.id
  const userScoped = userId ? `user:${userId}:` : ''
  const providerId = getSetting(`${userScoped}selectedProvider`) || 'openai'
  const model = getSetting(`${userScoped}selectedModel`) || 'gpt-4o'
  const apiKey = getDecryptedKey(providerId, userId) || ''
  const provider = getProviderForChat(providerId, getSetting(`${userScoped}customBaseUrl`) || undefined)
  return { userId, providerId, model, apiKey, provider }
}

const BENCHMARK_SYS = 'You are a finance expert. Answer the following question precisely and concisely. Show your work and calculations where applicable. Be direct and factual.'

export const runBenchmarkTool: AgentTool = {
  name: 'run_benchmark',
  description: "Run the ZenithFinanceBench AI benchmark against the user's currently selected model, or inspect past runs. Use when the user says 'run the benchmark', 'benchmark my model', 'how does my model score', or asks about benchmark results. Action 'run' executes every question through the model, scores answers, saves the run, and returns a summary (Zenith Score, correct points, per-category and per-difficulty accuracy). Action 'runs' lists past saved runs. Action 'questions' lists the benchmark questions (id, category, difficulty).",
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: "Action: 'run' (execute the full benchmark), 'runs' (list past runs), or 'questions' (list questions)" },
      limit: { type: 'number', description: "For 'run': max questions to run (default all 46). Useful for a quick check." },
    },
    required: ['action'],
  },
  execute: async (args) => {
    const action = (args.action as string) || 'run'
    const user = getSessionUser()
    const userId = user?.id

    if (action === 'runs') {
      const runs = getBenchmarkRuns(userId).slice(0, 10)
      if (runs.length === 0) return JSON.stringify({ message: 'No benchmark runs yet. Say "run the benchmark" to test your model.' })
      return JSON.stringify({
        runs: runs.map(r => ({
          id: r.id, model: r.model_name, provider: r.provider,
          zenith_score: Math.round((r.accuracy || 0) * 100),
          correct_points: r.correct, questions: r.total_questions,
          avg_response_ms: r.avg_response_time_ms, date: r.created_at,
        })),
      })
    }

    if (action === 'questions') {
      return JSON.stringify({
        count: ZENITH_BENCHMARK.length,
        questions: ZENITH_BENCHMARK.map(q => ({ id: q.id, category: q.category, difficulty: q.difficulty, question: q.question.slice(0, 120) })),
      })
    }

    // action === 'run'
    const { providerId, model, apiKey, provider } = resolveProvider()
    if (!provider) return JSON.stringify({ error: 'No provider configured. Add an API key / select a provider in Settings.' })
    if (!apiKey) return JSON.stringify({ error: 'No API key for the selected provider. Add it in Settings.' })

    const limit = (args.limit as number) || ZENITH_BENCHMARK.length
    const questions = ZENITH_BENCHMARK.slice(0, Math.max(1, Math.min(limit, ZENITH_BENCHMARK.length)))

    const results: any[] = []
    for (const q of questions) {
      const t0 = Date.now()
      let answer = ''
      try {
        const res = await provider.chatComplete({
          model,
          messages: [
            { role: 'system', content: BENCHMARK_SYS },
            { role: 'user', content: q.question },
          ],
          temperature: 0.3,
          maxTokens: 1024,
        }, apiKey)
        answer = res.content || ''
      } catch (err: any) {
        answer = `[error: ${err.message}]`
      }
      const { score, maxScore, details } = scoreAnswer(answer, q)
      results.push({
        questionId: q.id,
        correct: score >= maxScore * 0.7,
        score,
        maxScore,
        responseTimeMs: Date.now() - t0,
        category: q.category,
        difficulty: q.difficulty,
        answer,
        details,
      })
    }

    const run = saveBenchmarkRun(userId ?? null, model, providerId, results)
    const categoryScores = JSON.parse((run as any).category_scores || '{}')
    const difficultyScores = JSON.parse((run as any).difficulty_scores || '{}')

    return JSON.stringify({
      run_id: run.id,
      model,
      provider: providerId,
      zenith_score: Math.round((run.accuracy || 0) * 100),
      correct_points: run.correct,
      total_questions: run.total_questions,
      avg_response_ms: run.avg_response_time_ms,
      category_scores: categoryScores,
      difficulty_scores: difficultyScores,
      note: 'Full run saved. Open the Benchmark page to see the detailed report and leaderboard.',
    })
  },
}

export const runBacktestTool: AgentTool = {
  name: 'run_backtest',
  description: "Run a trading backtest or inspect saved backtests. Use when the user says 'backtest SYMBOL with STRATEGY', 'run a backtest on RELIANCE using sma_crossover', or asks about backtest results. Action 'run' runs a single-symbol backtest (params: symbol, strategy, range, initialCapital, optional config). Action 'portfolio' runs a multi-symbol backtest (params: symbols[], strategy, range, initialCapital, weights[]). Action 'saved' lists previously saved backtests. Strategies include sma_crossover, rsi_reversal, bollinger_breakout, macd_signal, buy_and_hold, vwap_reversion, ichimoku_cloud, mean_reversion, supertrend, triple_ema.",
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: "Action: 'run', 'portfolio', or 'saved'" },
      symbol: { type: 'string', description: "Ticker symbol for single-symbol run (e.g., RELIANCE, TCS, AAPL)" },
      symbols: { type: 'array', items: { type: 'string' }, description: "List of tickers for portfolio backtest" },
      strategy: { type: 'string', description: "Strategy type, e.g. sma_crossover, rsi_reversal, bollinger_breakout, macd_signal, buy_and_hold, vwap_reversion, ichimoku_cloud, mean_reversion, supertrend, triple_ema" },
      range: { type: 'string', description: "Time range, e.g. '1y', '6mo', '3y' (default '1y')" },
      initialCapital: { type: 'number', description: "Starting capital (default 100000)" },
      weights: { type: 'array', items: { type: 'number' }, description: "Portfolio weights for portfolio backtest" },
      config: { type: 'object', description: "Optional extra strategy parameters (e.g. shortPeriod, longPeriod, rsiPeriod, rsiOverbought, rsiOversold)" },
    },
    required: ['action'],
  },
  execute: async (args) => {
    const action = (args.action as string) || 'run'

    if (action === 'saved') {
      const saved = getSavedBacktests().slice(0, 10)
      if (saved.length === 0) return JSON.stringify({ message: 'No saved backtests yet. Run one with e.g. "backtest RELIANCE with sma_crossover".' })
      return JSON.stringify({
        saved: saved.map((s: any) => ({
          id: s.id, label: s.label, strategy: s.strategy,
          total_return_pct: s.total_return_percent, sharpe: s.sharpe_ratio, date: s.created_at,
        })),
      })
    }

    if (action === 'portfolio') {
      const symbols = (args.symbols as string[]) || []
      const strategy = (args.strategy as StrategyType) || 'sma_crossover'
      if (symbols.length === 0) return JSON.stringify({ error: 'symbols[] is required for portfolio backtest' })
      const config: StrategyConfig = { type: strategy, ...(args.config as any || {}) }
      const range = (args.range as string) || '1y'
      const initialCapital = (args.initialCapital as number) || 100000
      const weights = (args.weights as number[]) || undefined
      try {
        const result = await runPortfolioBacktest(symbols, config, initialCapital, weights, undefined, undefined, range, '1d')
        return JSON.stringify({
          symbols: result.symbols, strategy: result.strategy,
          total_return_pct: Math.round(result.totalReturnPercent * 100) / 100,
          annualized_return_pct: Math.round(result.annualizedReturn * 100) / 100,
          sharpe: Math.round(result.sharpeRatio * 100) / 100,
          max_drawdown_pct: Math.round(result.maxDrawdown * 100) / 100,
          total_trades: result.totalTrades, win_rate_pct: Math.round(result.winRate * 100) / 100,
          buy_hold_return_pct: Math.round(result.totalReturnPercent * 100) / 100,
          asset_results: result.assetResults.map((a: any) => ({ symbol: a.symbol, return_pct: Math.round(a.totalReturnPercent * 100) / 100, sharpe: Math.round(a.sharpeRatio * 100) / 100 })),
        })
      } catch (err: any) {
        return JSON.stringify({ error: `Portfolio backtest failed: ${err.message}` })
      }
    }

    // action === 'run'
    const symbol = (args.symbol as string || '').toUpperCase()
    const strategy = (args.strategy as StrategyType) || 'sma_crossover'
    if (!symbol) return JSON.stringify({ error: 'symbol is required for run' })
    const config: StrategyConfig = { type: strategy, ...(args.config as any || {}) }
    const range = (args.range as string) || '1y'
    const initialCapital = (args.initialCapital as number) || 100000
    try {
      const result = await runBacktest(symbol, config, initialCapital, undefined, undefined, range, '1d')
      return JSON.stringify({
        symbol: result.symbol, strategy: result.strategy,
        total_return_pct: Math.round(result.totalReturnPercent * 100) / 100,
        annualized_return_pct: Math.round(result.annualizedReturn * 100) / 100,
        sharpe: Math.round(result.sharpeRatio * 100) / 100,
        max_drawdown_pct: Math.round(result.maxDrawdown * 100) / 100,
        total_trades: result.totalTrades,
        winning_trades: result.winningTrades, losing_trades: result.losingTrades,
        win_rate_pct: Math.round(result.winRate * 100) / 100,
        avg_win: Math.round(result.avgWin * 100) / 100, avg_loss: Math.round(result.avgLoss * 100) / 100,
        profit_factor: result.profitFactor === Infinity ? 'inf' : Math.round(result.profitFactor * 100) / 100,
        buy_hold_return_pct: Math.round(result.buyHoldReturnPercent * 100) / 100,
        start: result.startDate, end: result.endDate,
      })
    } catch (err: any) {
      return JSON.stringify({ error: `Backtest failed for ${symbol}: ${err.message}` })
    }
  },
}

function findAgentByIdOrName(id?: string, name?: string): AgentRow | undefined {
  if (id) return getAgent(id)
  if (name) return getAgents().find((a) => a.name.toLowerCase() === String(name).toLowerCase())
  return undefined
}

export const manageAgentTool: AgentTool = {
  name: 'manage_agent',
  description:
    'Create, update, list, get, or activate AI agents in the app (the same agents shown in the Agent Creator page). Use when the user says things like "create an agent", "add a new agent called X", "update the agent to do Y", "change the agent prompt", "list my agents", "show the ValueInvestor agent", or "make X the active agent". Actions: create (requires name + system_prompt), update (needs id or name + fields to change), list, get (by id or name), delete (by id or name; cannot delete the default), set_active (by id or name).',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: 'One of: create, update, list, get, delete, set_active',
        enum: ['create', 'update', 'list', 'get', 'delete', 'set_active'],
      },
      id: { type: 'string', description: 'Agent id (for update/get/delete/set_active)' },
      name: { type: 'string', description: 'Agent name (alternative lookup for update/get/delete/set_active)' },
      description: { type: 'string', description: 'Short description of what the agent does' },
      system_prompt: { type: 'string', description: 'System prompt / instructions that define the agent behavior' },
      tools: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Optional list of tool names this agent may use (e.g. ["portfolio_list","run_benchmark"]). Omit or pass empty to allow all tools.',
      },
    },
    required: ['action'],
  },
  execute: async (args: any) => {
    const action = args.action as string
    try {
      if (action === 'list') {
        const agents = getAgents().map((a) => ({
          id: a.id,
          name: a.name,
          description: a.description,
          is_default: !!a.is_default,
          tools: JSON.parse(a.tools || '[]'),
          active: getActiveAgentId() === a.id,
        }))
        return JSON.stringify({ agents })
      }

      if (action === 'get') {
        const a = findAgentByIdOrName(args.id, args.name)
        if (!a) return JSON.stringify({ error: 'Agent not found' })
        return JSON.stringify({ ...a, tools: JSON.parse(a.tools || '[]'), active: getActiveAgentId() === a.id })
      }

      if (action === 'create') {
        if (!args.name || !args.system_prompt) {
          return JSON.stringify({ error: 'Both name and system_prompt are required to create an agent' })
        }
        const created = createAgent({
          name: args.name,
          description: args.description,
          system_prompt: args.system_prompt,
          tools: Array.isArray(args.tools) ? (args.tools as string[]) : [],
        })
        return JSON.stringify({
          success: true,
          agent: { id: created.id, name: created.name },
          message: `Created agent "${created.name}". Tell the user they can open Agent Creator to edit it visually.`,
        })
      }

      if (action === 'update') {
        const a = findAgentByIdOrName(args.id, args.name)
        if (!a) return JSON.stringify({ error: 'Agent not found' })
        const updated = updateAgent(a.id, {
          name: args.name,
          description: args.description,
          system_prompt: args.system_prompt,
          tools: Array.isArray(args.tools) ? (args.tools as string[]) : undefined,
        })
        return JSON.stringify({
          success: true,
          agent: updated ? { id: updated.id, name: updated.name } : null,
          message: `Updated agent "${a.name}".`,
        })
      }

      if (action === 'delete') {
        const a = findAgentByIdOrName(args.id, args.name)
        if (!a) return JSON.stringify({ error: 'Agent not found' })
        const ok = deleteAgent(a.id)
        return JSON.stringify({ success: ok, message: ok ? `Deleted "${a.name}".` : 'Cannot delete the default agent.' })
      }

      if (action === 'set_active') {
        const a = findAgentByIdOrName(args.id, args.name)
        if (!a) return JSON.stringify({ error: 'Agent not found' })
        setActiveAgentId(a.id)
        return JSON.stringify({ success: true, active_id: a.id, name: a.name, message: `"${a.name}" is now the active agent.` })
      }

      return JSON.stringify({ error: `Unknown action: ${action}` })
    } catch (err: any) {
      return JSON.stringify({ error: `manage_agent failed: ${err.message}` })
    }
  },
}

export const marketQuoteTool: AgentTool = {
  name: 'market_quote',
  description:
    'Get a live finance market quote or recent company news for a ticker/keyword. Use for "what is RELIANCE trading at", "show me AAPL price", or "latest news on TCS". action: quote (symbol) returns price, change, market cap; action: news (symbol, name?) returns recent headlines.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['quote', 'news'] },
      symbol: { type: 'string', description: 'Ticker symbol, e.g. RELIANCE.NS, AAPL, TCS.NS' },
      name: { type: 'string', description: 'Optional company name to improve news search' },
    },
    required: ['action', 'symbol'],
  },
  execute: async (args: any) => {
    try {
      const symbol = String(args.symbol || '').trim()
      if (!symbol) return JSON.stringify({ error: 'symbol is required' })
      if (args.action === 'news') {
        const items = await getStockNews(symbol, args.name)
        return JSON.stringify({
          symbol,
          news: (items || []).slice(0, 8).map((n) => ({ title: n.title, link: n.link, publisher: n.publisher, publishedAt: n.publishedAt })),
        })
      }
      const q = await getQuote(symbol)
      if (!q) return JSON.stringify({ error: `No quote found for ${symbol}` })
      return JSON.stringify({
        symbol: q.symbol,
        name: q.name,
        price: q.price,
        change: q.change,
        changePercent: q.changePercent,
        currency: q.currency,
        marketCap: q.marketCap,
        volume: q.volume,
        high52Week: q.high52Week,
        low52Week: q.low52Week,
      })
    } catch (err: any) {
      return JSON.stringify({ error: `market_quote failed: ${err.message}` })
    }
  },
}

export const analyzeBacktestTool: AgentTool = {
  name: 'analyze_backtest',
  description:
    'Deep-dive analytics on a backtest: Monte Carlo confidence bands, walk-forward out-of-sample (OOS) validation, parameter optimization, Deflated/Probabilistic Sharpe overfitting guards, and a plain-English risk explanation. Use when the user says "analyze the backtest", "is this strategy robust", "stress test SYMBOL strategy", or "optimize the parameters".',
  parameters: {
    type: 'object',
    properties: {
      symbol: { type: 'string', description: 'Ticker, e.g. RELIANCE, TCS, AAPL' },
      strategy: { type: 'string', description: 'Strategy type, e.g. sma_crossover, rsi_reversal' },
      config: { type: 'object', description: 'Optional strategy params (shortPeriod, longPeriod, stopLossPct, regimeFilter, positionSizing, ...)' },
    },
    required: ['symbol', 'strategy'],
  },
  execute: async (args: any) => {
    try {
      const symbol = String(args.symbol || '').toUpperCase()
      if (!symbol) return JSON.stringify({ error: 'symbol is required' })
      const config: StrategyConfig = { type: (args.strategy as StrategyType) || 'sma_crossover', ...(args.config || {}) }
      const a = await analyzeBacktest(symbol, config)
      return JSON.stringify({
        symbol,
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
        monte_carlo: a.monteCarlo,
        walk_forward: a.walkForward ? { verdict: a.walkForward.verdict, wfer: a.walkForward.wfer, oos_ratio: a.walkForward.oosRatio, windows: a.walkForward.windows.length } : null,
        optimization: a.optimization ? { best_score: a.optimization.bestScore, best_return_pct: a.optimization.bestReturnPct, evaluated: a.optimization.evaluated, best_config: a.optimization.best } : null,
        explain: a.explain,
      })
    } catch (err: any) {
      return JSON.stringify({ error: `analyze_backtest failed: ${err.message}` })
    }
  },
}

export const strategyLoopTool: AgentTool = {
  name: 'run_strategy_loop',
  description:
    'Run the core agent workflow: generate a strategy -> backtest it -> evolve it with a swarm of specialist agents (Risk Manager, Quant Optimizer, Macro Skeptic). Use when the user says "evolve a strategy for SYMBOL", "run the strategy lab on RELIANCE", or "improve my trading strategy with a multi-agent swarm".',
  parameters: {
    type: 'object',
    properties: {
      symbol: { type: 'string', description: 'Ticker to evolve a strategy for, e.g. RELIANCE, AAPL' },
      baseStrategy: { type: 'string', description: 'Starting strategy type (default sma_crossover)' },
      iterations: { type: 'number', description: 'Number of evolve rounds (default 3)' },
    },
    required: ['symbol'],
  },
  execute: async (args: any) => {
    try {
      const result = await runStrategyLoop({
        symbol: String(args.symbol || 'RELIANCE'),
        baseStrategy: (args.baseStrategy as StrategyType) || 'sma_crossover',
        iterations: (args.iterations as number) || 3,
      })
      return JSON.stringify({
        symbol: result.symbol,
        best_config: result.bestConfig,
        best_metrics: result.bestMetrics,
        steps: result.steps.map((s) => ({ iteration: s.iteration, role: s.role, critique: s.critique, metrics: s.metrics })),
        report: result.report,
      })
    } catch (err: any) {
      return JSON.stringify({ error: `strategy loop failed: ${err.message}` })
    }
  },
}
