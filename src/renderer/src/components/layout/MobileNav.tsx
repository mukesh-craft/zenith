import { useChatStore } from '@/state/useChatStore'

const navItems = [
  { id: 'chat', label: 'Home', icon: 'dashboard' },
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
    <nav className="md:hidden bg-ink/95 backdrop-blur-xl text-fog fixed bottom-0 w-full flex justify-around items-center h-16 border-t border-hairline z-50">
      {navItems.map((item) => (
        <button
          key={item.id}
          onClick={() => setCurrentPage(item.id as any)}
          className={`flex flex-col items-center gap-1 p-2 cursor-pointer transition-colors ${
            currentPage === item.id ? 'text-brass' : 'text-fog'
          }`}
        >
          <span className="material-symbols-outlined">{item.icon}</span>
          <span className="text-[10px] font-body">{item.label}</span>
        </button>
      ))}
    </nav>
  )
}
