import { create } from 'zustand'
import { PROVIDER_MODELS, PROVIDER_NAMES, PROVIDER_BASE_URLS } from '@shared/providerModels'
import { cleanChatText } from '@/utils/chatText'


export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  sources?: Source[]
  toolCalls?: ToolCallInfo[]
  confidence?: number
  reasoning?: string
  thinkingMs?: number
  segments?: any[]
  turnMs?: number
  outputTokens?: number
  tokPerSec?: number
  model?: string
  provider?: string
  timestamp: Date
  attachedFileIds?: string[]
}

export interface UploadedFileMeta {
  id: string
  original_name: string
  mime_type: string
  size_bytes: number
  summary: string
  created_at: string
}

export interface Source {
  url: string
  title: string
  excerpt: string
}

export interface ToolCallInfo {
  id?: string
  name: string
  arguments?: Record<string, unknown>
  status?: 'running' | 'done' | 'error'
  durationMs?: number
  resultPreview?: string
  svg?: string
}

export interface Conversation {
  id: string
  title: string
  messages: Message[]
  createdAt: Date
  updatedAt: Date
}

export interface ProviderConfig {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  models: string[]
  requiresApiKey: boolean
  hasKey?: boolean
}

export interface User {
  id: string
  username: string
  display_name: string
  created_at: string
  last_login: string | null
}

interface ChatState {
  hasCompletedOnboarding: boolean
  setHasCompletedOnboarding: (v: boolean) => void
  currentUser: User | null
  isAuthenticated: boolean
  currentConversation: Conversation | null
  conversations: Conversation[]
  streamingByConv: Record<string, { content: string; reasoning: string; toolCalls: ToolCallInfo[]; segments: any[] }>
  queuedMessages: Record<string, { content: string; analysisMode?: string; fileIds?: string[] }[]>
  cancelledConvs: string[]
  mode: 'managed' | 'byok'
  selectedProviderId: string
  selectedModel: string
  customProviders: ProviderConfig[]
  currentPage: 'chat' | 'history' | 'settings' | 'support' | 'portfolio' | 'benchmark' | 'market' | 'backtester' | 'stock-detail' | 'agents' | 'news' | 'options' | 'alerts'
  pendingBacktestPortfolio: boolean
  setPendingBacktestPortfolio: (v: boolean) => void
  sidebarOpen: boolean
  uploadedFiles: UploadedFileMeta[]
  attachedFileIds: string[]
  setCurrentPage: (page: 'chat' | 'history' | 'settings' | 'support' | 'portfolio' | 'benchmark' | 'market' | 'backtester' | 'stock-detail' | 'agents' | 'news' | 'options' | 'alerts') => void
  setSidebarOpen: (open: boolean) => void
  setMode: (mode: 'managed' | 'byok') => Promise<void>
  setSelectedProvider: (id: string) => Promise<void>
  setSelectedModel: (model: string) => Promise<void>
  updateCustomProvider: (id: string, updates: Partial<ProviderConfig>) => void
  startStreaming: (convId: string) => void
  appendStreamingContent: (convId: string, content: string) => void
  endStreaming: (convId: string) => void
  sendMessage: (content: string, analysisMode?: 'expert' | 'novice', opts?: { skipUserAppend?: boolean }) => Promise<void>
  cancelStreaming: () => void
  removeQueuedMessage: (convId: string, idx: number) => void
  regenerateLast: () => Promise<void>
  loadConversations: () => Promise<void>
  loadConversation: (id: string) => Promise<void>
  deleteConversationAction: (id: string) => Promise<void>
  loadProviders: () => Promise<void>
  saveApiKeyAction: (provider: string, key: string) => Promise<boolean>
  validateApiKeyAction: (provider: string, key: string) => Promise<boolean>
  loadModelsAction: (provider: string) => Promise<any[]>
  initializeApp: () => Promise<void>
  refreshUploadedFiles: (conversationId?: string) => Promise<void>
  uploadFilesAction: (conversationId?: string) => Promise<void>
  deleteUploadedFileAction: (id: string) => Promise<void>
  toggleAttachFile: (id: string) => void
  clearAttachedFiles: () => void
  registerAction: (username: string, password: string, displayName: string) => Promise<{ success: boolean; error?: string }>
  loginAction: (username: string, password: string, rememberMe: boolean) => Promise<{ success: boolean; error?: string }>
  logoutAction: () => Promise<void>
  checkSessionAction: () => Promise<void>
  changePasswordAction: (oldPassword: string, newPassword: string) => Promise<{ success: boolean; error?: string }>
  updateDisplayNameAction: (displayName: string) => Promise<{ success: boolean; error?: string }>
  selectedStock: { symbol: string; name: string; assetType?: 'stock' | 'index' | 'crypto' | 'currency' } | null
  setSelectedStock: (stock: { symbol: string; name: string; assetType?: 'stock' | 'index' | 'crypto' | 'currency' } | null) => void
}

