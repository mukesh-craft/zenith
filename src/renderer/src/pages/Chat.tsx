import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useChatStore } from '@/state/useChatStore'
import { isFreeModel, modelMatches } from '@/utils/modelSearch'
import { RenderMessage, openUrlInZenithBrowser } from '@/utils/renderMessage'
import { cleanChatText } from '@/utils/chatText'

const PHASE_LABELS: Record<string, { text: string; icon: string; color: string }> = {
  init: { text: 'Initializing…', icon: 'rocket_launch', color: 'text-accent' },
  intent: { text: 'Understanding your question…', icon: 'psychology', color: 'text-accent' },
  price: { text: 'Fetching live market data…', icon: 'payments', color: 'text-accent' },
  sentiment: { text: 'Scanning news & sentiment…', icon: 'newspaper', color: 'text-fog' },
  financials: { text: 'Analyzing financials…', icon: 'analytics', color: 'text-ash' },
  synthesize: { text: 'Generating report…', icon: 'auto_awesome', color: 'text-accent' },
  verify: { text: 'Verifying data accuracy…', icon: 'verified', color: 'text-gain' },
  done: { text: 'Analysis complete', icon: 'check_circle', color: 'text-gain' },
  error: { text: 'Encountered an issue', icon: 'error', color: 'text-loss' },
  researcher: { text: 'Researching markets & news…', icon: 'search', color: 'text-accent' },
  quant: { text: 'Backtesting & modeling…', icon: 'insights', color: 'text-accent' },
  risk: { text: 'Stress-testing & benchmarking…', icon: 'shield', color: 'text-accent' },
  swarm: { text: 'Coordinating swarm…', icon: 'hub', color: 'text-accent' },
  synthesizer: { text: 'Synthesizing answer…', icon: 'auto_awesome', color: 'text-accent' },
  thinking: { text: 'Thinking…', icon: 'psychology', color: 'text-accent' },
  tool: { text: 'Using tools…', icon: 'build', color: 'text-accent' },
}


