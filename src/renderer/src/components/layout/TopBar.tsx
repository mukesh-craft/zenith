import { useChatStore } from '@/state/useChatStore'
import { useState, useRef, useEffect } from 'react'

const PAGE_TITLES: Record<string, string> = {
  chat: 'Dashboard',
  market: 'Market',
  'stock-detail': 'Stock',
  portfolio: 'Portfolio',
  backtester: 'Backtester',
  benchmark: 'Benchmark',
  agents: 'Agent Creator',
  news: 'News',
  options: 'Options Lab',
  alerts: 'Alerts',
  history: 'History',
  settings: 'Settings',
  support: 'Support',
}

const EFFORT_TIERS = [
  { id: 'low', label: 'Low', title: 'Low effort — minimal thinking, fastest answers' },
  { id: 'medium', label: 'Medium', title: 'Medium effort — balanced thinking' },
  { id: 'high', label: 'High', title: 'High effort — deeper thinking plus one self-verification pass' },
  { id: 'deep', label: 'Deep', title: 'Deep effort — maximum thinking plus two self-verification passes' },
]

// Unified toolbar (HIG): sidebar toggle, view title, search field, actions,
// account menu. Vibrancy material, 52pt height, standard controls.
export default function TopBar() {
  const currentUser = useChatStore((s) => s.currentUser)
  const logoutAction = useChatStore((s) => s.logoutAction)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const currentPage = useChatStore((s) => s.currentPage)
  const sidebarOpen = useChatStore((s) => s.sidebarOpen)
  const setSidebarOpen = useChatStore((s) => s.setSidebarOpen)
  const [showMenu, setShowMenu] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const [effort, setEffort] = useState('medium')
  const [browserOpen, setBrowserOpen] = useState(false)
  const [localOnly, setLocalOnly] = useState(false)

  useEffect(() => {
    window.api?.getSetting?.('reasoningEffort').then((v: any) => { if (v) setEffort(String(v)) }).catch(() => {})
    window.api?.getSetting?.('localOnlyMode').then((v: any) => setLocalOnly(v === 'true' || v === '1')).catch(() => {})
  }, [])

  const pickEffort = (tier: string) => {
    setEffort(tier)
    window.api?.setSetting?.('reasoningEffort', tier).catch(() => {})
  }

  const toggleBrowser = () => {
    if (browserOpen) { window.api?.closeBrowser?.().catch(() => {}); setBrowserOpen(false) }
    else { window.api?.openBrowser?.('https://duckduckgo.com/').catch(() => {}); setBrowserOpen(true) }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); toggleBrowser() }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [browserOpen])

  useEffect(() => {
    if (!showMenu) return
    const onPointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setShowMenu(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowMenu(false) }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [showMenu])

  const handleLogout = async () => {
    setShowMenu(false)
    await logoutAction()
  }

  const handleNewChat = () => {
    useChatStore.setState({ currentConversation: null, streamingContent: '', isStreaming: false })
    setCurrentPage('chat')
  }

  return (
    <header className="mac-toolbar relative z-40 flex h-[52px] shrink-0 items-center gap-3 px-3 md:px-4">
      <button
        onClick={() => setSidebarOpen(!sidebarOpen)}
        aria-label={sidebarOpen ? 'Hide Sidebar' : 'Show Sidebar'}
        aria-expanded={sidebarOpen}
        className="hidden md:flex h-[28px] w-[28px] items-center justify-center rounded-md text-fog hover:bg-white/[0.08] hover:text-ivory active:bg-white/[0.14]"
      >
        <span className="material-symbols-outlined text-[18px]" aria-hidden="true">view_sidebar</span>
      </button>

      <h1 className="text-[13px] font-semibold text-ivory tracking-[-0.01em] truncate">
        {PAGE_TITLES[currentPage] ?? 'Zenith Finance'}
      </h1>

      <div className="flex-1" />

      <div className="relative hidden lg:block w-[220px]">
        <span className="material-symbols-outlined pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[15px] text-ash" aria-hidden="true">search</span>
        <input
          type="search"
          placeholder="Search"
          aria-label="Search conversation history"
          className="h-[28px] w-full rounded-md border border-white/[0.09] bg-white/[0.07] pl-7 pr-2 text-[13px] text-ivory placeholder:text-ash focus:border-white/25"
          onFocus={() => setCurrentPage('history')}
          onKeyDown={(e) => { if (e.key === 'Enter') setCurrentPage('history') }}
        />
      </div>

      {localOnly && (
        <span className="hidden md:inline-flex items-center gap-1 text-[11px] text-brass border border-brass/40 bg-brass/10 rounded-full px-2 py-[3px] font-body shrink-0" title="Local-Only mode: only Ollama/LM Studio on this Mac; cloud providers and Yahoo disabled">
          <span className="material-symbols-outlined" style={{ fontSize: 12 }} aria-hidden="true">lock</span>
          Local only
        </span>
      )}

      <div className="mac-segmented hidden md:inline-flex shrink-0" role="group" aria-label="Reasoning effort">
        {EFFORT_TIERS.map((t) => (
          <button key={t.id} type="button" data-selected={effort === t.id} aria-pressed={effort === t.id} title={t.title} onClick={() => pickEffort(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      <button
        onClick={toggleBrowser}
        aria-pressed={browserOpen}
        aria-label="Zenith Browser"
        title="Zenith Browser (⌘⇧B)"
        className={'flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-md transition-colors hover:bg-white/[0.08] hover:text-ivory ' + (browserOpen ? 'text-brass' : 'text-fog')}
      >
        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">public</span>
      </button>

      <button
        onClick={handleNewChat}
        className="btn-outline flex h-[28px] items-center gap-1.5 px-3 text-[13px]"
      >
        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">add</span>
        New Chat
      </button>

      <div className="relative" ref={menuRef}>
        <button
          onClick={() => setShowMenu(!showMenu)}
          aria-label="Account menu"
          aria-haspopup="menu"
          aria-expanded={showMenu}
          className="flex h-[28px] w-[28px] items-center justify-center rounded-full border border-white/[0.1] bg-white/[0.08] text-fog hover:bg-white/[0.14] hover:text-ivory active:bg-white/[0.04]"
        >
          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">person</span>
        </button>

        {showMenu && (
          <div className="mac-menu-popover absolute right-0 top-[calc(100%+6px)] z-50 w-56" role="menu" aria-label="Account">
            <div className="px-3 py-2">
              <p className="text-[11px] text-fog">Signed in as</p>
              <p className="truncate text-[13px] font-medium text-ivory">{currentUser?.username ?? '—'}</p>
            </div>
            <div className="mac-menu-separator" role="separator" />
            <button
              role="menuitem"
              onClick={() => { setCurrentPage('settings'); setShowMenu(false) }}
              className="mac-menu-item"
            >
              <span className="material-symbols-outlined text-[16px] text-fog" aria-hidden="true">settings</span>
              Settings
            </button>
            <button role="menuitem" onClick={handleLogout} className="mac-menu-item">
              <span className="material-symbols-outlined text-[16px] text-fog" aria-hidden="true">logout</span>
              Sign Out
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
