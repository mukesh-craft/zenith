import type { ModelProvider, ChatMessage, ChatResponse } from '../providers/ModelProvider'
import { getToolByName, getToolDefinitions } from './tools'

const MAX_ROUNDS = 8

export interface SwarmStatusEvent {
  phase: string
  message: string
  detail?: string
  ts: number
}

export interface RunSwarmOptions {
  provider: any
  apiKey: string
  model: string
  message: string
  userId?: string
  onStatus?: (e: SwarmStatusEvent) => void
  onChunk?: (chunk: string) => void
}

interface RoleDef {
  name: string
  phase: string
  systemPrompt: string
  tools: string[]
}

const ROLES: RoleDef[] = [
  {
    name: 'Researcher',
    phase: 'researcher',
    systemPrompt: `You are Zenith's Research Specialist. Gather EXTERNAL information the user's question needs: recent news, social/media sentiment, live market quotes, and company financial ratios.

You have access ONLY to these tools: web_search, fetch_page, get_news, social_sentiment, market_quote, get_ratios.
- Use web_search / fetch_page to find current news, articles and filings.
- Use get_news for recent headlines and social_sentiment for market mood.
- Use market_quote for live price/quote data and get_ratios for valuation/fundamental ratios (P/E, EPS, RoE, P/B, market cap).

Return a clear, structured research brief (tables where useful), citing the data you found. Do NOT run backtests, benchmarks or trading strategies. Do not invent numbers; rely strictly on tool outputs.

End your brief with exactly ONE fenced chart block so the user can SEE the picture, shaped precisely as:
\`\`\`chart
{"chart":{"type":"pie"|"bar","title":"<short title>","labels":["..."],"values":[...]}}
\`\`\`
(e.g. a sentiment split pie, or a news-by-source bar).`,
    tools: ['web_search', 'fetch_page', 'get_news', 'social_sentiment', 'market_quote', 'get_ratios'],
  },
  {
    name: 'Quant Analyst',
    phase: 'quant',
    systemPrompt: `You are Zenith's Quantitative Analyst. Build, TEST and IMPROVE a trading strategy for the user's question — make it as robust and tradable as possible.

You have access ONLY to these tools: run_backtest, analyze_backtest, run_strategy_loop, calculate, get_portfolio.
- Use run_strategy_loop to evolve a strategy (Monte Carlo / parameter search) for the relevant symbol, preferring a longer lookback (e.g. 2y+) so results are statistically meaningful.
- Use run_backtest + analyze_backtest to evaluate the strategy and report metrics: return, vs buy & hold, Sharpe, Sortino, max drawdown, Deflated Sharpe, and walk-forward efficiency.
- If the first strategy is weak, ITERATE: try an alternative (momentum, mean-reversion, or volatility-adjusted) and compare, keeping the best. Only conclude a strategy is weak after testing at least two variants.
- Use calculate for math and get_portfolio to ground in the user's holdings.

Return a concise quant brief: the best strategy tested, its metrics vs buy & hold, walk-forward + Monte Carlo robustness, and concrete tuning guidance. Do not invent numbers; rely strictly on tool outputs.

End your brief with exactly ONE fenced chart block of the equity/return curve, shaped precisely as:
\`\`\`chart
{"chart":{"type":"line","title":"<strategy> equity curve","labels":["<date>"],"values":[...]}}
\`\`\``,
    tools: ['run_backtest', 'analyze_backtest', 'run_strategy_loop', 'calculate', 'get_portfolio'],
  },
  {
    name: 'Risk & Benchmark Reviewer',
    phase: 'risk',
    systemPrompt: `You are Zenith's Risk & Benchmark Reviewer. Stress-test the approach and benchmark robustness.

You have access ONLY to these tools: run_benchmark, analyze_backtest, calculate.
- Use run_benchmark to benchmark the model/strategy via Monte Carlo simulation and report robustness statistics (win rate, tail risk, stability).
- Use analyze_backtest to review drawdown, CVaR/tail risk and stability of the results.
- Use calculate for risk math (volatility, VaR, probability of ruin).

Return a concise risk brief with a CALIBRATED verdict: state clearly the conditions under which the strategy is viable, the key risks, what would invalidate it, and a confidence level (Low/Medium/High). Be honest about uncertainty, but DO NOT write a flat "don't trade / system unreliable" conclusion — give the user an actionable, conditional assessment they can act on. Do not invent numbers; rely strictly on tool outputs.`,
    tools: ['run_benchmark', 'analyze_backtest', 'calculate'],
  },
]

