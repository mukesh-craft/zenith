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
  const [panelUrl, setPanelUrl] = useState('https://duckduckgo.com/')
  const panelBodyRef = useRef<HTMLDivElement>(null)

  const syncPanelRect = (open: boolean) => {
    const el = panelBodyRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width < 10 || r.height < 10) return
    const rect = { x: r.x, y: r.y, width: r.width, height: r.height }
    if (open) window.api?.browserPanelOpen?.({ url: panelUrl, ...rect }).catch(() => {})
    else window.api?.browserPanelSetRect?.(rect).catch(() => {})
  }

  useEffect(() => {
    const onToggle = () => setPanelOpen(prev => !prev)
    window.addEventListener('zenith:toggle-browser-panel', onToggle)
    return () => window.removeEventListener('zenith:toggle-browser-panel', onToggle)
  }, [])

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('zenith:browser-panel-state', { detail: { open: panelOpen } }))
  }, [panelOpen])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setPanelOpen(prev => !prev)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!panelOpen) {
      window.api?.browserPanelHide?.().catch(() => {})
      return
    }
    const raf = requestAnimationFrame(() => syncPanelRect(true))
    return () => cancelAnimationFrame(raf)
  }, [panelOpen, panelWidth])

  useEffect(() => {
    const onResize = () => { if (panelOpen) syncPanelRect(false) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [panelOpen, panelWidth])

  const onPanelDragStart = (e: { preventDefault: () => void; clientX: number }) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = panelWidth
    const move = (ev: PointerEvent) => {
      const maxW = Math.floor(window.innerWidth * 0.75)
      setPanelWidth(Math.min(maxW, Math.max(320, startW + (startX - ev.clientX))))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const navigatePanel = () => {
    const u = panelUrl.trim()
    if (!u) return
    const target = u.includes('://') ? u : 'https://duckduckgo.com/?q=' + encodeURIComponent(u)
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
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="relative flex-1 overflow-y-auto" aria-label="Content">
          <div className="px-4 pb-24 pt-4 md:px-6 md:pb-8 md:pt-5">
            <Suspense fallback={<LoadingSpinner />}>
              {Object.entries(pageElements)
                .filter(([id]) => visitedPages.has(id))
                .map(([id, el]) => (
                  <div key={id} className={id === activePage ? undefined : 'hidden'}>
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
          <div className="mac-toolbar flex h-[52px] shrink-0 items-center gap-2 px-3">
            <span className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-md bg-white/[0.08] text-[12px] text-ivory font-body max-w-[120px] shrink-0">
              <span className="material-symbols-outlined text-[14px] text-fog" aria-hidden="true">language</span>
              <span className="truncate">New tab</span>
            </span>
            <div className="relative flex-1 min-w-0">
              <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-[15px] text-ash" aria-hidden="true">search</span>
              <input value={panelUrl} onChange={(e) => setPanelUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') navigatePanel() }} placeholder="Search or enter address" className="h-[28px] w-full rounded-full border border-hairline bg-white/[0.06] pl-8 pr-3 text-[12px] text-ivory font-body outline-none focus:border-brass/60" />
            </div>
            <button onClick={() => window.api?.browserPanelNavigate?.('__reload__').catch(() => {})} aria-label="Reload" title="Reload" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-fog hover:bg-white/[0.08] hover:text-ivory shrink-0">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">refresh</span>
            </button>
            <button onClick={() => window.api?.openBrowser?.(panelUrl || 'https://duckduckgo.com/').catch(() => {})} aria-label="Open in standalone window" title="Open in standalone window" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-fog hover:bg-white/[0.08] hover:text-ivory shrink-0">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">open_in_new</span>
            </button>
            <button onClick={() => setPanelOpen(false)} aria-label="Close browser panel" title="Close panel" className="flex h-[28px] w-[28px] items-center justify-center rounded-md text-fog hover:bg-white/[0.08] hover:text-ivory shrink-0">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">close</span>
            </button>
          </div>
          <div ref={panelBodyRef} className="relative flex-1 min-h-0">
            <div className="absolute inset-0 flex items-center justify-center text-[12px] text-ash font-body pointer-events-none">Loading browser…</div>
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
