import React, { useEffect, useState, useCallback } from 'react'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar, Cell } from 'recharts'
import { RenderMessage } from '@/utils/renderMessage'
import { isFreeModel, modelMatches } from '@/utils/modelSearch'


interface Question {
  id: number
  category: string
  subcategory: string
  question: string
  context?: string
  source?: string
  difficulty: string
  points: number
  rubric: any[]
  hint: string
}

interface RunResult {
  questionId: number
  correct: boolean
  score: number
  maxScore: number
  responseTimeMs: number
  category: string
  difficulty: string
  answer: string
  answered: boolean
  error?: string
  details: { description: string; earned: number; possible: number }[]
}

interface BenchmarkState {
  running: boolean
  progress: number
  currentQuestion: string
  currentIndex: number
  results: RunResult[]
}

function scoreAnswer(answer: string, question: Question): { score: number; maxScore: number; correct: boolean; details: any[] } {
  const lower = answer.toLowerCase()
  // Rubric values may be a single phrase or a list of alternatives (any one
  // match passes). Very short tokens (ai, pit) must match as whole words,
  // otherwise they false-pass inside words like said/capital.
  const padded = ' ' + lower.replace(/[^a-z0-9]+/g, ' ') + ' '
  const matchesText = (value: unknown): boolean => {
    const vals = Array.isArray(value) ? value : [value]
    return vals.some((v) => {
      const s = String(v)
      if (/^[a-z0-9]{1,3}$/i.test(s)) return padded.includes(' ' + s.toLowerCase() + ' ')
      return lower.includes(s.toLowerCase())
    })
  }
  const details: any[] = []
  let totalScore = 0

  for (const rule of question.rubric) {
    let earned = 0
    switch (rule.type) {
      case 'must_contain':
        if (matchesText(rule.value)) earned = rule.points
        break
      case 'must_not_contain':
        if (!matchesText(rule.value)) earned = rule.points
        break
      case 'must_calculate': {
        const val = rule.value as string
        const numVal = parseFloat(val.replace(/[~$,%]/g, ''))
        const tol = typeof rule.tolerance === 'number' ? rule.tolerance : question.difficulty === 'L4' ? 0.03 : question.difficulty === 'L3' ? 0.05 : 0.1
        if (!isNaN(numVal)) {
          // Unit-aware numeric match: handles negatives, %, and Indian/global
          // scale words (crore, lakh, million, billion, thousand, k) so an
          // answer of "1.25 crore" can satisfy a rubric value of 12489505.
          const unitFactor = (u?: string) => {
            switch ((u || '').toLowerCase()) {
              case 'crore': return 1e7
              case 'lakh': return 1e5
              case 'million': return 1e6
              case 'billion': return 1e9
              case 'thousand': return 1e3
              case 'k': return 1e3
              default: return 1
            }
          }
          const numPattern = /-?[\$₹]?\s*[\d,]+\.?\d*\s*(crore|lakh|million|billion|thousand|k)?/g
          const matches = lower.matchAll(numPattern)
          let found = false
          for (const m of matches) {
            const raw = parseFloat(m[0].replace(/[₹$,%]/g, ''))
            if (isNaN(raw)) continue
            const n = raw * unitFactor(m[1])
            if (Math.abs(n - numVal) / Math.max(Math.abs(numVal), 1) <= tol) { found = true; break }
          }
          if (found) earned = rule.points
          else if (lower.includes(val.toLowerCase())) earned = rule.points
        } else {
          if (lower.includes(val.toLowerCase())) earned = rule.points
        }
        break
      }
      case 'must_reason':
        if (matchesText(rule.value)) earned = rule.points
        break
      case 'min_length':
        if (answer.length >= (rule.value as number)) earned = rule.points
        break
    }
    totalScore += earned
    details.push({ description: rule.description, earned, possible: rule.points, passed: earned > 0 })
  }

  const maxScore = question.rubric.reduce((s: number, r: any) => s + r.points, 0)
  return { score: totalScore, maxScore, correct: totalScore >= maxScore * 0.7, details }
}