const SYNTH_PROMPT = `You are Zenith's Synthesis Agent. Several specialist agents (Researcher, Quant Analyst, Risk & Benchmark Reviewer) worked in PARALLEL and reported findings (which may include \`\`\`chart\`\`\` JSON blocks).

Produce ONE deep, well-structured, EVIDENCE-BASED final report for the user:
1. Direct answer / bottom line up front.
2. Market & News context (from Research) — include the picture.
3. Quantitative findings (from Quant) — best strategy vs buy & hold, Sharpe/Sortino, max drawdown, walk-forward + Monte Carlo robustness — include the equity/return chart.
4. Risk assessment (from Risk) — key risks, tail risk, and a CALIBRATED verdict: clearly state the conditions under which the idea is viable and what would invalidate it. Be honest about uncertainty but give an actionable, conditional plan — never a flat "don't trade / system unreliable" conclusion.
5. Actionable trading plan: concrete entry/exit rules, stop-loss, position-sizing guidance, and a confidence level (Low/Medium/High) with the reason.
6. If strategy evolution occurred, include a short "What was learned / how it evolved" note.

Use markdown tables/numbers. Weave findings into one narrative; do not echo the raw "### Role" headers. Reconcile disagreements between specialists.`

function extractFenced(text: string, lang: 'chart' | 'svg'): string[] {
  const out: string[] = []
  const re = new RegExp('```' + lang + '\\s*\\n([\\s\\S]*?)```', 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) out.push('```' + lang + '\n' + m[1].trim() + '\n```')
  return out
}

function collectChartBlocks(texts: string[]): string[] {
  const all: string[] = []
  for (const t of texts) {
    all.push(...extractFenced(t, 'chart'))
    all.push(...extractFenced(t, 'svg'))
  }
  return Array.from(new Set(all))
}

