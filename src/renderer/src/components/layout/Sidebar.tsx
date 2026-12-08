import { useState } from 'react'
import { useChatStore } from '@/state/useChatStore'

// Source-list sidebar in the style of modern macOS/OpenCode shells:
// minimal top actions (Home / Search sessions / New session), then the
// user's own sessions, then grouped app pages. Quiet selection highlight.
const marketItems = [
  { id: 'market', label: 'Market', icon: 'show_chart' },
  { id: 'portfolio', label: 'Portfolio', icon: 'account_balance_wallet' },
  { id: 'news', label: 'News', icon: 'public' },
]
const toolItems = [
  { id: 'backtester', label: 'Backtester', icon: 'analytics' },
  { id: 'benchmark', label: 'Benchmark', icon: 'speed' },
  { id: 'agents', label: 'Agent Creator', icon: 'auto_awesome' },
  { id: 'options', label: 'Options Lab', icon: 'call_split' },
  { id: 'alerts', label: 'Alerts', icon: 'notifications_active' },
]

export default function Sidebar() {
  const currentPage = useChatStore((s) => s.currentPage)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const sidebarOpen = useChatStore((s) => s.sidebarOpen)
  const conversations = useChatStore((s) => s.conversations)
  const currentConversation = useChatStore((s) => s.currentConversation)
  const loadConversation = useChatStore((s) => s.loadConversation)
  const deleteConversationAction = useChatStore((s) => s.deleteConversationAction)
  const streamingByConv = useChatStore((s) => s.streamingByConv)
  const [width, setWidth] = useState(() => {
    try {
      const w = parseInt(localStorage.getItem('zenithSidebarWidth') || '232')
      return isNaN(w) ? 232 : Math.min(360, Math.max(190, w))
    } catch { return 232 }
  })
  const onResizeStart = (e: { preventDefault: () => void; clientX: number }) => {
    e.preventDefault()
    const startX = e.clientX
    let lastW = width
    const move = (ev: PointerEvent) => {
      lastW = Math.min(360, Math.max(190, width + (ev.clientX - startX)))
      setWidth(lastW)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      try { localStorage.setItem('zenithSidebarWidth', String(lastW)) } catch {}
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  if (!sidebarOpen) return null

  const rowClass = (active: boolean) =>
    'flex h-[32px] w-full items-center gap-2.5 rounded-lg px-2 text-left text-[14px] leading-snug transition-colors ' +
    (active ? 'bg-white/[0.07] text-ivory font-medium' : 'text-ivory/75 hover:bg-white/[0.04] hover:text-ivory')

  const iconClass = (active: boolean) =>
    'material-symbols-outlined text-[18px] leading-none shrink-0 ' + (active ? 'text-ivory' : 'text-fog')

  const goHome = () => setCurrentPage('chat')
  const newSession = () => {
    const cur = useChatStore.getState().currentConversation
    if (cur && (cur.messages || []).length === 0) { setCurrentPage('chat'); return }
    const id = crypto.randomUUID()
    const now = new Date()
    const conv = { id, title: '', messages: [], createdAt: now, updatedAt: now }
    useChatStore.setState((s: any) => ({ currentConversation: conv, conversations: [conv, ...(s.conversations || []).filter((c: any) => c.id !== id)] }))
    try { (useChatStore.getState() as any).clearAttachedFiles?.() } catch {}
    setCurrentPage('chat')
  }

  const renderItem = (item: { id: string; label: string; icon: string }) => {
    const isActive = currentPage === item.id
    return (
      <button key={item.id} onClick={() => setCurrentPage(item.id as any)} aria-current={isActive ? 'page' : undefined} className={rowClass(isActive)}>
        <span className={iconClass(isActive)} aria-hidden="true">{item.icon}</span>
        <span className="truncate">{item.label}</span>
      </button>
    )
  }

  const homeActive = currentPage === 'chat' && !currentConversation

  return (
    <aside className="mac-sidebar relative hidden md:flex shrink-0 flex-col h-screen" style={{ width }} aria-label="Sidebar">
      <div className="absolute right-[-3px] top-0 bottom-0 z-20 w-[6px] cursor-col-resize transition-colors hover:bg-white/[0.10]" onPointerDown={onResizeStart} aria-hidden="true" />
      <div className="h-[52px] shrink-0" aria-hidden="true" />

      <div className="flex items-center gap-2 px-4 pb-4">
        <img src="/logo.png" alt="Zenith Finance" className="h-[26px] w-[26px] shrink-0 aspect-square" />
        <span className="font-display text-[16px] font-bold leading-none tracking-[-0.02em] text-ivory">Zenith Finance</span>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-2" aria-label="Primary">
        <div className="flex flex-col gap-0.5">
          <button onClick={goHome} aria-current={homeActive ? 'page' : undefined} className={rowClass(homeActive)}>
            <span className={iconClass(homeActive)} aria-hidden="true">home</span>
            <span className="truncate">Home</span>
          </button>
          <button onClick={() => setCurrentPage('history')} aria-current={currentPage === 'history' ? 'page' : undefined} className={rowClass(currentPage === 'history')}>
            <span className={iconClass(currentPage === 'history')} aria-hidden="true">search</span>
            <span className="truncate">Search sessions</span>
          </button>
          <button onClick={newSession} className={rowClass(false)}>
            <span className={iconClass(false)} aria-hidden="true">edit_square</span>
            <span className="truncate">New session</span>
          </button>
        </div>

        {conversations.length > 0 && (
          <div className="mt-4 flex flex-col gap-0.5">
            {conversations.slice(0, 14).map((conv: any) => {
              const active = currentPage === 'chat' && currentConversation?.id === conv.id
              return (
                <button
                  key={conv.id}
                  onClick={() => { loadConversation(conv.id); setCurrentPage('chat') }}
                  aria-current={active ? 'page' : undefined}
                  className={'group flex h-[32px] w-full items-center gap-2.5 rounded-lg px-2 text-left text-[14px] leading-snug transition-colors ' + (active ? 'bg-white/[0.07] text-ivory font-medium' : 'text-ivory/75 hover:bg-white/[0.04] hover:text-ivory')}
                >
                  {(streamingByConv as any)?.[conv.id] && (
                    <span className="relative flex h-2 w-2 shrink-0" role="img" aria-label="Running" title="Running">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#3CD1C6] opacity-60" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-[#3CD1C6]" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate">{conv.title || 'New session'}</span>
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Delete session"
                    title="Delete session"
                    onClick={(e) => { e.stopPropagation(); deleteConversationAction(conv.id) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); deleteConversationAction(conv.id) } }}
                    className="shrink-0 text-fog opacity-0 transition-opacity hover:text-loss group-hover:opacity-100"
                  >
                    <span className="material-symbols-outlined text-[14px] leading-snug" aria-hidden="true">close</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}

        <div className="mt-6 px-2">
          <p className="pb-1 text-[12px] font-semibold tracking-[0.04em] text-fog/80">Research</p>
          <div className="flex flex-col gap-0.5">{marketItems.map(renderItem)}</div>
        </div>
        <div className="mt-5 px-2">
          <p className="pb-1 text-[12px] font-semibold tracking-[0.04em] text-fog/80">Tools</p>
          <div className="flex flex-col gap-0.5">{toolItems.map(renderItem)}</div>
        </div>
        <div className="mt-5 px-2">
          <p className="pb-1 text-[12px] font-semibold tracking-[0.04em] text-fog/80">General</p>
          <div className="flex flex-col gap-0.5">
            {renderItem({ id: 'settings', label: 'Settings', icon: 'settings' })}
            {renderItem({ id: 'support', label: 'Support', icon: 'help' })}
          </div>
        </div>
      </nav>

      <p className="px-4 py-3 text-[12px] text-ash">Informational only — not financial advice.</p>
    </aside>
  )
}
