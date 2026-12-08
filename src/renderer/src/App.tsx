import { useEffect, useRef, useState, lazy, Suspense } from 'react'
import { useChatStore } from '@/state/useChatStore'
import Sidebar from './components/layout/Sidebar'
import TopBar from './components/layout/TopBar'
import MobileNav from './components/layout/MobileNav'

const Login = lazy(() => import('./pages/Login'))
const Chat = lazy(() => import('./pages/Chat'))
const History = lazy(() => import('./pages/History'))
const Portfolio = lazy(() => import('./pages/Portfolio'))
const Benchmark = lazy(() => import('./pages/Benchmark'))
const Settings = lazy(() => import('./pages/Settings'))
const Support = lazy(() => import('./pages/Support'))
const Onboarding = lazy(() => import('./pages/Onboarding'))
const MarketDashboard = lazy(() => import('./pages/MarketDashboard'))
const Backtester = lazy(() => import('./pages/Backtester'))
const AgentCreator = lazy(() => import('./pages/AgentCreator'))
const NewsWeb = lazy(() => import('./pages/NewsWeb'))
const StockDetail = lazy(() => import('./pages/StockDetail'))
const OptionsLab = lazy(() => import('./pages/OptionsLab'))
const Alerts = lazy(() => import('./pages/Alerts'))

function LoadingSpinner() {
  return (
    <div className="min-h-screen bg-ink flex items-center justify-center" role="status" aria-label="Loading">
      <div className="flex flex-col items-center gap-3">
        <div className="w-10 h-10 border-2 border-brass/30 border-t-brass rounded-full animate-spin" />
        <span className="text-[13px] text-fog font-body">Loading...</span>
      </div>
    </div>
  )
}

