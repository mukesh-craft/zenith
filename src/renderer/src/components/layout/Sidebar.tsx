import { useChatStore } from '@/state/useChatStore'

// Source-list sidebar in the style of modern macOS/OpenCode shells:
// minimal top actions (Home / Search sessions / New session), then the
// user's own sessions, then grouped app pages. Quiet selection highlight.
const marketItems = [
  { id: 'market', label: 'Market', icon: 'candlestick_chart' },
  { id: 'portfolio', label: 'Portfolio', icon: 'account_balance_wallet' },
  { id: 'news', label: 'News', icon: 'public' },
]
const toolItems = [
  { id: 'backtester', label: 'Backtester', icon: 'analytics' },
  { id: 'benchmark', label: 'Benchmark', icon: 'speed' },
  { id: 'agents', label: 'Agent Creator', icon: 'smart_toy' },
  { id: 'options', label: 'Options Lab', icon: 'call_split' },
  { id: 'alerts', label: 'Alerts', icon: 'notifications_active' },
]

export default function Sidebar() {
  const currentPage = useChatStore((s) => s.currentPage)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const sidebarOpen = useChatStore((s) => s.sidebarOpen)
  const setSidebarOpen = useChatStore((s) => s.setSidebarOpen)
  const conversations = useChatStore((s) => s.conversations)
  const currentConversation = useChatStore((s) => s.currentConversation)
  const loadConversation = useChatStore((s) => s.loadConversation)
  const deleteConversationAction = useChatStore((s) => s.deleteConversationAction)

  if (!sidebarOpen) return null

  const rowClass = (active: boolean) =>
    'flex h-[30px] w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] leading-none transition-colors ' +
    (active ? 'bg-white/[0.09] text-ivory font-medium' : 'text-ivory/75 hover:bg-white/[0.05] hover:text-ivory')

  const iconClass = (active: boolean) =>
    'material-symbols-outlined text-[17px] leading-none shrink-0 ' + (active ? 'text-ivory' : 'text-fog')

  const goHome = () => setCurrentPage('chat')
  const newSession = () => {
    useChatStore.setState({ currentConversation: null })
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
    <aside className="mac-sidebar hidden md:flex w-[232px] shrink-0 flex-col h-screen" aria-label="Sidebar">
      <div className="h-[52px] shrink-0" aria-hidden="true" />

      <div className="flex items-center gap-2 px-4 pb-4">
        <img src="/logo.png" alt="Zenith Finance" className="h-6 w-6 rounded-[6px] object-cover" />
        <span className="text-[13px] font-semibold text-ivory tracking-[-0.01em]">Zenith Finance</span>
        <button onClick={() => setSidebarOpen(false)} aria-label="Collapse sidebar" title="Collapse sidebar" className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-fog transition-colors hover:bg-white/[0.08] hover:text-ivory">
          <span className="material-symbols-outlined text-[16px] leading-none" aria-hidden="true">chevron_left</span>
        </button>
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
                  className={'group flex h-[30px] w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] leading-none transition-colors ' + (active ? 'bg-white/[0.09] text-ivory font-medium' : 'text-ivory/75 hover:bg-white/[0.05] hover:text-ivory')}
                >
                  <span className={iconClass(active)} aria-hidden="true">edit</span>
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
                    <span className="material-symbols-outlined text-[14px] leading-none" aria-hidden="true">close</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}

        <div className="mt-6 px-2">
          <p className="pb-1 text-[11px] font-semibold text-fog/80">Research</p>
          <div className="flex flex-col gap-0.5">{marketItems.map(renderItem)}</div>
        </div>
        <div className="mt-5 px-2">
          <p className="pb-1 text-[11px] font-semibold text-fog/80">Tools</p>
          <div className="flex flex-col gap-0.5">{toolItems.map(renderItem)}</div>
        </div>
        <div className="mt-5 px-2">
          <p className="pb-1 text-[11px] font-semibold text-fog/80">General</p>
          <div className="flex flex-col gap-0.5">
            {renderItem({ id: 'settings', label: 'Settings', icon: 'settings' })}
            {renderItem({ id: 'support', label: 'Support', icon: 'help' })}
          </div>
        </div>
      </nav>

      <p className="px-4 py-3 text-[11px] text-ash">Informational only — not financial advice.</p>
    </aside>
  )
}
