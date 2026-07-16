import type { ModelProvider, ChatMessage, ChatResponse } from '../providers/ModelProvider'
import { getToolByName, getToolDefinitions } from './tools'
import { buildSystemPrompt, buildDirectAnswerPrompt, buildComparisonPrompt } from './promptTemplates'
import { retrieveRelevantMemories, writeMemory, getAccuracyInsights, getRecommendationHistory } from '../storage/memoryStore'
import { getUploadedFileContent } from '../storage/files'
import { classifyIntent, shouldRunFullPipeline, getResponseConfig, type IntentResult } from './intentClassifier'
import { verifyReport, deterministicFill } from './tools/verifyData'
import { webSearchTool } from './tools/webSearch'
import { fetchPageTool } from './tools/fetchPage'
import { embedWithFallback } from './embeddings'
import { insertAudit } from '../storage/auditLog'

export interface OrchestratorResult {
  content: string
  sources: { url: string; title: string; excerpt: string }[]
  toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[]
  confidence: number
  verification?: { badge: string; confidence: number }
}

export type PhaseName = 'init' | 'intent' | 'price' | 'sentiment' | 'financials' | 'synthesize' | 'verify' | 'done' | 'error'

export interface AgentStatusEvent {
  phase: PhaseName
  message: string
  detail?: string
  ts: number
}

const MAX_TOOL_ROUNDS = 10
const MAX_SOURCES = 5
const MAX_FILE_CONTEXT_CHARS = 12000
const MAX_TOOL_RESULT_CHARS = 4000
const MAX_SNIPPET_CHARS = 600
const FINAL_ANSWER_MAX = 4000

