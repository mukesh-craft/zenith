import { getSetting, getDecryptedKey, getSessionUser } from '../storage/secrets'
import { getProviderForChat } from '../providers'
import { runBacktest, analyzeBacktest, type StrategyConfig, type StrategyType, type BacktestResult } from '../market/backtester'

export interface StrategyLoopStep {
  iteration: number
  role: string
  critique: string
  change: string
  metrics: { totalReturnPct: number; sharpe: number; maxDrawdown: number; deflatedSharpe: number }
  config: StrategyConfig
}

export interface StrategyLoopResult {
  symbol: string
  baseConfig: StrategyConfig
  bestConfig: StrategyConfig
  bestMetrics: { totalReturnPct: number; sharpe: number; maxDrawdown: number; deflatedSharpe: number; buyHoldReturnPct: number }
  bestExplain: string
  steps: StrategyLoopStep[]
  report: string
}

const SWARM_ROLES = [
  {
    role: 'Risk Manager',
    instruction:
      'You control downside. Propose changes that reduce max drawdown and tail risk (tighter stops, smaller position size, a regime filter) while keeping the edge. Keep the same strategy type unless it is clearly wrong.',
  },
  {
    role: 'Quant Optimizer',
    instruction:
      'You maximize risk-adjusted return. Tune the numeric parameters (periods, thresholds, multipliers) to improve Sharpe / Deflated Sharpe. Output only sensible values.',
  },
  {
    role: 'Macro Skeptic',
    instruction:
      'You challenge overfitting. Propose a more robust, simpler variant that is less likely to be curve-fit (fewer parameters, wider buffers, out-of-sample friendly).',
  },
]

function sanitizeConfig(raw: any, base: StrategyConfig): StrategyConfig {
  const cfg: StrategyConfig = { ...base }
  if (!raw || typeof raw !== 'object') return cfg
  const num = (v: any, min: number, max: number, dflt: number) => {
    const n = Number(v)
    if (!isFinite(n)) return dflt
    return Math.max(min, Math.min(max, Math.round(n)))
  }
  if (typeof raw.shortPeriod === 'number') cfg.shortPeriod = num(raw.shortPeriod, 2, 200, cfg.shortPeriod || 20)
  if (typeof raw.longPeriod === 'number') cfg.longPeriod = num(raw.longPeriod, 5, 400, cfg.longPeriod || 50)
  if (typeof raw.rsiPeriod === 'number') cfg.rsiPeriod = num(raw.rsiPeriod, 2, 50, cfg.rsiPeriod || 14)
  if (typeof raw.rsiOverbought === 'number') cfg.rsiOverbought = num(raw.rsiOverbought, 50, 95, cfg.rsiOverbought || 70)
  if (typeof raw.rsiOversold === 'number') cfg.rsiOversold = num(raw.rsiOversold, 5, 50, cfg.rsiOversold || 30)
  if (typeof raw.bbPeriod === 'number') cfg.bbPeriod = num(raw.bbPeriod, 5, 60, cfg.bbPeriod || 20)
  if (typeof raw.bbStdDev === 'number') cfg.bbStdDev = num(raw.bbStdDev, 0.5, 4, cfg.bbStdDev || 2)
  if (typeof raw.meanRevPeriod === 'number') cfg.meanRevPeriod = num(raw.meanRevPeriod, 5, 100, cfg.meanRevPeriod || 20)
  if (typeof raw.meanRevThreshold === 'number') cfg.meanRevThreshold = num(raw.meanRevThreshold, 0.5, 8, cfg.meanRevThreshold || 2)
  if (typeof raw.supertrendPeriod === 'number') cfg.supertrendPeriod = num(raw.supertrendPeriod, 3, 40, cfg.supertrendPeriod || 10)
  if (typeof raw.supertrendMultiplier === 'number') cfg.supertrendMultiplier = num(raw.supertrendMultiplier, 1, 8, cfg.supertrendMultiplier || 3)
  if (typeof raw.tripleEmaShort === 'number') cfg.tripleEmaShort = num(raw.tripleEmaShort, 3, 50, cfg.tripleEmaShort || 9)
  if (typeof raw.tripleEmaMid === 'number') cfg.tripleEmaMid = num(raw.tripleEmaMid, 5, 100, cfg.tripleEmaMid || 21)
  if (typeof raw.tripleEmaLong === 'number') cfg.tripleEmaLong = num(raw.tripleEmaLong, 20, 200, cfg.tripleEmaLong || 55)
  if (typeof raw.stopLossPct === 'number') cfg.stopLossPct = num(raw.stopLossPct, 1, 30, cfg.stopLossPct || 0) || undefined
  if (typeof raw.takeProfitPct === 'number') cfg.takeProfitPct = num(raw.takeProfitPct, 1, 100, cfg.takeProfitPct || 0) || undefined
  if (raw.positionSizing === 'kelly' || raw.positionSizing === 'vol' || raw.positionSizing === 'atr') cfg.positionSizing = raw.positionSizing
  if (raw.regimeFilter === true || raw.regimeFilter === false) cfg.regimeFilter = raw.regimeFilter
  return cfg
}

function extractJson(text: string): any {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1) return null
  try { return JSON.parse(text.slice(start, end + 1)) } catch { return null }
}