const DEFAULT_PROVIDERS: ProviderConfig[] = Object.entries(PROVIDER_MODELS).filter(([id]) => id !== 'nim').map(([id]) => ({
  id,
  name: PROVIDER_NAMES[id],
  baseUrl: PROVIDER_BASE_URLS[id],
  apiKey: '',
  // No seeded models: lists come only from the live /models fetch per key.
  models: [],
  requiresApiKey: id !== 'ollama' && id !== 'lmstudio',
}))

function stripLeadingNarration(text: string): string {
  const t = text.trimStart()
  const starters = ['running your', 'running the', 'starting with', 'starting', 'testing', 'test run', 'let me', "let's", "i'll", 'i will', 'working on', 'gathering', 'pulling', 'fetching', 'to begin', 'first,', 'now checking', 'now gathering', 'now pulling', "here's", 'here is', 'the first calculation attempt failed', 'calculation attempt failed', 'exponent operators', "i'll retry", 'retrying with', 'let me retry', 'that approach failed']
  const isNarration = (first: string) => {
    const f = first.trim()
    const lower = f.toLowerCase()
    return f.length < 300 && starters.some(st => lower.startsWith(st))
  }
  const paraSplit = t.indexOf('\n\n')
  if (paraSplit >= 0 && isNarration(t.slice(0, paraSplit))) return t.slice(paraSplit).trimStart()
  const nl = t.indexOf('\n')
  if (nl >= 0 && isNarration(t.slice(0, nl)) && t.slice(nl).trim().length > 0) return t.slice(nl).trimStart()
  return text
}

function mapBackendConversation(backend: any): Conversation {
  return { id: backend.id, title: backend.title, messages: [], createdAt: new Date(backend.created_at), updatedAt: new Date(backend.updated_at) }
}

function mapBackendMessage(backend: any): Message {
  return {
    id: backend.id, role: backend.role, content: backend.content,
    sources: backend.sources?.map((s: any) => ({ url: s.url, title: s.title, excerpt: s.excerpt })),
    confidence: backend.confidence,
    reasoning: backend.reasoning || undefined,
    toolCalls: backend.tool_calls || backend.toolCalls,
    thinkingMs: backend.thinking_ms ?? backend.thinkingMs,
    segments: backend.segments,
    turnMs: backend.turn_ms ?? backend.turnMs,
    outputTokens: backend.output_tokens ?? backend.outputTokens,
    tokPerSec: backend.tok_per_sec ?? backend.tokPerSec,
    model: backend.model || undefined,
    provider: backend.provider || undefined,
    timestamp: new Date(backend.created_at),
  }
}

