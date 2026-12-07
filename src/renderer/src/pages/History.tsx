import { useState, useEffect, useRef } from 'react'
import { useChatStore } from '@/state/useChatStore'

export default function History() {
  const { conversations, loadConversations, deleteConversationAction, currentPage, streamingByConv } = useChatStore() as any
  const [searchQuery, setSearchQuery] = useState('')
  const [isSearching, setIsSearching] = useState(false)
  const [isInputFocused, setIsInputFocused] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>()
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadConversations()
  }, [])

  // Keep-alive pages don't remount: refresh when returning to History
  // so chats created since the last visit show up immediately.
  useEffect(() => {
    if (currentPage === 'history' && !searchQuery.trim()) loadConversations()
  }, [currentPage])

  useEffect(() => {
    const onFocusSearch = () => searchInputRef.current?.focus()
    window.addEventListener('zenith:focus-history-search', onFocusSearch)
    return () => window.removeEventListener('zenith:focus-history-search', onFocusSearch)
  }, [])

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (!searchQuery.trim()) {
      loadConversations()
      setIsSearching(false)
      return
    }
    setIsSearching(true)
    debounceRef.current = setTimeout(async () => {
      if (!window.api) { setIsSearching(false); return }
      try {
        const results = await window.api.searchHistory(searchQuery.trim())
        const mapped = (results ?? []).map((c: any) => ({
          id: c.id,
          title: c.title ?? 'Untitled',
          messages: [],
          createdAt: c.created_at ? new Date(c.created_at) : new Date(),
          updatedAt: c.updated_at ? new Date(c.updated_at) : new Date(),
        }))
        useChatStore.setState({ conversations: mapped })
      } catch {}
      setIsSearching(false)
    }, 300)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [searchQuery])

  const handleOpen = async (id: string) => {
    await useChatStore.getState().loadConversation(id)
  }

  const handleDelete = async (id: string) => {
    await deleteConversationAction(id)
  }

  const formatDate = (date: Date) => {
    const now = new Date()
    const diff = now.getTime() - date.getTime()
    const days = Math.floor(diff / (1000 * 60 * 60 * 24))

    if (days === 0) return 'Today'
    if (days === 1) return 'Yesterday'
    if (days < 7) return `${days} days ago`
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined })
  }

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
  }

  // Group conversations by date
  const grouped = conversations.reduce<Record<string, typeof conversations>>((acc, conv) => {
    const dateKey = formatDate(conv.createdAt)
    if (!acc[dateKey]) acc[dateKey] = []
    acc[dateKey].push(conv)
    return acc
  }, {})

  return (
    <div className="max-w-4xl mx-auto pb-20 md:pb-0">
      <h2 className="font-display text-[22px] font-semibold text-ivory tracking-tight mb-6">
        Chat History
      </h2>

      {/* Search + Clear */}
      <div className="flex items-center justify-between gap-3 mb-8">
        <div className="flex-1 relative">
          <div className={`flex items-center gap-2 bg-slate rounded-full px-4 py-2.5 border transition-all duration-150 ${
            isInputFocused ? 'border-brass' : 'border-hairline'
          }`}>
            <span className="material-symbols-outlined text-[18px] text-fog">search</span>
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => setIsInputFocused(true)}
              onBlur={() => setIsInputFocused(false)}
              placeholder={isSearching ? 'Searching...' : 'Search conversations...'}
              className="bg-transparent border-none outline-none text-[14px] text-ivory placeholder:text-ash font-body w-full focus:ring-0"
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery('')} className="text-ash hover:text-ivory transition-colors">
                <span className="material-symbols-outlined" style={{ fontSize: 16 }}>close</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Conversations List */}
      {Object.keys(grouped).length > 0 ? (
        Object.entries(grouped).map(([period, items]) => (
          <div key={period} className="mb-6">
            <h3 className="text-ash text-[11px] uppercase tracking-[0.08em] font-body font-medium mb-2 mt-6">
              {period}
            </h3>
            <div className="border-t border-hairline">
              {items.map((conv) => (
                <div
                  key={conv.id}
                  onClick={() => handleOpen(conv.id)}
                  className="flex items-center gap-4 py-3 border-b border-hairline hover:bg-white/[0.02] transition-colors group cursor-pointer"
                >
                  <div className="flex flex-col items-center flex-shrink-0 w-3">
                    {(streamingByConv as any)?.[conv.id] ? (
                      <span className="relative flex h-2 w-2" role="img" aria-label="Running" title="Running">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#3CD1C6] opacity-60" />
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-[#3CD1C6]" />
                      </span>
                    ) : (
                      <div className="w-[6px] h-[6px] rounded-full bg-brass/60" />
                    )}
                  </div>

                  <span className="text-[12px] text-ash font-mono w-20 flex-shrink-0 font-tabular">
                    {formatTime(conv.createdAt)}
                  </span>

                  <div className="flex-1 min-w-0">
                    <p className="text-[14px] text-ivory font-body truncate">{conv.title}</p>
                    {conv.messages && conv.messages.length > 0 && (
                      <p className="text-[12px] text-ash font-body truncate mt-0.5">
                        {conv.messages.length} message{conv.messages.length !== 1 ? 's' : ''}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button
                      onClick={(e) => { e.stopPropagation(); handleDelete(conv.id) }}
                      className="p-1.5 rounded text-ash hover:text-loss hover:bg-loss/10 transition-colors"
                      title="Delete"
                    >
                      <span className="material-symbols-outlined" style={{ fontSize: 16 }}>delete</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      ) : (
        <div className="text-center py-16">
          <span className="material-symbols-outlined text-[40px] text-ash/30 mb-4 block">history</span>
          <p className="text-fog text-[14px] font-body">
            {searchQuery ? 'No conversations match your search.' : 'No conversations yet.'}
          </p>
          <p className="text-ash text-[13px] font-body mt-1">
            {searchQuery ? 'Try a different search term.' : 'Start a conversation to build your research log.'}
          </p>
        </div>
      )}
    </div>
  )
}