function formatTime(d: Date): string {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function sessionGroupLabel(d: Date): string {
  const now = new Date()
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000)
  if (diffDays <= 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  if (diffDays <= 7) return 'Previous 7 days'
  return 'Older'
}

function sessionWhen(d: Date): string {
  const label = sessionGroupLabel(d)
  if (label === 'Today') return formatTime(d)
  if (label === 'Yesterday') return 'Yesterday'
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

const SLASH_COMMANDS = [
  { id: 'provider', label: '/provider', description: 'Switch provider & model' },
  { id: 'model', label: '/model', description: 'Choose model for current provider' },
  { id: 'new', label: '/new', description: 'Start a new chat' },
  { id: 'clear', label: '/clear', description: 'Clear this conversation' },
  { id: 'export', label: '/export', description: 'Export this chat as a JSON file' },
  { id: 'copy', label: '/copy', description: 'Copy the last answer' },
  { id: 'stop', label: '/stop', description: 'Stop the current answer' },
  { id: 'browser', label: '/browser', description: 'Show or hide the AI browser window' },
  { id: 'attach', label: '/attach', description: 'Attach a CSV, JSON or text file' },
]

const TOOL_LABELS: Record<string, string> = {
  market_quote: 'Market quote',
  market_chart: 'Price history',
  research_symbol: 'Research',
  web_search: 'Web search',
  fetch_page: 'Fetched page',
  get_news: 'News',
  stock_news: 'News',
  get_ratios: 'Fundamentals',
  social_sentiment: 'Social sentiment',
  extract_table: 'Extracted tables',
  create_chart: 'Created chart',
  calculate: 'Calculated',
  simulate_stock: 'Monte Carlo simulation',
  analyze_uploaded_file: 'Analyzed file',
  get_settings: 'Settings',
  update_settings: 'Updated settings',
  get_conversation_history: 'Conversation history',
  get_portfolio: 'Portfolio',
  manage_holding: 'Portfolio holdings',
  manage_agent: 'Agents',
  run_benchmark: 'Benchmark',
  run_backtest: 'Backtest',
  analyze_backtest: 'Backtest analysis',
  run_strategy_loop: 'Strategy loop',
  browser_navigate: 'Browser navigate',
  browser_read: 'Browser read',
  browser_click: 'Browser click',
  browser_scroll: 'Browser scroll',
}

const TOOL_ICONS: Record<string, string> = {
  market_quote: 'payments',
  market_chart: 'show_chart',
  research_symbol: 'science',
  web_search: 'search',
  fetch_page: 'public',
  get_news: 'newspaper',
  stock_news: 'newspaper',
  get_ratios: 'account_balance',
  social_sentiment: 'forum',
  extract_table: 'table',
  create_chart: 'bar_chart',
  calculate: 'calculate',
  simulate_stock: 'insights',
  analyze_uploaded_file: 'description',
  get_settings: 'settings',
  update_settings: 'tune',
  get_conversation_history: 'history',
  get_portfolio: 'wallet',
  manage_holding: 'wallet',
  manage_agent: 'auto_awesome',
  run_benchmark: 'leaderboard',
  run_backtest: 'science',
  analyze_backtest: 'analytics',
  run_strategy_loop: 'hub',
  browser_navigate: 'public',
  browser_read: 'web_asset',
  browser_click: 'ads_click',
  browser_scroll: 'swap_vert',
}

function fmtDuration(ms: number): string {
  if (ms == null || ms < 0) return ''
  if (ms === 0) return '<0.1s'
  if (ms < 1000) return (ms / 1000).toFixed(1) + 's'
  const s = ms / 1000
  if (s < 60) return s.toFixed(1).replace(/\.0$/, '') + 's'
  const m = Math.floor(s / 60)
  const rem = Math.round(s % 60)
  return m + 'm ' + rem + 's'
}

function toolDetail(args: any): string {
  if (!args || typeof args !== 'object') return ''
  const pick = ['symbol', 'ticker', 'query', 'url', 'name', 'file_id', 'expression', 'formula']
  for (const k of pick) {
    const v = args[k]
    if (typeof v === 'string' && v) {
      if (k === 'url') {
        try { return new URL(v).hostname } catch { return v }
      }
      const picked = args.action && (k === 'symbol' || k === 'ticker') ? args.action + ' ' + v : v
      return picked.length > 42 ? picked.slice(0, 42) + '…' : picked
    }
    if (typeof v === 'number') return String(v)
  }
  if (Array.isArray(args.symbols) && args.symbols.length) return args.symbols.join(', ')
  if (args.action) return String(args.action)
  return ''
}

const EMPTY_TOOL_CALLS: any[] = []

function TurnActivity({ reasoning, toolCalls, thinkingMs, segments, live }: {
  reasoning?: string
  toolCalls?: any[]
  thinkingMs?: number
  segments?: any[]
  live?: boolean
}) {
  const [copiedThinking, setCopiedThinking] = useState(false)
  const [copiedSeg, setCopiedSeg] = useState<number | null>(null)
  const copySeg = async (i: number, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopiedSeg(i); setTimeout(() => setCopiedSeg(null), 1500) } catch {}
  }
  const calls: any[] = toolCalls || []
  const copyThinking = async () => {
    const parts: string[] = []
    if (reasoning && reasoning.trim()) parts.push('Thinking:\n' + reasoning.trim())
    if (calls.length > 0) {
      const lines = calls.map((t: any) => {
        const detail = toolDetail(t.arguments) || (t.name === 'get_news' ? 'All sources' : '')
        const label = TOOL_LABELS[t.name] || String(t.name || 'Tool').replace(/_/g, ' ')
        const dur = t.durationMs != null ? ' (' + fmtDuration(t.durationMs) + ')' : ''
        const st = t.status === 'error' ? 'error' : t.status === 'running' ? 'running' : 'done'
        return '- ' + label + (detail ? ' ' + detail : '') + ' \u2192 ' + st + dur
      })
      parts.push('Tool calls:\n' + lines.join('\n'))
    }
    try {
      await navigator.clipboard.writeText(parts.join('\n\n'))
      setCopiedThinking(true)
      setTimeout(() => setCopiedThinking(false), 1500)
    } catch {}
  }
  const showThought = !!live || !!(reasoning && reasoning.trim()) || !!thinkingMs
  const segs: any[] = segments || []
  if (segs.length > 0) {
    return (
      <div className="mb-3">
        {segs.map((seg: any, i: number) => seg.kind === 'reasoning' ? (
          <details key={i} open={!!live && i === segs.length - 1} className="group mb-1">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-2 py-1 text-[12.5px] text-ash transition-colors hover:text-fog [&::-webkit-details-marker]:hidden">
              <span className={'material-symbols-outlined text-[15px] ' + (live && i === segs.length - 1 ? 'animate-pulse text-accent' : '')} aria-hidden="true">psychology</span>
              <span className="font-body">{live && i === segs.length - 1 ? 'Thinking…' : 'Thought for ' + fmtDuration(seg.ms || 0)}</span>
              <span className="material-symbols-outlined text-[14px] transition-transform group-open:rotate-180" aria-hidden="true">expand_more</span>
              <button onClick={(e) => { e.preventDefault(); copySeg(i, seg.text || '') }} className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-ash transition-colors hover:bg-white/[0.06] hover:text-ivory">
                <span className="material-symbols-outlined text-[12px]" aria-hidden="true">{copiedSeg === i ? 'check' : 'content_copy'}</span>
                {copiedSeg === i ? 'Copied' : 'Copy'}
              </button>
            </summary>
            <div className="ml-[26px] max-h-56 overflow-y-auto whitespace-pre-wrap border-l border-white/10 py-1 pl-3 text-[12.5px] italic leading-relaxed text-fog">{seg.text}</div>
          </details>
        ) : (
          <div key={seg.id || i} className="msg-in mb-1">
            <div className="flex items-center gap-2 rounded-md px-2 py-[5px] text-[12.5px] transition-colors hover:bg-white/[0.03]">
              <span className="material-symbols-outlined shrink-0 text-[15px] text-ash" aria-hidden="true">{TOOL_ICONS[seg.name] || 'build'}</span>
              <span className="shrink-0 font-body text-fog">{TOOL_LABELS[seg.name] || String(seg.name || 'Tool').replace(/_/g, ' ')}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ash">{toolDetail(seg.arguments)}</span>
              {seg.status === 'running' ? (
                <span className="material-symbols-outlined shrink-0 animate-spin text-[14px] text-accent" aria-hidden="true">sync</span>
              ) : seg.status === 'error' ? (
                <span className="material-symbols-outlined shrink-0 text-[14px] text-loss" aria-hidden="true">error</span>
              ) : (
                <span className="material-symbols-outlined shrink-0 text-[14px] text-accent/70" aria-hidden="true">check</span>
              )}
              {seg.durationMs != null ? <span className="w-10 shrink-0 text-right font-mono text-[11px] text-ash">{fmtDuration(seg.durationMs)}</span> : null}
            </div>
            {seg.resultPreview && (
              <details className="ml-[26px] mb-1.5">
                <summary className="cursor-pointer list-none text-[11px] text-fog transition-colors hover:text-ivory">Output · {String(seg.resultPreview).split('\n').length} lines</summary>
                <pre className="mb-2 ml-0 mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[6px] border border-white/[0.08] bg-ink p-2.5 font-mono text-[11px] leading-relaxed text-fog">{seg.resultPreview}</pre>
              </details>
            )}
            {seg.svg && (
              <div className="mb-2 ml-[26px] max-w-[560px] overflow-hidden rounded-xl bg-[#101012] [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: seg.svg }} />
            )}
          </div>
        ))}
      </div>
    )
  }
  if (!showThought && calls.length === 0) return null
  const thoughtLabel = live
    ? 'Thinking…'
    : thinkingMs
      ? 'Thought for ' + fmtDuration(thinkingMs)
      : 'Thought'
  return (
    <div className="mb-3">
      {showThought && (
        <details open={!!live && !!reasoning} className="group mb-1.5">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-2 py-1 text-[12.5px] text-ash transition-colors hover:text-fog [&::-webkit-details-marker]:hidden">
            <span className={'material-symbols-outlined text-[15px] ' + (live ? 'animate-pulse text-accent' : '')} aria-hidden="true">psychology</span>
            <span className="font-body">{thoughtLabel}</span>
            {reasoning && (
              <span className="material-symbols-outlined text-[14px] transition-transform group-open:rotate-180" aria-hidden="true">expand_more</span>
            )}
          </summary>
          {reasoning && (
            <div className="ml-[26px] max-h-56 overflow-y-auto whitespace-pre-wrap border-l border-white/10 py-1 pl-3 text-[12.5px] italic leading-relaxed text-fog">
              {reasoning}
            </div>
          )}
        </details>
      )}
      {calls.map((t: any, i: number) => {
        const status = t.status || 'done'
        const detail = toolDetail(t.arguments) || (t.name === 'get_news' ? 'All sources' : '')
        return (
          <div key={t.id || i}>
            <div className="flex items-center gap-2 rounded-md px-2 py-[5px] text-[12.5px] transition-colors hover:bg-white/[0.03]">
              <span className="material-symbols-outlined shrink-0 text-[15px] text-ash" aria-hidden="true">
                {TOOL_ICONS[t.name] || 'build'}
              </span>
              <span className="shrink-0 font-body text-fog">{TOOL_LABELS[t.name] || String(t.name || 'Tool').replace(/_/g, ' ')}</span>
              {detail && <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ash">{detail}</span>}
              {!detail && <span className="flex-1" />}
              {status === 'running' ? (
                <span className="material-symbols-outlined shrink-0 animate-spin text-[14px] text-accent" aria-hidden="true">sync</span>
              ) : status === 'error' ? (
                <span className="material-symbols-outlined shrink-0 text-[14px] text-loss" aria-hidden="true">error</span>
              ) : (
                <span className="material-symbols-outlined shrink-0 text-[14px] text-accent/70" aria-hidden="true">check</span>
              )}
              {t.durationMs != null ? <span className="w-10 shrink-0 text-right font-mono text-[11px] text-ash">{fmtDuration(t.durationMs)}</span> : null}
            </div>
            {t.svg && (
              <div
                className="mb-2 ml-[26px] max-w-[560px] overflow-hidden rounded-xl bg-[#101012] [&>svg]:h-auto [&>svg]:w-full"
                dangerouslySetInnerHTML={{ __html: t.svg }}
              />
            )}
          </div>
        )
      })}
      {(reasoning || calls.length > 0) && (
        <div className="ml-[26px] mt-1">
          <button onClick={copyThinking} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-ash transition-colors hover:bg-white/[0.06] hover:text-ivory">
            <span className="material-symbols-outlined text-[13px]" aria-hidden="true">{copiedThinking ? 'check' : 'content_copy'}</span>
            {copiedThinking ? 'Copied' : 'Copy thinking'}
          </button>
        </div>
      )}
    </div>
  )
}

const MessageItem = React.memo(({ msg, isLastAssistant, onRegenerate }: { msg: any; isLastAssistant?: boolean; onRegenerate?: () => void }) => {
  const [copied, setCopied] = useState(false)
  const copyContent = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(cleanChatText(msg.content))
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {}
  }, [msg.content])
  if (msg.role === 'user') {
    return (
      <div className="msg-in flex justify-end mb-5">
        <div className="max-w-[78%] rounded-[18px] rounded-br-md border border-white/[0.08] bg-white/[0.06] px-3.5 py-2.5">
          <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-ivory font-body">{msg.content}</p>
        </div>
      </div>
    )
  }
  const ts = msg.timestamp instanceof Date ? msg.timestamp : new Date(msg.timestamp)
  const durMs = msg.turnMs || msg.thinkingMs || 0
  const tokRate = msg.tokPerSec || 0
  const footerParts = [msg.model, durMs ? fmtDuration(durMs) : null, tokRate ? tokRate.toFixed(1) + ' tok/s' : null].filter(Boolean)
  return (
    <div className="msg-in mb-6 group">
      <div className="mb-2 flex items-center gap-2">
        <img src="/logo.png" alt="" className="h-5 w-5 aspect-square shrink-0" />
        <span className="text-[13px] font-semibold text-ivory font-body">Zenith</span>
        <span className="text-[11px] text-ash font-body">{formatTime(ts)}</span>
      </div>
      <TurnActivity reasoning={msg.reasoning} toolCalls={msg.toolCalls} thinkingMs={msg.thinkingMs} segments={msg.segments} />
      <div className="text-[14px] leading-[1.65] text-ivory/95 font-body">
        <RenderMessage content={msg.content} />
      </div>
      {msg.sources && msg.sources.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {msg.sources.slice(0, 6).map((s: any, i: number) => (
            <a
              key={i}
              href={s.url}
              onClick={(e) => { e.preventDefault(); openUrlInZenithBrowser(s.url) }}
              rel="noopener noreferrer"
              className="inline-flex max-w-[260px] items-center gap-1.5 truncate rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] text-fog transition-colors hover:border-accent/40 hover:text-ivory"
            >
              <span className="material-symbols-outlined text-[12px]" aria-hidden="true">link</span>
              <span className="truncate">{s.title || s.url}</span>
            </a>
          ))}
        </div>
      )}
      <div className="mt-2.5 flex items-center gap-1">
        <button onClick={copyContent} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-ash transition-colors hover:bg-white/[0.06] hover:text-ivory">
          <span className="material-symbols-outlined text-[13px]" aria-hidden="true">{copied ? 'check' : 'content_copy'}</span>
          {copied ? 'Copied' : 'Copy'}
        </button>
        {isLastAssistant && onRegenerate && (
          <button onClick={onRegenerate} disabled={false} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-ash transition-colors hover:bg-white/[0.06] hover:text-ivory">
            <span className="material-symbols-outlined text-[13px]" aria-hidden="true">refresh</span>
            Regenerate
          </button>
        )}
        {footerParts.length > 0 && (
          <span className="ml-2 max-w-[300px] truncate text-[11px] text-ash font-mono" title={msg.provider ? msg.provider + ' \u00b7 ' + msg.model : msg.model}>{footerParts.join(' · ')}</span>
        )}
      </div>
    </div>
  )
})
MessageItem.displayName = 'MessageItem'

