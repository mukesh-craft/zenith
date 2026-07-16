import { useChatStore } from '@/state/useChatStore'
import { useState, useRef, useEffect } from 'react'

export default function TopBar() {
  const currentUser = useChatStore((s) => s.currentUser)
  const logoutAction = useChatStore((s) => s.logoutAction)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const currentConversation = useChatStore((s) => s.currentConversation)
  const [showDropdown, setShowDropdown] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowDropdown(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleLogout = async () => {
    await logoutAction()
    setShowDropdown(false)
  }

  const handleNewChat = () => {
    useChatStore.setState({ currentConversation: null, streamingContent: '', isStreaming: false })
    setCurrentPage('chat')
  }

  return (
    <>
      <header
        className="hidden md:flex fixed top-0 left-0 right-0 h-16 px-8 z-30 items-center justify-between bg-ink/80 backdrop-blur-md"
      >
        {/* Spacer */}
        <div className="flex-1" />

        {/* New Chat button */}
        <button
          onClick={handleNewChat}
          className="flex items-center gap-2 px-4 py-2 rounded-[6px] border border-hairline text-fog hover:text-ivory hover:border-brass/40 hover:bg-brass/5 transition-all text-[13px] font-body mr-4"
          title="New Chat"
        >
          <span className="material-symbols-outlined" style={{ fontSize: 16 }}>add</span>
          <span className="hidden md:inline">New Chat</span>
        </button>

        {/* Right side: avatar + dropdown */}
        <div className="relative" ref={dropdownRef}>
          <button
            onClick={() => setShowDropdown(!showDropdown)}
            className="w-9 h-9 rounded-full bg-slate flex items-center justify-center border border-hairline cursor-pointer hover:bg-slateRaised transition-colors"
          >
            <span className="material-symbols-outlined text-fog" style={{ fontSize: 18 }}>person</span>
          </button>

          {showDropdown && (
            <div className="absolute right-0 top-full mt-2 w-48 bg-slate border border-hairline rounded-lg py-1 shadow-hover z-50">
              <div className="px-3 py-2 border-b border-hairline">
                <p className="text-[11px] text-ash font-mono">Signed in as</p>
                <p className="text-[13px] font-medium text-ivory truncate font-body">{currentUser?.username}</p>
              </div>
              <button
                onClick={() => { setCurrentPage('settings'); setShowDropdown(false) }}
                className="w-full flex items-center gap-2 px-3 py-2 text-[13px] text-fog hover:bg-white/[0.04] transition-colors font-body"
              >
                <span className="material-symbols-outlined text-[16px]">settings</span>
                Settings
              </button>
              <button
                onClick={handleLogout}
                className="w-full flex items-center gap-2 px-3 py-2 text-[13px] text-loss hover:bg-white/[0.04] transition-colors font-body"
              >
                <span className="material-symbols-outlined text-[16px]">logout</span>
                Sign Out
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Mobile Top Nav */}
      <nav className="md:hidden bg-ink/90 backdrop-blur-xl fixed top-0 w-full flex justify-between items-center px-4 h-16 z-50 border-b border-hairline">
        <button onClick={() => setCurrentPage('chat')} className="flex items-center gap-2 cursor-pointer">
          <img src="/logo.jpeg" alt="Z" className="w-7 h-7 rounded object-cover" />
          <span className="font-display text-[15px] font-semibold text-ivory">Zenith</span>
        </button>
        <div className="w-8 h-8 rounded-full bg-slate flex items-center justify-center border border-hairline">
          <span className="material-symbols-outlined text-fog" style={{ fontSize: 16 }}>person</span>
        </div>
      </nav>
    </>
  )
}