const COLORS = ['#3CD1C6', '#30D158', '#0B8F84', '#7D7D82', '#A1A1A6', '#12A594', '#565A62', '#4CC9F0', '#FFD60A', '#FF453A']

export default function Benchmark() {
  const [questions, setQuestions] = useState<Question[]>([])
  const [runs, setRuns] = useState<any[]>([])
  const [state, setState] = useState<BenchmarkState>({ running: false, progress: 0, currentQuestion: '', currentIndex: 0, results: [] })
  const [selectedProvider, setSelectedProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [liveModelObjs, setLiveModelObjs] = useState<any[]>([])
  const [modelQueryText, setModelQueryText] = useState('')
  const [showModelList, setShowModelList] = useState(false)
  const [providers, setProviders] = useState<any[]>([])
  const [showResults, setShowResults] = useState(false)
  const [lastRunResult, setLastRunResult] = useState<any>(null)
  const [difficulty, setDifficulty] = useState<'all' | 'L1' | 'L2' | 'L3' | 'L4'>('all')
  const [partial, setPartial] = useState<any>(null)
  useEffect(() => {
    try {
      const raw = localStorage.getItem('zenith-benchmark-partial')
      if (raw) { const p = JSON.parse(raw); if (p?.results?.length) setPartial(p) }
    } catch {}
  }, [])
  const [selectedCategories, setSelectedCategories] = useState<string[]>([])

  useEffect(() => {
    window.api?.getBenchmarkQuestions().then(q => setQuestions(q || []))
    window.api?.getBenchmarkRuns().then(r => setRuns(r || []))
    window.api?.getProviders().then(p => setProviders(p || []))
    window.api?.getSetting('selectedProvider').then(s => { if (s) setSelectedProvider(s) })
    window.api?.getSetting('selectedModel').then(s => { if (s) setSelectedModel(s) })
  }, [])

  // Refresh this provider's live model list (persisted by the backend).
  useEffect(() => {
    if (!selectedProvider) return
    let cancelled = false
    window.api?.getModels?.(selectedProvider).then((ms: any) => {
      if (cancelled) return
      const ids = (ms || []).map((m: any) => (typeof m === 'string' ? m : m.id)).filter(Boolean)
      setLiveModelObjs(Array.isArray(ms) ? ms : [])
      if (ids.length) setProviders(prev => prev.map(p => p.id === selectedProvider ? { ...p, models: ids } : p))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [selectedProvider])

  const providerModels: string[] = providers.find((p: any) => p.id === selectedProvider)?.models || []
  const effectiveModel = providerModels.includes(selectedModel) ? selectedModel : (providerModels[0] || selectedModel)
  const modelOptions: any[] = liveModelObjs.length ? liveModelObjs : providerModels.map((id) => ({ id }))
  useEffect(() => { setModelQueryText(effectiveModel || '') }, [effectiveModel])

  const categories = [...new Set(questions.map(q => q.category))]
  const filteredQuestions = questions.filter(q => {
    if (difficulty !== 'all' && q.difficulty !== difficulty) return false
    if (selectedCategories.length > 0 && !selectedCategories.includes(q.category)) return false
    return true
  })

  const toggleCategory = (cat: string) => {
    setSelectedCategories(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat])
  }

  const viewRun = (run: any) => {
    let results: RunResult[] = []
    try { results = JSON.parse(run.results_json || '[]') } catch { results = [] }
    setLastRunResult({ ...run, results, modelName: run.model_name, provider: run.provider })
    setShowResults(true)
  }

  const askQuestion = async (q: Question): Promise<RunResult> => {
    const start = Date.now()
    let answer = ''
    let errorText = ''
    try {
      const response = await window.api.runBenchmarkQuestion(q.question, selectedProvider, effectiveModel, q.context || '')
      answer = response?.answer || ''
      errorText = response?.error ? String(response.error) : ''
    } catch (e: any) {
      errorText = e?.message || 'Request failed'
    }
    const responseTimeMs = Date.now() - start
    const { score, maxScore, correct, details } = scoreAnswer(answer, q)
    return { questionId: q.id, correct, score, maxScore, responseTimeMs, category: q.category, difficulty: q.difficulty, answer, answered: answer.trim().length > 0, error: errorText || undefined, details }
  }

  const runBenchmark = async () => {
    if (filteredQuestions.length === 0 || !selectedProvider) return
    setState({ running: true, progress: 0, currentQuestion: '', currentIndex: 0, results: [] })
    setShowResults(false)
    const results: RunResult[] = []
    for (let i = 0; i < filteredQuestions.length; i++) {
      const q = filteredQuestions[i]
      setState(prev => ({ ...prev, progress: (i / filteredQuestions.length) * 100, currentQuestion: q.question, currentIndex: i }))
      results.push(await askQuestion(q))
      try { localStorage.setItem('zenith-benchmark-partial', JSON.stringify({ provider: selectedProvider, model: effectiveModel, results, savedAt: Date.now() })) } catch {}
    }
    let run: any = null
    try { run = await window.api.saveBenchmarkRun(effectiveModel, selectedProvider, results) } catch {}
    setLastRunResult(run ? { ...run, results, modelName: effectiveModel, provider: selectedProvider } : { results, modelName: effectiveModel, provider: selectedProvider })
    try { localStorage.removeItem('zenith-benchmark-partial') } catch {}
    setPartial(null)
    setShowResults(true)
    setState({ running: false, progress: 100, currentQuestion: '', currentIndex: filteredQuestions.length, results })
    window.api?.getBenchmarkRuns().then(r => setRuns(r || []))
  }

  const resumePartial = async () => {
    if (!partial?.results?.length || state.running) return
    const results: RunResult[] = [...partial.results]
    const doneIds = new Set(results.map(r => r.questionId))
    const remaining = questions.filter(q => !doneIds.has(q.id))
    if (!remaining.length) { setPartial(null); return }
    setState(prev => ({ ...prev, running: true, progress: 0, currentIndex: 0 }))
    setShowResults(false)
    for (let k = 0; k < remaining.length; k++) {
      const q = remaining[k]
      setState(prev => ({ ...prev, progress: (k / remaining.length) * 100, currentQuestion: q.question, currentIndex: k }))
      results.push(await askQuestion(q))
      try { localStorage.setItem('zenith-benchmark-partial', JSON.stringify({ provider: selectedProvider, model: effectiveModel, results, savedAt: Date.now() })) } catch {}
    }
    let run: any = null
    try { run = await window.api.saveBenchmarkRun(effectiveModel, selectedProvider, results) } catch {}
    setLastRunResult(run ? { ...run, results, modelName: effectiveModel, provider: selectedProvider } : { results, modelName: effectiveModel, provider: selectedProvider })
    try { localStorage.removeItem('zenith-benchmark-partial') } catch {}
    setPartial(null)
    setShowResults(true)
    setState({ running: false, progress: 100, currentQuestion: '', currentIndex: remaining.length, results })
    window.api?.getBenchmarkRuns().then(r => setRuns(r || []))
  }
  const retryFailed = async () => {
    if (!lastRunResult?.results?.length || state.running) return
    const results = [...lastRunResult.results]
    const failed = results.map((r, i) => ({ r, i })).filter(x => !x.r.answered)
    if (!failed.length) return
    setState(prev => ({ ...prev, running: true, progress: 0, currentIndex: 0 }))
    for (let k = 0; k < failed.length; k++) {
      const idx = failed[k].i
      const q = questions.find(x => x.id === results[idx].questionId)
      if (!q) continue
      setState(prev => ({ ...prev, progress: (k / failed.length) * 100, currentQuestion: q.question, currentIndex: k }))
      results[idx] = await askQuestion(q)
    }
    const modelName = effectiveModel || lastRunResult.modelName
    const provider = lastRunResult.provider || selectedProvider
    let run: any = null
    try { run = await window.api.saveBenchmarkRun(modelName, provider, results) } catch {}
    setLastRunResult(run ? { ...run, results, modelName, provider } : { results, modelName, provider })
    try { localStorage.removeItem('zenith-benchmark-partial') } catch {}
    setPartial(null)
    setState({ running: false, progress: 100, currentQuestion: '', currentIndex: failed.length, results })
    window.api?.getBenchmarkRuns().then(r => setRuns(r || []))
  }

  const getCategoryScores = (results: RunResult[]) => {
    const cats: Record<string, { score: number; maxScore: number; avgTime: number; count: number }> = {}
    for (const r of results) {
      if (!cats[r.category]) cats[r.category] = { score: 0, maxScore: 0, avgTime: 0, count: 0 }
      cats[r.category].score += r.score
      cats[r.category].maxScore += r.maxScore
      cats[r.category].avgTime += r.responseTimeMs
      cats[r.category].count++
    }
    return Object.entries(cats).map(([name, v]) => ({
      category: name, score: v.score, maxScore: v.maxScore,
      accuracy: v.maxScore > 0 ? (v.score / v.maxScore) * 100 : 0,
      avgTimeMs: v.count > 0 ? Math.round(v.avgTime / v.count) : 0,
    }))
  }

  const getDifficultyScores = (results: RunResult[]) => {
    const diffs: Record<string, { score: number; maxScore: number; count: number }> = {}
    for (const r of results) {
      if (!diffs[r.difficulty]) diffs[r.difficulty] = { score: 0, maxScore: 0, count: 0 }
      diffs[r.difficulty].score += r.score
      diffs[r.difficulty].maxScore += r.maxScore
      diffs[r.difficulty].count++
    }
    return Object.entries(diffs).map(([name, v]) => ({
      level: name, accuracy: v.maxScore > 0 ? (v.score / v.maxScore) * 100 : 0, count: v.count,
    }))
  }

  const resultData = lastRunResult?.results ? getCategoryScores(lastRunResult.results) : []
  const totalPoints = lastRunResult?.results?.reduce((s: number, r: RunResult) => s + r.maxScore, 0) || 0
  const earnedPoints = lastRunResult?.results?.reduce((s: number, r: RunResult) => s + r.score, 0) || 0
  const avgTime = lastRunResult?.results?.length
    ? Math.round(lastRunResult.results.reduce((s: number, r: RunResult) => s + r.responseTimeMs, 0) / lastRunResult.results.length)
    : 0

  const radarData = resultData.map(d => ({ subject: d.category, score: Math.round(d.accuracy), fullMark: 100 }))

  const difficultyData = lastRunResult?.results ? getDifficultyScores(lastRunResult.results) : []

  return (
    <div className="max-w-5xl mx-auto">
      <div className="flex items-center justify-end mb-5 flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-accent" style={{ fontSize: 20 }}>verified</span>
          <span className="text-[11px] text-fog font-body">Questions go only to your selected provider</span>
        </div>
      </div>

      {partial && !showResults && !state.running && (
        <div className="rounded-[12px] border border-accent/40 bg-white/[0.02] p-4 mb-6 flex items-center justify-between gap-3 flex-wrap">
          <p className="text-[12px] text-fog font-body">Unfinished benchmark run found ({partial.results.length} answered). Resume it with the currently selected provider/model, or discard it.</p>
          <div className="flex gap-2">
            <button onClick={resumePartial} className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2 text-[12px] font-body">Resume run</button>
            <button onClick={() => { try { localStorage.removeItem('zenith-benchmark-partial') } catch {} setPartial(null) }} className="border border-hairline text-fog font-body text-[12px] rounded-md px-4 py-2 hover:bg-white/[0.04]">Discard</button>
          </div>
        </div>
      )}
      {/* Controls */}
      <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-6">
        <div className="resp-stats-4 grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
          <div>
            <label className="text-[12px] text-ash font-body block mb-1">Provider</label>
            <select value={selectedProvider} onChange={e => { const pid = e.target.value; setSelectedProvider(pid); const p = providers.find((x: any) => x.id === pid); if (p?.models?.length) setSelectedModel(p.models[0]) }} className="w-full bg-black/40 border border-hairline rounded px-3 pr-9 py-2 text-[13px] text-ivory font-body">
              <option value="">Select provider</option>
              {providers.map(p => (<option key={p.id} value={p.id}>{p.name}</option>))}
            </select>
          </div>
          <div>
            <label className="text-[12px] text-ash font-body block mb-1">Model</label>
            <div className="relative">
              <input value={modelQueryText} onChange={(e) => { setModelQueryText(e.target.value); setShowModelList(true) }} onFocus={() => setShowModelList(true)} onBlur={() => setTimeout(() => setShowModelList(false), 150)} disabled={providerModels.length === 0} placeholder={providerModels.length === 0 ? "No models loaded — save this provider's API key in Settings" : 'Search models — try free'} className="w-full bg-black/40 border border-hairline rounded px-3 py-2 text-[13px] text-ivory font-body disabled:opacity-50 outline-none focus:border-accent/60/60" />
              {showModelList && providerModels.length > 0 && (
                <div className="mac-menu-popover absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto p-1">
                  {modelOptions.filter((o: any) => modelMatches(modelQueryText, o)).map((o: any) => (
                    <button key={o.id} onMouseDown={(e) => { e.preventDefault(); setSelectedModel(o.id); setModelQueryText(o.id); window.api?.setSetting('selectedModel', o.id).catch(() => {}); setShowModelList(false) }} className="mac-menu-item">
                      <span className="flex-1 truncate text-left">{o.id}</span>
                      {isFreeModel(o) && <span className="text-[9px] font-body px-1.5 py-px rounded-full bg-gain/15 text-gain border border-gain/30 shrink-0">FREE</span>}
                    </button>
                  ))}
                  {modelOptions.filter((o: any) => modelMatches(modelQueryText, o)).length === 0 && (
                    <p className="px-3 py-2 text-[12px] text-fog font-body">No models match your search.</p>
                  )}
                </div>
              )}
            </div>
          </div>
          <div>
            <label className="text-[12px] text-ash font-body block mb-1">Difficulty</label>
            <select value={difficulty} onChange={e => setDifficulty(e.target.value as any)} className="w-full bg-black/40 border border-hairline rounded px-3 pr-9 py-2 text-[13px] text-ivory font-body">
              <option value="all">All Levels ({questions.length})</option>
              <option value="L1">L1 — Applied ({questions.filter(q => q.difficulty === 'L1').length})</option>
              <option value="L2">L2 — Expert ({questions.filter(q => q.difficulty === 'L2').length})</option>
              <option value="L3">L3 — Frontier ({questions.filter(q => q.difficulty === 'L3').length})</option>
              <option value="L4">L4 — Open-Book Research ({questions.filter(q => q.difficulty === 'L4').length})</option>
            </select>
          </div>
          <div className="flex items-end">
            <button onClick={runBenchmark} disabled={state.running || !selectedProvider || !effectiveModel} className="resp-run-btn rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-5 py-2 text-[13px] w-full disabled:opacity-40 disabled:cursor-not-allowed">
              {state.running ? `Running ${state.currentIndex + 1}/${filteredQuestions.length}...` : `Run Benchmark (${filteredQuestions.length} Q)`}
            </button>
          </div>
        </div>

        {/* Category filters */}
        <div className="flex flex-wrap gap-2 mb-3">
          <button onClick={() => setSelectedCategories([])} className={`px-3 py-1 rounded-full text-[11px] font-body transition-colors ${selectedCategories.length === 0 ? 'bg-accent/15 text-accent border border-accent/40' : 'bg-black/40 text-ash border border-hairline hover:border-accent/30'}`}>
            All Categories
          </button>
          {categories.map(cat => (
            <button key={cat} onClick={() => toggleCategory(cat)} className={`px-3 py-1 rounded-full text-[11px] font-body transition-colors ${selectedCategories.includes(cat) ? 'bg-accent/15 text-accent border border-accent/40' : 'bg-black/40 text-ash border border-hairline hover:border-accent/30'}`}>
              {cat}
            </button>
          ))}
        </div>

        {state.running && (
          <div>
            <div className="w-full h-2 bg-black/40 rounded-full overflow-hidden mb-2">
              <div className="h-full bg-accent rounded-full transition-all duration-300" style={{ width: `${state.progress}%` }} />
            </div>
            <p className="text-[12px] text-accent font-body truncate">Querying {effectiveModel || selectedProvider} — Q{state.currentIndex + 1}: {state.currentQuestion}</p>
          </div>
        )}
      </div>

      {/* Results */}
      {showResults && lastRunResult && (
        <div className="space-y-6">
          <button onClick={() => { setShowResults(false); setLastRunResult(null) }} className="flex items-center gap-1.5 text-[12px] text-ash font-body hover:text-accent transition-colors">
            <span className="material-symbols-outlined" style={{ fontSize: 16 }}>arrow_back</span>
            {runs.length > 0 ? 'Back to past runs' : 'Back'}
          </button>
          {/* Summary Cards */}
          <div className="resp-stats-4 grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4 text-center">
              <p className="text-[11px] text-ash font-body mb-1">Score</p>
              <p className="text-[24px] font-mono font-medium text-accent">{earnedPoints}/{totalPoints}</p>
              <p className="text-[11px] text-ash font-body">{totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0}%</p>
            </div>
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4 text-center">
              <p className="text-[11px] text-ash font-body mb-1">Avg Response</p>
              <p className="text-[24px] font-mono font-medium text-ivory">{avgTime < 1000 ? `${avgTime}ms` : `${(avgTime / 1000).toFixed(1)}s`}</p>
            </div>
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4 text-center">
              <p className="text-[11px] text-ash font-body mb-1">Model</p>
              <p className="text-[16px] font-mono font-medium text-ivory truncate">{lastRunResult.modelName}</p>
              <p className="text-[11px] text-ash font-body">{lastRunResult.provider}</p>
            </div>
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4 text-center">
              <p className="text-[11px] text-ash font-body mb-1">Questions</p>
              <p className="text-[24px] font-mono font-medium text-ivory">{lastRunResult.results.length}</p>
            </div>
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-4 text-center">
              <p className="text-[11px] text-ash font-body mb-1">Zenith Score</p>
              <p className="text-[24px] font-mono font-medium text-accent">
                {totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0}
              </p>
              <p className="text-[10px] text-ash font-body">/ 100 · {(() => { const p = totalPoints > 0 ? (earnedPoints / totalPoints) * 100 : 0; return p >= 90 ? 'Grade A' : p >= 75 ? 'Grade B' : p >= 60 ? 'Grade C' : p >= 40 ? 'Grade D' : 'Grade F' })()}</p>
            </div>
          </div>

          <div className="resp-stack-12 grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Radar Chart */}
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
              <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Category Radar</h3>
              <div className="h-72">
                <ResponsiveContainer width="100%" height={288}>
                  <RadarChart data={radarData}>
                    <PolarGrid stroke="#2A2D35" />
                    <PolarAngleAxis dataKey="subject" tick={{ fontSize: 10, fill: '#8C9099', fontFamily: 'IBM Plex Mono' }} />
                    <PolarRadiusAxis angle={30} domain={[0, 100]} tick={{ fontSize: 9, fill: '#565A62' }} />
                    <Radar name="Score" dataKey="score" stroke="#3CD1C6" fill="#3CD1C6" fillOpacity={0.2} strokeWidth={2} />
                  </RadarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Category Breakdown */}
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
              <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Category Breakdown</h3>
              <div className="h-72">
                <ResponsiveContainer width="100%" height={288}>
                  <BarChart data={resultData} layout="vertical">
                    <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 10, fill: '#565A62', fontFamily: 'IBM Plex Mono' }} tickFormatter={v => `${v}%`} />
                    <YAxis type="category" dataKey="category" tick={{ fontSize: 10, fill: '#8C9099', fontFamily: 'IBM Plex Mono' }} width={120} />
                    <Tooltip formatter={(value: any) => `${value.toFixed(1)}%`} contentStyle={{ backgroundColor: '#15181D', border: '1px solid rgba(255,255,255,0.07)', borderRadius: '8px', fontSize: '12px', fontFamily: 'IBM Plex Mono', color: '#EDEAE2' }} />
                    <Bar dataKey="accuracy" radius={[0, 4, 4, 0]}>
                      {resultData.map((_, i) => (<Cell key={i} fill={COLORS[i % COLORS.length]} />))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Difficulty Breakdown */}
          {difficultyData.length > 0 && (
            <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
              <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Difficulty Breakdown</h3>
              <div className="resp-stats-4 grid grid-cols-3 gap-4">
                {difficultyData.map(d => (
                  <div key={d.level} className="text-center">
                    <div className="relative w-20 h-20 mx-auto mb-2">
                      <svg className="w-20 h-20 transform -rotate-90">
                        <circle cx="40" cy="40" r="36" stroke="#2A2D35" strokeWidth="6" fill="none" />
                        <circle cx="40" cy="40" r="36" stroke={d.level === 'L4' ? '#3CD1C6' : d.level === 'L3' ? '#30D158' : d.level === 'L2' ? '#8C9099' : '#565A62'} strokeWidth="6" fill="none" strokeDasharray={`${d.accuracy * 2.26} 226`} strokeLinecap="round" />
                      </svg>
                      <span className="absolute inset-0 flex items-center justify-center text-[16px] font-mono font-medium text-ivory">{Math.round(d.accuracy)}%</span>
                    </div>
                    <p className="text-[13px] font-mono font-medium text-ivory">{d.level}</p>
                    <p className="text-[11px] text-ash font-body">{d.count} questions</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {lastRunResult.results.some((r: RunResult) => !r.answered) && (
            <div className="rounded-[12px] border border-loss/30 bg-white/[0.02] p-4 flex items-center justify-between gap-3 flex-wrap">
              <p className="text-[12px] text-fog font-body">{lastRunResult.results.filter((r: RunResult) => !r.answered).length} question(s) got no response from the model. Retrying asks only those again and saves a fresh scored run.</p>
              <button onClick={retryFailed} disabled={state.running} className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2 text-[12px] font-body disabled:opacity-40">{state.running ? 'Retrying…' : 'Retry failed questions'}</button>
            </div>
          )}

          {/* Question Details */}
          <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
            <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Question Details</h3>
            {lastRunResult.results.length === 0 ? (
              <p className="text-[12px] text-ash font-body">Detailed per-question answers are not available for this run (it was saved before answer storage was enabled).</p>
            ) : (
            <div className="space-y-3 max-h-[500px] overflow-y-auto pr-2">
              {lastRunResult.results.map((r: RunResult, i: number) => {
                const q = questions.find(q => q.id === r.questionId)
                const answered = r.answered ?? (r.answer ? r.answer.trim().length > 0 && !r.answer.trim().startsWith('[error') : false)
                const pct = r.maxScore > 0 ? (r.score / r.maxScore) * 100 : 0
                return (
                  <div key={i} className={`p-4 rounded-lg border ${pct >= 70 ? 'border-gain/30 bg-gain/[0.03]' : pct >= 40 ? 'border-accent/30 bg-accent/[0.03]' : 'border-loss/30 bg-loss/[0.03]'}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2">
                        <span className={`text-[11px] font-mono font-medium px-2 py-0.5 rounded ${r.difficulty === 'L4' ? 'bg-accent/15 text-accent' : r.difficulty === 'L3' ? 'bg-gain/20 text-gain' : r.difficulty === 'L2' ? 'bg-fog/20 text-fog' : 'bg-ash/20 text-ash'}`}>{r.difficulty}</span>
                        <span className="text-[11px] text-ash font-body">{q?.category} → {q?.subcategory}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-[12px] font-mono text-ivory">{r.score}/{r.maxScore} pts</span>
                        <span className="text-[11px] font-mono text-ash">{r.responseTimeMs < 1000 ? `${r.responseTimeMs}ms` : `${(r.responseTimeMs / 1000).toFixed(1)}s`}</span>
                      </div>
                    </div>
                    <p className="text-[13px] text-ivory font-body mb-2">{q?.question}</p>

                    {q?.context && (
                      <details className="mb-2">
                        <summary className="text-[11px] text-accent font-body cursor-pointer hover:text-ivory">Source excerpt{q?.source ? ' — ' + q.source : ''}</summary>
                        <p className="text-[11px] text-ash font-body mt-1 whitespace-pre-wrap break-words max-h-48 overflow-y-auto pr-2">{q.context}</p>
                      </details>
                    )}

                    {/* Rubric details */}
                    <div className="space-y-1 mt-3">
                      {r.details.map((d: any, j) => (
                        <div key={j} className="flex items-center gap-2 text-[11px]">
                          <span className={d.passed ? 'text-gain' : 'text-loss'}>{d.passed ? '✓' : '✗'}</span>
                          <span className="text-ash font-body">{d.description}</span>
                          <span className="text-ash font-mono ml-auto">{d.earned}/{d.possible}</span>
                        </div>
                      ))}
                    </div>

                    <div className="mt-2 flex items-center gap-2">
                      <span className={`text-[10px] font-mono font-medium px-2 py-0.5 rounded ${answered ? 'bg-gain/20 text-gain' : 'bg-loss/20 text-loss'}`}>
                        {answered ? 'AI answered' : r.error ? 'No response — ' + r.error.slice(0, 90) : 'No response'}
                      </span>
                      <details className="flex-1">
                        <summary className="text-[11px] text-ash font-body cursor-pointer hover:text-ivory transition-colors">Show AI answer</summary>
                        {answered ? (<div className="mt-1"><RenderMessage content={r.answer} /></div>) : (<p className="text-[12px] text-fog font-body mt-1 whitespace-pre-wrap break-words">{r.error ? 'The model returned no answer. Error: ' + r.error + '  Use Retry failed questions above to ask again.' : 'The model returned no answer for this question. Use Retry failed questions above, or check that the selected provider has a valid API key configured.'}</p>)}
                      </details>
                    </div>
                  </div>
                )
              })}
            </div>
            )}
          </div>
        </div>
      )}

      {/* Past Runs */}
      {!showResults && runs.length > 0 && (
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
          <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Leaderboard — Past Benchmark Runs</h3>
          <div className="space-y-2">
            {[...runs].sort((a: any, b: any) => b.accuracy - a.accuracy).slice(0, 15).map((run, i) => {
              const catScores: any = JSON.parse(run.category_scores || '{}')
              const topCat: any = Object.entries(catScores).sort((a: any, b: any) => b[1].accuracy - a[1].accuracy)[0]
              const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`
              return (
                <div key={i} onClick={() => viewRun(run)} className="resp-leader-row flex items-center justify-between py-3 border-b border-hairline last:border-b-0 cursor-pointer hover:bg-black/40/40 transition-colors rounded px-2 -mx-2">
                  <div className="flex-1 flex items-center gap-2 min-w-0">
                    <span className="text-[12px] font-mono text-ash w-8">{medal}</span>
                    <span className="text-[13px] text-ivory font-mono font-medium min-w-0 truncate">{run.model_name}</span>
                    <span className="resp-hide-narrow text-[12px] text-ash font-body ml-1">({run.provider})</span>
                    {topCat && <span className="resp-hide-narrow text-[11px] text-accent font-body ml-2">Best: {topCat[0]} ({Math.round(topCat[1].accuracy * 100)}%)</span>}
                  </div>
                  <div className="resp-leader-stats flex items-center gap-6 shrink-0">
                    <span className="text-[14px] font-mono font-medium text-accent tabular-nums min-w-[3rem] text-right">{Math.round(run.accuracy * 100)}%</span>
                    <span className="text-[11px] text-ash font-mono tabular-nums whitespace-nowrap">{run.correct} pts · {run.total_questions} Q</span>
                    <span className="text-[11px] text-ash font-mono tabular-nums whitespace-nowrap">{run.avg_response_time_ms}ms</span>
                    <span className="resp-hide-narrow text-[11px] text-ash font-body">{new Date(run.created_at).toLocaleDateString()}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {!showResults && runs.length === 0 && (
        <div className="text-center py-16">
          <span className="material-symbols-outlined text-[48px] text-ash/30 mb-4 block">speed</span>
          <p className="text-fog text-[14px] font-body mb-2">No benchmark runs yet</p>
          <p className="text-ash text-[12px] font-body max-w-md mx-auto">
            Select a provider and run the benchmark to test your AI model's finance knowledge across {categories.length} categories and {questions.length} expert-level questions.
          </p>
        </div>
      )}
    </div>
  )
}
