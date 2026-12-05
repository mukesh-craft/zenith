import { useChatStore } from '@/state/useChatStore'

// Native macOS source-list sidebar: fixed width, vibrancy material,
// grouped items with SF-style symbols, accent-colored selection.
const groups: { title: string; items: { id: string; label: string; icon: string }[] }[] = [
  {
    title: 'Research',
    items: [
      { id: 'chat', label: 'Dashboard', icon: 'dashboard' },
      { id: 'market', label: 'Market', icon: 'candlestick_chart' },
      { id: 'portfolio', label: 'Portfolio', icon: 'account_balance_wallet' },
      { id: 'news', label: 'News', icon: 'public' },
    ],
  },
  {
    title: 'Tools',
    items: [
      { id: 'backtester', label: 'Backtester', icon: 'analytics' },
      { id: 'benchmark', label: 'Benchmark', icon: 'speed' },
      { id: 'agents', label: 'Agent Creator', icon: 'smart_toy' },
      { id: 'options', label: 'Options Lab', icon: 'call_split' },
      { id: 'alerts', label: 'Alerts', icon: 'notifications_active' },
    ],
  },
  {
    title: 'General',
    items: [
      { id: 'history', label: 'History', icon: 'history' },
      { id: 'settings', label: 'Settings', icon: 'settings' },
      { id: 'support', label: 'Support', icon: 'help' },
    ],
  },
]

export default function Sidebar() {
  const currentPage = useChatStore((s) => s.currentPage)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const sidebarOpen = useChatStore((s) => s.sidebarOpen)

  if (!sidebarOpen) return null

  return (
    <aside className="mac-sidebar hidden md:flex w-[232px] shrink-0 flex-col h-screen" aria-label="Sidebar">
      {/* Space for the system traffic-light buttons (overlay title bar) */}
      <div className="h-[52px] shrink-0" aria-hidden="true" />

      <div className="flex items-center gap-2 px-4 pb-5">
        <img src="/logo.png" alt="Zenith Finance" className="h-6 w-6 rounded-[6px] object-cover" />
        <span className="text-[13px] font-semibold text-ivory tracking-[-0.01em]">Zenith Finance</span>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-2" aria-label="Primary">
        {groups.map((group) => (
          <div key={group.title} className="mb-5">
            <p className="px-2 pb-1 text-[11px] font-semibold text-fog/80">{group.title}</p>
            <div className="flex flex-col gap-0.5">
              {group.items.map((item) => {
                const isActive = currentPage === item.id
                return (
                  <button
                    key={item.id}
                    onClick={() => setCurrentPage(item.id as any)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`flex h-[28px] items-center gap-2.5 rounded-[6px] px-2 text-left text-[13px] leading-none transition-colors ${
                      isActive
                        ? 'bg-accent text-white font-medium shadow-[inset_0_0.5px_0_rgba(255,255,255,0.2)]'
                        : 'text-ivory/90 hover:bg-white/[0.06] active:bg-white/[0.1]'
                    }`}
                  >
                    <span
                      className={`material-symbols-outlined text-[17px] leading-none ${isActive ? 'text-white' : 'text-fog'}`}
                      aria-hidden="true"
                    >
                      {item.icon}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </nav>

      <p className="px-4 py-3 text-[11px] text-ash">Informational only — not financial advice.</p>
    </aside>
  )
}
