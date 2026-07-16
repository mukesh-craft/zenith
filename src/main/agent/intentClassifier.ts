export type IntentType = 
  | 'simple_question'    // "What is P/E ratio?"
  | 'quick_lookup'       // "Apple stock price"
  | 'full_analysis'      // "Analyze Tesla"
  | 'comparison'         // "Compare X vs Y"
  | 'news_event'         // "Why is Netflix down?"
  | 'education'          // "Explain how dividends work"
  | 'portfolio'          // "How should I allocate my portfolio?"
  | 'crypto'             // "Analyze Bitcoin"
  | 'index'              // "Analyze NIFTY 50" / "NSE India indices"
  | 'unknown'            // Default to full analysis

export interface IntentResult {
  type: IntentType
  confidence: number
  tickers: string[]
  keywords: string[]
}

const SIMPLE_PATTERNS = [
  /what\s+(is|are|does|do)\s+/i,
  /how\s+(does|do|is|are)\s+/i,
  /explain\s+/i,
  /define\s+/i,
  /meaning\s+of\s+/i,
  /difference\s+between\s+/i,
]

const LOOKUP_PATTERNS = [
  /stock\s+price/i,
  /current\s+price/i,
  /share\s+price/i,
  /trading\s+at/i,
  /price\s+today/i,
  /how\s+(much|many)\s+(is|are)\s+/i,
]

const COMPARISON_PATTERNS = [
  /compare\s+/i,
  /vs\.?\s+/i,
  /versus\s+/i,
  /better\s+(investment|stock|option)/i,
  /which\s+(is|should)\s+/i,
  /\bvs\b/i,
]

const NEWS_PATTERNS = [
  /why\s+(is|are|did|has|was|were)\s+/i,
  /what\s+happened\s+/i,
  /news\s+(about|on|for)/i,
  /latest\s+(news|update)/i,
  /reason\s+(for|behind)/i,
]

const EDUCATION_PATTERNS = [
  /explain\s+(how|what|why)/i,
  /teach\s+me/i,
  /learn\s+about/i,
  /tutorial/i,
  /guide\s+(to|for)/i,
  /basics\s+of/i,
  /beginner/i,
]

const PORTFOLIO_PATTERNS = [
  /portfolio\s+(allocation|mix|strategy)/i,
  /how\s+(much|should)\s+.*\s+invest/i,
  /diversif/i,
  /allocation/i,
  /rebalance/i,
]

const ANALYSIS_PATTERNS = [
  /analyz?e?\s+/i,
  /full\s+analysis/i,
  /deep\s+dive/i,
  /comprehensive\s+(analysis|review)/i,
  /tell\s+me\s+about/i,
  /how\s+(is|are|was|were)\s+.*\s+(doing|performing)/i,
  /what\s+do\s+you\s+think\s+about/i,
]

const INDEX_PATTERNS = [
  /nifty/i,
  /sensex/i,
  /finnifty/i,
  /midcap/i,
  /smallcap/i,
  /nse:?\s*india/i,
  /bse:?\s*india/i,
  /\bindices\b/i,
  /sector\s*index/i,
  /market\s*index/i,
]

function extractTickers(msg: string): string[] {
  const tickers: string[] = []
  // Match all caps ticker symbols (2-6 letters)
  const tickerMatches = msg.match(/\b([A-Z]{2,6})\b/g)
  if (tickerMatches) {
    const skip = ['NYSE', 'NASDAQ', 'NSE', 'BSE', 'LSE', 'TSE', 'THE', 'AND', 'FOR', 'INC', 'LTD', 'CORP', 'ETF']
    for (const t of tickerMatches) {
      if (!skip.includes(t)) tickers.push(t)
    }
  }
  return Array.from(new Set(tickers))
}

function extractKeywords(msg: string): string[] {
  const stopWords = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'shall', 'can', 'need', 'dare', 'ought', 'used', 'to', 'of', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as', 'into', 'through', 'during', 'before', 'after', 'above', 'below', 'between', 'out', 'off', 'over', 'under', 'again', 'further', 'then', 'once', 'here', 'there', 'when', 'where', 'why', 'how', 'all', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'just', 'because', 'but', 'and', 'or', 'if', 'while', 'about', 'up', 'down', 'its', 'it', 'i', 'me', 'my', 'we', 'our', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'they', 'them', 'their', 'what', 'which', 'who', 'whom', 'this', 'that', 'these', 'those'])
  
  return msg
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopWords.has(w))
    .slice(0, 10)
}

export function classifyIntent(userMessage: string): IntentResult {
  const msg = userMessage.trim()
  const tickers = extractTickers(msg)
  const keywords = extractKeywords(msg)

  // Check each pattern set
  for (const pattern of SIMPLE_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'simple_question', confidence: 0.85, tickers, keywords }
    }
  }

  for (const pattern of EDUCATION_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'education', confidence: 0.8, tickers, keywords }
    }
  }

  for (const pattern of COMPARISON_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'comparison', confidence: 0.9, tickers, keywords }
    }
  }

  for (const pattern of NEWS_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'news_event', confidence: 0.85, tickers, keywords }
    }
  }

  for (const pattern of LOOKUP_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'quick_lookup', confidence: 0.8, tickers, keywords }
    }
  }

  for (const pattern of PORTFOLIO_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'portfolio', confidence: 0.8, tickers, keywords }
    }
  }

  for (const pattern of ANALYSIS_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'full_analysis', confidence: 0.85, tickers, keywords }
    }
  }

  // Check for market index (NIFTY, SENSEX, sector indices, NSE/BSE India)
  for (const pattern of INDEX_PATTERNS) {
    if (pattern.test(msg)) {
      return { type: 'index', confidence: 0.85, tickers, keywords }
    }
  }

  // Check for crypto keywords
  if (/\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|cryptocurrency|defi|nft|web3|blockchain)\b/i.test(msg)) {
    return { type: 'crypto', confidence: 0.85, tickers, keywords }
  }

  // If tickers found, it's likely an analysis request
  if (tickers.length > 0) {
    return { type: 'full_analysis', confidence: 0.75, tickers, keywords }
  }

  // Default to full analysis
  return { type: 'full_analysis', confidence: 0.5, tickers, keywords }
}

export function shouldRunFullPipeline(intent: IntentType): boolean {
  return ['full_analysis', 'comparison', 'crypto', 'portfolio', 'index'].includes(intent)
}

export function getResponseConfig(intent: IntentType) {
  switch (intent) {
    case 'simple_question':
      return { maxTokens: 500, phases: [], skipPipeline: true, temperature: 0.3 }
    case 'education':
      return { maxTokens: 800, phases: [], skipPipeline: true, temperature: 0.4 }
    case 'quick_lookup':
      return { maxTokens: 1000, phases: ['price'], skipPipeline: false, temperature: 0.3 }
    case 'news_event':
      return { maxTokens: 1500, phases: ['price', 'sentiment'], skipPipeline: false, temperature: 0.3 }
    case 'comparison':
      return { maxTokens: 3000, phases: ['price', 'sentiment', 'financials', 'synthesize'], skipPipeline: false, temperature: 0.3 }
    case 'portfolio':
      return { maxTokens: 2500, phases: ['price', 'financials', 'synthesize'], skipPipeline: false, temperature: 0.3 }
    case 'full_analysis':
    case 'crypto':
    case 'index':
    default:
      return { maxTokens: 4096, phases: ['price', 'sentiment', 'financials', 'synthesize'], skipPipeline: false, temperature: 0.3 }
  }
}