// --- Parallel-chat stream router -------------------------------------------
// One persistent listener set routes every chunk by conversationId into
// streamingByConv, so several chats can stream at once and switching
// conversations never mixes their streams. Untagged payloads (legacy
// agent path) route to the single active stream when there is one.
const pendingStreamEnds = new Map<string, () => void>()
let streamListenersRegistered = false
function ensureStreamListeners(get: any, set: any) {
  if (streamListenersRegistered) return
  const api: any = (window as any).api
  if (!api?.onStreamChunk) return
  streamListenersRegistered = true
  const convOf = (p: any) => (p && typeof p === 'object' && typeof p.conversationId === 'string' ? p.conversationId : undefined)
  const textOf = (p: any) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : ''))
  const route = (conversationId?: string) => {
    if (conversationId) return conversationId
    const map = (get() as any).streamingByConv || {}
    const keys = Object.keys(map)
    return keys.length === 1 ? keys[0] : undefined
  }
  const isCancelled = (id: string) => (((get() as any).cancelledConvs || []) as string[]).includes(id)
  api.onStreamChunk((p: any) => {
    const id = route(convOf(p)); const chunk = textOf(p)
    if (!id || !chunk || isCancelled(id)) return
    set((s: any) => { const cur = s.streamingByConv?.[id] || { content: '', reasoning: '', toolCalls: [], segments: [] }; return { streamingByConv: { ...s.streamingByConv, [id]: { ...cur, content: cur.content + chunk } } } })
  })
  if (api.onReasoning) api.onReasoning((p: any) => {
    const id = route(convOf(p)); const chunk = textOf(p)
    if (!id || !chunk || isCancelled(id)) return
    set((s: any) => { const cur = s.streamingByConv?.[id] || { content: '', reasoning: '', toolCalls: [], segments: [] }; const segs = [...(cur.segments || [])]; const lastSeg: any = segs[segs.length - 1]; if (lastSeg && lastSeg.kind === 'reasoning') { segs[segs.length - 1] = { ...lastSeg, text: lastSeg.text + chunk } } else { segs.push({ kind: 'reasoning', text: chunk, ms: 0, _startedAt: Date.now() }) } return { streamingByConv: { ...s.streamingByConv, [id]: { ...cur, reasoning: cur.reasoning + chunk, segments: segs } } } })
  })
  if (api.onToolActivity) api.onToolActivity((a: any) => {
    const id = route(convOf(a))
    if (!id || !a || isCancelled(id)) return
    set((s: any) => {
      const cur = s.streamingByConv?.[id] || { content: '', reasoning: '', toolCalls: [], segments: [] }
      const list = [...cur.toolCalls]
      const idx = list.findIndex((x: any) => x.id && a.callId && x.id === a.callId)
      const incoming: any = { id: a.callId, name: a.name, arguments: a.arguments, status: a.status, durationMs: a.durationMs, resultPreview: a.resultPreview }
      if (idx >= 0) { const prev: any = list[idx]; list[idx] = { ...prev, ...incoming, arguments: incoming.arguments && Object.keys(incoming.arguments).length ? incoming.arguments : prev.arguments, resultPreview: incoming.resultPreview || prev.resultPreview } }
      else list.push(incoming)
      const segs = [...(cur.segments || [])]
      const sidx = segs.findIndex((x: any) => x.kind === 'tool' && x.id && a.callId && x.id === a.callId)
      if (sidx >= 0) { const prevSeg: any = segs[sidx]; segs[sidx] = { ...prevSeg, status: a.status, durationMs: a.durationMs, resultPreview: a.resultPreview || prevSeg.resultPreview } }
      else {
        const li = segs.length - 1; const ls: any = segs[li]
        if (ls && ls.kind === 'reasoning' && ls._startedAt) { segs[li] = { kind: 'reasoning', text: ls.text, ms: Date.now() - ls._startedAt } }
        segs.push({ kind: 'tool', id: a.callId, name: a.name, arguments: a.arguments, status: a.status, durationMs: a.durationMs, resultPreview: a.resultPreview || '' })
      }
      return { streamingByConv: { ...s.streamingByConv, [id]: { ...cur, toolCalls: list, segments: segs } } }
    })
  })
  if (api.onStreamEnd) api.onStreamEnd((p: any) => {
    const id = route(convOf(p))
    if (!id) return
    pendingStreamEnds.get(id)?.()
  })
}
export const useChatStore = create<ChatState>((set, get) => ({
  hasCompletedOnboarding: false,
  currentUser: null,
  isAuthenticated: false,
  currentConversation: null,
  conversations: [],
  streamingByConv: {},
  queuedMessages: {},
  cancelledConvs: [],
  mode: 'byok',
  selectedProviderId: 'openai',
  selectedModel: 'gpt-4o',
  customProviders: DEFAULT_PROVIDERS,
  currentPage: 'chat',
  pendingBacktestPortfolio: false,
  sidebarOpen: true,
  uploadedFiles: [],
  attachedFileIds: [],
  selectedStock: null,

  setCurrentPage: (page) => set({ currentPage: page }),
  setPendingBacktestPortfolio: (v) => set({ pendingBacktestPortfolio: v }),
  setSelectedStock: (stock) => set({ selectedStock: stock, currentPage: stock ? 'stock-detail' : 'market' }),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setHasCompletedOnboarding: (v) => set({ hasCompletedOnboarding: v }),

  registerAction: async (username, password, displayName) => {
    if (!window.api) return { success: false, error: 'API not available' }
    const result = await window.api.register(username, password, displayName)
    if (result.error) return { success: false, error: result.error }
    if (result.user) {
      set({ currentUser: result.user, isAuthenticated: true })
      return { success: true }
    }
    return { success: false, error: 'Registration failed' }
  },

  loginAction: async (username, password, rememberMe) => {
    if (!window.api) return { success: false, error: 'API not available' }
    const result = await window.api.login(username, password, rememberMe)
    if (result.error) return { success: false, error: result.error }
    if (result.user) {
      set({ currentUser: result.user, isAuthenticated: true })
      return { success: true }
    }
    return { success: false, error: 'Login failed' }
  },

  logoutAction: async () => {
    if (window.api) await window.api.logout()
    set({
      currentUser: null,
      isAuthenticated: false,
      currentConversation: null,
      conversations: [],
      uploadedFiles: [],
      attachedFileIds: [],
      hasCompletedOnboarding: false,
    })
  },

  checkSessionAction: async () => {
    if (!window.api) return
    try {
      const user = await window.api.checkSession()
      if (user) {
        set({ currentUser: user, isAuthenticated: true })
      }
    } catch (err) {
      console.error('checkSession failed:', err)
    }
  },

  changePasswordAction: async (oldPassword, newPassword) => {
    const { currentUser } = get()
    if (!currentUser || !window.api) return { success: false, error: 'Not logged in' }
    return await window.api.changePassword(currentUser.id, oldPassword, newPassword)
  },

  updateDisplayNameAction: async (displayName) => {
    const { currentUser } = get()
    if (!currentUser || !window.api) return { success: false, error: 'Not logged in' }
    const result = await window.api.updateDisplayName(currentUser.id, displayName)
    if (result.success) {
      set({ currentUser: { ...currentUser, display_name: displayName } })
    }
    return result
  },

  setSelectedProvider: async (id) => {
    set({ selectedProviderId: id })
    if (window.api) window.api.setSetting('selectedProvider', id).catch(() => {})
  },

  setSelectedModel: async (model) => {
    set({ selectedModel: model })
    if (window.api) window.api.setSetting('selectedModel', model).catch(() => {})
  },

  // BYOK-only: the managed/NIM mode was removed (upstream NIM model retired).
  // Any legacy 'managed' value is coerced to 'byok' and never touches provider selection.
  setMode: async () => {
    set({ mode: 'byok' })
    if (window.api) window.api.setMode('byok').catch(() => {})
  },

  updateCustomProvider: (id, updates) =>
    set((state) => ({ customProviders: state.customProviders.map((p) => p.id === id ? { ...p, ...updates } : p) })),

  startStreaming: (convId: string) => set((s: any) => ({ streamingByConv: { ...s.streamingByConv, [convId]: { content: '', reasoning: '', toolCalls: [], segments: [], startedAt: Date.now(), model: s.selectedModel, provider: s.selectedProviderId } }, cancelledConvs: (s.cancelledConvs || []).filter((c: string) => c !== convId) })),
  appendStreamingContent: (convId: string, content: string) => set((s: any) => { const cur = s.streamingByConv?.[convId] || { content: '', reasoning: '', toolCalls: [], segments: [] }; return { streamingByConv: { ...s.streamingByConv, [convId]: { ...cur, content: cur.content + content } } } }),
  endStreaming: (convId: string) => set((s: any) => { if (!s.streamingByConv?.[convId]) return s; const next = { ...s.streamingByConv }; delete next[convId]; return { streamingByConv: next } }),

  removeQueuedMessage: (convId: string, idx: number) => set((s: any) => {
    const list = [...(s.queuedMessages?.[convId] || [])]
    list.splice(idx, 1)
    return { queuedMessages: { ...s.queuedMessages, [convId]: list } }
  }),

  cancelStreaming: () => {
    const convId = get().currentConversation?.id
    if (!convId) return
    const st = get() as any
    const entry = st.streamingByConv?.[convId]
    if (!entry) return
    try { (window as any).api?.cancelChat?.(convId) } catch {}
    const partial = (entry.content || '').trim()
    const assistantMessage: Message = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: partial ? cleanChatText(stripLeadingNarration(partial)) + '\n\n_Interrupted by you._' : '_Response stopped._',
      reasoning: entry.reasoning || undefined,
      toolCalls: entry.toolCalls.length ? entry.toolCalls : undefined,
      segments: entry.segments?.length ? entry.segments.map((sg: any) => sg.kind === 'reasoning' && sg._startedAt ? { kind: 'reasoning', text: sg.text, ms: Date.now() - sg._startedAt } : sg) : undefined,
      turnMs: entry.startedAt ? Date.now() - entry.startedAt : undefined,
      model: entry.model,
      provider: entry.provider,
      timestamp: new Date(),
    }
    const current = get().currentConversation
    if (current?.id === convId) set({ currentConversation: { ...current, messages: [...current.messages, assistantMessage], updatedAt: new Date() } })
    set((s: any) => { const next = { ...(s.streamingByConv || {}) }; delete next[convId]; const q = { ...(s.queuedMessages || {}) }; delete q[convId]; return { streamingByConv: next, queuedMessages: q, cancelledConvs: [...(s.cancelledConvs || []), convId] } })
    pendingStreamEnds.delete(convId)
    get().clearAttachedFiles()
  },
  regenerateLast: async () => {
    const conv = get().currentConversation
    if (!conv || (get() as any).streamingByConv?.[conv.id]) return
    const msgs = conv.messages
    let idx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') { idx = i; break }
    }
    if (idx < 0) return
    const userText = msgs[idx].content
    set({ currentConversation: { ...conv, messages: msgs.slice(0, idx + 1) } })
    await get().sendMessage(userText, 'expert', { skipUserAppend: true })
  },

  sendMessage: async (content: string, analysisMode?: 'expert' | 'novice', opts?: { skipUserAppend?: boolean }) => {
    const { currentConversation, mode, attachedFileIds, selectedProviderId, selectedModel } = get()
    const attIds = attachedFileIds.length > 0 ? attachedFileIds.slice() : undefined
    const earlyConvId = currentConversation?.id
    if (earlyConvId && !opts?.skipUserAppend && (get() as any).streamingByConv?.[earlyConvId]) {
      const item = { content, analysisMode: analysisMode || 'expert', fileIds: attIds }
      set((s: any) => ({ queuedMessages: { ...s.queuedMessages, [earlyConvId]: [...(s.queuedMessages?.[earlyConvId] || []), item] } }))
      return
    }

    const userMessage: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      timestamp: new Date(),
      attachedFileIds: attIds,
    }

    let conv = currentConversation
    if (opts?.skipUserAppend && conv) {
      // Regenerate: the trailing assistant message was already trimmed.
    } else if (!conv) {
      conv = { id: crypto.randomUUID(), title: content.slice(0, 80), messages: [userMessage], createdAt: new Date(), updatedAt: new Date() }
      set({ currentConversation: conv })
    } else {
      set({ currentConversation: { ...conv, messages: [...conv.messages, userMessage], updatedAt: new Date() } })
    }

    const targetConvId = conv.id
    // Keep the sessions list current immediately (sidebar + History read
    // from it): new chats appear at once, continued chats move to front.
    set((s: any) => {
      const existing = (s.conversations || []).find((c: any) => c.id === targetConvId)
      const summary = { id: targetConvId, title: existing?.title || conv.title || content.slice(0, 80), messages: existing?.messages || [], createdAt: existing?.createdAt || conv.createdAt || new Date(), updatedAt: new Date() }
      return { conversations: [summary, ...(s.conversations || []).filter((c: any) => c.id !== targetConvId)] }
    })
    get().startStreaming(targetConvId)
    ensureStreamListeners(get, set)
    const sendStartedAt = Date.now()

    let pendingResult: any = null
    let appended = false
    const appendAssistant = (finalContent: string, sources?: any, confidence?: any, extra?: { reasoning?: string; toolCalls?: any[]; thinkingMs?: number; segments?: any[]; turnMs?: number; outputTokens?: number; tokPerSec?: number; model?: string; provider?: string }) => {
      if (appended) return
      const st = get() as any
      if ((st.cancelledConvs || []).includes(targetConvId)) return
      finalContent = cleanChatText(stripLeadingNarration(finalContent))
      appended = true
      const entry = st.streamingByConv?.[targetConvId]
      const assistantMessage: Message = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: finalContent,
        sources,
        confidence,
        reasoning: extra?.reasoning ?? entry?.reasoning ?? undefined,
        toolCalls: extra?.toolCalls ?? (entry?.toolCalls?.length ? entry.toolCalls : undefined),
        thinkingMs: extra?.thinkingMs ?? (sendStartedAt ? Date.now() - sendStartedAt : undefined),
        segments: extra?.segments ?? (entry?.segments ? entry.segments.map((sg: any) => sg.kind === 'reasoning' && sg._startedAt ? { kind: 'reasoning', text: sg.text, ms: Date.now() - sg._startedAt } : sg) : undefined),
        turnMs: extra?.turnMs ?? (sendStartedAt ? Date.now() - sendStartedAt : undefined),
        outputTokens: extra?.outputTokens,
        tokPerSec: extra?.tokPerSec,
        model: extra?.model,
        provider: extra?.provider,
        timestamp: new Date(),
      }
      const curNow = get().currentConversation
      if (curNow?.id === targetConvId) {
        set({ currentConversation: { ...curNow, messages: [...curNow.messages, assistantMessage], updatedAt: new Date() } })
        get().clearAttachedFiles()
      }
      get().endStreaming(targetConvId)
      pendingStreamEnds.delete(targetConvId)
    }
    pendingStreamEnds.set(targetConvId, () => {
      const entry = (get() as any).streamingByConv?.[targetConvId]
      const fallback = 'No response received from the AI provider. Please check your API key and try again.'
      appendAssistant(entry?.content || fallback, pendingResult?.sources, pendingResult?.confidence, { reasoning: pendingResult?.reasoning, toolCalls: pendingResult?.toolCalls, segments: pendingResult?.segments, thinkingMs: pendingResult?.thinkingMs, turnMs: pendingResult?.turnMs, outputTokens: pendingResult?.outputTokens, tokPerSec: pendingResult?.tokPerSec, model: pendingResult?.model, provider: pendingResult?.provider })
    })
    try {
      const result = await Promise.race([
        window.api.sendMessage({ message: content, conversationId: targetConvId, mode, fileIds: attIds, analysisMode: analysisMode || 'expert', provider: selectedProviderId || undefined, model: selectedModel || undefined }),
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('timeout')), 600000))
      ])
      pendingResult = result
      if (result && (result as any).content) {
        if (!appended) {
          appendAssistant((result as any).content, (result as any).sources, (result as any).confidence, { reasoning: (result as any).reasoning, toolCalls: (result as any).toolCalls, segments: (result as any).segments, thinkingMs: (result as any).thinkingMs, turnMs: (result as any).turnMs, outputTokens: (result as any).outputTokens, tokPerSec: (result as any).tokPerSec, model: (result as any).model, provider: (result as any).provider })
        } else {
          // chat-end fired first and appended a bare message: enrich it
          // in place with the authoritative result fields (model, tok/s).
          const curNow = get().currentConversation
          if (curNow?.id === targetConvId) {
            const patchedMessages = curNow.messages.map((m, i) =>
              i === curNow.messages.length - 1 && m.role === 'assistant'
                ? { ...m, sources: (result as any).sources || m.sources, confidence: (result as any).confidence ?? m.confidence, reasoning: (result as any).reasoning || m.reasoning, toolCalls: (result as any).toolCalls?.length ? (result as any).toolCalls : m.toolCalls, segments: (result as any).segments?.length ? (result as any).segments : m.segments, thinkingMs: (result as any).thinkingMs ?? m.thinkingMs, turnMs: (result as any).turnMs ?? m.turnMs, outputTokens: (result as any).outputTokens ?? m.outputTokens, tokPerSec: (result as any).tokPerSec ?? m.tokPerSec, model: (result as any).model || m.model, provider: (result as any).provider || m.provider }
                : m
            )
            set({ currentConversation: { ...curNow, messages: patchedMessages } })
          }
        }
      }
    } catch (err) {
      console.error('Failed to send message:', err)
      get().endStreaming(targetConvId)
      pendingStreamEnds.delete(targetConvId)
    }
    const wasCancelled = ((get() as any).cancelledConvs || []).includes(targetConvId)
    set((s: any) => ({ cancelledConvs: (s.cancelledConvs || []).filter((c: string) => c !== targetConvId) }))
    if (attIds && attIds.length > 0) {
      set({ attachedFileIds: [] })
    }
    const queuedNow: any[] = (get() as any).queuedMessages?.[targetConvId] || []
    if (!wasCancelled && queuedNow.length > 0) {
      const [nextQ, ...restQ] = queuedNow
      set((s: any) => ({ queuedMessages: { ...s.queuedMessages, [targetConvId]: restQ } }))
      if (nextQ?.fileIds) set({ attachedFileIds: nextQ.fileIds })
      void get().sendMessage(nextQ.content, nextQ.analysisMode)
    }
  },

  loadConversations: async () => {
    if (!window.api) return
    try {
      const c = await Promise.race([
        window.api.getConversations(),
        new Promise<any[]>((_, r) => setTimeout(() => r(new Error('t')), 5000))
      ])
      set({ conversations: c.map(mapBackendConversation) })
    } catch (e) { console.error(e) }
  },

  loadConversation: async (id: string) => {
    if (!window.api) return
    try {
      const messages = await Promise.race([
        window.api.getMessages(id),
        new Promise<any[]>((_, r) => setTimeout(() => r(new Error('t')), 5000))
      ])
      const conv = get().conversations.find((c) => c.id === id)
      set({ currentConversation: { id, title: conv?.title || 'Conversation', messages: messages.map(mapBackendMessage), createdAt: conv?.createdAt || new Date(), updatedAt: conv?.updatedAt || new Date() }, currentPage: 'chat' })
    } catch (e) { console.error(e) }
  },

  deleteConversationAction: async (id: string) => {
    if (!window.api) return
    try {
      await Promise.race([
        window.api.deleteConversation(id),
        new Promise<boolean>((_, r) => setTimeout(() => r(new Error('t')), 5000))
      ])
      set((s) => ({ conversations: s.conversations.filter((c) => c.id !== id), currentConversation: s.currentConversation?.id === id ? null : s.currentConversation }))
    } catch (e) { console.error(e) }
  },

  loadProviders: async () => {
    if (!window.api) return
    try {
      const providers = await Promise.race([
        window.api.getProviders(),
        new Promise<any[]>((_, r) => setTimeout(() => r(new Error('t')), 5000))
      ])
      set({ customProviders: providers.map((p: any) => ({ id: p.id, name: p.name, baseUrl: p.base_url, apiKey: '', models: p.models || [], requiresApiKey: p.requires_api_key, hasKey: p.has_key ?? p.hasKey ?? false })) })
    } catch (e) { console.error(e) }
  },

  saveApiKeyAction: async (provider: string, key: string): Promise<boolean> => {
    if (!window.api) return false
    try {
      const result = await Promise.race([
        window.api.saveApiKey(provider, key),
        new Promise<false>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))
      ])
      return result as boolean
    } catch (e) {
      console.error('saveApiKey failed:', e)
      return false
    }
  },

  validateApiKeyAction: async (provider: string, key: string): Promise<boolean> => {
    if (!window.api) return false
    try {
      const result = await Promise.race([
        window.api.validateApiKey(provider, key),
        new Promise<false>((_, reject) => setTimeout(() => reject(new Error('timeout')), 10000))
      ])
      return result as boolean
    } catch (e) {
      console.error('validateApiKey failed:', e)
      return false
    }
  },

  loadModelsAction: async (provider: string): Promise<any[]> => {
    if (!window.api) return []
    try {
      const result = await Promise.race([
        window.api.getModels(provider),
        new Promise<any[]>((_, reject) => setTimeout(() => reject(new Error('timeout')), 10000))
      ])
      return result as any[]
    } catch (e) {
      console.error('loadModels failed:', e)
      return []
    }
  },

  initializeApp: async () => {
    if (!window.api) { set({ hasCompletedOnboarding: true }); return }
    try {
      set({ mode: 'byok' })

      get().loadProviders().catch(() => {})

      const savedProvider = await Promise.race([
        window.api.getSetting('selectedProvider'),
        new Promise<null>((_, r) => setTimeout(() => r(new Error('t')), 3000))
      ]).catch(() => null)
      const savedModel = await Promise.race([
        window.api.getSetting('selectedModel'),
        new Promise<null>((_, r) => setTimeout(() => r(new Error('t')), 3000))
      ]).catch(() => null)
      if (savedProvider) set({ selectedProviderId: savedProvider })
      if (savedModel) set({ selectedModel: savedModel })

      get().loadConversations().catch(() => {})
      get().refreshUploadedFiles().catch(() => {})
      set({ hasCompletedOnboarding: true })
    } catch (err) {
      console.error('Failed to initialize app:', err)
      set({ hasCompletedOnboarding: true })
    }
  },

  refreshUploadedFiles: async (conversationId?: string) => {
    if (!window.api) return
    try {
      const files = await window.api.listFiles(conversationId)
      set({ uploadedFiles: files || [] })
    } catch (e) {
      console.error('refreshUploadedFiles failed:', e)
    }
  },

  uploadFilesAction: async (conversationId?: string) => {
    if (!window.api) return
    const result = await window.api.uploadFiles(conversationId)
    if (result?.files && result.files.length > 0) {
      const newIds = result.files.map((f: any) => f.id)
      await get().refreshUploadedFiles(conversationId)
      set((s) => ({
        attachedFileIds: Array.from(new Set([...s.attachedFileIds, ...newIds])),
      }))
    }
  },

  deleteUploadedFileAction: async (id: string) => {
    if (!window.api) return
    try {
      await window.api.deleteFile(id)
      set((s) => ({
        uploadedFiles: s.uploadedFiles.filter((f) => f.id !== id),
        attachedFileIds: s.attachedFileIds.filter((fid) => fid !== id),
      }))
    } catch (e) {
      console.error('deleteUploadedFileAction failed:', e)
    }
  },

  toggleAttachFile: (id: string) =>
    set((s) => ({
      attachedFileIds: s.attachedFileIds.includes(id)
        ? s.attachedFileIds.filter((x) => x !== id)
        : [...s.attachedFileIds, id],
    })),

  clearAttachedFiles: () => set({ attachedFileIds: [] }),
}))
