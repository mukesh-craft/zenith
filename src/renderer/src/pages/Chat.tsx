import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useChatStore } from '@/state/useChatStore'
import { RenderMessage } from '@/utils/renderMessage'

const PHASE_LABELS: Record<string, { text: string; icon: string; color: string }> = {
  init: { text: 'Initializing...', icon: 'rocket_launch', color: 'text-brass' },
  intent: { text: 'Understanding your question...', icon: 'psychology', color: 'text-brass' },
  price: { text: 'Fetching live market data...', icon: 'payments', color: 'text-brass' },
  sentiment: { text: 'Scanning news & sentiment...', icon: 'newspaper', color: 'text-fog' },
  financials: { text: 'Analyzing financials...', icon: 'analytics', color: 'text-ash' },
  synthesize: { text: 'Generating report...', icon: 'auto_awesome', color: 'text-brass' },
  verify: { text: 'Verifying data accuracy...', icon: 'verified', color: 'text-gain' },
  done: { text: 'Analysis complete', icon: 'check_circle', color: 'text-gain' },
  error: { text: 'Encountered an issue', icon: 'error', color: 'text-loss' },
  researcher: { text: 'Researching markets & news…', icon: 'search', color: 'text-brass' },
  quant: { text: 'Backtesting & modeling…', icon: 'insights', color: 'text-brass' },
  risk: { text: 'Stress-testing & benchmarking…', icon: 'shield', color: 'text-brass' },
  swarm: { text: 'Coordinating swarm…', icon: 'hub', color: 'text-brass' },
  synthesizer: { text: 'Synthesizing answer…', icon: 'auto_awesome', color: 'text-brass' },
}

function dedupeSteps(log: { phase: string; message: string; detail?: string }[]) {
  const seen = new Map<string, { phase: string; message: string; detail?: string }>()
  for (const e of log) seen.set(`${e.phase}:${e.message}`, e)
  return Array.from(seen.values()).slice(-5)
}

const QUICK_ACTIONS = [
  { tag: 'IDX', text: 'Deep Dive into NSE Indices' },
  { tag: 'CMP', text: 'Compare ICICI Bank & HDFC Bank' },
  { tag: 'CAP', text: 'Explain Market Capitalisation' },
  { tag: 'GLD', text: 'Analyze Gold performance trends' },
]

