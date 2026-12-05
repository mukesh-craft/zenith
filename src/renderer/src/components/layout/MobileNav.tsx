import { useChatStore } from '@/state/useChatStore'

const navItems = [
  { id: 'chat', label: 'Dashboard', icon: 'dashboard' },
  { id: 'market', label: 'Market', icon: 'candlestick_chart' },
  { id: 'portfolio', label: 'Portfolio', icon: 'account_balance_wallet' },
  { id: 'backtester', label: 'Test', icon: 'analytics' },
  { id: 'benchmark', label: 'Bench', icon: 'speed' },
  { id: 'agents', label: 'Agents', icon: 'smart_toy' },
  { id: 'news', label: 'News', icon: 'public' },
  { id: 'options', label: 'Options', icon: 'call_split' },
  { id: 'alerts', label: 'Alerts', icon: 'notifications_active' },
  { id: 'history', label: 'History', icon: 'history' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]

export default function MobileNav() {
  const currentPage = useChatStore((s) => s.currentPage)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)

  return (
    <nav
      className="mac-toolbar fixed bottom-0 left-0 right-0 z-50 flex h-[60px] items-stretch overflow-x-auto border-t no-scrollbar md:hidden"
      aria-label="Primary"
      style={{ borderBottom: 'none' }}
    >
      {navItems.map((item) => {
        const isActive = currentPage === item.id
        return (
          <button
            key={item.id}
            onClick={() => setCurrentPage(item.id as any)}
            aria-current={isActive ? 'page' : undefined}
            aria-label={item.label}
            className={`flex min-w-[60px] flex-1 flex-col items-center justify-center gap-0.5 ${
              isActive ? 'text-primary' : 'text-fog active:text-ivory'
            }`}
          >
            <span className="material-symbols-outlined text-[20px] leading-none" aria-hidden="true">{item.icon}</span>
            <span className="text-[10px] leading-none">{item.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
