import { useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph3D from 'react-force-graph-3d'
import * as THREE from 'three'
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
  { id: 'banks_regulators', label: 'Banks', color: '#4f9dff' },
  { id: 'commodities', label: 'Oil & metals', color: '#e0a93a' },
  { id: 'crypto', label: 'Crypto', color: '#b06bff' },
  { id: 'fx_macro', label: 'Money & rates', color: '#37c2a8' },
  { id: 'tech', label: 'Technology', color: '#ff6b9d' },
  { id: 'equities', label: 'Equities', color: '#d4af6a' },
  { id: 'macro', label: 'Economy', color: '#9aa3b2' },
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
  const MIN_DISTANCE = 140
  const MAX_DISTANCE = 340
  const FRAME_DISTANCE = 235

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

  const related = useMemo(() => {
    if (!selectedId) return []
    const base = adjacency.get(selectedId) || []
    if (base.length >= 3) return base
    const node = nodes.find((n) => n.id === selectedId)
    if (!node) return base
    const words = new Set((node.title + ' ' + (node.summary || '')).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 4))
    const tickers = new Set((node.tickers || []).map((x) => x.toUpperCase()))
    const extra = nodes
      .filter((n) => n.id !== selectedId && !base.some((b) => b.id === n.id))
      .map((n) => {
        const nt = new Set((n.tickers || []).map((x) => x.toUpperCase()))
        const sharedTicker = Array.from(tickers).filter((x) => nt.has(x))
        const titleWords = (n.title || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 4)
        const sharedWords = titleWords.filter((w) => words.has(w))
        return { n, score: sharedTicker.length * 3 + sharedWords.length, sharedTicker, sharedWords }
      })
      .filter((x) => x.score >= 3 || x.sharedTicker.length > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, 5 - base.length))
      .map((x) => ({ id: x.n.id, reason: x.sharedTicker.length ? 'Shares ' + x.sharedTicker.join(', ') : 'Related topic: ' + x.sharedWords.slice(0, 3).join(', ') }))
    return [...base, ...extra]
  }, [selectedId, nodes, adjacency])
  const displayLinks = useMemo(() => {
    if (!selectedId || related.length === 0) return links
    const have = new Set(links.map((l: any) => String(l.source?.id ?? l.source) + '->' + String(l.target?.id ?? l.target)))
    const extra = related
      .filter((r) => !have.has(selectedId + '->' + r.id) && !have.has(r.id + '->' + selectedId))
      .map((r) => ({ source: selectedId, target: r.id, reason: r.reason, strength: 1 }))
    return extra.length ? [...links, ...extra] : links
  }, [links, related, selectedId])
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

  // Frame the globe, stop the force simulation scattering the pinned
  // nodes, and add a visible dot-matrix sphere shell (no texture needed).
  useEffect(() => {
    const fg = fgRef.current
    if (!fg || nodes.length === 0) return
    const controls = (fg as any).controls?.() as any
    if (controls) {
      controls.minDistance = MIN_DISTANCE
      controls.maxDistance = MAX_DISTANCE
    }
    fg.cameraPosition({ x: 0, y: 0, z: FRAME_DISTANCE }, { x: 0, y: 0, z: 0 }, 0)
    try {
      fg.d3Force('charge', null)
      fg.d3Force('link', null)
      fg.d3Force('center', null)
      fg.d3Force('collide', null)
    } catch {}
    let shell: any = null
    let geo: any = null
    let mat: any = null
    const t = setTimeout(() => {
      try {
        const scene = fg.scene?.()
        if (!scene || scene.getObjectByName('zenith-globe-shell')) return
        const N = 1800
        const pts: number[] = []
        const golden = Math.PI * (3 - Math.sqrt(5))
        for (let i = 0; i < N; i++) {
          const y = 1 - (i / Math.max(1, N - 1)) * 2
          const r = Math.sqrt(Math.max(0, 1 - y * y))
          const th = golden * i
          pts.push(Math.cos(th) * r * GLOBE_RADIUS, y * GLOBE_RADIUS, Math.sin(th) * r * GLOBE_RADIUS)
        }
        geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
        mat = new THREE.PointsMaterial({ color: 0x2dd4bf, size: 1.6, transparent: true, opacity: 0.42, sizeAttenuation: true })
        shell = new THREE.Points(geo, mat)
        shell.name = 'zenith-globe-shell'
        scene.add(shell)
      } catch {}
    }, 60)
    return () => {
      clearTimeout(t)
      try {
        const scene = fg.scene?.()
        if (shell && scene) scene.remove(shell)
      } catch {}
      geo?.dispose?.()
      mat?.dispose?.()
    }
  }, [graphVersion, nodes.length])

  // Pause the 3D render loop while this page is off-screen: keep-alive
  // keeps it mounted, and a hidden WebGL canvas should cost ~nothing.
  useEffect(() => {
    const fg = fgRef.current as any
    if (!fg) return
    let paused: boolean | null = null
    const apply = () => {
      const visible = (useChatStore.getState() as any).currentPage === 'news' && document.visibilityState === 'visible'
      if ((paused === false) === visible) return
      paused = !visible
      try { if (visible) fg.resumeAnimation?.(); else fg.pauseAnimation?.() } catch {}
    }
    apply()
    const unsub = (useChatStore as any).subscribe?.(apply)
    document.addEventListener('visibilitychange', apply)
    return () => { try { unsub?.() } catch {} document.removeEventListener('visibilitychange', apply); try { fg.resumeAnimation?.() } catch {} }
  }, [graphVersion])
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
    const seenTitles = new Set<string>()
    const uniqueNeighbors = neighbors.filter((n) => {
      const k = n.title.toLowerCase()
      if (seenTitles.has(k)) return false
      seenTitles.add(k)
      return true
    })
    window.api
      .explainNewsNode({
        node: {
          title: node.title,
          summary: node.summary,
          source: node.source,
          url: node.url,
          tickers: node.tickers,
          sector: node.sector,
          sentiment: node.sentiment,
        },
        neighbors: uniqueNeighbors,
      })
      .then((res) => {
        if (cancelled) return
        if (res.error) setAiExplain({ story: '', connections: '', loading: false, error: res.error })
        else setAiExplain({ story: res.story || '', connections: res.connections || '', loading: false })
      })
      .catch((e: any) => {
        if (!cancelled) setAiExplain({ story: '', connections: '', loading: false, error: e?.message || 'Could not make the AI summary. Try again in a moment.' })
      })
    return () => {
      cancelled = true
    }
  }, [selectedId, graphVersion])

  const nodeColor = (n: any) => {
    const sectorColor = SECTOR_COLOR.get(n.sector) || '#9aa3b2'
    const base = colorMode === 'sector' ? sectorColor : '#2dd4bf'
    if (!selectedId) return base
    if (n.id === selectedId) return '#a7f3ea'
    if (adjacency.get(selectedId)?.some((a) => a.id === n.id)) return base
    return '#22303a'
  }
  const linkColor = (l: any) => {
    if (selectedId && (l.source?.id === selectedId || l.source === selectedId || l.target?.id === selectedId || l.target === selectedId))
      return 'rgba(45,212,191,0.55)'
    return 'rgba(140,170,180,0.13)'
  }

  return (
    <div className="max-w-[1400px] mx-auto">
      <div className="mb-5">
        <div className="resp-text-safe flex items-center gap-2 flex-wrap mt-4">
          <div className="flex min-w-0 max-w-full items-center gap-2 bg-slate rounded-lg pl-3 pr-2 py-2 border border-hairline focus-within:border-accent/60 transition-colors">
            <span className="material-symbols-outlined text-[16px] text-fog">search</span>
            <input
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && symbol.trim()) load({ symbol: symbol.trim() }) }}
              placeholder="Search a company or ticker"
              className="naked-input w-[200px] min-w-0 flex-1 border-none bg-transparent text-[12px] text-ivory shadow-none outline-none placeholder:text-ash/70 font-body"
              style={{ border: 'none', boxShadow: 'none', background: 'transparent', outline: 'none', WebkitAppearance: 'none', appearance: 'none' }}
            />
            <button
              onClick={() => symbol.trim() && load({ symbol: symbol.trim() })}
              disabled={loading || !symbol.trim()}
              className="shrink-0 text-[12px] font-body bg-accent text-white rounded-md px-3 py-1.5 font-semibold hover:brightness-110 disabled:opacity-50"
            >
              Search
            </button>
          </div>
          <select
            value={colorMode}
            onChange={(e) => setColorMode(e.target.value as 'source' | 'sector')}
            className="text-[12px] font-body bg-slate border border-hairline rounded-lg px-3 pr-9 py-2 text-fog focus:outline-none focus:border-accent/50"
            aria-label="Point colors"
          >
            <option value="source">All points one color</option>
            <option value="sector">Color by topic</option>
          </select>
          <button
            onClick={() => load({ live: true })}
            disabled={loading}
            className="text-[12px] font-body bg-accent text-white rounded-lg px-3 py-2 font-semibold hover:brightness-110 disabled:opacity-50"
          >
            {loading ? 'Loading…' : 'Get live news'}
          </button>
        </div>
      </div>

      <div className="resp-stack-12 grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4">
        <div
          ref={wrapRef}
          className="relative bg-ink border border-hairline rounded-xl overflow-hidden"
          style={{ height: size.h, background: 'radial-gradient(circle at 50% 45%, rgba(45,212,191,0.08), rgba(0,0,0,0) 62%)' }}
          onMouseMove={(e) => {
            const rect = wrapRef.current?.getBoundingClientRect()
            if (rect) setMouse({ x: e.clientX - rect.left, y: e.clientY - rect.top })
          }}
        >
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center z-10">
              <div className="flex flex-col items-center gap-3">
                <div className="w-10 h-10 border-2 border-accent/60/30 border-t-accent rounded-full animate-spin" />
                <span className="text-[13px] text-fog font-body">Loading news…</span>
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
              <p className="text-[11px] font-body text-fog mt-1 line-clamp-3">{hover.summary || 'Click to read this story.'}</p>
              <p className="text-[10px] font-body text-accent/80 mt-1">
                {hover.source}{hover.sector ? ` · ${SECTOR_LABEL.get(hover.sector) || hover.sector}` : ''}
              </p>
            </div>
          )}
          {!loading && nodes.length > 0 && (
            <ForceGraph3D
              ref={fgRef}
              width={size.w}
              height={size.h}
              graphData={{ nodes, links: displayLinks }}
              backgroundColor="rgba(0,0,0,0)"
              nodeLabel={(n: any) => ''}
              nodeColor={nodeColor}
              nodeRelSize={1.6}
              nodeVal={(n: any) => 1 + Math.min(3, degree.get(n.id) || 0) * 0.5}
              nodeResolution={16}
              nodeOpacity={0.95}
              linkColor={linkColor}
              linkWidth={(l: any) => (selectedId && (l.source?.id === selectedId || l.source === selectedId || l.target?.id === selectedId || l.target === selectedId) ? 1.4 : 0.4)}
              linkDirectionalParticles={(l: any) => (selectedId && (l.source?.id === selectedId || l.source === selectedId || l.target?.id === selectedId || l.target === selectedId) ? 2 : 0)}
              linkDirectionalParticleWidth={1.6}
              linkDirectionalParticleSpeed={0.006}
              linkDirectionalParticleColor={() => '#5eead4'}
              onNodeHover={(n: any) => setHover(n || null)}
              onNodeClick={(n: any) => {
                setSelectedId(n.id)
                focusNode(fgRef, n)
              }}
            />
          )}
        </div>

        <div className="bg-obsidian border border-hairline rounded-xl p-4 overflow-y-auto" style={{ height: size.h }}>
          {!selected && (
            <p className="text-[12px] leading-relaxed text-fog font-body">
              {company ? 'Stories about ' + company + ' from many sources. ' : ''}Click a glowing point to read that story.
            </p>
          )}
          {selected && (
            <div>
              <button
                onClick={() => setSelectedId(null)}
                className="text-[11px] text-fog hover:text-accent mb-3 font-body"
              >
                ← All stories
              </button>
              <h2 className="font-display text-[16px] text-ivory leading-snug">{selected.title}</h2>
              <div className="flex items-center gap-2 mt-1 text-[11px] text-fog font-body">
                <span>{selected.source}</span>
                <span>·</span>
                <span>{new Date(selected.publishedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + new Date(selected.publishedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
              </div>
              {selected.sentiment && (
                <span className={`text-[10px] font-mono rounded px-1.5 py-0.5 mr-1 ${selected.sentiment === 'pos' ? 'bg-gain/15 text-gain' : selected.sentiment === 'neg' ? 'bg-loss/15 text-loss' : 'bg-white/10 text-fog'}`}>
                  {selected.sentiment === 'pos' ? 'Good news' : selected.sentiment === 'neg' ? 'Bad news' : 'Neutral'}
                </span>
              )}
              {selected.tickers && selected.tickers.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-2">
                  {selected.tickers.map((t) => (
                    <span key={t} className="text-[10px] font-mono bg-accent/10 text-accent rounded px-1.5 py-0.5">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              <p className="mt-3 text-[13px] text-ivory font-body leading-relaxed">
                {selected.summary || 'No short summary for this story. Open the source to read it.'}
              </p>

              {aiExplain && (
                <div className="mt-4 space-y-3 border-t border-hairline pt-3">
                  <div>
                    <p className="text-[12px] font-semibold text-ivory font-body mb-1">AI summary</p>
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
                      <p className="text-[12px] font-semibold text-ivory font-body mb-1">Why it connects</p>
                      <p className="text-[13px] text-ivory font-body leading-relaxed">{aiExplain.connections}</p>
                    </div>
                  )}
                </div>
              )}

              <a
                href={selected.url}
                onClick={(e) => { e.preventDefault(); if (selected.url?.startsWith('http')) window.dispatchEvent(new CustomEvent('zenith:open-browser-url', { detail: { url: selected.url } })) }}
                rel="noreferrer"
                className="inline-block mt-3 text-[12px] text-accent hover:underline font-body"
              >
                Read source ↗
              </a>

              <div className="mt-5">
                <p className="text-[13px] font-semibold text-ivory font-body mb-2">
                  {'Related stories (' + related.length + ')'}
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
                        <span className="block text-[10px] text-accent/80 font-body mt-0.5">{r.reason}</span>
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