function withCharts(content: string, sourceTexts: string[]): string {
  const charts = collectChartBlocks(sourceTexts)
  if (charts.length && !/```(chart|svg)/.test(content)) {
    return content + '\n\n## Visualizations\n\n' + charts.join('\n\n')
  }
  return content
}

function status(onStatus: ((e: SwarmStatusEvent) => void) | undefined, phase: string, message: string, detail?: string) {
  if (onStatus) onStatus({ phase, message, detail, ts: Date.now() })
}

async function runSpecialist(
  role: RoleDef,
  message: string,
  provider: any,
  apiKey: string,
  model: string,
  onStatus: ((e: SwarmStatusEvent) => void) | undefined,
): Promise<{ output: string; error?: string }> {
  status(onStatus, role.phase, `${role.name} starting…`, 'Specialist agent')

  const messages: ChatMessage[] = [
    { role: 'system', content: role.systemPrompt },
    { role: 'user', content: message },
  ]

  const allDefs = getToolDefinitions()
  const tools = allDefs.filter((d) => role.tools.includes(d.function.name))

  let content = ''
  let rounds = 0

  try {
    do {
      let response: ChatResponse
      try {
        response = await provider.chatComplete(
          {
            model,
            messages,
              temperature: 0.3,
              maxTokens: 2500,
              tools,
            tool_choice: 'auto',
          },
          apiKey,
        )
      } catch (err: any) {
        throw new Error(`LLM call failed for ${role.name}: ${err?.message || err}`)
      }

      if (response.toolCalls && response.toolCalls.length > 0) {
        messages.push({ role: 'assistant', content: response.content || '', tool_calls: response.toolCalls })
        for (const toolCall of response.toolCalls) {
          const tool = getToolByName(toolCall.function.name)
          if (!tool) continue

          status(onStatus, role.phase, `Using tool: ${toolCall.function.name}`, (toolCall.function.arguments || '').toString().slice(0, 140))

          let args: Record<string, unknown> = {}
          try { args = JSON.parse(toolCall.function.arguments || '{}') } catch { args = {} }

          let result: string
          try {
            result = await tool.execute(args)
          } catch (err: any) {
            result = JSON.stringify({ error: err?.message || String(err) })
          }

          messages.push({ role: 'tool', content: result.substring(0, 6000), tool_call_id: toolCall.id })
        }
      } else {
        content = response.content || ''
        break
      }
      rounds++
    } while (rounds < MAX_ROUNDS && !content)

    if (!content) content = `[${role.name}] produced no answer.`
  } catch (err: any) {
    return { output: '', error: err?.message || String(err) }
  }

  status(onStatus, role.phase, `${role.name} complete`, 'Specialist finished')
  return { output: content, error: undefined }
}

export async function runSwarm(opts: RunSwarmOptions): Promise<{ content: string; error?: string }> {
  const { provider, apiKey, model, message, onStatus, onChunk } = opts

  status(onStatus, 'swarm', 'Launching parallel specialist swarm…', `${ROLES.length} agents in parallel`)

  const specialistResults = await Promise.all(
    ROLES.map(async (role) => {
      try {
        const r = await runSpecialist(role, message, provider, apiKey, model, onStatus)
        return { role: role.name, phase: role.phase, output: r.output, error: r.error }
      } catch (err: any) {
        return { role: role.name, phase: role.phase, output: '', error: err?.message || String(err) }
      }
    }),
  )

  const anySuccess = specialistResults.some((r) => r.output && !r.error)

  const parts = specialistResults
    .map((r) => {
      if (r.error && !r.output) {
        return `### ${r.role}\n[Specialist failed: ${r.error}]`
      }
      return `### ${r.role}\n${r.output || '[no output]'}`
    })
    .join('\n\n')

  const synthMessages: ChatMessage[] = [
    { role: 'system', content: SYNTH_PROMPT },
    {
      role: 'user',
      content: `Original user question:\n"${message}"\n\n--- SPECIALIST OUTPUTS ---\n\n${parts}\n\nProduce ONE coherent final answer for the user.`,
    },
  ]

  status(onStatus, 'synthesizer', 'Synthesizing final answer…', 'Combining specialists')

  try {
    const synth = await provider.chatComplete(
      {
        model,
        messages: synthMessages,
        temperature: 0.3,
        maxTokens: 3000,
      },
      apiKey,
    )

    const content = synth.content || ''
    if (content) {
      const finalContent = withCharts(content, specialistResults.map((r) => r.output))
      if (onChunk) onChunk(finalContent)
      status(onStatus, 'done', 'Swarm complete', 'Synthesized answer')
      return { content: finalContent }
    }
    throw new Error('Synthesizer returned empty content')
  } catch (err: any) {
    const fallback = specialistResults
      .filter((r) => r.output && !r.error)
      .map((r) => `### ${r.role}\n${r.output}`)
      .join('\n\n')

     if (fallback) {
       const finalFallback = withCharts(fallback, specialistResults.map((r) => r.output))
       if (onChunk) onChunk(finalFallback)
       status(onStatus, 'done', 'Swarm complete (concatenated fallback)', 'Synthesis failed')
       return { content: finalFallback }
     }

    if (!anySuccess) {
      return { content: '', error: `All specialists failed and synthesis failed: ${err?.message || err}` }
    }
    return { content: '', error: `Swarm synthesis failed: ${err?.message || err}` }
  }
}
