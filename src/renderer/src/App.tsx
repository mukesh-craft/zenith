import { useEffect, useState, lazy, Suspense } from 'react'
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
  const renderPage = () => {
    switch (currentPage) {
      case 'chat': return <Chat />
      case 'market': return <MarketDashboard />
      case 'stock-detail': return <StockDetail />
      case 'portfolio': return <Portfolio />
      case 'backtester': return <Backtester />
      case 'benchmark': return <Benchmark />
      case 'agents': return <AgentCreator />
      case 'news': return <NewsWeb />
      case 'options': return <OptionsLab />
      case 'alerts': return <Alerts />
      case 'history': return <History />
      case 'settings': return <Settings />
      case 'support': return <Support />
      default: return <Chat />
    }
  }

  return (
    <div className="flex h-screen overflow-hidden bg-black text-ivory">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="relative flex-1 overflow-y-auto" aria-label="Content">
          <div className="px-4 pb-24 pt-4 md:px-6 md:pb-8 md:pt-5">
            <Suspense fallback={<LoadingSpinner />}>
              {renderPage()}
            </Suspense>
          </div>
        </main>
      </div>
      <MobileNav />
    </div>
  )
}

export default App
