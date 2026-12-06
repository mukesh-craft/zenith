import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useChatStore } from '@/state/useChatStore'
import { RenderMessage } from '@/utils/renderMessage'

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

function dedupeSteps(log: { phase: string; message: string; detail?: string }[]) {
  const seen = new Map<string, { phase: string; message: string; detail?: string }>()
  for (const e of log) seen.set(e.phase + ':' + e.message, e)
  return Array.from(seen.values()).slice(-6)
}

const QUICK_ACTIONS = [
  { tag: 'IDX', title: 'Deep dive into NSE indices', text: 'Deep dive into NSE indices: levels vs 52-week range, 1M/3M/1Y returns, what drove today (news, India VIX, breadth, FII/DII flows), valuation context, key risks, and what to watch next.' },
  { tag: 'CMP', title: 'Compare ICICI Bank & HDFC Bank', text: 'Compare ICICI Bank & HDFC Bank: prices and 1Y returns, valuation (P/E, PEG if available), fundamentals (ROE, NIM, GNPA if available), recent news drivers, and key risks for each.' },
  { tag: 'CAP', title: 'Explain market capitalisation', text: 'Explain Market Capitalisation' },
  { tag: 'GLD', title: 'Analyze gold performance', text: 'Analyze gold performance: 1M/3M/1Y returns vs 52-week range, drivers (dollar, real yields, central-bank buying, geopolitics), and key risks.' },
]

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

