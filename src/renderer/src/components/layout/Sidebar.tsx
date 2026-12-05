import { useChatStore } from '@/state/useChatStore'
import { useState } from 'react'

const navItems = [
  { id: 'chat', label: 'Dashboard', icon: 'dashboard' },
  { id: 'market', label: 'Market', icon: 'candlestick_chart' },
  { id: 'portfolio', label: 'Portfolio', icon: 'account_balance_wallet' },
  { id: 'backtester', label: 'Backtester', icon: 'analytics' },
  { id: 'benchmark', label: 'AI Benchmark', icon: 'speed' },
  { id: 'agents', label: 'Agent Creator', icon: 'smart_toy' },
  { id: 'news', label: 'News Globe', icon: 'public' },
  { id: 'options', label: 'Options Lab', icon: 'call_split' },
  { id: 'alerts', label: 'Alerts', icon: 'notifications_active' },
  { id: 'history', label: 'History', icon: 'history' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]

const SIDEBAR_W = 124
const EDGE = 8

export default function Sidebar() {
  const currentPage = useChatStore((s) => s.currentPage)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const logoutAction = useChatStore((s) => s.logoutAction)
  const [hovered, setHovered] = useState(false)

  const handleNav = (page: string) => setCurrentPage(page as any)

  return (
    <div
      className="fixed top-0 left-0 h-screen z-40 hidden md:block"
      style={{ width: hovered ? SIDEBAR_W : EDGE }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setHovered(false)
      }}
    >
      <aside
        className="h-screen bg-sidebar-gradient border-r border-hairline flex flex-col items-center overflow-hidden"
        style={{
          width: SIDEBAR_W,
          transform: hovered ? 'translateX(0)' : `translateX(-${SIDEBAR_W - EDGE}px)`,
          transition: 'transform 200ms ease-in-out',
        }}
      >
        <div className="w-full h-screen flex flex-col items-center py-4">
          {/* Brand — logo only */}
          <div className="mb-6 flex items-center justify-center">
            <img src="/logo.jpeg" alt="Zenith Finance" className="w-9 h-9 rounded-lg object-cover" />
          </div>

          {/* Main Navigation — icons only */}
          <div className="flex-1 flex flex-col gap-1 items-center w-full px-3">
            {navItems.map((item) => {
              const isActive = currentPage === item.id
              return (
                <button
                  key={item.id}
                  onClick={() => handleNav(item.id)}
                  title={item.label}
                  aria-label={item.label}
                  aria-current={isActive ? 'page' : undefined}
                  className={`
                    w-11 h-11 flex items-center justify-center rounded-[6px] transition-colors duration-150
                    ${isActive
                      ? 'bg-slateRaised text-brass border-l-2 border-brass'
                      : 'text-fog hover:bg-white/[0.04]'
                    }
                  `}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 20 }} aria-hidden="true">{item.icon}</span>
                </button>
              )
            })}
          </div>

          {/* Footer — icons only */}
          <div className="border-t border-hairline pt-2 flex flex-col gap-1 items-center w-full px-3">
            <button
              onClick={() => handleNav('support')}
              title="Support"
              aria-label="Support"
              aria-current={currentPage === 'support' ? 'page' : undefined}
              className="w-11 h-11 flex items-center justify-center rounded-[6px] text-fog hover:bg-white/[0.04] transition-colors duration-150"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 20 }} aria-hidden="true">help</span>
            </button>
            <button
              onClick={logoutAction}
              title="Log Out"
              aria-label="Log Out"
              className="w-11 h-11 flex items-center justify-center rounded-[6px] text-fog hover:bg-white/[0.04] hover:text-loss transition-colors duration-150"
            >
              <span className="material-symbols-outlined" style={{ fontSize: 20 }} aria-hidden="true">logout</span>
            </button>
          </div>
        </div>
      </aside>
    </div>
  )
}