function App() {
  const currentPage = useChatStore((s) => s.currentPage)
  const hasCompletedOnboarding = useChatStore((s) => s.hasCompletedOnboarding)
  const isAuthenticated = useChatStore((s) => s.isAuthenticated)
  const initializeApp = useChatStore((s) => s.initializeApp)
  const checkSessionAction = useChatStore((s) => s.checkSessionAction)
  const [ready, setReady] = useState(false)
  const [checkingAuth, setCheckingAuth] = useState(true)
  const [confirmReq, setConfirmReq] = useState<{ id: string; tool: string; detail: string } | null>(null)
  // Keep-alive navigation: a page mounts on first visit and stays mounted
  // (hidden via CSS) afterwards, so in-flight work - benchmark runs,
  // backtests, option-chain loads, chat streams - keeps running and keeps
  // its state when the user moves to another page and comes back.
  const [visitedPages, setVisitedPages] = useState<ReadonlySet<string>>(() => new Set([currentPage]))
  useEffect(() => {
    setVisitedPages((prev) => (prev.has(currentPage) ? prev : new Set(prev).add(currentPage)))
  }, [currentPage])
  // Right-side browser panel: a child webview docked in a resizable
  // sidebar (drag the left edge). TopBar button and ⌘⇧B toggle it via
  // window events; the panel rect is synced to the native child webview.
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelWidth, setPanelWidth] = useState(560)
  // The panel may never squeeze the main area below a usable width:
  // sidebar (232) + main (>=540) stay intact no matter how far it drags.
  const maxPanelWidth = () => Math.max(300, Math.min(Math.floor(window.innerWidth * 0.75), window.innerWidth - 232 - 540))
  const [panelUrl, setPanelUrl] = useState('')
  const [panelHistory, setPanelHistory] = useState<{ url: string; title: string; domain: string }[]>(() => {
    try {
      const raw = localStorage.getItem('zenithPanelHistory')
      const arr = raw ? JSON.parse(raw) : []
      return Array.isArray(arr) ? arr : []
    } catch { return [] }
  })
  const panelHistoryRef = useRef(panelHistory)
  const lastPanelUrlRef = useRef('')
  const lastInjectRef = useRef('')
  const lastInjectLabelRef = useRef('')
  const lastPolledUrlRef = useRef('')
  const [panelTabs, setPanelTabs] = useState<{ label: string; url: string }[]>([])
  const [activePanelTab, setActivePanelTab] = useState('')
  const prevPanelOpenRef = useRef(false)
  const panelBodyRef = useRef<HTMLDivElement>(null)
  const [showPanelMenu, setShowPanelMenu] = useState(false)
  const panelMenuRef = useRef<HTMLDivElement>(null)
  const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200]
  const [zoomIdx, setZoomIdx] = useState(() => { try { const z = parseInt(localStorage.getItem('zenithPanelZoom') || '100'); const i = ZOOM_STEPS.indexOf(z); return i >= 0 ? i : 5 } catch { return 5 } })
  const [panelAppearance, setPanelAppearance] = useState<'dark' | 'light'>(() => { try { return localStorage.getItem('zenithPanelAppearance') === 'light' ? 'light' : 'dark' } catch { return 'dark' } })

  useEffect(() => { panelHistoryRef.current = panelHistory }, [panelHistory])

  useEffect(() => {
    if (!showPanelMenu) return
    const onDown = (e: PointerEvent) => {
      if (panelMenuRef.current && !panelMenuRef.current.contains(e.target as Node)) { setShowPanelMenu(false); syncPanelRect(true, false) }
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [showPanelMenu])
  const [agentAction, setAgentAction] = useState('')
  const agentTimerRef = useRef<number | undefined>(undefined)
  const addressFocusedRef = useRef(false)
  const syncPanelRect = (open: boolean, navigate = false) => {
    const el = panelBodyRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width < 10 || r.height < 10) return
    const rect = { x: r.x, y: r.y, width: r.width, height: r.height }
    if (open) window.api?.browserPanelOpen?.({ url: panelUrl, navigate, ...rect }).catch(() => {})
    else window.api?.browserPanelSetRect?.(rect).catch(() => {})
  }
  // The native panel webview paints above renderer DOM inside its rect,
  // so any dropdown over the page area is clipped behind it. Hide the
  // webview while the three-dot menu is open; re-show (no navigate) on close.
  const setPanelMenuOpen = (open: boolean) => {
    setShowPanelMenu(open)
    if (open) {
      ;(window as any).api?.browserPanelHide?.()?.catch?.(() => {})
    } else {
      syncPanelRect(true, false)
    }
  }

  useEffect(() => {
    const onToggle = () => setPanelOpen(prev => !prev)
    window.addEventListener('zenith:toggle-browser-panel', onToggle)
    return () => window.removeEventListener('zenith:toggle-browser-panel', onToggle)
  }, [])

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('zenith:browser-panel-state', { detail: { open: panelOpen } }))
  }, [panelOpen])

  // Agent browsing: the backend emits these when browser tools run in
  // the panel - open it if needed and show what the agent is doing.
  useEffect(() => {
    const api: any = (window as any).api
    if (!api?.onBrowserAgentOpen) return
    const bump = (action?: string) => {
      setAgentAction(action || 'AI browsing')
      window.clearTimeout(agentTimerRef.current)
      agentTimerRef.current = window.setTimeout(() => setAgentAction(''), 12000)
    }
    api.onBrowserAgentOpen((p: any) => {
      setPanelOpen(true)
      if (p?.url && String(p.url).startsWith('http')) setPanelUrl(String(p.url))
      bump(p?.action)
    })
    api.onBrowserAgentAction((p: any) => bump(p?.action))
  }, [])

  // Tabs + instant history from the backend (page-load hook).
  useEffect(() => {
    const api: any = (window as any).api
    if (!api?.onBrowserTabsChanged) return
    api.onBrowserTabsChanged((p: any) => {
      if (Array.isArray(p?.tabs)) setPanelTabs(p.tabs)
      if (typeof p?.active === 'string') setActivePanelTab(p.active)
    })
    if (api.onBrowserHistory) api.onBrowserHistory((h: any) => {
      if (!h?.url) return
      const entry = { url: h.url, title: h.title || h.domain || h.url, domain: h.domain || '' }
      const next = [entry, ...panelHistoryRef.current.filter((x: any) => x.url !== h.url)].slice(0, 12)
      panelHistoryRef.current = next
      setPanelHistory(next)
      lastPanelUrlRef.current = h.url
      try { localStorage.setItem('zenithPanelHistory', JSON.stringify(next)) } catch {}
      const script = 'try{window.__zenithSetRecent&&window.__zenithSetRecent(' + JSON.stringify(next) + ')}catch(e){}'
      ;(window as any).api?.browserPanelEval?.(script)?.catch?.(() => {})
    })
  }, [])
  // Chat links open in the Zenith Browser panel (active tab).
  useEffect(() => {
    const onOpenUrl = (e: any) => {
      const url = e?.detail?.url
      if (!url || typeof url !== 'string') return
      setPanelUrl(url)
      const el = panelBodyRef.current
      if (el) {
        const r = el.getBoundingClientRect()
        if (r.width > 10 && r.height > 10) {
          window.api?.browserPanelOpen?.({ url, navigate: true, x: r.x, y: r.y, width: r.width, height: r.height }).catch(() => {})
        }
      }
      setPanelOpen(true)
    }
    window.addEventListener('zenith:open-browser-url', onOpenUrl as EventListener)
    return () => window.removeEventListener('zenith:open-browser-url', onOpenUrl as EventListener)
  }, [])

  // AI-generated conversation titles (backend, after first exchange).
  useEffect(() => {
    const api: any = (window as any).api
    if (!api?.onConversationTitle) return
    api.onConversationTitle((p: any) => {
      if (!p?.conversationId || !p?.title) return
      useChatStore.setState((s: any) => ({
        conversations: (s.conversations || []).map((c: any) => (c.id === p.conversationId ? { ...c, title: p.title } : c)),
        currentConversation: s.currentConversation?.id === p.conversationId ? { ...s.currentConversation, title: p.title } : s.currentConversation,
      }))
    })
  }, [])
  const applyPanelViewPrefs = () => {
    let zoom = 100
    let mode = 'dark'
    try {
      zoom = parseInt(localStorage.getItem('zenithPanelZoom') || '100') || 100
      mode = localStorage.getItem('zenithPanelAppearance') === 'light' ? 'light' : 'dark'
    } catch {}
    const css = mode === 'dark' ? 'html{color-scheme:dark;background:#000}body{background:#0a0a0c}' : 'html{color-scheme:light;background:#fff}body{background:#fff}'
    const script = "(function(){try{var s=document.getElementById('zenith-view-style');if(!s){s=document.createElement('style');s.id='zenith-view-style';document.documentElement.appendChild(s);}s.textContent=" + JSON.stringify(css) + ";document.documentElement.style.zoom='" + zoom + "%';}catch(e){}})()"
    ;(window as any).api?.browserPanelEval?.(script)?.catch?.(() => {})
  }
  const setZoomStep = (idx: number) => {
    const clamped = Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx))
    setZoomIdx(clamped)
    try { localStorage.setItem('zenithPanelZoom', String(ZOOM_STEPS[clamped])) } catch {}
    ;(window as any).api?.browserPanelEval?.("try{document.documentElement.style.zoom='" + ZOOM_STEPS[clamped] + "%'}catch(e){}")?.catch?.(() => {})
  }
  const setAppearance = (mode: 'dark' | 'light') => {
    setPanelAppearance(mode)
    try { localStorage.setItem('zenithPanelAppearance', mode) } catch {}
    applyPanelViewPrefs()
  }

  // Keep the address bar showing the panel's real current URL.
  useEffect(() => {
    if (!panelOpen) return
    const id = window.setInterval(() => {
      ;(window as any).api?.browserPanelState?.().then((st: any) => {
        const u = typeof st?.url === 'string' ? st.url : ''
        if (Array.isArray(st?.tabs) && st.tabs.length) {
          const nextTabs = st.tabs.map((t: any) => ({ label: t.label, url: typeof t.url === 'string' && t.url ? t.url : (t.label === st?.active ? u : '') }))
          setPanelTabs((prevTabs) => {
            const same = prevTabs.length === nextTabs.length && nextTabs.every((t: any, i: number) => prevTabs[i]?.label === t.label && prevTabs[i]?.url === t.url)
            return same ? prevTabs : nextTabs
          })
        }
        if (typeof st?.active === 'string') setActivePanelTab(st.active)
        if (!u) return
        if (u.includes('browser-start.html')) {
          const key = JSON.stringify(panelHistoryRef.current)
          const arrivedAtStart = lastPolledUrlRef.current !== u && !lastPolledUrlRef.current.includes('browser-start.html')
          const tabChanged = lastInjectLabelRef.current !== (st.active || '')
          if (key !== lastInjectRef.current || tabChanged || arrivedAtStart) {
            lastInjectRef.current = key
            lastInjectLabelRef.current = st.active || ''
            const script = 'try{window.__zenithSetRecent&&window.__zenithSetRecent(' + key + ')}catch(e){}'
            ;(window as any).api?.browserPanelEval?.(script)?.catch?.(() => {})
            applyPanelViewPrefs()
          }
          lastPolledUrlRef.current = u
          return
        }
        lastPolledUrlRef.current = u
        if (u.startsWith('http') && u !== lastPanelUrlRef.current) {
          lastPanelUrlRef.current = u
          applyPanelViewPrefs()
          let domain = u
          try { domain = new URL(u).hostname.replace(/^www\./, '') } catch {}
          setPanelHistory((prev) => {
            const next = [{ url: u, title: domain, domain }, ...prev.filter((h) => h.url !== u)].slice(0, 12)
            try { localStorage.setItem('zenithPanelHistory', JSON.stringify(next)) } catch {}
            return next
          })
        }
        if (!addressFocusedRef.current) {
          setPanelUrl((prev: string) => (prev === u ? prev : u))
        }
      }).catch(() => {})
    }, 2000)
    return () => window.clearInterval(id)
  }, [panelOpen])


  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return
      const key = e.key.toLowerCase()
      if (e.metaKey && e.shiftKey && key === 'b') {
        e.preventDefault()
        setPanelOpen(prev => !prev)
        return
      }
      if (e.metaKey && !e.shiftKey && key === 'k') {
        e.preventDefault()
        useChatStore.getState().setCurrentPage('history' as any)
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('zenith:focus-history-search')), 80)
        return
      }
      if (e.metaKey && !e.shiftKey && key === 'n') {
        e.preventDefault()
        useChatStore.getState().setCurrentPage('chat' as any)
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('zenith:new-session')), 80)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!panelOpen) {
      prevPanelOpenRef.current = false
      window.api?.browserPanelHide?.().catch(() => {})
      return
    }
    // Navigate only on the closed->open transition: resize/drag syncs
    // re-run this effect and must never reload or reset the active tab.
    const firstOpen = !prevPanelOpenRef.current
    prevPanelOpenRef.current = true
    const raf = requestAnimationFrame(() => syncPanelRect(true, firstOpen))
    return () => cancelAnimationFrame(raf)
  }, [panelOpen, panelWidth])

  useEffect(() => {
    const onResize = () => { if (panelOpen) syncPanelRect(false) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [panelOpen, panelWidth])

  useEffect(() => {
    if (!panelOpen) return
    const el = panelBodyRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let raf = 0
    const ro = new ResizeObserver(() => {
      if (raf) return
      raf = window.requestAnimationFrame(() => { raf = 0; syncPanelRect(false) })
    })
    ro.observe(el)
    return () => { ro.disconnect(); if (raf) window.cancelAnimationFrame(raf) }
  }, [panelOpen])

  // Keep the panel within its cap when the window itself shrinks.
  useEffect(() => {
    if (!panelOpen) return
    const maxW = maxPanelWidth()
    if (panelWidth > maxW) setPanelWidth(maxW)
  }, [panelOpen, panelWidth])

  const onPanelDragStart = (e: { preventDefault: () => void; clientX: number }) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = panelWidth
    const move = (ev: PointerEvent) => {
      const maxW = maxPanelWidth()
      setPanelWidth(Math.min(maxW, Math.max(320, startW + (startX - ev.clientX))))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const injectRecentSoon = () => {
    const key = JSON.stringify(panelHistoryRef.current)
    const script = 'try{window.__zenithSetRecent&&window.__zenithSetRecent(' + key + ')}catch(e){}'
    window.setTimeout(() => { (window as any).api?.browserPanelEval?.(script)?.catch?.(() => {}) }, 350)
    window.setTimeout(() => { (window as any).api?.browserPanelEval?.(script)?.catch?.(() => {}) }, 1100)
  }
  const clearPanelHistory = () => {
    panelHistoryRef.current = []
    setPanelHistory([])
    lastInjectRef.current = '__cleared__'
    try { localStorage.removeItem('zenithPanelHistory') } catch {}
    const script = 'try{window.__zenithSetRecent&&window.__zenithSetRecent([])}catch(e){}'
    ;(window as any).api?.browserPanelEval?.(script)?.catch?.(() => {})
    window.setTimeout(() => { (window as any).api?.browserPanelEval?.(script)?.catch?.(() => {}) }, 500)
    setPanelMenuOpen(false)
  }
  const tabTitle = (url: string) => {
    if (!url || url.includes('browser-start.html')) return 'New tab'
    try { return new URL(url).hostname.replace(/^www\./, '') } catch { return 'New tab' }
  }
  const panelRectNow = () => {
    const el = panelBodyRef.current
    if (!el) return {}
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  const newPanelTab = () => {
    window.api?.browserPanelNewTab?.({ url: '', ...panelRectNow() }).then((res: any) => {
      if (res?.label) {
        setPanelTabs((prev) => prev.some((t) => t.label === res.label) ? prev : [...prev, { label: res.label, url: typeof res.url === 'string' ? res.url : '' }])
        setActivePanelTab(res.label)
        setPanelUrl('')
        injectRecentSoon()
      }
    }).catch((e: any) => {
      console.error('browserPanelNewTab failed:', e)
      const msg = (typeof e === 'string' && e) ? e : (e?.message || 'Could not open a new tab')
      setAgentAction(msg.length > 72 ? msg.slice(0, 72) : msg)
      window.clearTimeout(agentTimerRef.current)
      agentTimerRef.current = window.setTimeout(() => setAgentAction(''), 4000)
    })
  }
  const switchPanelTab = (label: string) => {
    window.api?.browserPanelSwitch?.({ label, ...panelRectNow() }).then((res: any) => {
      if (res?.url && res.url.startsWith('http')) setPanelUrl(res.url)
      else if (res?.url && res.url.includes('browser-start')) { setPanelUrl(''); injectRecentSoon() }
    }).catch(() => {})
  }
  const closePanelTab = (label: string) => {
    if (panelTabs.length <= 1) { setPanelOpen(false); return }
    window.api?.browserPanelCloseTab?.({ label }).catch(() => {})
  }
  const goHome = () => {
    setPanelUrl('')
    lastPanelUrlRef.current = ''
    window.api?.browserPanelNavigate?.('__home__').catch(() => {})
    injectRecentSoon()
  }

  const navigatePanel = () => {
    const u = panelUrl.trim()
    if (!u) return
    const target = u.includes('://') ? u : (!u.includes(' ') && u.includes('.') ? 'https://' + u : 'https://duckduckgo.com/?q=' + encodeURIComponent(u))
    setPanelUrl(target)
    window.api?.browserPanelNavigate?.(target).catch(() => {})
  }


  useEffect(() => {
    const api: any = (window as any).api
    if (!api?.onAgentConfirmRequest) return
    api.onAgentConfirmRequest((req: any) => setConfirmReq(req))
  }, [])

  const answerConfirm = (approved: boolean) => {
    const req = confirmReq
    setConfirmReq(null)
    if (req) (window as any).api?.respondAgentConfirm?.(req.id, approved)?.catch?.(() => {})
  }

  useEffect(() => {
    const init = async () => {
      try {
        await checkSessionAction()
      } catch {}
      setCheckingAuth(false)
      setReady(true)
    }
    init()
  }, [])

  useEffect(() => {
    if (isAuthenticated && ready) {
      initializeApp()
    }
  }, [isAuthenticated, ready])

  if (!ready || checkingAuth) return <LoadingSpinner />

  // Not authenticated → show login
  if (!isAuthenticated) {
    return (
      <Suspense fallback={<LoadingSpinner />}>
        <Login />
      </Suspense>
    )
  }

  // Authenticated but no onboarding → show onboarding
  if (!hasCompletedOnboarding) {
    return (
      <Suspense fallback={<LoadingSpinner />}>
        <Onboarding />
      </Suspense>
    )
  }

  // Main app
  const pageElements = {
    chat: <Chat />,
    market: <MarketDashboard />,
    'stock-detail': <StockDetail />,
    portfolio: <Portfolio />,
    backtester: <Backtester />,
    benchmark: <Benchmark />,
    agents: <AgentCreator />,
    news: <NewsWeb />,
    options: <OptionsLab />,
    alerts: <Alerts />,
    history: <History />,
    settings: <Settings />,
    support: <Support />,
  }
  const activePage = currentPage in pageElements ? currentPage : 'chat'

  return (
    <div className="flex h-screen overflow-hidden bg-black text-ivory">
      <Sidebar />
      <div className="zenith-page flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="relative flex-1 overflow-y-auto overflow-x-hidden" aria-label="Content">
          <div className={activePage === 'chat' ? 'zenith-page flex h-full min-h-0 min-w-0 flex-col' : 'zenith-page min-w-0 px-4 pb-24 pt-4 md:px-6 md:pb-8 md:pt-5'}>
            <Suspense fallback={<LoadingSpinner />}>
              {Object.entries(pageElements)
                .filter(([id]) => visitedPages.has(id))
                .map(([id, el]) => (
                  <div key={id} className={id === activePage ? (id === 'chat' ? 'flex h-full min-h-0 min-w-0 flex-col' : undefined) : 'hidden'}>
                    {el}
                  </div>
                ))}
            </Suspense>
          </div>
        </main>
      </div>
      {panelOpen && (
        <div className="relative shrink-0 flex flex-col border-l border-hairline bg-[#0a0a0c]" style={{ width: panelWidth }} aria-label="Browser panel">
          <div
            className="absolute left-[-3px] top-0 bottom-0 w-[6px] cursor-col-resize z-20 hover:bg-brass/40 transition-colors"
            onPointerDown={onPanelDragStart}
            title="Drag to resize browser"
          />
          <div className="shrink-0 border-b border-hairline bg-[#0a0a0c]">
            <div className="flex h-[38px] items-center gap-1.5 px-2.5 pt-1.5 overflow-x-auto">
              {panelTabs.map((t) => {
                const active = t.label === activePanelTab
                return (
                  <span key={t.label} onClick={() => switchPanelTab(t.label)} title={tabTitle(t.url)} className={'flex items-center gap-2 h-[26px] px-2.5 rounded-md text-[12px] font-body shrink-0 cursor-pointer ' + (active ? 'bg-white/[0.08] text-ivory' : 'text-ash hover:bg-white/[0.05] hover:text-ivory')}>
                    <span className="max-w-[140px] truncate">{tabTitle(t.url)}</span>
                    <button onClick={(e) => { e.stopPropagation(); closePanelTab(t.label) }} aria-label="Close tab" title="Close tab" className="text-ash hover:text-ivory text-[13px] leading-none">&times;</button>
                  </span>
                )
              })}
              {panelTabs.length === 0 && (
                <span className="flex items-center gap-2 h-[26px] px-2.5 rounded-md bg-white/[0.08] text-[12px] text-ivory font-body shrink-0"><span>New tab</span></span>
              )}
              <button onClick={() => newPanelTab()} aria-label="New tab" title="New tab" className="flex h-[26px] w-[26px] items-center justify-center rounded-md text-ash hover:bg-white/[0.08] hover:text-ivory shrink-0">
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">add</span>
              </button>
              <div className="flex-1" />
              {agentAction && (
                <span className="flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[#3CD1C6]/10 border border-[#3CD1C6]/30 text-[11px] text-[#3CD1C6] shrink-0 max-w-[170px]" title={agentAction}>
                  <span className="w-1.5 h-1.5 rounded-full bg-[#3CD1C6] animate-pulse shrink-0" />
                  <span className="truncate">{agentAction}</span>
                </span>
              )}
            </div>
            <div className="flex h-[46px] items-center gap-1 px-2.5 pb-2.5">
            <button onClick={() => window.api?.browserPanelNavigate?.('__back__').catch(() => {})} aria-label="Back" title="Back" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-ash hover:bg-white/[0.08] hover:text-ivory shrink-0">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">arrow_back</span>
            </button>
            <button onClick={() => window.api?.browserPanelNavigate?.('__forward__').catch(() => {})} aria-label="Forward" title="Forward" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-ash hover:bg-white/[0.08] hover:text-ivory shrink-0">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">arrow_forward</span>
            </button>
            <button onClick={() => window.api?.browserPanelNavigate?.('__reload__').catch(() => {})} aria-label="Reload" title="Reload" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-ash hover:bg-white/[0.08] hover:text-ivory shrink-0">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">refresh</span>
            </button>
              <div className="relative flex flex-1 min-w-0 items-center h-[34px] rounded-[10px] border border-white/[0.12] bg-white/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] focus-within:border-[#3CD1C6]/70 focus-within:shadow-[0_0_0_3px_rgba(60,209,198,0.14)] transition-[border-color,box-shadow] duration-150 px-3 gap-2 ml-1">
                <span className="material-symbols-outlined text-[15px] text-ash shrink-0" aria-hidden="true">language</span>
                <input value={panelUrl} onChange={(e) => setPanelUrl(e.target.value)} onFocus={() => { addressFocusedRef.current = true }} onBlur={() => { addressFocusedRef.current = false }} onKeyDown={(e) => { if (e.key === 'Enter') navigatePanel() }} placeholder="Search or enter address" className="naked-input flex-1 min-w-0 bg-transparent text-[13px] text-ivory font-body" />
              </div>
              <div className="relative shrink-0" ref={panelMenuRef}>
                <button onClick={() => setPanelMenuOpen(!showPanelMenu)} aria-label="Browser options" title="Browser options" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-ash hover:bg-white/[0.08] hover:text-ivory shrink-0">
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">more_vert</span>
                </button>
                {showPanelMenu && (
                  <div className="mac-menu-popover absolute right-0 top-full z-50 mt-1.5 w-[224px] p-1" role="menu" aria-label="Browser options">
                    <div className="flex items-center justify-between px-2.5 py-1.5">
                      <span className="flex items-center gap-2 text-[12px] text-ivory font-body">
                        <span className="material-symbols-outlined text-[16px] text-fog" aria-hidden="true">zoom_in</span>
                        Zoom
                      </span>
                      <span className="flex items-center gap-1">
                        <button onClick={() => setZoomStep(zoomIdx - 1)} disabled={zoomIdx <= 0} aria-label="Zoom out" className="flex h-[22px] w-[22px] items-center justify-center rounded-[6px] border border-white/[0.1] text-fog transition-colors hover:bg-white/[0.06] hover:text-ivory disabled:opacity-35">
                          <span className="material-symbols-outlined text-[14px]" aria-hidden="true">remove</span>
                        </button>
                        <span className="w-[42px] text-center font-mono text-[11px] tabular-nums text-fog">{ZOOM_STEPS[zoomIdx]}%</span>
                        <button onClick={() => setZoomStep(zoomIdx + 1)} disabled={zoomIdx >= ZOOM_STEPS.length - 1} aria-label="Zoom in" className="flex h-[22px] w-[22px] items-center justify-center rounded-[6px] border border-white/[0.1] text-fog transition-colors hover:bg-white/[0.06] hover:text-ivory disabled:opacity-35">
                          <span className="material-symbols-outlined text-[14px]" aria-hidden="true">add</span>
                        </button>
                      </span>
                    </div>
                    <div className="mac-menu-separator" role="separator" />
                    <button onClick={() => setAppearance('dark')} className="mac-menu-item" role="menuitemradio" aria-checked={panelAppearance === 'dark'}>
                      <span className="material-symbols-outlined text-[16px] shrink-0" aria-hidden="true">dark_mode</span>
                      <span className="flex-1 text-left">Dark appearance</span>
                      {panelAppearance === 'dark' && <span className="material-symbols-outlined text-[15px] shrink-0 text-accent" aria-hidden="true">check</span>}
                    </button>
                    <button onClick={() => setAppearance('light')} className="mac-menu-item" role="menuitemradio" aria-checked={panelAppearance === 'light'}>
                      <span className="material-symbols-outlined text-[16px] shrink-0" aria-hidden="true">light_mode</span>
                      <span className="flex-1 text-left">Light appearance</span>
                      {panelAppearance === 'light' && <span className="material-symbols-outlined text-[15px] shrink-0 text-accent" aria-hidden="true">check</span>}
                    </button>
                    <div className="mac-menu-separator" role="separator" />
                    <button onClick={clearPanelHistory} className="mac-menu-item" role="menuitem">
                      <span className="material-symbols-outlined text-[16px] shrink-0 text-loss" aria-hidden="true">delete</span>
                      <span className="flex-1 text-left text-loss">Clear browsing history</span>
                    </button>
                  </div>
                )}
              </div>
              <button onClick={() => setPanelOpen(false)} aria-label="Close browser panel" title="Close panel" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-ash hover:bg-white/[0.08] hover:text-ivory shrink-0">
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
              </button>
            </div>
          </div>
          <div ref={panelBodyRef} className="relative flex-1 min-h-0">
            {panelTabs.length === 0 && (<div className="absolute inset-0 flex items-center justify-center text-[12px] text-ash font-body pointer-events-none">Loading browser…</div>)}
          </div>
        </div>
      )}
      <MobileNav />
      {confirmReq && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4" role="alertdialog" aria-label="Agent action confirmation">
          <div className="w-full max-w-sm rounded-2xl border border-white/[0.12] bg-[#141415] p-5 shadow-2xl">
            <div className="mb-1 flex items-center gap-2">
              <span className="material-symbols-outlined text-[20px] text-accent" aria-hidden="true">shield</span>
              <h2 className="text-[15px] font-semibold text-ivory">Allow the agent to continue?</h2>
            </div>
            <p className="text-[13px] leading-relaxed text-fog font-body">
              The agent wants to run <span className="font-mono text-ivory">{confirmReq.tool}</span>
              {confirmReq.detail ? <> — <span className="text-ivory">{confirmReq.detail}</span></> : null}.
            </p>
            <p className="mt-1 text-[11px] text-ash font-body">It times out and is denied automatically after 2 minutes.</p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button onClick={() => answerConfirm(false)} className="rounded-full border border-white/[0.12] px-4 py-2 text-[13px] text-fog transition-colors hover:bg-white/[0.08] hover:text-ivory">Deny</button>
              <button onClick={() => answerConfirm(true)} autoFocus className="rounded-full bg-accent px-4 py-2 text-[13px] font-medium text-white transition-[filter] hover:brightness-110">Allow</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