export default function Chat() {
  const {
    currentConversation,
    conversations,
    streamingByConv,
    sendMessage,
    uploadedFiles,
    attachedFileIds,
    uploadFilesAction,
    deleteUploadedFileAction,
    toggleAttachFile,
    customProviders,
    selectedProviderId,
    selectedModel,
    setSelectedProvider,
    setSelectedModel,
    loadProviders,
    saveApiKeyAction,
    cancelStreaming,
    queuedMessages,
    removeQueuedMessage,
    regenerateLast,
  } = useChatStore() as any

  const [input, setInput] = useState('')
  const [agentPhase, setAgentPhase] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const analysisMode = 'expert' as const
  const [browserOpen, setBrowserOpen] = useState(false)
  const [effort, setEffort] = useState('medium')
  const [effortOpen, setEffortOpen] = useState(false)
  useEffect(() => { window.api?.getSetting?.('reasoningEffort').then((v: any) => { if (v) setEffort(String(v)) }).catch(() => {}) }, [])
  const [showModelMenu, setShowModelMenu] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const [showProviderMenu, setShowProviderMenu] = useState(false)
  const [keyEntryProvider, setKeyEntryProvider] = useState<any>(null)
  const [keyInput, setKeyInput] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyError, setKeyError] = useState('')
  const [liveModels, setLiveModels] = useState<string[]>([])
  const [liveModelObjs, setLiveModelObjs] = useState<any[]>([])
  const [modelQuery, setModelQuery] = useState('')
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const providerMenuRef = useRef<HTMLDivElement>(null)
  const scrollRaf = useRef<number | null>(null)
  const messagesScrollRef = useRef<HTMLDivElement>(null)
  const stickToBottomRef = useRef(true)
  const [showJumpDown, setShowJumpDown] = useState(false)
  const onMessagesScroll = () => {
    const el = messagesScrollRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottomRef.current = distance < 48
    const show = distance > 240
    setShowJumpDown((prev) => (prev === show ? prev : show))
  }
  const jumpToBottom = () => {
    stickToBottomRef.current = true
    setShowJumpDown(false)
    const el = messagesScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }
  const currentConvId = currentConversation?.id
  // Parallel chats: streaming state is per conversation; this view shows
  // only the viewed conversation's stream (others keep running).
  const activeStream = (currentConvId && streamingByConv?.[currentConvId]) || null
  const isStreaming = !!activeStream
  const streamingContent = activeStream?.content || ''
  const streamingReasoning = activeStream?.reasoning || ''
  const streamingToolCalls = activeStream?.toolCalls || EMPTY_TOOL_CALLS
  const streamingSegments = activeStream?.segments
  const queuedForConv = (currentConvId && queuedMessages?.[currentConvId]) || []
  const currentConvIdRef = useRef(currentConvId)
  currentConvIdRef.current = currentConvId

  useEffect(() => {
    stickToBottomRef.current = true
    setShowJumpDown(false)
  }, [currentConvId])

  useEffect(() => {
    if (!stickToBottomRef.current) return
    if (scrollRaf.current) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null
      if (!stickToBottomRef.current) return
      const el = messagesScrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
  }, [currentConversation?.messages, streamingContent, streamingReasoning, streamingToolCalls, streamingSegments])

  useEffect(() => {
    if (!isStreaming) { setAgentPhase(null); return }
    stickToBottomRef.current = true
    setShowJumpDown(false)
    setAgentPhase('thinking')
  }, [isStreaming])

  useEffect(() => {
    if (!window.api?.onAgentStatus) return
    const handler = (e: any) => {
      if (e?.conversationId && currentConvIdRef.current && e.conversationId !== currentConvIdRef.current) return
      setAgentPhase(e.phase)
    }
    window.api.onAgentStatus(handler)
    return () => {
      if (window.api?.removeAgentStatusListener) window.api.removeAgentStatusListener()
    }
  }, [])

  useEffect(() => {
    if (!showModelMenu && !showProviderMenu && !keyEntryProvider) return
    const onPointer = (e: MouseEvent) => {
      const t = e.target as Node
      if (modelMenuRef.current?.contains(t) || providerMenuRef.current?.contains(t)) return
      setShowModelMenu(false)
      setShowProviderMenu(false)
      setKeyEntryProvider(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowModelMenu(false)
        setShowProviderMenu(false)
        setKeyEntryProvider(null)
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [showModelMenu, showProviderMenu, keyEntryProvider])

  useEffect(() => {
    if (showModelMenu) setModelQuery('')
    if (!showModelMenu || !selectedProviderId) return
    let cancelled = false
    window.api?.getModels?.(selectedProviderId).then((ms: any) => {
      if (cancelled) return
      const ids = (ms || []).map((m: any) => (typeof m === 'string' ? m : m.id)).filter(Boolean)
      if (ids.length) { setLiveModels(ids); setLiveModelObjs(Array.isArray(ms) ? ms : []); loadProviders?.() }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [showModelMenu, selectedProviderId])

  const chooseProvider = useCallback(async (p: any) => {
    setSelectedProvider?.(p.id)
    setLiveModels(p.models || [])
    setLiveModelObjs([])
    setInput('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    setShowProviderMenu(false)
    if (p.requiresApiKey && !p.hasKey) {
      setKeyEntryProvider(p)
      setKeyInput('')
      setKeyError('')
    } else {
      setShowModelMenu(true)
    }
  }, [setSelectedProvider])

  const connectProviderKey = useCallback(async () => {
    const prov = keyEntryProvider
    if (!prov || !keyInput.trim() || keyBusy) return
    setKeyBusy(true)
    setKeyError('')
    try {
      const ok = await saveApiKeyAction?.(prov.id, keyInput.trim())
      if (!ok) {
        setKeyError('Could not save the API key.')
        return
      }
      loadProviders?.()
      let ids: string[] = []
      let modelObjs: any[] = []
      try {
        const ms = await window.api?.getModels?.(prov.id)
        modelObjs = Array.isArray(ms) ? ms : []
        ids = (ms || []).map((m: any) => (typeof m === 'string' ? m : m.id)).filter(Boolean)
      } catch {}
      if (ids.length > 0) {
        setLiveModels(ids)
        setLiveModelObjs(modelObjs)
        setKeyInput('')
        setKeyEntryProvider(null)
        setShowModelMenu(true)
      } else {
        setKeyError('Key saved, but no models returned — check the key (you can also pick models in Settings).')
      }
    } finally {
      setKeyBusy(false)
    }
  }, [keyEntryProvider, keyInput, keyBusy, saveApiKeyAction, loadProviders])

  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [skillOptions, setSkillOptions] = useState<any[]>([])
  useEffect(() => {
    if (mentionQuery === null) return
    let live = true
    ;(window as any).api?.memoryListSkills?.().then((s: any) => { if (live) setSkillOptions(Array.isArray(s) ? s : []) }).catch(() => {})
    return () => { live = false }
  }, [mentionQuery !== null])
  const insertMention = (name: string) => {
    setInput((prev) => prev.replace(/@([\w-]*)$/, '@' + name + ' '))
    setMentionQuery(null)
    textareaRef.current?.focus()
  }

  const handleSubmit = useCallback(async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (!input.trim()) return
    const trimmedCmd = input.trim().toLowerCase()
    if (trimmedCmd === '/provider') { setShowProviderMenu(true); return }
    if (trimmedCmd === '/model') { setInput(''); setShowModelMenu(true); return }
    const userMessage = input.trim()
    setInput('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    stickToBottomRef.current = true
    setShowJumpDown(false)
    await sendMessage(userMessage, analysisMode)
  }, [input, sendMessage, analysisMode])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (slashOpen && e.key === 'Escape') {
      e.preventDefault()
      setInput('')
      return
    }
    if (slashOpen && e.key === 'ArrowDown') {
      e.preventDefault()
      setSlashIndex(i => Math.min(i + 1, Math.max(0, filteredSlash.length - 1)))
      return
    }
    if (slashOpen && e.key === 'ArrowUp') {
      e.preventDefault()
      setSlashIndex(i => Math.max(0, i - 1))
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (slashOpen && filteredSlash[slashIndex]) {
        executeSlash(filteredSlash[slashIndex].id)
        return
      }
      handleSubmit()
    }
  }, [handleSubmit, slashIndex])

  const handleInput = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value)
    const ta = e.target
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, 200) + 'px'
  }, [])

  const handleFileUpload = useCallback(async () => {
    if (fileInputRef.current) fileInputRef.current.click()
  }, [])

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    setUploading(true)
    try { await uploadFilesAction(currentConvId || undefined) } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }, [currentConvId, uploadFilesAction])

  const newSession = useCallback(() => {
    const cur = useChatStore.getState().currentConversation
    if (cur && (cur.messages || []).length === 0) { textareaRef.current?.focus(); return }
    // Register the chat in the sidebar/History list the moment it starts
    // (persisted to the DB on first send; empty abandoned chats vanish on reload).
    const id = crypto.randomUUID()
    const now = new Date()
    const conv = { id, title: '', messages: [], createdAt: now, updatedAt: now }
    useChatStore.setState((s: any) => ({ currentConversation: conv, conversations: [conv, ...(s.conversations || []).filter((c: any) => c.id !== id)] }))
    setInput('')
    try { (useChatStore.getState() as any).clearAttachedFiles?.() } catch {}
    textareaRef.current?.focus()
  }, [])

  useEffect(() => {
    const onNew = () => newSession()
    window.addEventListener('zenith:new-session', onNew)
    return () => window.removeEventListener('zenith:new-session', onNew)
  }, [newSession])

  const messages = useMemo(() => currentConversation?.messages || [], [currentConversation?.messages])
  const hasMessages = messages.length > 0

  const toggleBrowser = useCallback(() => {
    // The one browser surface is the right-side Zenith Browser panel
    // (owned by App.tsx) - toggle it there, never a standalone window.
    window.dispatchEvent(new CustomEvent('zenith:toggle-browser-panel'))
  }, [browserOpen])

  useEffect(() => {
    const onState = (e: any) => setBrowserOpen(!!e?.detail?.open)
    window.addEventListener('zenith:browser-panel-state', onState)
    return () => window.removeEventListener('zenith:browser-panel-state', onState)
  }, [])

  const exportConversation = useCallback(() => {
    const conv = currentConversation
    if (!conv) return
    const payload = {
      title: conv.title,
      exportedAt: new Date().toISOString(),
      messages: conv.messages.map((m: any) => ({ role: m.role, content: m.content, timestamp: m.timestamp })),
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'zenith-chat-export.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [currentConversation])

  const executeSlash = useCallback((id: string) => {
    setInput('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    if (id === 'provider') setShowProviderMenu(true)
    else if (id === 'model') setShowModelMenu(true)
    else if (id === 'new' || id === 'clear') newSession()
    else if (id === 'stop') cancelStreaming?.()
    else if (id === 'browser') toggleBrowser()
    else if (id === 'attach') handleFileUpload()
    else if (id === 'export') exportConversation()
    else if (id === 'copy') {
      const last = [...messages].reverse().find(m => m.role === 'assistant')
      if (last) navigator.clipboard?.writeText(last.content).catch(() => {})
    }
  }, [newSession, cancelStreaming, toggleBrowser, handleFileUpload, exportConversation, messages])

  const activeProvider = (customProviders || []).find((p: any) => p.id === selectedProviderId)
  const slashQuery = input.startsWith('/') && !input.includes(' ') && !showProviderMenu && !keyEntryProvider && !showModelMenu ? input.slice(1).toLowerCase() : null
  const slashOpen = slashQuery !== null
  const filteredSlash = useMemo(() => {
    if (slashQuery === null) return []
    const all = SLASH_COMMANDS.map(c => c.id === 'model' ? { ...c, description: 'Choose model for ' + (activeProvider?.name || 'current provider') } : c)
    if (!slashQuery) return all
    return all.filter(c => c.id.startsWith(slashQuery) || c.label.includes(slashQuery))
  }, [slashQuery, activeProvider])

  useEffect(() => { setSlashIndex(0) }, [slashQuery])
  // Effort levels come from the provider itself (backend catalog probe):
  // e.g. Tinsel models expose only Max, OpenAI reasoning families expose
  // low..xhigh, non-reasoning models expose a single Default.
  const [effortOptions, setEffortOptions] = useState<{ id: string; label: string }[]>([{ id: 'medium', label: 'Medium' }])
  useEffect(() => {
    window.api?.effortOptions?.().then((r: any) => {
      const opts = Array.isArray(r?.options) && r.options.length ? r.options : [{ id: 'medium', label: 'Medium' }]
      setEffortOptions(opts)
      if (!opts.some((o: any) => o.id === effort)) setEffort(opts[0].id)
    }).catch(() => {})
  }, [selectedProviderId, selectedModel])
  const effortIdx = Math.max(0, effortOptions.findIndex(t => t.id === effort))
  const effortTier = effortOptions[effortIdx] || effortOptions[0]
  const stopLeft = (i: number) => effortOptions.length <= 1 ? 92 : 8 + i * (84 / (effortOptions.length - 1))
  const pickEffort = (tier: string) => {
    setEffort(tier)
    window.api?.setSetting?.('reasoningEffort', tier).catch(() => {})
  }
  const modelLabel = selectedModel || activeProvider?.models?.[0] || selectedProviderId || 'Model'

  const phaseInfo = agentPhase ? (PHASE_LABELS[agentPhase] || PHASE_LABELS.thinking) : null

  const composerForm = (
<form onSubmit={handleSubmit} className="relative">
                <div ref={providerMenuRef} className="contents">
                  {slashOpen && filteredSlash.length > 0 && (
                    <div className="mac-menu-popover absolute bottom-full left-0 right-0 z-50 mb-2 max-h-[340px] overflow-y-auto p-1.5" role="menu" aria-label="Commands">
                      {filteredSlash.map((cmd, i) => (
                        <button
                          key={cmd.id}
                          onMouseEnter={() => setSlashIndex(i)}
                          onClick={() => executeSlash(cmd.id)}
                          className={'flex w-full items-baseline gap-3 rounded-lg px-3 py-2 text-left transition-colors ' + (i === slashIndex ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]')}
                        >
                          <span className="shrink-0 font-mono text-[13px] text-ivory">{cmd.label}</span>
                          <span className="min-w-0 flex-1 truncate text-[12px] text-ash font-body">{cmd.description}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {showProviderMenu && (
                    <div className="mac-menu-popover absolute bottom-full left-3 z-50 mb-2 max-h-[320px] w-80 overflow-y-auto py-1" role="menu" aria-label="Select provider">
                      <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ash">Provider</p>
                      {(customProviders || []).map((p: any) => (
                        <button key={p.id} onClick={() => chooseProvider(p)} className="mac-menu-item">
                          <span className="w-4 shrink-0 text-accent" aria-hidden="true">{p.id === selectedProviderId && <span className="material-symbols-outlined text-[15px]">check</span>}</span>
                          <span className="flex-1 truncate text-left">{p.name}</span>
                          <span className="text-[11px] text-ash">{p.requiresApiKey ? (p.hasKey ? 'Key saved' : 'Needs key') : 'No key needed'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {keyEntryProvider && (
                    <div className="mac-menu-popover absolute bottom-full left-3 z-50 mb-2 w-80 p-3" role="dialog" aria-label={'API key for ' + keyEntryProvider.name}>
                      <p className="text-[13px] font-medium text-ivory font-body">{keyEntryProvider.name} API key</p>
                      <p className="mt-0.5 text-[11px] text-ash font-body">Saved to your OS keychain. Models load right after connecting.</p>
                      <input
                        type="password"
                        value={keyInput}
                        onChange={e => setKeyInput(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); connectProviderKey() } }}
                        placeholder="Paste API key"
                        autoFocus
                        className="mt-2 w-full rounded-lg border border-white/[0.1] bg-black/40 px-2.5 py-2 text-[13px] text-ivory outline-none focus:border-accent/60"
                      />
                      {keyError && <p className="mt-1.5 text-[11px] text-loss font-body">{keyError}</p>}
                      <div className="mt-2 flex items-center justify-end gap-2">
                        <button onClick={() => setKeyEntryProvider(null)} className="rounded-full px-3 py-1.5 text-[12px] text-fog hover:bg-white/[0.08] hover:text-ivory">Cancel</button>
                        <button onClick={connectProviderKey} disabled={!keyInput.trim() || keyBusy} className="rounded-full bg-accent px-3.5 py-1.5 text-[12px] font-medium text-white disabled:opacity-40">{keyBusy ? 'Connecting…' : 'Connect'}</button>
                      </div>
                    </div>
                  )}
                </div>
                <div className="rounded-[14px] border border-white/[0.1] bg-[#141415] px-3 pb-2 pt-3 transition-all duration-150 focus-within:border-accent/60">
                  {attachedFileIds.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {attachedFileIds.map((id: string) => {
                        const f = uploadedFiles.find((x: any) => x.id === id)
                        if (!f) return null
                        return (
                          <span key={id} className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.06] px-2.5 py-1 text-[11px] text-fog font-body">
                            <span className="material-symbols-outlined text-[12px]" aria-hidden="true">description</span>
                            <span className="max-w-[180px] truncate">{f.original_name}</span>
                            <button type="button" onClick={() => toggleAttachFile(id)} aria-label="Remove attachment" className="ml-0.5 hover:text-ivory">
                              <span className="material-symbols-outlined text-[12px]" aria-hidden="true">close</span>
                            </button>
                          </span>
                        )
                      })}
                    </div>
                  )}
                  {mentionQuery !== null && skillOptions.some((s: any) => !mentionQuery || (s.name || '').toLowerCase().includes(mentionQuery.toLowerCase())) && (
                    <div className="mac-menu-popover absolute bottom-full left-3 right-3 z-50 mb-2 max-h-[220px] overflow-y-auto p-1" role="listbox" aria-label="Skills">
                      {skillOptions
                        .filter((s: any) => !mentionQuery || (s.name || '').toLowerCase().includes(mentionQuery.toLowerCase()))
                        .slice(0, 6)
                        .map((s: any) => (
                          <button key={s.id} type="button" onMouseDown={(e) => { e.preventDefault(); insertMention(s.name) }} className="mac-menu-item" role="option" aria-selected="false">
                            <span className="material-symbols-outlined text-[15px] text-accent shrink-0" aria-hidden="true">auto_awesome</span>
                            <span className="flex-1 truncate text-left">{s.name}</span>
                          </button>
                        ))}
                    </div>
                  )}
                  <textarea
                    ref={textareaRef}
                    autoFocus
                    value={input}
                    onChange={(e) => { handleInput(e); const m = e.target.value.match(/@([\w-]*)$/); setMentionQuery(m ? m[1] : null) }}
                    onKeyDown={handleKeyDown}
                    rows={1}
                    className="chatbox-textarea max-h-[200px] min-h-[44px] w-full resize-none px-1.5 text-[14px] text-ivory outline-none placeholder:text-ash font-body"
                    placeholder={isStreaming ? 'Type to queue your next message…' : attachedFileIds.length > 0 ? 'Ask about your data…' : 'Ask anything, / for commands…'}
                  />
                  <div className="flex items-center gap-1 pt-1">
                    <button
                      type="button"
                      onClick={handleFileUpload}
                      disabled={uploading}
                      aria-label="Attach file"
                      title="Attach file"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-white/[0.08] hover:text-ivory disabled:opacity-40"
                    >
                      <span className="material-symbols-outlined text-[19px]" aria-hidden="true">{uploading ? 'sync' : 'add'}</span>
                    </button>
                    <div className="relative" ref={modelMenuRef}>
                      <button
                        type="button"
                        onClick={() => setShowModelMenu(!showModelMenu)}
                        aria-haspopup="menu"
                        aria-expanded={showModelMenu}
                        aria-label="Select model"
                        title={modelLabel}
                        className="flex h-7 w-full max-w-[260px] min-w-0 items-center gap-1 overflow-hidden rounded-md px-1.5 text-[13px] text-fog transition-colors hover:text-ivory"
                      >
                        
                        <span className="min-w-0 truncate">{modelLabel}</span>
                        <span className="material-symbols-outlined shrink-0 text-[14px] text-fog" aria-hidden="true">expand_more</span>
                      </button>
                      {showModelMenu && (
                        <div className="mac-menu-popover absolute bottom-full left-0 z-50 mb-2 max-h-[320px] w-72 overflow-y-auto" role="menu" aria-label="Select model">
                          <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ash">{activeProvider?.name || selectedProviderId}</p>
                          <div className="px-2 pb-1.5 sticky top-0 z-10" style={{ backgroundColor: 'rgba(40,40,42,0.97)' }}>
                            <input value={modelQuery} onChange={(e) => setModelQuery(e.target.value)} placeholder="Search models — try free" className="w-full h-[28px] rounded-md border border-white/[0.12] bg-white/[0.06] px-2.5 text-[12px] text-ivory font-body outline-none focus:border-brass/60" />
                          </div>
                          {(() => {
                            const allModels: string[] = liveModels.length ? liveModels : (activeProvider?.models || [])
                            const models: string[] = allModels.filter((id) => modelMatches(modelQuery, liveModelObjs.find((o: any) => o.id === id) || id))
                            if (modelQuery.trim() && models.length === 0) {
                              return (
                                <div className="px-3 py-2 text-[12px] text-fog font-body">No models match your search.</div>
                              )
                            }
                            if (models.length === 0) {
                              return (
                                <div className="px-3 py-2">
                                  <p className="text-[12px] text-fog font-body">No models loaded for this provider yet.</p>
                                  {activeProvider?.requiresApiKey && !activeProvider?.hasKey ? (
                                    <button onClick={() => { setShowModelMenu(false); setKeyEntryProvider(activeProvider); setKeyInput(''); setKeyError('') }} className="mt-1.5 text-[12px] font-medium text-accent hover:brightness-110">Add API key…</button>
                                  ) : (
                                    <button onClick={() => { loadProviders?.() }} className="mt-1.5 text-[12px] font-medium text-accent hover:brightness-110">Retry loading models</button>
                                  )}
                                </div>
                              )
                            }
                            return models.map((m: string) => {
                              const active = m === selectedModel
                              return (
                                <button
                                  key={m}
                                  role="menuitemradio"
                                  aria-checked={active}
                                  onClick={() => { setSelectedModel?.(m); setShowModelMenu(false) }}
                                  className="mac-menu-item"
                                >
                                  <span className="w-4 shrink-0 text-accent" aria-hidden="true">{active && <span className="material-symbols-outlined text-[15px]">check</span>}</span>
                                  <span className="truncate">{m}</span>
                                  {isFreeModel(liveModelObjs.find((o: any) => o.id === m) || m) && <span className="ml-2 text-[9px] font-body px-1.5 py-px rounded-full bg-gain/15 text-gain border border-gain/30 shrink-0">FREE</span>}
                                </button>
                              )
                            })
                          })()}
                          <div className="border-t border-white/[0.06] px-3 py-1.5">
                            <span className="text-[11px] text-ash font-body">Switch provider: type /provider</span>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="relative shrink-0">
                      <button type="button" onClick={() => setEffortOpen(!effortOpen)} aria-haspopup="dialog" aria-expanded={effortOpen} title="Reasoning effort" className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] text-fog transition-colors hover:text-ivory">
                        <span className="material-symbols-outlined text-[15px]" aria-hidden="true">psychology</span>
                        <span className="resp-effort-label">{effortTier.label}</span>
                        <span className="material-symbols-outlined shrink-0 text-[14px] text-fog" aria-hidden="true">expand_more</span>
                      </button>
                      {effortOpen && (
                        <div className="fixed inset-0 z-40" onClick={() => setEffortOpen(false)} />
                      )}
                      {effortOpen && (
                        <div className="absolute bottom-full left-0 mb-2 w-[300px] rounded-[18px] bg-[#1d1d1f]/95 backdrop-blur border border-white/[0.12] shadow-2xl p-4 z-50" role="dialog" aria-label="Reasoning effort">
                          <div className="text-center">
                            <div className="text-[15px] font-medium text-brass leading-tight">{effortTier.label}</div>
                          </div>
                          <div
                            className="relative h-[30px] mt-3 rounded-full bg-white/[0.10] cursor-pointer touch-none"
                            onPointerDown={(e) => {
                              const el = e.currentTarget
                              el.setPointerCapture(e.pointerId)
                              const pick = (clientX: number) => {
                                const r = el.getBoundingClientRect()
                                const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
                                const span = effortOptions.length <= 1 ? 1 : 84 / (effortOptions.length - 1)
                                const idx = Math.min(effortOptions.length - 1, Math.max(0, Math.round(((ratio * 100) - 8) / span)))
                                pickEffort(effortOptions[idx].id)
                              }
                              pick(e.clientX)
                              const move = (ev: PointerEvent) => pick(ev.clientX)
                              const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
                              window.addEventListener('pointermove', move)
                              window.addEventListener('pointerup', up)
                            }}
                          >
                            <span className="absolute inset-y-0 left-0 rounded-full pointer-events-none" style={{ width: stopLeft(effortIdx) + '%', backgroundColor: 'rgba(60,209,198,0.35)' }} />
                            {effortOptions.map((t, i) => (
                              <span key={t.id} className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-[5px] w-[5px] rounded-full pointer-events-none" style={{ left: stopLeft(i) + '%', backgroundColor: i <= effortIdx ? '#3CD1C6' : 'rgba(255,255,255,0.4)' }} />
                            ))}
                            <span className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-[24px] w-[24px] rounded-full bg-white shadow-md pointer-events-none" style={{ left: stopLeft(effortIdx) + '%' }} />
                          </div>
                          <div className={"flex text-[10px] text-ash mt-1 px-1 " + (effortOptions.length <= 1 ? 'justify-end' : 'justify-between')}>
                            {effortOptions.map((t, i) => (
                              <span key={t.id} style={{ color: i <= effortIdx ? '#3CD1C6' : undefined }}>{t.label}</span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="flex-1" />
                    {/* Browser lives in the top toolbar, shortcut ⌘⇧B */}
                    
                    {isStreaming ? (
                      <button
                        type="button"
                        onClick={() => cancelStreaming?.()}
                        aria-label="Stop generating"
                        title="Stop generating"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-loss/90 text-white transition-[filter] hover:brightness-110 active:brightness-90"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">stop</span>
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={!input.trim()}
                        aria-label="Send message"
                        title="Send message"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-white/[0.14] text-ivory transition-colors hover:bg-white/[0.22] disabled:opacity-30"
                      >
                        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">arrow_upward</span>
                      </button>
                    )}
                  </div>
                </div>
              </form>
  )

  return (
    <div className="flex h-full min-h-0 w-full bg-black">
      <input ref={fileInputRef} type="file" className="hidden" accept=".csv,.json,.txt,.md,.tsv" multiple onChange={handleFileChange} />

      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {(hasMessages || isStreaming) && (
          <div className="flex h-[44px] shrink-0 items-center gap-2 border-b border-white/[0.08] px-3">
            <h1 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ivory">{currentConversation?.title || 'New Session'}</h1>
            {phaseInfo && isStreaming && (
              <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] text-fog">
                <span className={'material-symbols-outlined animate-spin text-[13px] ' + phaseInfo.color} aria-hidden="true">{phaseInfo.icon}</span>
                {phaseInfo.text}
              </span>
            )}
          </div>
          )}

          {!hasMessages && !isStreaming ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8">
              <div className="mb-10 select-none pointer-events-none font-display font-black leading-none tracking-[0.06em] text-[clamp(64px,11vw,124px)] text-white/[0.07]" aria-hidden="true">
                zenith
              </div>
              <div className="w-full max-w-[720px]">
                {composerForm}
                <div className="mt-3 flex items-center justify-between px-1">
                  <span className="flex items-center gap-2 text-[12px] text-ash font-body">
                    <img src="/logo.png" alt="" className="h-4 w-4 aspect-square shrink-0" />
                    Zenith
                  </span>
                  <span className="text-[12px] text-ash font-body">{activeProvider?.name || ''}</span>
                </div>
              </div>
            </div>
          ) : (
            
<div ref={messagesScrollRef} onScroll={onMessagesScroll} className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
              <div className="mx-auto w-full max-w-[760px]">
                {messages.map((msg: any, idx: number) => (
                  <MessageItem key={msg.id} msg={msg} isLastAssistant={idx === messages.length - 1} onRegenerate={regenerateLast} />
                ))}
                {isStreaming && (streamingContent || streamingReasoning || (streamingToolCalls && streamingToolCalls.length > 0)) && (
                  <div className="mb-6">
                    <div className="mb-2 flex items-center gap-2">
                      <img src="/logo.png" alt="" className="h-5 w-5 aspect-square shrink-0" />
                      <span className="text-[13px] font-semibold text-ivory font-body">Zenith</span>
                    </div>
                    <TurnActivity reasoning={streamingReasoning} toolCalls={streamingToolCalls} segments={streamingSegments} live />
                    {streamingContent && (
                      <div className="text-[14px] leading-[1.65] text-ivory/95 font-body">
                        <RenderMessage content={streamingContent} />
                        <span className="ml-0.5 inline-block h-[14px] w-[7px] animate-pulse rounded-[2px] bg-accent/80 align-[-2px]" aria-hidden="true" />
                      </div>
                    )}
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>
          )}

          {(hasMessages || isStreaming) && showJumpDown && (
            <button onClick={jumpToBottom} aria-label="Scroll to latest" className="absolute bottom-[118px] right-4 z-20 flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-[#141416] text-fog shadow-lg transition-colors hover:text-ivory">
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">arrow_downward</span>
            </button>
          )}

          {(hasMessages || isStreaming) && (
          <div className="shrink-0 px-3 pb-3 pt-1 md:px-4">
            <div className="mx-auto w-full max-w-[760px]">
              {queuedForConv.length > 0 && (
                <div className="mb-2 flex flex-col gap-1.5">
                  {queuedForConv.map((q: any, i: number) => (
                    <div key={i} className="flex items-center gap-2 rounded-[8px] border border-white/[0.08] bg-white/[0.03] px-3 py-1.5">
                      <span className="material-symbols-outlined text-[14px] text-ash shrink-0" aria-hidden="true">schedule</span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-fog font-body">{q.content}</span>
                      <span className="shrink-0 text-[10px] uppercase tracking-wide text-ash font-body">Queued</span>
                      <button onClick={() => currentConvId && removeQueuedMessage(currentConvId, i)} aria-label="Remove queued message" className="shrink-0 text-ash transition-colors hover:text-loss">
                        <span className="material-symbols-outlined text-[15px]" aria-hidden="true">close</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {composerForm}
              <div className="resp-hint-row mt-2 flex items-center justify-between gap-3 px-1 text-[11px] text-ash">
                <span className="resp-hide-narrow min-w-0">Enter to send · Shift+Enter for a new line</span>
                <span className="min-w-0 truncate">Zenith can make mistakes. Verify important financial data.</span>
              </div>
            </div>
          </div>
          )}
        </div>

      </div>
    </div>
  )
}