export async function runOrchestrator(
  provider: ModelProvider,
  apiKey: string,
  model: string,
  userMessage: string,
  onChunk?: (chunk: string) => void,
  conversationId?: string,
  fileIds?: string[],
  onStatus?: (e: AgentStatusEvent) => void,
  mode?: 'expert' | 'novice'
): Promise<OrchestratorResult> {
  function emit(phase: PhaseName, message: string, detail?: string) {
    if (onStatus) onStatus({ phase, message, detail, ts: Date.now() })
  }

  // ── INTENT CLASSIFICATION ──
  emit('intent', 'Understanding your question...', 'Classifying intent')
  const intent = classifyIntent(userMessage)
  const responseConfig = getResponseConfig(intent.type)

  // Get accuracy insights from past recommendations
  const accuracyInsights = getAccuracyInsights()

  // Embed query once for vector retrieval
  const queryEmbedding = await embedWithFallback(userMessage, provider.baseUrl, apiKey)
  const relevantMemories = await retrieveRelevantMemories(userMessage, 3, queryEmbedding)

  let memoryContext = ''
  if (relevantMemories.length > 0) {
    memoryContext = '\n\nPREVIOUS RESEARCH (brief):\n' + relevantMemories.map(m =>
      `Q: ${m.question.substring(0, 100)}\nA: ${m.conclusion.substring(0, 200)}`
    ).join('\n\n') + '\n\nOnly use if directly relevant.'
  }

  // Add self-improvement context
  let selfImprovementContext = ''
  if (accuracyInsights && !accuracyInsights.includes('No previous')) {
    selfImprovementContext = `\n\nYOUR PAST PERFORMANCE:\n${accuracyInsights}\n\nUse this to improve your analysis quality.`
  }

  // Add ticker-specific history if available
  if (intent.tickers.length > 0) {
    for (const ticker of intent.tickers.slice(0, 2)) {
      const history = getRecommendationHistory(ticker)
      if (history.length > 0) {
        selfImprovementContext += `\n\nPast calls for ${ticker}:`
        for (const h of history.slice(0, 3)) {
          selfImprovementContext += `\n• ${h.recommendation} at ${h.price_at_recommendation || 'N/A'} (${new Date(h.created_at).toLocaleDateString()})`
        }
      }
    }
  }

  let fileContext = ''
  if (fileIds && fileIds.length > 0) {
    const parts: string[] = []
    let used = 0
    for (const fileId of fileIds) {
      try {
        const f = getUploadedFileContent(fileId)
        if (!f) continue
        const remaining = MAX_FILE_CONTEXT_CHARS - used
        if (remaining <= 300) break
        const content = f.content.length > remaining ? f.content.substring(0, remaining) + '\n...[truncated]' : f.content
        parts.push(`UPLOADED: ${f.original_name} (${(f.size_bytes / 1024).toFixed(1)} KB)\n${content}`)
        used += content.length
      } catch {}
    }
    if (parts.length > 0) {
      fileContext = '\n\n---USER UPLOADED DATA (authoritative for this question)---\n\n' + parts.join('\n\n')
    }
  }

  // ── HANDLE SIMPLE QUESTIONS (NO FULL PIPELINE) ──
  if (responseConfig.skipPipeline) {
    emit('intent', 'Direct answer mode', 'Simple question detected')

    let systemPrompt: string
    if (intent.type === 'simple_question' || intent.type === 'education') {
      systemPrompt = buildDirectAnswerPrompt()
    } else if (intent.type === 'comparison') {
      systemPrompt = buildComparisonPrompt()
    } else {
      systemPrompt = buildSystemPrompt(mode || 'expert')
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt + memoryContext + selfImprovementContext + fileContext },
      { role: 'user', content: userMessage },
    ]

    const simpleTools = intent.type === 'comparison' ? getToolDefinitions() : undefined
    const collectedSimpleSources: { url: string; title: string; excerpt: string }[] = []
    const simpleToolCalls: { name: string; arguments: Record<string, unknown>; result: string }[] = []

    try {
      let content = ''
      let lastResponse
      let rounds = 0

      do {
        const callParams: any = {
          model,
          messages,
          temperature: responseConfig.temperature,
          maxTokens: responseConfig.maxTokens,
        }
        if (simpleTools) {
          callParams.tools = simpleTools
          callParams.tool_choice = 'auto'
        }
        lastResponse = await provider.chatComplete(callParams, apiKey)

        if (lastResponse.toolCalls && lastResponse.toolCalls.length > 0) {
          messages.push({ role: 'assistant', content: lastResponse.content || '', tool_calls: lastResponse.toolCalls })
          for (const toolCall of lastResponse.toolCalls) {
            const tool = getToolByName(toolCall.function.name)
            if (!tool) continue
            let args: Record<string, unknown> = {}
            try { args = JSON.parse(toolCall.function.arguments) } catch { args = {} }
            let result: string
            try { result = await tool.execute(args) } catch (err: any) { result = JSON.stringify({ error: err.message }) }
            simpleToolCalls.push({ name: toolCall.function.name, arguments: args, result: result.substring(0, 300) })

            if (toolCall.function.name === 'web_search') {
              try {
                const parsed = JSON.parse(result)
                if (parsed.results) {
                  for (const r of (parsed.results as any[]).slice(0, 5)) {
                    if (!isSourceFresh(r.url)) continue
                    if (collectedSimpleSources.length >= MAX_SOURCES) break
                    collectedSimpleSources.push({ url: r.url, title: r.title, excerpt: (r.snippet || r.title || '').slice(0, MAX_SNIPPET_CHARS) })
                  }
                }
              } catch {}
            }
            if (toolCall.function.name === 'fetch_page') {
              try {
                const parsed = JSON.parse(result)
                if (parsed.url && parsed.title && collectedSimpleSources.length < MAX_SOURCES) {
                  collectedSimpleSources.push({ url: parsed.url, title: parsed.title, excerpt: (parsed.excerpt || '').slice(0, MAX_SNIPPET_CHARS) })
                }
              } catch {}
            }

            messages.push({ role: 'tool', content: result.substring(0, MAX_TOOL_RESULT_CHARS), tool_call_id: toolCall.id })
          }
        } else {
          content = lastResponse.content || ''
          break
        }
        rounds++
      } while (rounds < 4 && !content)

      const finalContent = content || lastResponse?.content || 'I could not answer this question. Please try rephrasing.'
      
      if (onChunk) onChunk(finalContent)
      emit('done', 'Answer complete', 'Direct response')

      // Save to memory
      try {
        await writeMemory(userMessage, finalContent, collectedSimpleSources.map((s) => s.url), 80, conversationId, {
          intentType: intent.type,
          embedding: queryEmbedding || undefined,
        })
        insertAudit({ event_type: 'simple_response', conversation_id: conversationId, input_summary: userMessage, output_summary: finalContent.substring(0, 200), confidence: 80 })
      } catch {}

      return {
        content: finalContent,
        sources: collectedSimpleSources,
        toolCalls: simpleToolCalls,
        confidence: collectedSimpleSources.length > 0 ? 85 : 70,
      }
    } catch (err: any) {
      emit('error', err.message)
      return {
        content: `Failed to answer: ${err.message}`,
        sources: [],
        toolCalls: [],
        confidence: 0,
      }
    }
  }

  // ── FULL PIPELINE FOR COMPLEX QUESTIONS ──
  const systemContent = buildSystemPrompt(mode || 'expert') + memoryContext + selfImprovementContext + fileContext + (fileContext
    ? '\n\nUse the uploaded data above as the primary source. Show it in tables in Phase 3.'
    : '')

  const messages: ChatMessage[] = [
    { role: 'system', content: systemContent },
    { role: 'user', content: userMessage },
  ]

  const allToolCalls: { name: string; arguments: Record<string, unknown>; result: string }[] = []
  let collectedSources: { url: string; title: string; excerpt: string }[] = []

  // ── Auto-fetch: detect stock tickers and pre-fetch data ──
  const STOCK_MAP: Record<string, string> = {
    'apple': 'AAPL:NASDAQ', 'tesla': 'TSLA:NASDAQ', 'microsoft': 'MSFT:NASDAQ',
    'google': 'GOOGL:NASDAQ', 'amazon': 'AMZN:NASDAQ', 'nvidia': 'NVDA:NASDAQ',
    'meta': 'META:NASDAQ', 'netflix': 'NFLX:NASDAQ', 'tata motors': 'TATAMOTORS:NSE',
    'reliance': 'RELIANCE:NSE', 'hdfc': 'HDFCBANK:NSE', 'infy': 'INFY:NSE',
    'wipro': 'WIPRO:NSE', 'icici': 'ICICIBANK:NSE', 'sbi': 'SBIN:NSE',
    'byd': '1211:HKG', 'samsung': '005930:KRX', 'tsmc': 'TSM:NYSE',
    'visa': 'V:NYSE', 'mastercard': 'MA:NYSE', 'coca cola': 'KO:NYSE',
    'pepsi': 'PEP:NYSE', 'nike': 'NKE:NYSE', 'adobe': 'ADBE:NASDAQ',
    'salesforce': 'CRM:NYSE', 'uber': 'UBER:NYSE', 'airbnb': 'ABNB:NASDAQ',
    'shopify': 'SHOP:NYSE',     'spacex': 'SPACE:PRIVATE',
    'spotify': 'SPOT:NYSE', 'disney': 'DIS:NYSE', 'comcast': 'CMCSA:NASDAQ',
    'cisco': 'CSCO:NASDAQ', 'intel': 'INTC:NASDAQ', 'amd': 'AMD:NASDAQ',
    'qualcomm': 'QCOM:NASDAQ', 'broadcom': 'AVGO:NASDAQ', 'paypal': 'PYPL:NASDAQ',
    'block': 'SQ:NYSE', 'robinhood': 'HOOD:NASDAQ', 'coinbase': 'COIN:NASDAQ',
    'zoom': 'ZM:NASDAQ', 'snap': 'SNAP:NYSE', 'pinterest': 'PINS:NYSE',
    'spotify technology': 'SPOT:NYSE', 'snowflake': 'SNOW:NYSE',
    'palantir': 'PLTR:NYSE', 'crowdstrike': 'CRWD:NASDAQ', 'datadog': 'DDOG:NASDAQ',
    'mongodb': 'MDB:NASDAQ', 'twilio': 'TWLO:NYSE', 'dell': 'DELL:NYSE',
    'hp': 'HPQ:NYSE', 'ibm': 'IBM:NYSE', 'oracle': 'ORCL:NYSE',
    'sales force': 'CRM:NYSE', 'servicenow': 'NOW:NYSE',
    // Indian stocks
    'bharat petroleum': 'BPCL:NSE', 'bpcl': 'BPCL:NSE',
    'hindustan petroleum': 'HINDPETRO:NSE', 'hindpetro': 'HINDPETRO:NSE',
    'oil and natural gas': 'ONGC:NSE', 'ongc': 'ONGC:NSE',
    'coal india': 'COALINDIA:NSE', 'titan': 'TITAN:NSE',
    'asian paint': 'ASIANPAINT:NSE', 'bajaj auto': 'BAJAJ-AUTO:NSE',
    'hero motocorp': 'HEROMOTOCO:NSE', 'maruti': 'MARUTI:NSE',
    'sun pharma': 'SUNPHARMA:NSE', 'dr reddy': 'DRREDDY:NSE',
    'cipla': 'CIPLA:NSE', 'divi lab': 'DIVISLAB:NSE',
    'grasim': 'GRASIM:NSE', 'ultratech': 'ULTRACEMCO:NSE',
    'tata steel': 'TATASTEEL:NSE', 'vedanta': 'VEDL:NSE',
    'adani ports': 'ADANIPORTS:NSE', 'adani enterprise': 'ADANIENT:NSE',
    'tata consultancy': 'TCS:NSE', 'tcs': 'TCS:NSE',
    'hcl tech': 'HCLTECH:NSE', 'tech mahindra': 'TECHM:NSE',
    'britannia': 'BRITANNIA:NSE', 'nestle india': 'NESTLEIND:NSE',
    'colgate': 'COLPAL:NSE', 'godrej': 'GODREJCP:NSE',
    'dabur': 'DABUR:NSE', 'marico': 'MARICO:NSE',
    'bajaj finance': 'BAJFINANCE:NSE', 'bajaj finserv': 'BAJAJFINSV:NSE',
    'shriram finance': 'SHRIRAMFIN:NSE', 'muthoot finance': 'MUTHOOTFIN:NSE',
    'jio financial': 'JIOFIN:NSE', 'power finance': 'PFC:NSE',
    'rec': 'RECLTD:NSE', 'life insurance': 'LICI:NSE',
    'state bank': 'SBIN:NSE', 'punjab national': 'PNB:NSE',
    'bank of baroda': 'BANKBARODA:NSE', 'canara bank': 'CANBK:NSE',
  }

  const CRYPTO_MAP: Record<string, string> = {
    'bitcoin': 'bitcoin', 'btc': 'bitcoin', 'ethereum': 'ethereum', 'eth': 'ethereum',
    'solana': 'solana', 'sol': 'solana', 'cardano': 'cardano', 'ada': 'cardano',
    'dogecoin': 'dogecoin', 'doge': 'dogecoin', 'ripple': 'ripple', 'xrp': 'ripple',
    'polkadot': 'polkadot', 'dot': 'polkadot', 'avalanche': 'avalanche-2',
    'chainlink': 'chainlink', 'link': 'chainlink', 'polygon': 'matic-network',
    'litecoin': 'litecoin', 'ltc': 'litecoin',
    'bit coin': 'bitcoin', 'ether eum': 'ethereum', 'sol ana': 'solana',
    'card ano': 'cardano', 'doge coin': 'dogecoin', 'poly gon': 'matic-network',
  }

  const detectStock = (msg: string): string | null => {
    const lower = msg.toLowerCase()
    const tickerMatch = msg.match(/\b([A-Z]{2,6}(?:\.[A-Z]{1,4})?)\b/g)
    if (tickerMatch) {
      for (const t of tickerMatch) {
        if (['NYSE', 'NASDAQ', 'NSE', 'BSE', 'LSE', 'TSE'].includes(t)) continue
        return `${t}:NASDAQ`
      }
    }
    for (const [name, ticker] of Object.entries(STOCK_MAP)) {
      if (lower.includes(name)) return ticker
    }
    return null
  }

  const looksLikeStockQuery = (msg: string): boolean => {
    const lower = msg.toLowerCase()
    const stockKeywords = /\b(stock|share|shares|equity|invest|buy|sell|trade|price|market cap|pe ratio|eps|dividend|ticker|nasdaq|nyse|bse|nse|lse)\b/i
    const companyPattern = /\b(analysis|compare|vs|versus|what about|tell me about|how is|how's)\b/i
    return stockKeywords.test(lower) || companyPattern.test(lower)
  }

  const resolveUnknownStock = async (msg: string): Promise<string | null> => {
    const lower = msg.toLowerCase()
    if (lower.match(/\b(crypto|bitcoin|ethereum|defi|nft|web3)\b/)) return null
    // Match company name after "about/for/of/is/with/vs/the" — case insensitive, 3-30 chars
    const companyMatch = msg.match(/(?:about|for|of|is|with|vs|versus|the|analyze|analyse|analyze|review)\s+(?:the\s+)?([a-zA-Z][a-zA-Z\s]{2,30})/i)
    if (!companyMatch) return null
    let companyName = companyMatch[1].trim()
    // Remove trailing words that are likely not part of company name
    companyName = companyName.replace(/\s+(stock|stocks|share|shares|fully|analysis|today|price|now|company|ltd|limited|plc|inc|corp)$/i, '').trim()
    if (companyName.length < 3) return null
    try {
  const result = await webSearchTool.execute({ query: `${companyName} stock ticker symbol NSE BSE` })
      const parsed = JSON.parse(result)
      if (parsed.results && parsed.results.length > 0) {
        const allText = parsed.results.map((r: any) => `${r.title} ${r.snippet}`).join(' ')
        // Look for ticker patterns: BPCL, RELIANCE, etc.
        const tickerRegex = /\b([A-Z]{2,6})\b/g
        const tickers = allText.match(tickerRegex)
        if (tickers) {
          const skip = ['NYSE', 'NASDAQ', 'NSE', 'BSE', 'LSE', 'TSE', 'THE', 'AND', 'FOR', 'INC', 'LTD', 'CORP', 'ETF', 'LTC', 'HDFC', 'SBIN']
          for (const t of tickers) {
            if (!skip.includes(t) && t.length >= 2 && t.length <= 6) {
              // Determine exchange from context
              const exchange = allText.includes('NSE') || allText.includes('BSE') ? 'NSE' : 'NASDAQ'
              emit('init', `Resolved ${companyName} → ${t}`, 'Unknown stock detected, auto-fetching')
              return `${t}:${exchange}`
            }
          }
        }
      }
    } catch {}
    return null
  }

  const getExchangeHint = (ticker: string): string => {
    if (ticker.includes(':NSE') || ticker.includes(':BSE')) return 'NSE India'
    if (ticker.includes(':HKG')) return 'Hong Kong'
    if (ticker.includes(':KRX')) return 'Korea'
    if (ticker.includes(':NYSE')) return 'NYSE'
    return 'NASDAQ'
  }

  const verifyStockListing = async (companyName: string): Promise<{ listed: boolean; ticker?: string; exchange?: string; name?: string }> => {
    try {
  const result2_w = await webSearchTool.execute({ query: `"${companyName}" stock market listing exchange ticker symbol` })
  const parsed = JSON.parse(result2_w)
      if (parsed.results && parsed.results.length > 0) {
        const allText = parsed.results.slice(0, 3).map((r: any) => `${r.title} ${r.snippet}`).join(' ')
        
        // Check for listing indicators
        const listingIndicators = /\b(listed|trading|stock|share|exchange|NYSE|NASDAQ|NSE|BSE|LSE|TSE|HKEX|KRX)\b/i
        const isListed = listingIndicators.test(allText)
        
        // Extract ticker
        const tickerMatch = allText.match(/\b([A-Z]{2,6})\b/)
        const ticker = tickerMatch ? tickerMatch[1] : null
        
        // Detect exchange
        let exchange = 'NASDAQ'
        if (allText.includes('NSE') || allText.includes('BSE') || allText.includes('India')) exchange = 'NSE'
        else if (allText.includes('LSE') || allText.includes('London')) exchange = 'LSE'
        else if (allText.includes('NYSE')) exchange = 'NYSE'
        else if (allText.includes('NASDAQ')) exchange = 'NASDAQ'
        
        // Check for "not listed" or "delisted" indicators
        const notListed = /\b(not listed|delisted|private|no longer|ceased)\b/i.test(allText)
        
        if (notListed) {
          return { listed: false }
        }
        
        return {
          listed: isListed,
          ticker: ticker || undefined,
          exchange,
          name: companyName,
        }
      }
    } catch {}
    return { listed: false }
  }

const detectCrypto = (msg: string): string | null => {
  const lower = msg.toLowerCase()
  const normalized = lower.replace(/[\s-_]+/g, ' ').trim()
  for (const [name, id] of Object.entries(CRYPTO_MAP)) {
    if (normalized.includes(name) || lower.includes(name)) return id
  }
  const noSpace = lower.replace(/\s+/g, '')
  const cryptoNoSpace: Record<string, string> = {
    'bitcoin': 'bitcoin', 'ethereum': 'ethereum', 'solana': 'solana',
    'cardano': 'cardano', 'dogecoin': 'dogecoin', 'ripple': 'ripple',
    'polkadot': 'polkadot', 'avalanche': 'avalanche-2', 'chainlink': 'chainlink',
    'polygon': 'matic-network', 'litecoin': 'litecoin',
  }
  for (const [name, id] of Object.entries(cryptoNoSpace)) {
    if (noSpace.includes(name)) return id
  }
  if (lower.match(/\b(crypto|cryptocurrency|digital\s*asset|altcoin|defi|web3|blockchain)\b/)) {
    return 'crypto-market'
  }
  return null
}

const COMMODITY_MAP: Record<string, string> = {
  'gold': 'gold', 'silver': 'silver', 'platinum': 'platinum', 'palladium': 'palladium',
  'crude oil': 'crude-oil', 'crude': 'crude-oil', 'brent': 'brent', 'wti': 'wti',
  'natural gas': 'natural-gas', 'gas': 'natural-gas',
  'copper': 'copper', 'aluminum': 'aluminum', 'aluminium': 'aluminum', 'nickel': 'nickel',
  'zinc': 'zinc', 'iron ore': 'iron-ore', 'lithium': 'lithium', 'uranium': 'uranium',
  'wheat': 'wheat', 'corn': 'corn', 'soybean': 'soybean', 'soyabean': 'soybean',
  'cotton': 'cotton', 'coffee': 'coffee', 'sugar': 'sugar', 'cocoa': 'cocoa',
  'oil': 'crude-oil', 'petroleum': 'crude-oil', 'brant': 'brent',
}

const detectCommodity = (msg: string): string | null => {
  const lower = msg.toLowerCase()
  const normalized = lower.replace(/[\s-_]+/g, ' ').trim()
  for (const [name, id] of Object.entries(COMMODITY_MAP)) {
    if (normalized.includes(name) || lower.includes(name)) return id
  }
  const noSpace = lower.replace(/\s+/g, '')
  const commodityNoSpace: Record<string, string> = {
    'gold': 'gold', 'silver': 'silver', 'crudeoil': 'crude-oil', 'naturalgas': 'natural-gas',
    'copper': 'copper', 'oil': 'crude-oil',
  }
  for (const [name, id] of Object.entries(commodityNoSpace)) {
    if (noSpace.includes(name)) return id
  }
  if (lower.match(/\b(commodity|commodities|natural resource|natural resources|precious metal|base metal|crude|spot price)\b/)) {
    return 'commodity-market'
  }
  return null
}

const INDEX_MAP: Record<string, { google: string; yahoo: string; name: string }> = {
  'nifty 50': { google: 'NIFTY_50:INDEXNSE', yahoo: '^NSEI', name: 'NIFTY 50' },
  'nifty': { google: 'NIFTY_50:INDEXNSE', yahoo: '^NSEI', name: 'NIFTY 50' },
  'nifty bank': { google: 'NIFTY_BANK:INDEXNSE', yahoo: '^NSEBANK', name: 'NIFTY BANK' },
  'bank nifty': { google: 'NIFTY_BANK:INDEXNSE', yahoo: '^NSEBANK', name: 'NIFTY BANK' },
  'sensex': { google: 'SENSEX:INDEXBOM', yahoo: '^BSESN', name: 'SENSEX' },
  'finnifty': { google: 'FINNIFTY:INDEXNSE', yahoo: '^NIF50', name: 'FINNIFTY' },
  'nifty midcap': { google: 'NIFTY_MIDCAP_50:INDEXNSE', yahoo: '^NIFMDCP50', name: 'NIFTY MIDCAP 50' },
  'midcap': { google: 'NIFTY_MIDCAP_50:INDEXNSE', yahoo: '^NIFMDCP50', name: 'NIFTY MIDCAP 50' },
  'nifty smallcap': { google: 'NIFTY_SMALLCAP_50:INDEXNSE', yahoo: '^NIFSMCP50', name: 'NIFTY SMALLCAP 50' },
  'smallcap': { google: 'NIFTY_SMALLCAP_50:INDEXNSE', yahoo: '^NIFSMCP50', name: 'NIFTY SMALLCAP 50' },
}

const detectIndex = (msg: string): { google: string; yahoo: string; name: string } | null => {
  const lower = msg.toLowerCase()
  for (const [name, info] of Object.entries(INDEX_MAP)) {
    if (lower.includes(name)) return info
  }
  if (/\bnse:?\s*india\b/i.test(msg) || /\bindia\s*(indices?|nse)\b/i.test(msg)) return INDEX_MAP['nifty 50']
  if (/\bbse:?\s*india\b/i.test(msg)) return INDEX_MAP['sensex']
  return null
}

const CURRENT_YEAR = new Date().getFullYear()

function extractYearFromUrl(url: string): number | null {
  try {
    const u = new URL(url)
    const pathAndQuery = u.pathname + u.search
    const m = pathAndQuery.match(/(20\d{2})(?:[-/]|$)/g)
    if (!m || m.length === 0) return null
    const years = m.map(s => parseInt(s.replace(/[^0-9]/g, ''), 10)).filter(y => y >= 2000 && y <= 2100)
    return years.length > 0 ? Math.max(...years) : null
  } catch {
    return null
  }
}

function isSourceFresh(url: string): boolean {
  const year = extractYearFromUrl(url)
  if (year === null) return true
  return year >= CURRENT_YEAR
}

function stripStaleContent(content: string, cryptoMode: boolean): string {
  if (!content) return content

  if (cryptoMode) {
    const yearRegex = /\b(20[01]\d|2024)\b/g
    if (yearRegex.test(content)) {
      return content.replace(yearRegex, CURRENT_YEAR.toString())
    }
  }

  const stalePricePatterns = [
    /\$\d{1,3},?\d{3}\s*\(2024\)/g,
    /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},?\s*2024\b/gi,
    /\b2024-Q[1-4]\b/g,
  ]
  let cleaned = content
  for (const pat of stalePricePatterns) {
    cleaned = cleaned.replace(pat, '[Data unavailable — source outdated]')
  }

  return cleaned
}

  const cryptoId = detectCrypto(userMessage)
  const commodityId = detectCommodity(userMessage)
  const indexInfo = !cryptoId && !commodityId ? detectIndex(userMessage) : null
  const stockTicker = !cryptoId && !commodityId && !indexInfo ? detectStock(userMessage) : null
  let resolvedTicker = stockTicker
  if (indexInfo) {
    resolvedTicker = indexInfo.google
  }

  // If no ticker found, try to resolve unknown stocks
  if (!cryptoId && !commodityId && !stockTicker && looksLikeStockQuery(userMessage)) {
    emit('init', 'Detected potential stock query', 'Resolving ticker symbol...')
    resolvedTicker = await resolveUnknownStock(userMessage)
  }

  // If we found a company name but no ticker, verify if it's actually listed
  if (!cryptoId && !commodityId && !resolvedTicker && looksLikeStockQuery(userMessage)) {
    const companyMatch = userMessage.match(/(?:about|for|of|is|with|vs|versus|the|analyze|analyse|review)\s+(?:the\s+)?([a-zA-Z][a-zA-Z\s]{2,30})/i)
    if (companyMatch) {
      const companyName = companyMatch[1].trim().replace(/\s+(stock|stocks|share|shares|fully|analysis|today|price|now|company|ltd|limited|plc|inc|corp)$/i, '').trim()
      if (companyName.length >= 3) {
        emit('init', `Verifying ${companyName}...`, 'Checking if company is publicly listed')
        const verification = await verifyStockListing(companyName)
        
        if (verification.listed && verification.ticker) {
          resolvedTicker = `${verification.ticker}:${verification.exchange}`
          emit('init', `Verified: ${companyName} → ${verification.ticker}`, `Listed on ${verification.exchange}`)
        } else if (!verification.listed) {
          emit('error', `${companyName} may not be publicly listed`, 'The analysis will use available web data')
          // Continue anyway - the AI can still provide analysis based on web research
        }
      }
    }
  }

  if (resolvedTicker) {
    const exchange = getExchangeHint(resolvedTicker)
    const symbol = resolvedTicker.split(':')[0]
    const isIndian = resolvedTicker.includes(':NSE') || resolvedTicker.includes(':BSE')
    emit('init', `Detected stock: ${resolvedTicker}`, `Auto-fetching from Google Finance (${exchange})`)

    const urls = isIndian ? [
      `https://www.google.com/finance/quote/${resolvedTicker}`,
      `https://finance.yahoo.com/quote/${symbol}.NS/`,
      `https://www.google.com/finance/quote/${symbol}:NSE`,
    ] : [
      `https://www.google.com/finance/quote/${resolvedTicker}`,
      `https://finance.yahoo.com/quote/${symbol}/`,
    ]

    for (const gfUrl of urls) {
      try {
  const gfResult = await fetchPageTool.execute({ url: gfUrl })
        const parsed = JSON.parse(gfResult)
        if (parsed.kvPairs && parsed.kvPairs.length > 0) {
          const dataStr = parsed.kvPairs.join('\n')
          messages.splice(1, 0, {
            role: 'system',
            content: `PRE-FETCHED financial data for ${resolvedTicker} from ${new URL(gfUrl).hostname}:\n${dataStr}\n\nUse this data directly for Phase 1 and Phase 3 tables. Do NOT re-fetch the same stock.`,
          })
          if (parsed.url && parsed.title) {
            collectedSources.push({ url: parsed.url, title: parsed.title, excerpt: (parsed.excerpt || '').slice(0, 600) })
          }
          console.log(`[Zenith] Auto-fetch OK: ${gfUrl} — ${parsed.kvPairs.length} metrics`)
          break
        }
      } catch (err: any) {
        console.error(`[Zenith] Auto-fetch failed for ${gfUrl}:`, err.message)
      }
    }
  }

  if (cryptoId) {
    emit('init', `Detected crypto: ${cryptoId}`, 'Auto-fetching from CoinGecko')
    try {
      const md = cryptoId === 'crypto-market' ? null : await (async () => {
        const resp = await fetch(`https://api.coingecko.com/api/v3/coins/${cryptoId}?localization=false&tickers=false&community_data=false&developer_data=false`, {
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(10000),
        })
        if (!resp.ok) return null
        return (await resp.json() as any).market_data || null
      })()

      const today = new Date().toISOString().split('T')[0]

      if (cryptoId !== 'crypto-market' && md) {
        const f = (v: any, d = 2) => {
          if (v === undefined || v === null) return 'N/A'
          const n = typeof v === 'string' ? parseFloat(v) : v
          return isNaN(n) ? 'N/A' : n.toFixed(d)
        }
        const fi = (v: any) => {
          if (v === undefined || v === null) return 'N/A'
          const n = typeof v === 'string' ? parseFloat(v) : v
          return isNaN(n) ? 'N/A' : Math.round(n).toLocaleString('en-US')
        }

        const cgLines = [
          `COINGECKO_ROW | Metric | Value | Source`,
          `COINGECKO_ROW | Current Price | $${f(md.current_price?.usd)} | CoinGecko`,
          `COINGECKO_ROW | 24h Change | ${f(md.price_change_percentage_24h)}% | CoinGecko`,
          `COINGECKO_ROW | 7d Change | ${f(md.price_change_percentage_7d)}% | CoinGecko`,
          `COINGECKO_ROW | 30d Change | ${f(md.price_change_percentage_30d)}% | CoinGecko`,
          `COINGECKO_ROW | Market Cap | $${f(md.market_cap?.usd, 0)} | CoinGecko`,
          `COINGECKO_ROW | 24h Volume | $${f(md.total_volume?.usd, 0)} | CoinGecko`,
          `COINGECKO_ROW | ATH | $${f(md.ath?.usd)} | CoinGecko`,
          `COINGECKO_ROW | ATL | $${f(md.atl?.usd)} | CoinGecko`,
          `COINGECKO_ROW | Circulating Supply | ${fi(md.circulating_supply)} | CoinGecko`,
          `COINGECKO_ROW | Total Supply | ${fi(md.total_supply)} | CoinGecko`,
          `COINGECKO_ROW | Report Date | ${today} | CoinGecko`,
        ]

        messages.splice(1, 0, {
          role: 'system',
          content:
            `CRITICAL — CRYPTO FINANCIAL DATA TABLE. TODAY = ${today}.\n` +
            `These rows are AUTHORITATIVE. Use ONLY these values for Phase 1 and Phase 3.\n` +
            `STRICT RULES:\n` +
            `1. Read values from lines starting with "COINGECKO_ROW" ONLY.\n` +
            `2. Do NOT substitute any value from web search results or news sources.\n` +
            `3. Do NOT add or remove digits from values.\n` +
            `4. For crypto, Phase 3 shows ONLY: Market Cap, Circulating Supply, Report Date.\n` +
            `5. Never use a crypto source URL from 2024 or earlier.\n\n` +
            cgLines.join('\n'),
        })
        collectedSources.push({
          url: `https://www.coingecko.com/en/coins/${cryptoId}?date=${today}`,
          title: `CoinGecko - ${cryptoId} (live ${today})`,
          excerpt: `Price $${f(md.current_price?.usd)} | 24h ${f(md.price_change_percentage_24h)}% | MCap $${f(md.market_cap?.usd, 0)}`,
        })
      }

      if (cryptoId === 'crypto-market') {
        const resp2 = await fetch('https://api.coingecko.com/api/v3/global', {
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(10000),
        })
        if (resp2.ok) {
          const data2 = await resp2.json() as any
          const g = data2?.data || {}
          const today2 = new Date().toISOString().split('T')[0]
          const fmtNum2 = (v: any) => {
            if (v === undefined || v === null) return 'N/A'
            const n = typeof v === 'string' ? parseFloat(v) : v
            return isNaN(n) ? 'N/A' : '$' + Math.round(n).toLocaleString('en-US')
          }
          const gLines = [
            `COINGECKO_ROW | Metric | Value`,
            `COINGECKO_ROW | Total Market Cap | ${fmtNum2(g.total_market_cap?.usd)}`,
            `COINGECKO_ROW | 24h Total Volume | ${fmtNum2(g.total_volume?.usd)}`,
            `COINGECKO_ROW | BTC Dominance | ${g.market_cap_percentage?.btc ? g.market_cap_percentage.btc.toFixed(1) + '%' : 'N/A'}`,
            `COINGECKO_ROW | ETH Dominance | ${g.market_cap_percentage?.eth ? g.market_cap_percentage.eth.toFixed(1) + '%' : 'N/A'}`,
            `COINGECKO_ROW | Active Cryptos | ${g.active_cryptocurrencies ?? 'N/A'}`,
            `COINGECKO_ROW | Report Date | ${today2}`,
          ].join('\n')
          messages.splice(1, 0, {
            role: 'system',
            content:
              `CRITICAL — CRYPTO MARKET GLOBAL DATA. TODAY = ${today2}. Use ONLY this data.\n\n${gLines}`,
          })
          collectedSources.push({
            url: 'https://www.coingecko.com/en/global',
            title: 'CoinGecko Global Stats (live)',
            excerpt: `MCap ${fmtNum2(g.total_market_cap?.usd)} | BTC dom ${g.market_cap_percentage?.btc?.toFixed(1)}%`,
          })
        }
      }
    } catch (err: any) {
      console.error('[Zenith] CoinGecko fetch failed:', err.message)
    }
  }

  const allTools = getToolDefinitions()
  const tools = (cryptoId || indexInfo)
    ? allTools.filter((t: any) => t.function?.name !== 'simulate_stock' && t.function?.name !== 'create_chart')
    : allTools
  if (cryptoId) {
    emit('init', 'Crypto analysis mode', 'Skipping simulation & chart tools for volatility reasons')
  }
  if (indexInfo) {
    emit('init', `Index analysis mode: ${indexInfo.name}`, 'Using index-appropriate metrics (no company financials)')
  }
  let finalContent = ''
  let response: ChatResponse | undefined
  let phase: 'price' | 'sentiment' | 'financials' | 'synthesize' = 'price'
  const phases: ('price' | 'sentiment' | 'financials' | 'synthesize')[] = ['price', 'sentiment', 'financials', 'synthesize']
  let phaseIndex = 0

  // Filter phases based on intent
  const activePhases = responseConfig.phases.length > 0
    ? phases.filter(p => responseConfig.phases.includes(p))
    : phases

  emit('init', 'Researching your question...', `Intent: ${intent.type} (${Math.round(intent.confidence * 100)}% confidence)`)

  try {
    while (phaseIndex < activePhases.length) {
      phase = activePhases[phaseIndex]

      const phaseLabels: Record<string, { message: string; detail: string }> = {
        price: { message: 'Fetching current market price…', detail: 'Live price + quote data' },
        sentiment: { message: 'Gathering news & market sentiment…', detail: 'Recent headlines + mood' },
        financials: { message: 'Analyzing financial reports & metrics…', detail: 'Quarterly results, ratios' },
        synthesize: { message: 'Synthesizing final answer…', detail: 'Tables, score, recommendation' },
      }
      const pl = phaseLabels[phase]
      emit(phase, pl.message, pl.detail)

      let round = 0
      let phaseDone = false

      while (round < 3 && !phaseDone) {
        round++
        try {
          const callParams: any = {
            model,
            messages,
            temperature: 0.3,
            maxTokens: phase === 'synthesize' ? responseConfig.maxTokens : Math.min(1024, responseConfig.maxTokens),
            tools,
          }
          if (tools && tools.length > 0) {
            callParams.tool_choice = 'auto'
          }
          response = await provider.chatComplete(callParams, apiKey)
        } catch (err: any) {
          throw new Error(`LLM call failed (phase ${phase}): ${err.message}`)
        }

        if (response.toolCalls && response.toolCalls.length > 0) {
          messages.push({ role: 'assistant', content: response.content || '', tool_calls: response.toolCalls })

          for (const toolCall of response.toolCalls) {
            const tool = getToolByName(toolCall.function.name)
            if (!tool) continue

            emit(phase, `Using tool: ${toolCall.function.name}`, toolCall.function.arguments?.toString().slice(0, 120))

            let args: Record<string, unknown> = {}
            try { args = JSON.parse(toolCall.function.arguments) } catch { args = {} }

            let result: string
            try {
              result = await tool.execute(args)
            } catch (err: any) {
              result = JSON.stringify({ error: err.message })
            }

            allToolCalls.push({ name: toolCall.function.name, arguments: args, result: result.substring(0, 300) })

            try {
              insertAudit({ event_type: 'tool_call', conversation_id: conversationId, tool_name: toolCall.function.name, input_summary: JSON.stringify(args).substring(0, 300), output_summary: result.substring(0, 300) })
            } catch {}

  if (toolCall.function.name === 'web_search') {
    try {
      const parsed = JSON.parse(result)
      if (parsed.results) {
        for (const r of (parsed.results as any[]).slice(0, 5)) {
          if (!isSourceFresh(r.url)) {
            console.log(`[Zenith] Blocking stale source (URL year < ${CURRENT_YEAR}): ${r.url}`)
            continue
          }
          if (collectedSources.length >= MAX_SOURCES) break
          const snip = (r.snippet || r.title || '').slice(0, MAX_SNIPPET_CHARS)
          collectedSources.push({ url: r.url, title: r.title, excerpt: snip })
        }
        if (collectedSources.length === 0 && (parsed.results as any[]).length > 0) {
          emit('init', 'Re-fetching — all sources were outdated', 'Retrying with today\'s date in query')
        }
      }
    } catch {}
  }

            if (toolCall.function.name === 'fetch_page') {
              try {
                const parsed = JSON.parse(result)
                if (parsed.url && parsed.title) {
                  if (collectedSources.length >= MAX_SOURCES) {
                    const existing = collectedSources.find(s => s.url === parsed.url)
                    if (existing) {
                      existing.excerpt = (parsed.excerpt || '').slice(0, MAX_SNIPPET_CHARS)
                      existing.title = parsed.title
                    }
                  } else {
                    collectedSources.push({ url: parsed.url, title: parsed.title, excerpt: (parsed.excerpt || '').slice(0, MAX_SNIPPET_CHARS) })
                  }
                }
              } catch {}
            }

            if (response.content) {
              emit(phase, response.content.slice(0, 200))
            }

            messages.push({
              role: 'tool',
              content: result.substring(0, MAX_TOOL_RESULT_CHARS),
              tool_call_id: toolCall.id,
            })
          }
        } else {
          if (response.content && response.content.trim().length > 20) {
            phaseDone = true
          } else {
            phaseDone = true
          }
        }
      }

      phaseIndex++
    }
  } catch (err: any) {
    emit('error', err.message)
    finalContent = `Research pipeline failed: ${err.message}`
  }

  // ── NA CLEANUP AGENT: Fill missing metrics ──
  if (finalContent && finalContent.includes('N/A') && !commodityId) {
    // Cheap, deterministic first pass: derive computable N/A cells from other reported values
    try {
      const fill = deterministicFill(finalContent)
      if (fill.filled > 0) {
        finalContent = fill.report
        for (const note of fill.notes) emit('synthesize', note)
      }
    } catch {}

    emit('synthesize', 'Filling missing data gaps...', 'NA cleanup agent searching for N/A values')
    try {
      const naPattern = /\|\s*([^|]*?)\s*\|\s*N\/A\s*\|/gi
      const naMatches = Array.from(finalContent.matchAll(naPattern))
      if (naMatches.length > 0 && naMatches.length <= 8) {
        const fillMessages: ChatMessage[] = [
          ...messages.filter(m => m.role !== 'system').slice(-10),
          {
            role: 'user',
            content: `The report below has N/A values that need to be fixed. Follow these rules:
1. For metric values (Price, P/E, EPS, Market Cap, etc.) that are N/A: use web_search to find the real value and replace N/A.
2. For "vs Prior Period" column that shows N/A: replace with "—" (em dash) since prior period data may not be available. Do NOT search for this — just use "—".
3. Return the COMPLETE updated report.

REPORT:\n${finalContent}`,
          },
        ]
        const fillResult = await provider.chatComplete({
          model,
          messages: fillMessages,
          temperature: 0.2,
          maxTokens: 4096,
          tools,
          tool_choice: 'auto',
        }, apiKey)

        if (fillResult.content && fillResult.content.trim().length > 100) {
          const filled = fillResult.content.trim()
          const originalNACount = (finalContent.match(/\bN\/A\b/g) || []).length
          const filledNACount = (filled.match(/\bN\/A\b/g) || []).length
          if (filledNACount < originalNACount) {
            finalContent = filled.substring(0, FINAL_ANSWER_MAX)
            emit('synthesize', `Filled ${originalNACount - filledNACount} missing metrics`, 'NA cleanup complete')
          }
        }
      }
    } catch (err: any) {
      console.error('[Zenith] NA cleanup failed:', err.message)
    }
  }

  // Final synthesis
  try {
    emit('synthesize', 'Generating final structured answer…', 'Combining all gathered data')

    const sysWithHint: ChatMessage = {
      role: 'system',
      content: systemContent +
        '\n\nREMINDER: Each data section MUST include a markdown pipe-table. Final answer under 4 KB. Word-for-word no 2024-only phrases unless they are real dates in a table.',
    }

    final: {
  const userPrompt: ChatMessage = {
    role: 'user',
    content: `Based on all the research above, write the COMPLETE final answer for the user's original question:\n"${userMessage}"\n\n${
      commodityId
        ? `CRITICAL COMMODITY / NATURAL RESOURCE FORMAT RULES:\n1. Start with ### Phase 1 — Current Price (table using ONLY commodity metrics: Current Price, Unit, Day Change, 52W High, 52W Low, Volume, Exchange). No company financials.\n2. Then ### Phase 2 — Market Sentiment (table + 3-bullet summary).\n3. Then ### Phase 3 — Commodity Snapshot (table with ONLY commodity-relevant metrics: Unit, Exchange, Contract Size, Open Interest, Recent Trend, Supply/Demand Bias, Inventory/Stockpile Level). Do NOT show P/E, EPS, Market Cap, Beta, Revenue, ROE — these do not exist for commodities. Use "—" for unavailable rows.\n4. Then ### Phase 4 — Analysis & Verdict (include the chart from create_chart, the simulation projection table, risk assessment, and a BUY/SELL/HOLD verdict — commodities are tradable).\n5. Then ### Sources with fresh URLs only.\nDo NOT add any company financial ratios. Do NOT leave P/E/EPS/Market Cap/Beta rows filled with N/A — omit them entirely or use "—".`
        : cryptoId
        ? `CRITICAL CRYPTO FORMAT RULES:\n1. Start with ### Phase 1 — Current Price (table using ONLY COINGECKO_ROW values)\n2. Then ### Phase 2 — Market Sentiment (table + 3-bullet summary)\n3. Then ### Phase 3 — Key Financial Metrics (table with ONLY Market Cap, Circulating Supply, Report Date from COINGECKO_ROW)\n4. Then ### 📋 Market Summary — Provide a clear, structured read of the CoinGecko data using these sub-points: Price Position (current vs ATH/ATL), Momentum (24h/7d/30d direction), Volume context, Macro Backdrop (bullish/bearish drivers from headlines), Key Levels (nearest support/resistance), and neutral Outlook. No advice, no verdict.\n5. Then ### Sources with fresh URLs only.\nDo NOT add P/E, EPS, Revenue, Beta, ROE, or any stock metrics. Do NOT use values from web search results. Do NOT skip the Market Summary section.`
        : indexInfo
        ? `CRITICAL INDEX FORMAT RULES (${indexInfo.name}):\n1. Start with ### Phase 1 — Current Price (table using ONLY index metrics: Index Value, Day Change, 52W High, 52W Low, P/E (TTM), Dividend Yield, Volume, Advances/Declines, India VIX). Do NOT show company financials (EPS, Revenue, Net Profit, ROE, company Beta).\n2. Then ### Phase 2 — Market Sentiment (table + 3-bullet summary).\n3. Then ### Phase 3 — Index Breadth & Composition (table with ONLY index-relevant metrics: Top Gaining Constituents, Top Losing Constituents, Sector Breadth, Volatility/India VIX, Recent Trend). Do NOT show P/E/EPS/Market Cap/Beta/Revenue/ROE company rows. Use "—" for unavailable rows.\n4. Then ### Phase 4 — Analysis & Market Bias: give a directional MARKET BIAS (🟢 Bullish / 🟡 Neutral / 🔴 Bearish) — NOT a BUY/SELL/HOLD on the index spot. Include key support/resistance levels, risk assessment, and 2-3 risk bullets.\n5. Then ### Sources with fresh URLs only.\nClose with the index educational disclaimer.`
        : `Use the rigid 4-phase table format from your system instructions. Do not say "I searched" — just show the tables and analysis directly.`
    }`,
  }

      const finalMessages: ChatMessage[] = [
        sysWithHint,
        ...messages.filter(m => m.role !== 'system').slice(-20),
        userPrompt,
      ]

      const synthBody: any = {
        model,
        messages: finalMessages,
        temperature: 0.3,
        maxTokens: responseConfig.maxTokens,
      }
      if ((tools || []).length > 0) synthBody.tools = tools
      if ((tools || []).length > 0) synthBody.tool_choice = 'auto'

      const synth = await provider.chatComplete(synthBody, apiKey)

      if (synth.content && synth.content.trim().length > 20) {
        finalContent = synth.content.trim().substring(0, FINAL_ANSWER_MAX)
        emit('done', 'Analysis complete', '4-phase report generated')
        break final
      }
    }

    if (!finalContent) {
      finalContent = response?.content || 'Analysis pipeline ran but produced no output. Please try rephrasing your question.'
      emit('done', 'Analysis complete', 'Partial output')
    }
  } catch (err: any) {
    if (!finalContent) {
      finalContent = `Analysis pipeline failed during synthesis: ${err.message}`
      emit('error', err.message)
    }
  }

  // ── DATA VERIFICATION AGENT ──
  let verification: OrchestratorResult['verification']
  if (finalContent && !finalContent.includes('failed') && !finalContent.includes('error')) {
    emit('verify', 'Verifying data accuracy...', 'Cross-checking claims with live sources')
    try {
      const ticker = resolvedTicker?.split(':')[0] || cryptoId || intent.tickers[0] || 'UNKNOWN'
      const { verifiedReport, verification: verResult } = await verifyReport(
        finalContent,
        ticker,
        provider,
        apiKey,
        model,
        (msg) => emit('verify', msg)
      )
      finalContent = verifiedReport
      verification = { badge: verResult.badge, confidence: verResult.confidence }
      emit('verify', `Data verification complete`, verResult.badge)
    } catch (err: any) {
      console.error('[Zenith] Verification failed:', err.message)
      verification = { badge: '⚠️ Partially Verified', confidence: 50 }
    }
  }

  const hasPreFetch = messages.some(m => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('PRE-FETCHED'))
  
  // Check if final content has placeholder/empty data (indicating data unavailability)
  const hasPlaceholderData = !!(
    finalContent &&
    (finalContent.includes('—') ||
      finalContent.includes('Data Unavailable') ||
      finalContent.includes('unable to provide') ||
      finalContent.includes('template'))
  )
  
  const confidence = calculateConfidence(collectedSources, allToolCalls, hasPreFetch, hasPlaceholderData)

  if (onChunk && finalContent) onChunk(finalContent)

// ── FRESHNESS GATE: strip stale year-2024 content from crypto answers ──
if (cryptoId && finalContent) {
  const urlRegex = /\[(\d+)\]\s*(https?:\/\/[^\s)]+)/g
  const sourceMatches = Array.from(finalContent.matchAll(urlRegex))
  const staleUrls = sourceMatches.filter(m => !isSourceFresh(m[2])).map(m => m[2])

  if (staleUrls.length > 0) {
    console.warn(`[Zenith] Freshness gate: blocking ${staleUrls.length} stale source(s) from crypto output`)
    for (const badUrl of staleUrls) {
      finalContent = finalContent.replace(
        new RegExp(`\\[\\d+\\]\\s*\\(?${badUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)?`, 'g'),
        `[source removed — outdated]`
      )
      collectedSources = collectedSources.filter(s => s.url !== badUrl)
    }
  }

  const hasOldYearContent = /\b2024\b|\b2023\b|\b2022\b|\b2021\b|\b2020\b/.test(finalContent)
  const has2025Content = /\b2025\b/.test(finalContent)

  if (hasOldYearContent && !has2025Content) {
    const freshnessWarning = `\n\n⚠️ **Data Freshness Notice**: Some information sources returned older results. The current price (${
      new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    }) and 24h/7d/30d change metrics shown above are from CoinGecko (live API). News and sentiment sections may reflect recent market conditions. Always verify with current market data before making decisions.\n\n`
    if (!finalContent.includes('Data Freshness Notice')) {
      finalContent = finalContent.replace('### Confidence:', freshnessWarning + '### Confidence:')
    }
  }

  finalContent = stripStaleContent(finalContent, true)
}

  // Save to memory with recommendation tracking
  try {
    await writeMemory(userMessage, finalContent, collectedSources.map(s => s.url), confidence, conversationId, {
      ticker: resolvedTicker?.split(':')[0] || cryptoId || intent.tickers[0] || undefined,
      intentType: intent.type,
      embedding: queryEmbedding || undefined,
    })
    insertAudit({ event_type: 'full_analysis', conversation_id: conversationId, input_summary: userMessage, output_summary: finalContent.substring(0, 200), confidence })
  } catch {}

  return {
    content: finalContent,
    sources: collectedSources,
    toolCalls: allToolCalls,
    confidence,
    verification,
  }
}

function calculateConfidence(
  sources: { url: string; title: string; excerpt: string }[],
  toolCalls: { name: string; arguments: Record<string, unknown>; result: string }[],
  hasPreFetch: boolean,
  hasPlaceholderData: boolean = false
): number {
  let score = 0.35
  if (hasPreFetch) score += 0.2
  const searchCalls = toolCalls.filter(t => t.name === 'web_search').length
  const fetchCalls = toolCalls.filter(t => t.name === 'fetch_page').length
  if (searchCalls > 0) score += 0.1
  if (fetchCalls > 0) score += 0.15
  if (sources.length >= 2) score += 0.05
  if (sources.length >= 4) score += 0.1
  const domains = new Set(sources.map(s => { try { return new URL(s.url).hostname } catch { return '' } }).filter(Boolean))
  if (domains.size >= 2) score += 0.1
  
  // Reduce confidence if data is unavailable/placeholder
  if (hasPlaceholderData) {
    score = Math.max(score - 0.3, 0.1)
  }
  
  return Math.min(Math.round(score * 100), 95)
}
