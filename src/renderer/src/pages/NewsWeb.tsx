import { useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph3D from 'react-force-graph-3d'
import { useChatStore } from '@/state/useChatStore'
import { cacheGetStale, cacheSet } from '@/utils/pageCache'

interface NewsNode {
  id: string
  title: string
  url: string
  source: string
  summary: string
  publishedAt: string
  tickers?: string[]
  sector?: string
  sentiment?: 'pos' | 'neg' | 'neu'
  x?: number
  y?: number
  z?: number
}
interface NewsLink {
  source: string
  target: string
  reason: string
  strength: number
}

const SECTORS: { id: string; label: string; color: string }[] = [
  { id: 'banks_regulators', label: 'Banks & Regulators', color: '#4f9dff' },
  { id: 'commodities', label: 'Commodities', color: '#e0a93a' },
  { id: 'crypto', label: 'Crypto', color: '#b06bff' },
  { id: 'fx_macro', label: 'FX & Rates', color: '#37c2a8' },
  { id: 'tech', label: 'Technology', color: '#ff6b9d' },
  { id: 'equities', label: 'Equities', color: '#d4af6a' },
  { id: 'macro', label: 'Macro & Policy', color: '#9aa3b2' },
]
const SECTOR_COLOR = new Map(SECTORS.map((s) => [s.id, s.color]))
const SECTOR_LABEL = new Map(SECTORS.map((s) => [s.id, s.label]))

function sphereLayout(n: number, radius = 120): { x: number; y: number; z: number }[] {
  const pts: { x: number; y: number; z: number }[] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / Math.max(1, n - 1)) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = golden * i
    pts.push({ x: Math.cos(theta) * r * radius, y: y * radius, z: Math.sin(theta) * r * radius })
  }
  return pts
}

function focusNode(fgRef: any, n: NewsNode) {
  if (!n) return
  const ratio = 1 + 90 / Math.hypot(n.x || 1, n.y || 1, n.z || 1)
  fgRef.current?.cameraPosition(
    { x: (n.x || 0) * ratio, y: (n.y || 0) * ratio, z: (n.z || 0) * ratio },
    { x: n.x, y: n.y, z: n.z },
    800,
  )
}