const MessageItem = React.memo(({ msg, isLastUserMsg, isStreaming, agentLog }: {
  msg: any
  isLastUserMsg: boolean
  isStreaming: boolean
  agentLog: any[]
}) => {
  const showAgentLog = isLastUserMsg && isStreaming && agentLog.length > 0
  return (
    <React.Fragment>
      <div className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} mb-3`}>
        <div className={`max-w-[80%] ${msg.role === 'user'
          ? 'bg-brass/10 border border-brass/20 rounded-lg rounded-tr-sm'
          : 'bg-slate border border-hairline rounded-lg rounded-tl-sm'
          } p-3`}>
          <div className="flex items-center gap-1.5 mb-1.5">
            <span className={`material-symbols-outlined text-[14px] ${msg.role === 'user' ? 'text-brass' : 'text-fog'}`}>
              {msg.role === 'user' ? 'person' : 'smart_toy'}
            </span>
            <span className="text-[10px] font-medium text-ash uppercase tracking-wide font-body">
              {msg.role === 'user' ? 'You' : 'Zenith AI'}
            </span>
          </div>
          <div className="text-[13px] leading-relaxed text-ivory font-body">
            {msg.role === 'user' ? (
              <p className="whitespace-pre-wrap">{msg.content}</p>
            ) : (
              <RenderMessage content={msg.content} />
            )}
          </div>
        </div>
      </div>
      {showAgentLog && (
        <div className="ml-4 mb-3">
          <p className="text-[10px] uppercase tracking-wide text-ash font-body mb-1">AI is analyzing…</p>
          <div className="space-y-1">
            {dedupeSteps(agentLog).map((e, i) => (
              <div key={i} className="flex items-center gap-2 text-[11px] text-ash">
                <span className={`material-symbols-outlined text-[12px] ${(PHASE_LABELS[e.phase] || PHASE_LABELS.price).color}`}>
                  {(PHASE_LABELS[e.phase] || PHASE_LABELS.price).icon}
                </span>
                <span className="font-body">{e.message}</span>
                {e.detail && <span className="opacity-40 truncate max-w-[150px] font-mono">— {e.detail}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
    </React.Fragment>
  )
})
MessageItem.displayName = 'MessageItem'

export default function Chat() {
  const {
    currentConversation,
    isStreaming,
    streamingContent,
    sendMessage,
    uploadedFiles,
    attachedFileIds,
    uploadFilesAction,
    deleteUploadedFileAction,
    toggleAttachFile,
    refreshUploadedFiles,
  } = useChatStore()

  const [input, setInput] = useState('')
  const [agentPhase, setAgentPhase] = useState<string | null>(null)
  const [agentLog, setAgentLog] = useState<{ phase: string; message: string; detail?: string; ts: number }[]>([])
  const [showWorkspace, setShowWorkspace] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [analysisMode, setAnalysisMode] = useState<'expert' | 'novice'>('expert')
  const [isInputFocused, setIsInputFocused] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const scrollRaf = useRef<number | null>(null)
  const currentConvId = currentConversation?.id

  useEffect(() => {
    if (scrollRaf.current) return
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null
      messagesEndRef.current?.scrollIntoView({ behavior: 'auto' })
    })
  }, [currentConversation?.messages, streamingContent])

  useEffect(() => {
    if (!isStreaming) {
      setAgentPhase(null)
      return
    }
    setAgentPhase('price')
    setAgentLog([])
  }, [isStreaming])

  useEffect(() => {
    if (!window.api?.onAgentStatus) return
    const handler = (e: { phase: string; message: string; detail?: string; ts: number }) => {
      setAgentPhase(e.phase)
      setAgentLog((prev) => [...prev.slice(-20), e])
    }
    window.api.onAgentStatus(handler)
    return () => {
      if (window.api?.removeAgentStatusListener) window.api.removeAgentStatusListener()
    }
  }, [])

  useEffect(() => {
    if (showWorkspace && currentConvId) refreshUploadedFiles(currentConvId)
  }, [showWorkspace])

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
    if (fileInputRef.current) {
      fileInputRef.current.click()
    }
  }, [])

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    setUploading(true)
    try {
      await uploadFilesAction(currentConvId || undefined)
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }, [currentConvId, uploadFilesAction])

  const messages = useMemo(() => currentConversation?.messages || [], [currentConversation?.messages])
  const hasMessages = messages.length > 0

  return (
    <div className="flex flex-col h-screen bg-ink">
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        accept=".csv,.json,.txt"
        multiple
        onChange={handleFileChange}
      />

      {/* Header */}
      <div className="flex-shrink-0 px-4 py-3 border-b border-hairline bg-ink/80 backdrop-blur-md">
        <div className="flex items-center justify-between flex-wrap gap-2 max-w-4xl mx-auto">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-brass/10 flex items-center justify-center">
              <span className="material-symbols-outlined text-[20px] text-brass">account_balance</span>
            </div>
            <div>
              <h1 className="text-sm font-semibold text-ivory leading-tight font-body">Zenith AI</h1>
              <p className="text-[10px] text-ash font-mono">Finance Agent</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {agentPhase && agentPhase !== 'done' && (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate border border-hairline">
                <span className={`material-symbols-outlined text-[14px] animate-spin ${(PHASE_LABELS[agentPhase] || PHASE_LABELS.price).color}`}>
                  {(PHASE_LABELS[agentPhase] || PHASE_LABELS.price).icon}
                </span>
                <span className="text-[11px] text-fog font-body">
                  {(PHASE_LABELS[agentPhase] || PHASE_LABELS.price).text}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0">
          {!hasMessages ? (
            /* Welcome Screen — spec Section 5 */
              <div className="flex-1 flex flex-col items-center justify-center p-6 max-w-4xl mx-auto w-full overflow-y-auto">
              {/* 5.1 Header Row */}
              <div className="w-full flex flex-col md:flex-row gap-6 mb-10 items-start">
                <div className="flex-1">
                  <h2 className="font-display text-[30px] font-semibold text-ivory tracking-tight leading-tight mb-1">
                    Welcome to Zenith
                  </h2>
                  <p className="text-fog text-[14px] font-body">
                    Live indices, sector comparisons, and portfolio checks in one place.
                  </p>
                </div>
                {/* Module 1 card */}
                <div className="w-full md:w-72 bg-slate border border-hairline rounded-lg p-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-brassDim flex items-center justify-center flex-shrink-0">
                      <span className="material-symbols-outlined text-[20px] text-brass">settings_suggest</span>
                    </div>
                    <div>
                      <span className="text-[14px] font-semibold text-ivory font-body block">Module 1</span>
                      <p className="text-[13px] text-fog font-body leading-snug mt-0.5">
                        Analyze stocks, compare investments, and get financial insights backed by multiple sources.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* 5.2 Central Prompt */}
              <p className="text-fog text-[15px] font-body mb-6">How can I help you today?</p>

              {/* 5.3 Quick-Action Ledger List */}
              <div className="w-full max-w-[560px]">
                {QUICK_ACTIONS.map((action, i) => (
                  <button
                    key={i}
                    onClick={() => setInput(action.text)}
                    className="w-full flex items-center justify-between px-4 py-3.5 border-b border-hairline hover:bg-white/[0.03] transition-colors duration-150 group text-left last:border-b-0"
                  >
                    <div className="flex items-center gap-3">
                      <span className="brass-tag">{action.tag}</span>
                      <span className="text-[14px] text-ivory font-body">{action.text}</span>
                    </div>
                    <span className="text-ash group-hover:text-brass transition-colors duration-150 font-body text-[16px]">→</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Messages List */
            <div className="flex-1 overflow-y-auto px-4 py-4">
              <div className="max-w-3xl mx-auto space-y-1">
                {messages.map((msg, idx) => (
                  <MessageItem
                    key={msg.id}
                    msg={msg}
                    isLastUserMsg={msg.role === 'user' && idx === messages.length - 1}
                    isStreaming={isStreaming}
                    agentLog={agentLog}
                  />
                ))}
                {isStreaming && streamingContent && (
                  <div className="flex justify-start mb-3">
                    <div className="max-w-[80%] bg-slate border border-hairline rounded-lg rounded-tl-sm p-3">
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <span className="material-symbols-outlined text-[14px] text-fog">smart_toy</span>
                        <span className="text-[10px] font-medium text-ash uppercase tracking-wide font-body">Zenith AI</span>
                      </div>
                      <div className="text-[13px] leading-relaxed text-ivory font-body">
                        <RenderMessage content={streamingContent} />
                      </div>
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>
          )}
        </div>

        {/* Workspace Sidebar */}
        {showWorkspace && (
          <div className="w-72 flex-shrink-0 border-l border-hairline bg-slate flex flex-col">
            <div className="p-3 border-b border-hairline flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-brass">folder_open</span>
                <span className="text-[13px] font-semibold text-ivory font-body">Files</span>
              </div>
              <button onClick={() => setShowWorkspace(false)} className="text-fog hover:text-ivory">
                <span className="material-symbols-outlined text-[16px]">close</span>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {uploadedFiles.length === 0 ? (
                <p className="text-[11px] text-ash text-center mt-8 font-body">
                  No files yet
                </p>
              ) : (
                uploadedFiles.map((f) => (
                  <div key={f.id} className="p-2 rounded-lg bg-slateRaised border border-hairline">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-[14px] text-fog">description</span>
                      <span className="text-[11px] text-ivory truncate flex-1 font-body">{f.original_name}</span>
                    </div>
                    <div className="flex gap-1 mt-2">
                      <button onClick={() => toggleAttachFile(f.id)} className="flex-1 text-[10px] py-1 rounded bg-ink text-fog hover:text-ivory font-body">
                        {attachedFileIds.includes(f.id) ? 'Attached' : 'Attach'}
                      </button>
                      <button onClick={() => deleteUploadedFileAction(f.id)} className="text-[10px] py-1 px-2 rounded text-loss/60 hover:text-loss">
                        <span className="material-symbols-outlined text-[12px]">delete</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* 5.4 Footer Input Panel */}
      <div className="flex-shrink-0 border-t border-hairline bg-ink">
        <div className="max-w-3xl mx-auto p-3 pb-4">
          {/* Attached Files */}
          {attachedFileIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {attachedFileIds.map((id) => {
                const f = uploadedFiles.find((x) => x.id === id)
                if (!f) return null
                return (
                  <span key={id} className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-brassDim text-brass font-body">
                    <span className="material-symbols-outlined text-[12px]">description</span>
                    {f.original_name}
                    <button onClick={() => toggleAttachFile(id)} className="hover:text-ivory ml-0.5">
                      <span className="material-symbols-outlined text-[12px]">close</span>
                    </button>
                  </span>
                )
              })}
            </div>
          )}

          {/* Segmented Toggle */}
          <div className="flex items-center justify-center mb-3">
            <div className="inline-flex items-center bg-slate rounded-full p-0.5 border border-hairline">
              <button
                onClick={() => setAnalysisMode('novice')}
                className={`flex items-center gap-1.5 text-[12px] px-4 py-1.5 rounded-full transition-all duration-150 font-body font-medium ${
                  analysisMode === 'novice'
                    ? 'bg-primary text-white'
                    : 'text-fog hover:text-ivory'
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">school</span>
                Simple
              </button>
              <button
                onClick={() => setAnalysisMode('expert')}
                className={`flex items-center gap-1.5 text-[12px] px-4 py-1.5 rounded-full transition-all duration-150 font-body font-medium ${
                  analysisMode === 'expert'
                    ? 'bg-primary text-white'
                    : 'text-fog hover:text-ivory'
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">neurology</span>
                Expert
              </button>
            </div>
          </div>

          {/* Chat Input Bar — pill shape per spec */}
          <form onSubmit={handleSubmit} className="relative">
            <div className={`flex items-end gap-2 bg-slate rounded-full border transition-all duration-150 ${
              isInputFocused
                ? 'border-brass'
                : 'border-hairline'
            }`}>
              {/* File Upload */}
              <button
                type="button"
                onClick={handleFileUpload}
                disabled={uploading}
                className="flex-shrink-0 p-2.5 ml-2 transition-colors disabled:opacity-40 text-fog hover:text-brass"
                title="Upload file"
              >
                <span className="material-symbols-outlined text-[20px]">{uploading ? 'sync' : 'add_circle'}</span>
              </button>

              {/* Textarea */}
              <textarea
                ref={textareaRef}
                value={input}
                onChange={handleInput}
                onKeyDown={handleKeyDown}
                onFocus={() => setIsInputFocused(true)}
                onBlur={() => setIsInputFocused(false)}
                rows={1}
                className="flex-1 bg-transparent border-none text-[14px] text-ivory resize-none focus:ring-0 placeholder:text-ash py-3 min-h-[44px] max-h-[200px] font-body"
                placeholder={attachedFileIds.length > 0 ? 'Ask about your data...' : 'Ask your intelligent financial query here…'}
                disabled={isStreaming}
              />

              {/* Mic */}
              <button type="button" className="flex-shrink-0 p-2 text-fog hover:text-ivory transition-colors">
                <span className="material-symbols-outlined text-[20px]">mic</span>
              </button>

              {/* Send Button — brass circle */}
              <button
                type="submit"
                disabled={!input.trim() || isStreaming}
                className="flex-shrink-0 w-8 h-8 m-1 rounded-full bg-primary flex items-center justify-center transition-[filter] disabled:opacity-30 hover:brightness-110 active:brightness-90"
              >
                <span className="material-symbols-outlined text-[18px] text-white" aria-hidden="true">{isStreaming ? 'stop_circle' : 'send'}</span>
              </button>
            </div>
          </form>

          <p className="text-[12px] text-ash mt-2 text-center font-mono">
            Zenith can make mistakes. Verify important financial data.
          </p>
        </div>
      </div>
    </div>
  )
}