const MessageItem = React.memo(({ msg, isLastUserMsg, isStreaming, agentLog }: {
  msg: any
  isLastUserMsg: boolean
  isStreaming: boolean
  agentLog: any[]
}) => {
  const showAgentLog = isLastUserMsg && isStreaming && agentLog.length > 0
  if (msg.role === 'user') {
    return (
      <React.Fragment>
        <div className="flex justify-end mb-5">
          <div className="max-w-[78%] rounded-[18px] rounded-br-md border border-white/[0.08] bg-white/[0.06] px-3.5 py-2.5">
            <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-ivory font-body">{msg.content}</p>
          </div>
        </div>
        {showAgentLog && (
          <div className="mb-5 space-y-1">
            {dedupeSteps(agentLog).map((e, i) => (
              <div key={i} className="flex items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2 text-[12px] text-fog">
                <span className={'material-symbols-outlined text-[14px] ' + ((PHASE_LABELS[e.phase] || PHASE_LABELS.price).color)} aria-hidden="true">
                  {(PHASE_LABELS[e.phase] || PHASE_LABELS.price).icon}
                </span>
                <span className="font-body truncate">{e.message}</span>
                {e.detail && <span className="truncate font-mono text-[11px] text-ash">— {e.detail}</span>}
              </div>
            ))}
          </div>
        )}
      </React.Fragment>
    )
  }
  const ts = msg.timestamp instanceof Date ? msg.timestamp : new Date(msg.timestamp)
  return (
    <div className="mb-6">
      <div className="mb-2 flex items-center gap-2">
        <img src="/logo.png" alt="" className="h-5 w-5 rounded-[5px] object-cover" />
        <span className="text-[13px] font-semibold text-ivory font-body">Zenith</span>
        <span className="text-[11px] text-ash font-body">{formatTime(ts)}</span>
      </div>
      <div className="text-[14px] leading-[1.65] text-ivory/95 font-body">
        <RenderMessage content={msg.content} />
      </div>
      {msg.sources && msg.sources.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {msg.sources.slice(0, 6).map((s: any, i: number) => (
            <a
              key={i}
              href={s.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-[260px] items-center gap-1.5 truncate rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] text-fog transition-colors hover:border-accent/40 hover:text-ivory"
            >
              <span className="material-symbols-outlined text-[12px]" aria-hidden="true">link</span>
              <span className="truncate">{s.title || s.url}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  )
})
MessageItem.displayName = 'MessageItem'

export default function Chat() {
  const {
    currentConversation,
    conversations,
    isStreaming,
    streamingContent,
    sendMessage,
    uploadedFiles,
    attachedFileIds,
    uploadFilesAction,
    deleteUploadedFileAction,
    toggleAttachFile,
    refreshUploadedFiles,
    loadConversations,
    loadConversation,
    deleteConversationAction,
    customProviders,
    selectedProviderId,
    selectedModel,
    setSelectedProvider,
    setSelectedModel,
  } = useChatStore() as any

  const [input, setInput] = useState('')
  const [agentPhase, setAgentPhase] = useState<string | null>(null)
  const [agentLog, setAgentLog] = useState<{ phase: string; message: string; detail?: string; ts: number }[]>([])
  const [showWorkspace, setShowWorkspace] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [analysisMode, setAnalysisMode] = useState<'expert' | 'novice'>('expert')
  const [browserOpen, setBrowserOpen] = useState(false)
  const [sessionsOpen, setSessionsOpen] = useState(true)
  const [sessionQuery, setSessionQuery] = useState('')
  const [showModelMenu, setShowModelMenu] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const scrollRaf = useRef<number | null>(null)
  const currentConvId = currentConversation?.id

  useEffect(() => { loadConversations?.() }, [])

  useEffect(() => {
    if (scrollRaf.current) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null
      messagesEndRef.current?.scrollIntoView({ behavior: 'auto' })
    })
  }, [currentConversation?.messages, streamingContent])

  useEffect(() => {
    if (!isStreaming) { setAgentPhase(null); return }
    setAgentPhase('thinking')
    setAgentLog([])
  }, [isStreaming])

  useEffect(() => {
    if (!window.api?.onAgentStatus) return
    const handler = (e: { phase: string; message: string; detail?: string; ts: number }) => {
      setAgentPhase(e.phase)
      setAgentLog((prev) => [...prev.slice(-24), e])
    }
    window.api.onAgentStatus(handler)
    return () => {
      if (window.api?.removeAgentStatusListener) window.api.removeAgentStatusListener()
    }
  }, [])

  useEffect(() => {
    if (showWorkspace && currentConvId) refreshUploadedFiles(currentConvId)
  }, [showWorkspace])

  useEffect(() => {
    if (!showModelMenu) return
    const onPointer = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) setShowModelMenu(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowModelMenu(false) }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [showModelMenu])

  const handleSubmit = useCallback(async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (!input.trim() || isStreaming) return
    const userMessage = input.trim()
    setInput('')
    if (textareaRef.current) textareaRef.current.style.height = 'auto'
    await sendMessage(userMessage, analysisMode)
  }, [input, isStreaming, sendMessage, analysisMode])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
  }, [handleSubmit])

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
    useChatStore.setState({ currentConversation: null })
    setInput('')
    textareaRef.current?.focus()
  }, [])

  const messages = useMemo(() => currentConversation?.messages || [], [currentConversation?.messages])
  const hasMessages = messages.length > 0

  const filteredConversations = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase()
    const list = (conversations || []) as any[]
    return q ? list.filter((c) => (c.title || '').toLowerCase().includes(q)) : list
  }, [conversations, sessionQuery])

  const groupedSessions = useMemo(() => {
    const order = ['Today', 'Yesterday', 'Previous 7 days', 'Older']
    const groups = new Map<string, any[]>()
    for (const c of filteredConversations) {
      const d = c.updatedAt instanceof Date ? c.updatedAt : new Date(c.updatedAt)
      const label = sessionGroupLabel(d)
      if (!groups.has(label)) groups.set(label, [])
      groups.get(label)!.push(c)
    }
    return order.filter((l) => groups.has(l)).map((l) => ({ label: l, items: groups.get(l)! }))
  }, [filteredConversations])

  const activeProvider = (customProviders || []).find((p: any) => p.id === selectedProviderId)
  const modelLabel = selectedModel || activeProvider?.models?.[0] || selectedProviderId || 'Model'

  const phaseInfo = agentPhase ? (PHASE_LABELS[agentPhase] || PHASE_LABELS.thinking) : null

  return (
    <div className="flex h-[calc(100dvh-84px)] min-h-0 bg-black">
      <input ref={fileInputRef} type="file" className="hidden" accept=".csv,.json,.txt" multiple onChange={handleFileChange} />

      {sessionsOpen && (
        <aside className="hidden w-[264px] shrink-0 flex-col border-r border-white/[0.08] bg-[#0A0A0C] lg:flex" aria-label="Sessions">
          <div className="space-y-2 p-3 pb-2">
            <button onClick={newSession} className="btn-outline flex h-8 w-full items-center justify-center gap-1.5 text-[13px]">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">add</span>
              New Session
            </button>
            <div className="relative">
              <span className="material-symbols-outlined pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[15px] text-ash" aria-hidden="true">search</span>
              <input
                type="search"
                value={sessionQuery}
                onChange={(e) => setSessionQuery(e.target.value)}
                placeholder="Search sessions"
                aria-label="Search sessions"
                className="h-7 w-full rounded-md border border-white/[0.09] bg-white/[0.06] pl-7 pr-2 text-[12px] text-ivory placeholder:text-ash"
              />
            </div>
          </div>
          <nav className="flex-1 overflow-y-auto px-2 pb-3" aria-label="Conversation history">
            {groupedSessions.length === 0 && (
              <p className="px-2 py-6 text-center text-[12px] text-ash font-body">No conversations yet</p>
            )}
            {groupedSessions.map((group) => (
              <div key={group.label} className="mb-4">
                <p className="px-2 pb-1 text-[11px] font-semibold text-fog/80">{group.label}</p>
                <div className="space-y-0.5">
                  {group.items.map((c: any) => {
                    const active = currentConvId === c.id
                    const d = c.updatedAt instanceof Date ? c.updatedAt : new Date(c.updatedAt)
                    return (
                      <div key={c.id} className={'group flex items-center gap-1 rounded-md px-2 py-[7px] ' + (active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]')}>
                        <button
                          onClick={() => loadConversation?.(c.id)}
                          aria-current={active ? 'true' : undefined}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className={'block truncate text-[13px] leading-tight ' + (active ? 'font-medium text-ivory' : 'text-ivory/90')}>{c.title || 'New conversation'}</span>
                          <span className="block text-[11px] leading-tight text-ash">{sessionWhen(d)}</span>
                        </button>
                        <button
                          onClick={() => deleteConversationAction?.(c.id)}
                          aria-label="Delete session"
                          className="shrink-0 rounded p-1 text-ash opacity-0 transition-opacity hover:text-loss group-hover:opacity-100"
                        >
                          <span className="material-symbols-outlined text-[15px]" aria-hidden="true">delete</span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </nav>
        </aside>
      )}

      <div className="flex min-w-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-[44px] shrink-0 items-center gap-2 border-b border-white/[0.08] px-3">
            <button
              onClick={() => setSessionsOpen(!sessionsOpen)}
              aria-label={sessionsOpen ? 'Hide sessions panel' : 'Show sessions panel'}
              aria-expanded={sessionsOpen}
              className="hidden h-7 w-7 items-center justify-center rounded-md text-fog hover:bg-white/[0.08] hover:text-ivory lg:flex"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">view_sidebar</span>
            </button>
            <h1 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ivory">{currentConversation?.title || 'New Session'}</h1>
            {phaseInfo && isStreaming && (
              <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] text-fog">
                <span className={'material-symbols-outlined animate-spin text-[13px] ' + phaseInfo.color} aria-hidden="true">{phaseInfo.icon}</span>
                {phaseInfo.text}
              </span>
            )}
            <button
              onClick={() => setShowWorkspace(!showWorkspace)}
              aria-pressed={showWorkspace}
              aria-label="Toggle files panel"
              title="Files"
              className={'flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:bg-white/[0.08] ' + (showWorkspace ? 'text-accent' : 'text-fog hover:text-ivory')}
            >
              <span className="material-symbols-outlined text-[17px]" aria-hidden="true">folder_open</span>
            </button>
          </div>

          {!hasMessages && !isStreaming ? (
            <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8">
              <div className="w-full max-w-[680px]">
                <div className="mb-6 flex flex-col items-center text-center">
                  <img src="/logo.png" alt="Zenith" className="mb-4 h-12 w-12 rounded-[12px] shadow-[0_12px_32px_rgba(0,0,0,0.5)]" />
                  <h2 className="text-[22px] font-semibold tracking-tight text-ivory">How can I help?</h2>
                  <p className="mt-1 text-[13px] text-fog">Live indices, sector comparisons, and portfolio research — with sources.</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {QUICK_ACTIONS.map((action, i) => (
                    <button
                      key={i}
                      onClick={() => { setInput(action.text); textareaRef.current?.focus() }}
                      className="group rounded-xl border border-white/[0.08] bg-white/[0.03] p-3.5 text-left transition-colors hover:border-accent/40 hover:bg-white/[0.06]"
                    >
                      <span className="mb-2 inline-block rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide text-accent">{action.tag}</span>
                      <span className="block text-[13px] font-medium leading-snug text-ivory">{action.title}</span>
                      <span className="mt-1 line-clamp-2 block text-[12px] leading-snug text-ash">{action.text}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto px-4 py-5">
              <div className="mx-auto w-full max-w-[760px]">
                {messages.map((msg: any, idx: number) => (
                  <MessageItem
                    key={msg.id}
                    msg={msg}
                    isLastUserMsg={msg.role === 'user' && idx === messages.length - 1}
                    isStreaming={isStreaming}
                    agentLog={agentLog}
                  />
                ))}
                {isStreaming && streamingContent && (
                  <div className="mb-6">
                    <div className="mb-2 flex items-center gap-2">
                      <img src="/logo.png" alt="" className="h-5 w-5 rounded-[5px] object-cover" />
                      <span className="text-[13px] font-semibold text-ivory font-body">Zenith</span>
                    </div>
                    <div className="text-[14px] leading-[1.65] text-ivory/95 font-body">
                      <RenderMessage content={streamingContent} />
                      <span className="ml-0.5 inline-block h-[14px] w-[7px] animate-pulse rounded-[2px] bg-accent/80 align-[-2px]" aria-hidden="true" />
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>
          )}

          <div className="shrink-0 px-3 pb-3 pt-1 md:px-4">
            <div className="mx-auto w-full max-w-[760px]">
              <form onSubmit={handleSubmit} className="relative">
                <div className="rounded-[24px] border border-white/[0.1] bg-[#141415] px-3 pb-2 pt-3 transition-all duration-150 focus-within:border-accent/60 focus-within:ring-[3px] focus-within:ring-accent/25">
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
                  <textarea
                    ref={textareaRef}
                    value={input}
                    onChange={handleInput}
                    onKeyDown={handleKeyDown}
                    rows={1}
                    className="chatbox-textarea max-h-[200px] min-h-[44px] w-full resize-none px-1.5 text-[14px] text-ivory outline-none placeholder:text-ash font-body"
                    placeholder={attachedFileIds.length > 0 ? 'Ask about your data…' : 'Ask Zenith…' }
                    disabled={isStreaming}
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
                        className="flex h-7 max-w-[220px] shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.06] px-2.5 text-[12px] text-ivory transition-colors hover:bg-white/[0.1]"
                      >
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        <span className="truncate">{modelLabel}</span>
                        <span className="material-symbols-outlined shrink-0 text-[14px] text-fog" aria-hidden="true">expand_more</span>
                      </button>
                      {showModelMenu && (
                        <div className="mac-menu-popover absolute bottom-full left-0 z-50 mb-2 max-h-[320px] w-72 overflow-y-auto" role="menu" aria-label="Select model">
                          {(customProviders || []).map((p: any) => (
                            <div key={p.id}>
                              <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ash">{p.name}</p>
                              {(p.models && p.models.length ? p.models : ['']).map((m: string) => {
                                const active = p.id === selectedProviderId && m === selectedModel
                                return (
                                  <button
                                    key={p.id + ':' + m}
                                    role="menuitemradio"
                                    aria-checked={active}
                                    onClick={() => { setSelectedProvider?.(p.id); if (m) setSelectedModel?.(m); setShowModelMenu(false) }}
                                    className="mac-menu-item"
                                  >
                                    <span className="w-4 shrink-0 text-accent" aria-hidden="true">{active && <span className="material-symbols-outlined text-[15px]">check</span>}</span>
                                    <span className="truncate">{m || p.name + ' (default model)'}</span>
                                  </button>
                                )
                              })}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex-1" />
                    <div className="mac-segmented shrink-0" role="group" aria-label="Analysis mode">
                      <button type="button" onClick={() => setAnalysisMode('novice')} aria-pressed={analysisMode === 'novice'} className="flex items-center gap-1 px-2.5 text-[12px]">
                        <span className="material-symbols-outlined text-[14px]" aria-hidden="true">school</span>
                        <span className="hidden xl:inline">Simple</span>
                      </button>
                      <button type="button" onClick={() => setAnalysisMode('expert')} aria-pressed={analysisMode === 'expert'} className="flex items-center gap-1 px-2.5 text-[12px]">
                        <span className="material-symbols-outlined text-[14px]" aria-hidden="true">neurology</span>
                        <span className="hidden xl:inline">Expert</span>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (browserOpen) { window.api?.closeBrowser?.().catch(() => {}); setBrowserOpen(false) }
                        else { window.api?.openBrowser?.('https://duckduckgo.com/').catch(() => {}); setBrowserOpen(true) }
                      }}
                      aria-pressed={browserOpen}
                      aria-label="Toggle browser window"
                      title="Browser window"
                      className={'flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-white/[0.08] ' + (browserOpen ? 'text-accent' : 'text-fog hover:text-ivory')}
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">public</span>
                    </button>
                    <button type="button" aria-label="Voice input" title="Voice input" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-white/[0.08] hover:text-ivory">
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">mic</span>
                    </button>
                    <button
                      type="submit"
                      disabled={!input.trim() || isStreaming}
                      aria-label="Send message"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-[filter] hover:brightness-110 active:brightness-90 disabled:opacity-30"
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">{isStreaming ? 'stop_circle' : 'arrow_upward'}</span>
                    </button>
                  </div>
                </div>
              </form>
              <div className="mt-2 flex items-center justify-between gap-3 px-1 text-[11px] text-ash">
                <span>Enter to send · Shift+Enter for a new line</span>
                <span className="truncate">Zenith can make mistakes. Verify important financial data.</span>
              </div>
            </div>
          </div>
        </div>

        {showWorkspace && (
          <div className="flex w-72 shrink-0 flex-col border-l border-white/[0.08] bg-[#0A0A0C]">
            <div className="flex items-center justify-between border-b border-white/[0.08] p-3">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-accent" aria-hidden="true">folder_open</span>
                <span className="text-[13px] font-semibold text-ivory font-body">Files</span>
              </div>
              <button onClick={() => setShowWorkspace(false)} aria-label="Close files panel" className="text-fog hover:text-ivory">
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
              </button>
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto p-2">
              {uploadedFiles.length === 0 ? (
                <p className="mt-8 text-center text-[11px] text-ash font-body">No files yet</p>
              ) : (
                uploadedFiles.map((f: any) => (
                  <div key={f.id} className="rounded-lg border border-white/[0.08] bg-white/[0.04] p-2">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-[14px] text-fog" aria-hidden="true">description</span>
                      <span className="flex-1 truncate text-[11px] text-ivory font-body">{f.original_name}</span>
                    </div>
                    <div className="mt-2 flex gap-1">
                      <button onClick={() => toggleAttachFile(f.id)} className="flex-1 rounded bg-white/[0.06] py-1 text-[10px] text-fog hover:text-ivory font-body">
                        {attachedFileIds.includes(f.id) ? 'Attached' : 'Attach'}
                      </button>
                      <button onClick={() => deleteUploadedFileAction(f.id)} aria-label="Delete file" className="rounded px-2 py-1 text-[10px] text-loss/60 hover:text-loss">
                        <span className="material-symbols-outlined text-[12px]" aria-hidden="true">delete</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