function metricOf(r: BacktestResult) {
  return {
    totalReturnPct: Math.round(r.totalReturnPercent * 100) / 100,
    sharpe: Math.round(r.sharpeRatio * 100) / 100,
    maxDrawdown: Math.round(r.maxDrawdown * 100) / 100,
    deflatedSharpe: Math.round((r.deflatedSharpe ?? r.sharpeRatio) * 100) / 100,
    buyHoldReturnPct: Math.round(r.buyHoldReturnPercent * 100) / 100,
  }
}

function resolveProvider() {
  const user = getSessionUser()
  const userId = user?.id
  const userScoped = userId ? `user:${userId}:` : ''
  const providerId = getSetting(`${userScoped}selectedProvider`) || 'openai'
  const model = getSetting(`${userScoped}selectedModel`) || 'gpt-4o'
  const apiKey = getDecryptedKey(providerId, userId) || ''
  const provider = getProviderForChat(providerId, getSetting(`${userScoped}customBaseUrl`) || undefined)
  return { providerId, model, apiKey, provider }
}

// Strategy gen -> backtest -> evolve + swarm multi-agent loop.
export async function runStrategyLoop(opts: {
  symbol: string
  baseStrategy?: StrategyType
  iterations?: number
  onStep?: (step: StrategyLoopStep) => void
}): Promise<StrategyLoopResult> {
  const symbol = (opts.symbol || 'RELIANCE').toUpperCase()
  const baseConfig: StrategyConfig = { type: opts.baseStrategy || 'sma_crossover' }
  const { provider, model, apiKey } = resolveProvider()

  const steps: StrategyLoopStep[] = []

  // Step 1: generate an initial strategy with the LLM.
  let workingConfig = baseConfig
  if (provider && apiKey) {
    try {
      const genPrompt = `You are a quant strategist. Design a trading strategy config (JSON) for the stock ${symbol} using type "${baseConfig.type}". Return only JSON: {"type":"${baseConfig.type}","<params>":<number>}. Keep params reasonable.`
      const res = await provider.chatComplete({ model, messages: [{ role: 'system', content: 'Output only JSON.' }, { role: 'user', content: genPrompt }], temperature: 0.4, maxTokens: 400 }, apiKey)
      const parsed = extractJson(res.content || '')
      if (parsed) workingConfig = sanitizeConfig(parsed, baseConfig)
    } catch { /* fall back to base */ }
  }

  let bestRun = await runBacktest(symbol, workingConfig, 100000, undefined, undefined, '1y', '1d')
  let bestConfig = workingConfig
  let bestScore = bestRun.deflatedSharpe ?? bestRun.sharpeRatio

  const iterations = opts.iterations || 3
  for (let it = 0; it < iterations; it++) {
    if (!provider || !apiKey) break
    for (const roleDef of SWARM_ROLES) {
      try {
        const context = `Current config: ${JSON.stringify(bestConfig)}\nCurrent backtest: ${JSON.stringify(metricOf(bestRun))}\nStock: ${symbol}`
        const prompt = `${roleDef.instruction}\n\n${context}\n\nPropose an improved config. Return ONLY JSON: {"type":"...","<params>":<number>,"rationale":"<one line>"}.`
        const res = await provider.chatComplete({ model, messages: [{ role: 'system', content: 'You are one agent in a swarm improving a trading strategy. Output only JSON.' }, { role: 'user', content: prompt }], temperature: 0.5, maxTokens: 500 }, apiKey)
        const parsed = extractJson(res.content || '')
        const rationale = parsed?.rationale ? String(parsed.rationale) : ''
        const candidate = sanitizeConfig(parsed, bestConfig)
        const run = await runBacktest(symbol, candidate, 100000, undefined, undefined, '1y', '1d')
        const score = run.deflatedSharpe ?? run.sharpeRatio
        if (score > bestScore) {
          bestScore = score
          bestConfig = candidate
          bestRun = run
        }
        const step: StrategyLoopStep = {
          iteration: it + 1,
          role: roleDef.role,
          critique: rationale,
          change: JSON.stringify(candidate),
          metrics: metricOf(run),
          config: candidate,
        }
        steps.push(step)
        opts.onStep?.(step)
      } catch {
        /* skip this agent */
      }
    }
  }

  const analysis = await analyzeBacktest(symbol, bestConfig).catch(() => null)
  const bestExplain = analysis?.explain || ''
  const report =
    `Strategy Lab evolved ${symbol} over ${steps.length} swarm steps from a base ${baseConfig.type}. ` +
    `Best config: ${JSON.stringify(bestConfig)} with return ${bestRun.totalReturnPercent.toFixed(1)}% ` +
    `(buy&hold ${bestRun.buyHoldReturnPercent.toFixed(1)}%), Sharpe ${bestRun.sharpeRatio.toFixed(2)}, ` +
    `max drawdown ${bestRun.maxDrawdown.toFixed(1)}%. ${bestExplain}`

  return {
    symbol,
    baseConfig,
    bestConfig,
    bestMetrics: { ...metricOf(bestRun), buyHoldReturnPct: Math.round(bestRun.buyHoldReturnPercent * 100) / 100 },
    bestExplain,
    steps,
    report,
  }
}
