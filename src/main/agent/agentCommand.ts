import type { ModelProvider, ChatMessage } from '../providers/ModelProvider'
import { getToolByName, getToolDefinitions } from './tools'

export interface AgentCommandResult {
  content: string
  toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[]
}

function buildAgentSystemPrompt(): string {
  return `You are Zenith's dashboard command agent — the control center that connects every part of the Zenith finance app.

The user gives you natural-language commands. Use the available tools to ACT across the app and return a clear, concise report. Do not invent numbers — rely strictly on tool outputs.

What you can do:
- Chat history: summarize or reference past conversations (get_conversation_history). e.g. "summarize my first chat", "what did we discuss about TCS?".
- Portfolio: analyze holdings/performance or add/remove positions (get_portfolio, manage_holding). e.g. "analyze my portfolio", "what's my total P&L?".
- Benchmark: run the AI benchmark on the user's model or inspect past runs (run_benchmark). e.g. "run the benchmark", "show my last benchmark score".
- Backtester: run a trading backtest on a symbol or portfolio (run_backtest). e.g. "backtest RELIANCE with sma_crossover for 2y", "backtest a portfolio of TCS and INFY using macd_signal".
- Settings: read or change the active provider/model (get_settings, update_settings). Only change settings when the user explicitly asks.
- Agents: create, update, list or activate agents (manage_agent). e.g. "create an agent called ValueInvestor that only analyzes portfolios", "update the active agent to be more concise", "list my agents". Tell the user they can also edit agents visually on the Agent Creator page.
- Web research: search the web or fetch a page (web_search, fetch_page) to enrich answers.
- News: pull the latest aggregated finance news across ~50 RSS sources, or company-specific headlines (get_news). e.g. "what is the market news today", "latest news on RELIANCE".
- Social sentiment: gauge social-media buzz (StockTwits/Reddit/Twitter) and get a bullish/bearish/neutral read (social_sentiment). e.g. "is AAPL bullish on social media".
- Fundamentals: fetch company valuation ratios and fundamentals — PE, EPS, market cap, price-to-book, ROE, dividend yield, margins (get_ratios). e.g. "show me the ratios for TCS".

Behavior:
- Pick the right tool(s) for the user's intent. For "analyze my portfolio" call get_portfolio with action 'holdings' then summarize the numbers.
- For "run the benchmark" call run_benchmark action 'run'. For "backtest X with Y" call run_backtest action 'run' with the symbol and strategy.
- Present results as a clean report: lead with the key answer/number, then supporting detail in short bullet points or a small table.
- If a tool returns an error, explain it plainly and suggest a fix (e.g. add an API key in Settings).
- Keep responses focused and useful. Use markdown tables/numbers where helpful.`
}

const MAX_ROUNDS = 10

export async function runAgentCommand(
  provider: ModelProvider,
  apiKey: string,
  model: string,
  command: string,
  onChunk?: (chunk: string) => void,
  onStatus?: (e: { phase: string; message: string; detail?: string; ts: number }) => void,
  systemPromptOverride?: string,
  toolNames?: string[],
): Promise<AgentCommandResult> {
  const systemPrompt = systemPromptOverride && systemPromptOverride.trim()
    ? systemPromptOverride
    : buildAgentSystemPrompt()
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: command },
  ]
  const allDefs = getToolDefinitions()
  const tools = toolNames && toolNames.length
    ? allDefs.filter((d) => toolNames.includes(d.function.name))
    : allDefs
  const toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[] = []
  let content = ''
  let rounds = 0

  try {
    do {
      const response = await provider.chatComplete({
        model,
        messages,
        temperature: 0.3,
        maxTokens: 2000,
        tools,
        tool_choice: 'auto',
      }, apiKey)

      if (response.toolCalls && response.toolCalls.length > 0) {
        messages.push({ role: 'assistant', content: response.content || '', tool_calls: response.toolCalls })
        for (const toolCall of response.toolCalls) {
          const tool = getToolByName(toolCall.function.name)
          if (!tool) continue
          if (onStatus) onStatus({ phase: 'init', message: `Using tool: ${toolCall.function.name}`, detail: (toolCall.function.arguments || '').toString().slice(0, 140), ts: Date.now() })

          let args: Record<string, unknown> = {}
          try { args = JSON.parse(toolCall.function.arguments || '{}') } catch { args = {} }

          let result: string
          try {
            result = await tool.execute(args)
          } catch (err: any) {
            result = JSON.stringify({ error: err.message })
          }
          toolCalls.push({ name: toolCall.function.name, arguments: args, result: result.substring(0, 400) })
          messages.push({ role: 'tool', content: result.substring(0, 6000), tool_call_id: toolCall.id })
        }
      } else {
        content = response.content || ''
        break
      }
      rounds++
    } while (rounds < MAX_ROUNDS && !content)

    if (!content) content = 'I was unable to complete that request with the available tools. Try rephrasing, or check your Settings (provider / API key).'
  } catch (err: any) {
    content = `Agent error: ${err.message}`
  }

  if (onChunk) onChunk(content)
  return { content, toolCalls }
}