export default function NewsWeb() {
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const [nodes, setNodes] = useState<NewsNode[]>([])
  const [links, setLinks] = useState<NewsLink[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [colorMode, setColorMode] = useState<'source' | 'sector'>('source')
  const [symbol, setSymbol] = useState('')
  const [company, setCompany] = useState<string | null>(null)
  const [hover, setHover] = useState<NewsNode | null>(null)
  const [mouse, setMouse] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [size, setSize] = useState({ w: 800, h: 600 })
  const [graphVersion, setGraphVersion] = useState(0)
  const [aiExplain, setAiExplain] = useState<{ story: string; connections: string; loading: boolean; error?: string } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const fgRef = useRef<any>(null)

  const GLOBE_RADIUS = 120
  const MIN_DISTANCE = 70
  const MAX_DISTANCE = 230
  const FRAME_DISTANCE = 200

  const graphData = useMemo(() => ({ nodes, links }), [nodes, links])

  const degree = useMemo(() => {
    const m = new Map<string, number>()
    links.forEach((l) => {
      m.set(l.source, (m.get(l.source) || 0) + 1)
      m.set(l.target, (m.get(l.target) || 0) + 1)
    })
    return m
  }, [links])

  const adjacency = useMemo(() => {
    const map = new Map<string, { id: string; reason: string; strength: number }[]>()
    links.forEach((l) => {
      if (!map.has(l.source)) map.set(l.source, [])
      if (!map.has(l.target)) map.set(l.target, [])
      map.get(l.source)!.push({ id: l.target, reason: l.reason, strength: l.strength })
      map.get(l.target)!.push({ id: l.source, reason: l.reason, strength: l.strength })
    })
    return map
  }, [links])

  const related = selectedId ? adjacency.get(selectedId) || [] : []
  const selected = nodes.find((n) => n.id === selectedId) || null

  const load = async (opts?: { live?: boolean; symbol?: string }) => {
    const applyGraph = (g: any): boolean => {
      if (g?.nodes && g.nodes.length) {
        const pos = sphereLayout(g.nodes.length)
        const withPos = g.nodes.map((n: NewsNode, i: number) => ({ ...n, x: pos[i].x, y: pos[i].y, z: pos[i].z }))
        setNodes(withPos)
        setLinks(g.links || [])
        setSelectedId(null)
        setCompany(opts?.symbol ? opts.symbol.toUpperCase() : null)
        setGraphVersion((v) => v + 1)
        return true
      }
      return false
    }
    if (!opts?.symbol) {
      const cached = cacheGetStale<any>('news-graph')
      if (cached && applyGraph(cached.data)) {
        setLoading(false)
        if (cached.ageMs < 120_000 && !opts?.live) return
      }
    }
    setLoading(true)
    setError(null)
    try {
      const g = await window.api.getNewsGraph(opts || {})
      if (!opts?.symbol) cacheSet('news-graph', g)
      if (g.error) setError(g.error)
      if (!applyGraph(g) && !g.error) {
        setError('No news returned.')
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load news graph')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const measure = () => {
      const el = wrapRef.current
      if (el) setSize({ w: el.clientWidth, h: Math.max(420, Math.min(720, window.innerHeight - 220)) })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  // Cap zoom-out so the globe always fills/overs the view; frame it on each load.
  useEffect(() => {
    const fg = fgRef.current
    if (!fg || nodes.length === 0) return
    const controls = (fg as any).controls?.() as any
    if (controls) {
      controls.minDistance = MIN_DISTANCE
      controls.maxDistance = MAX_DISTANCE
    }
    fg.cameraPosition({ x: 0, y: 0, z: FRAME_DISTANCE }, { x: 0, y: 0, z: 0 }, 0)
  }, [graphVersion, nodes.length])

  // Fetch an AI summary + connection explanation when a node is selected.
  useEffect(() => {
    if (!selectedId) {
      setAiExplain(null)
      return
    }
    const node = nodes.find((n) => n.id === selectedId)
    if (!node) return
    let cancelled = false
    setAiExplain({ story: '', connections: '', loading: true })
    const neighbors = (adjacency.get(selectedId) || [])
      .map((a) => {
        const rn = nodes.find((n) => n.id === a.id)
        return rn ? { title: rn.title, reason: a.reason } : null
      })
      .filter((x): x is { title: string; reason: string } => !!x)
    window.api
      .explainNewsNode({
        node: {
          title: node.title,
          summary: node.summary,
          source: node.source,
          tickers: node.tickers,
          sector: node.sector,
          sentiment: node.sentiment,
        },
        neighbors,
      })
      .then((res) => {
        if (cancelled) return
        if (res.error) setAiExplain({ story: '', connections: '', loading: false, error: res.error })
        else setAiExplain({ story: res.story || '', connections: res.connections || '', loading: false })
      })
      .catch((e: any) => {
        if (!cancelled) setAiExplain({ story: '', connections: '', loading: false, error: e?.message || 'Failed to get AI explanation' })
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, graphVersion])

  const nodeColor = (n: any) => {
    if (colorMode === 'sector') {
      const base = SECTOR_COLOR.get(n.sector) || '#9aa3b2'
      if (selectedId) {
        if (n.id === selectedId) return '#ffd479'
        if (adjacency.get(selectedId)?.some((a) => a.id === n.id)) return base
        return '#2b2b2b'
      }
      return base
    }
    if (!selectedId) return '#d4af6a'
    if (n.id === selectedId) return '#ffd479'
    if (adjacency.get(selectedId)?.some((a) => a.id === n.id)) return '#e0b85a'
    return '#3a3a3a'
  }
  const linkColor = (l: any) => {
    if (selectedId && (l.source?.id === selectedId || l.source === selectedId || l.target?.id === selectedId || l.target === selectedId))
      return 'rgba(212,175,106,0.6)'
    return 'rgba(120,120,120,0.12)'
  }

  return (
    <div className="max-w-[1400px] mx-auto">
      <div className="mb-5">
        <div className="text-center">
          <h1 className="font-display text-[26px] leading-tight text-ivory">
            {company ? `${company} — News Globe` : 'Finance News Globe'}
          </h1>
          <p className="text-[13px] text-fog font-body mt-1">
            {company
              ? `Company-specific news for ${company}. Each node opens its source — click to read.`
              : 'One living globe of finance news. Touch a node to read its summary and see the news it connects to.'}
          </p>
        </div>
        <div className="flex items-center justify-center gap-2 flex-wrap mt-4">
          <button
            onClick={() => setColorMode((m) => (m === 'sector' ? 'source' : 'sector'))}
            className={`text-[12px] font-body border border-hairline rounded-md px-3 py-2 hover:bg-white/[0.04] ${colorMode === 'sector' ? 'text-brass' : 'text-fog'}`}
          >
            {colorMode === 'sector' ? 'Color: By sector' : 'Color: By source'}
          </button>
            <input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && symbol.trim()) load({ symbol: symbol.trim() }) }}
              placeholder="Search ticker / company"
              className="text-[12px] font-body bg-ink border border-hairline rounded-md px-3 py-2 text-ivory placeholder:text-ash/70 focus:outline-none focus:border-brass/50 w-[220px]"
            />
            <button
              onClick={() => symbol.trim() && load({ symbol: symbol.trim() })}
              disabled={loading || !symbol.trim()}
              className="text-[12px] font-body bg-accent text-white rounded-md px-3 py-2 font-semibold hover:brightness-110 disabled:opacity-50"
            >
              Search news
            </button>
            <button
              onClick={() => load({})}
              className="text-[12px] font-body text-fog border border-hairline rounded-md px-3 py-2 hover:bg-white/[0.04]"
            >
              Sample set
            </button>
            <button
              onClick={() => load({ live: true })}
              disabled={loading}
            className="text-[12px] font-body bg-accent text-white rounded-md px-3 py-2 font-semibold hover:brightness-110 disabled:opacity-50"
          >
            {loading ? 'Building globe…' : 'Fetch live finance news'}
          </button>
          <button
            onClick={() => setCurrentPage('chat')}
            className="text-[12px] font-body text-fog hover:text-brass transition-colors"
          >
            ← Dashboard
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4">
        <div
          ref={wrapRef}
          className="relative bg-ink border border-hairline rounded-xl overflow-hidden"
          style={{ height: size.h, background: 'radial-gradient(circle at 50% 45%, rgba(212,175,106,0.07), rgba(0,0,0,0) 60%)' }}
          onMouseMove={(e) => {
            const rect = wrapRef.current?.getBoundingClientRect()
            if (rect) setMouse({ x: e.clientX - rect.left, y: e.clientY - rect.top })
          }}
        >
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center z-10">
              <div className="flex flex-col items-center gap-3">
                <div className="w-10 h-10 border-2 border-brass/30 border-t-brass rounded-full animate-spin" />
                <span className="text-[13px] text-fog font-body">Weaving the news globe…</span>
              </div>
            </div>
          )}
          {error && !loading && (
            <div className="absolute top-3 left-3 right-3 z-10 text-[12px] text-loss bg-loss/10 border border-loss/30 rounded-md px-3 py-2 font-body">
              {error}
            </div>
          )}
          {colorMode === 'sector' && !loading && (
            <div className="absolute top-3 left-3 z-10 flex flex-wrap gap-2 max-w-[70%]">
              {SECTORS.map((s) => (
                <span key={s.id} className="flex items-center gap-1 text-[10px] font-body text-fog">
                  <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: s.color }} />
                  {s.label}
                </span>
              ))}
            </div>
          )}
          {hover && !selectedId && (
            <div
              className="absolute z-20 max-w-[280px] bg-slateRaised/95 border border-hairline rounded-lg px-3 py-2 shadow-xl pointer-events-none"
              style={{ left: Math.min(mouse.x + 14, size.w - 290), top: Math.min(mouse.y + 14, size.h - 90) }}
            >
              <p className="text-[12px] font-display text-ivory leading-snug">{hover.title}</p>
              <p className="text-[11px] font-body text-fog mt-1 line-clamp-3">{hover.summary || 'Hovering…'}</p>
              <p className="text-[10px] font-body text-brass/80 mt-1">
                {hover.source}{hover.sector ? ` · ${SECTOR_LABEL.get(hover.sector) || hover.sector}` : ''}
              </p>
            </div>
          )}
          {!loading && nodes.length > 0 && (
            <ForceGraph3D
              ref={fgRef}
              width={size.w}
              height={size.h}
              graphData={graphData}
              backgroundColor="rgba(0,0,0,0)"
              nodeLabel={(n: any) => ''}
              nodeColor={nodeColor}
              nodeRelSize={5}
              nodeVal={(n: any) => 1 + (degree.get(n.id) || 0) * 0.8}
              nodeResolution={16}
              nodeOpacity={0.95}
              linkColor={linkColor}
              linkWidth={(l: any) => (selectedId && (l.source?.id === selectedId || l.source === selectedId || l.target?.id === selectedId || l.target === selectedId) ? 1.4 : 0.4)}
              linkDirectionalParticles={(l: any) => (selectedId && (l.source?.id === selectedId || l.source === selectedId || l.target?.id === selectedId || l.target === selectedId) ? 2 : 0)}
              linkDirectionalParticleWidth={1.6}
              linkDirectionalParticleSpeed={0.006}
              linkDirectionalParticleColor={() => '#e0b85a'}
              onNodeHover={(n: any) => setHover(n || null)}
              onNodeClick={(n: any) => {
                setSelectedId(n.id)
                focusNode(fgRef, n)
              }}
            />
          )}
        </div>

        <div className="bg-slateRaised border border-hairline rounded-xl p-4 h-[600px] overflow-y-auto">
          {!selected && (
            <div className="text-fog font-body text-[13px]">
              <p className="mb-3 text-ivory font-display text-[15px]">How to read the globe</p>
              <ul className="list-disc pl-4 space-y-2 text-[12px] text-fog">
                <li>Each glowing node is one finance news story.</li>
                <li>A line between two nodes means they are connected — same company, event, policy or market move.</li>
                <li>Rotate by dragging. Scroll to zoom.</li>
                <li>Click a node to read its AI summary and expand the connected stories (the "extensions").</li>
              </ul>
                <p className="mt-4 text-[12px] text-ash">
                  {company ? `For ${company}: ` : ''}{nodes.length} stories · {links.length} connections loaded.
                </p>
            </div>
          )}
          {selected && (
            <div>
              <button
                onClick={() => setSelectedId(null)}
                className="text-[11px] text-fog hover:text-brass mb-3 font-body"
              >
                ← Back to globe
              </button>
              <h2 className="font-display text-[16px] text-ivory leading-snug">{selected.title}</h2>
              <div className="flex items-center gap-2 mt-1 text-[11px] text-fog font-body">
                <span>{selected.source}</span>
                <span>·</span>
                <span>{new Date(selected.publishedAt).toLocaleString()}</span>
              </div>
              {selected.sentiment && (
                <span className={`text-[10px] font-mono rounded px-1.5 py-0.5 mr-1 ${selected.sentiment === 'pos' ? 'bg-gain/15 text-gain' : selected.sentiment === 'neg' ? 'bg-loss/15 text-loss' : 'bg-white/10 text-fog'}`}>
                  {selected.sentiment === 'pos' ? 'Bullish' : selected.sentiment === 'neg' ? 'Bearish' : 'Neutral'}
                </span>
              )}
              {selected.tickers && selected.tickers.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-2">
                  {selected.tickers.map((t) => (
                    <span key={t} className="text-[10px] font-mono bg-brass/10 text-brass rounded px-1.5 py-0.5">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              <p className="mt-3 text-[13px] text-ivory font-body leading-relaxed">
                {selected.summary || 'No summary available for this story.'}
              </p>

              {aiExplain && (
                <div className="mt-4 space-y-3 border-t border-hairline pt-3">
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-brass font-body mb-1">AI summary</p>
                    {aiExplain.loading ? (
                      <p className="text-[12px] text-fog font-body">Thinking…</p>
                    ) : aiExplain.error ? (
                      <p className="text-[12px] text-ash font-body">{aiExplain.error}</p>
                    ) : (
                      <p className="text-[13px] text-ivory font-body leading-relaxed">{aiExplain.story || 'No summary available.'}</p>
                    )}
                  </div>
                  {aiExplain.connections && !aiExplain.loading && !aiExplain.error && (
                    <div>
                      <p className="text-[11px] uppercase tracking-wide text-brass font-body mb-1">Why it connects</p>
                      <p className="text-[13px] text-ivory font-body leading-relaxed">{aiExplain.connections}</p>
                    </div>
                  )}
                </div>
              )}

              <a
                href={selected.url}
                target="_blank"
                rel="noreferrer"
                className="inline-block mt-3 text-[12px] text-brass hover:underline font-body"
              >
                Read source ↗
              </a>

              <div className="mt-5">
                <p className="text-[12px] uppercase tracking-wide text-fog font-body mb-2">
                  Connected stories ({related.length})
                </p>
                <div className="flex flex-col gap-2">
                  {related.map((r, i) => {
                    const rn = nodes.find((n) => n.id === r.id)
                    return (
                      <button
                        key={i}
                         onClick={() => {
                           setSelectedId(r.id)
                           const node = fgRef.current?.graphData?.().nodes.find((x: any) => x.id === r.id) as NewsNode | undefined
                           if (node) focusNode(fgRef, node)
                         }}
                        className="text-left rounded-md border border-hairline px-3 py-2 hover:bg-white/[0.04] transition-colors"
                      >
                        <span className="block text-[12px] text-ivory font-body leading-snug">{rn?.title}</span>
                        <span className="block text-[10px] text-brass/80 font-body mt-0.5">{r.reason}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
