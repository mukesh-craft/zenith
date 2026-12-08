import { useEffect, useMemo, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { useChatStore } from '@/state/useChatStore'

// The exact Rig tool names registered in the Rust harness
// (src-tauri/src/agent.rs). Leave every box unchecked to allow all tools.
const TOOL_OPTIONS: { name: string; label: string; desc: string }[] = [
  { name: 'market_quote', label: 'Market Data', desc: 'Live price / change for a ticker' },
  { name: 'market_chart', label: 'Chart Data', desc: 'OHLC price series for a ticker' },
  { name: 'research_symbol', label: 'Research', desc: 'Full profile: fundamentals, news, flows' },
  { name: 'get_ratios', label: 'Ratios', desc: 'Key financial ratios for a company' },
  { name: 'get_news', label: 'News', desc: 'Latest finance news headlines' },
  { name: 'social_sentiment', label: 'Social Sentiment', desc: 'StockTwits / Mastodon chatter' },
  { name: 'web_search', label: 'Web Search', desc: 'Search the live web' },
  { name: 'fetch_page', label: 'Read Page', desc: 'Fetch and extract a web page' },
  { name: 'browser_navigate', label: 'Browser Navigate', desc: 'Open a page in the visible Zenith Browser' },
  { name: 'browser_read', label: 'Browser Read', desc: 'Read the visible browser page' },
  { name: 'browser_click', label: 'Browser Click', desc: 'Click an element in the visible browser' },
  { name: 'browser_type', label: 'Browser Type', desc: 'Type into a field in the visible browser' },
  { name: 'browser_scroll', label: 'Browser Scroll', desc: 'Scroll the visible browser page' },
  { name: 'extract_table', label: 'Extract Table', desc: 'Pull tables/data from a URL' },
  { name: 'create_chart', label: 'Create Chart', desc: 'Render a chart in chat' },
  { name: 'calculate', label: 'Calculator', desc: 'Precise arithmetic for finance math' },
  { name: 'simulate_stock', label: 'Simulate', desc: 'Monte Carlo price simulation' },
  { name: 'run_backtest', label: 'Backtester', desc: 'Run a trading strategy backtest' },
  { name: 'analyze_backtest', label: 'Backtest Analysis', desc: 'Monte Carlo bands, walk-forward robustness' },
  { name: 'run_strategy_loop', label: 'Strategy Loop', desc: 'Evolve and iterate a strategy' },
  { name: 'analyze_uploaded_file', label: 'Files', desc: 'Analyze an uploaded document/spreadsheet' },
  { name: 'get_portfolio', label: 'Portfolio', desc: 'Read holdings, value, P&L, allocations' },
  { name: 'manage_holding', label: 'Edit Holdings', desc: 'Add or remove positions (asks first)' },
  { name: 'run_benchmark', label: 'Benchmark', desc: 'Run the AI benchmark on the active model' },
  { name: 'manage_agent', label: 'Manage Agents', desc: 'Create / update / activate agents (asks first)' },
  { name: 'get_settings', label: 'Read Settings', desc: 'See active provider / model / AI mode' },
  { name: 'update_settings', label: 'Change Settings', desc: 'Switch provider or model (asks first)' },
  { name: 'get_conversation_history', label: 'Chat History', desc: 'Search and read past conversations' },
]

const TOOL_GROUPS = ['Market & Research', 'Web & Browser', 'Analysis & Backtesting', 'Account & App']
const TOOL_GROUP_MAP: Record<string, string> = {
  market_quote: 'Market & Research', market_chart: 'Market & Research', research_symbol: 'Market & Research',
  get_ratios: 'Market & Research', get_news: 'Market & Research', social_sentiment: 'Market & Research',
  web_search: 'Web & Browser', fetch_page: 'Web & Browser', browser_navigate: 'Web & Browser',
  browser_read: 'Web & Browser', browser_click: 'Web & Browser', browser_type: 'Web & Browser',
  browser_scroll: 'Web & Browser', extract_table: 'Web & Browser',
  create_chart: 'Analysis & Backtesting', calculate: 'Analysis & Backtesting', simulate_stock: 'Analysis & Backtesting',
  run_backtest: 'Analysis & Backtesting', analyze_backtest: 'Analysis & Backtesting', run_strategy_loop: 'Analysis & Backtesting',
  analyze_uploaded_file: 'Account & App', get_portfolio: 'Account & App', manage_holding: 'Account & App',
  run_benchmark: 'Account & App', manage_agent: 'Account & App', get_settings: 'Account & App',
  update_settings: 'Account & App', get_conversation_history: 'Account & App',
}

// Older agents were saved with legacy UI names; map them onto the real
// Rig names (the backend applies the same mapping at run time).
const LEGACY_TOOL_ALIASES: Record<string, string> = {
  history_summarize_first: 'get_conversation_history',
  history_search: 'get_conversation_history',
  history_list: 'get_conversation_history',
  portfolio: 'get_portfolio',
  market_data: 'market_quote',
  news: 'get_news',
  backtester: 'run_backtest',
  benchmark: 'run_benchmark',
}
function normalizeTools(tools: string[]): string[] {
  const valid = new Set(TOOL_OPTIONS.map((t) => t.name))
  const out: string[] = []
  for (const raw of tools || []) {
    const name = LEGACY_TOOL_ALIASES[raw] || raw
    if (valid.has(name) && !out.includes(name)) out.push(name)
  }
  return out
}

interface FormState {
  id?: string
  name: string
  description: string
  system_prompt: string
  tools: string[]
}

const EMPTY_FORM: FormState = {
  name: '',
  description: '',
  system_prompt: '',
  tools: [],
}

export default function AgentCreator() {
  const currentPage = useChatStore((s) => s.currentPage)
  const setCurrentPage = useChatStore((s) => s.setCurrentPage)
  const selectedProviderId = useChatStore((s) => s.selectedProviderId)
  const selectedModel = useChatStore((s) => s.selectedModel)
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [testPrompt, setTestPrompt] = useState('')
  const [testing, setTesting] = useState(false)
  const [testOutput, setTestOutput] = useState('')
  const [testReasoning, setTestReasoning] = useState('')
  const [testTools, setTestTools] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const testOutputRef = useRef('')
  const [harnessRunsList, setHarnessRunsList] = useState<any[]>([])
  const [harnessBusy, setHarnessBusy] = useState(false)
  const [harnessMsg, setHarnessMsg] = useState('')
  const loadHarnessRuns = async () => { try { const r = await window.api.harnessRuns(); setHarnessRunsList(Array.isArray(r) ? r : []) } catch {} }
  const runHarness = async () => {
    setHarnessBusy(true); setHarnessMsg('')
    try {
      const r: any = await window.api.harnessOptimize()
      setHarnessMsg('Proposed: ' + (r?.proposed || '') + ' | Probe scores current ' + r?.currentScore + ' vs candidate ' + r?.candidateScore + ' over ' + r?.probes + ' past prompts — ' + (r?.composed ? 'COMPOSED into the active agent prompt (revert below if needed).' : 'not composed (did not clearly beat the current prompt).'))
      await loadHarnessRuns()
    } catch (e: any) { setHarnessMsg('Optimization failed: ' + (e?.message || 'unknown error')) } finally { setHarnessBusy(false) }
  }

  const isEditing = (value: FormState): value is FormState & { id: string } => Boolean(value.id)
  const selected = useMemo(() => agents.find((a) => a.id === form.id), [agents, form.id])

  async function load() {
    setLoading(true)
    try {
      const list = await window.api.getAgents()
      setAgents(list)
      if (!form.id && list.length) {
        const active = list.find((a) => a.active) || list[0]
        selectAgent(active)
      }
    } catch (e: any) {
      setMessage({ kind: 'err', text: e.message || 'Failed to load agents' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { loadHarnessRuns() }, [])
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function selectAgent(a: AgentInfo) {
    setMessage(null)
    setForm({
      id: a.id,
      name: a.name,
      description: a.description,
      system_prompt: a.system_prompt,
      tools: normalizeTools(a.tools),
    })
  }

  function newAgent() {
    setMessage(null)
    setForm({ ...EMPTY_FORM })
  }

  function toggleTool(name: string) {
    setForm((f) => ({
      ...f,
      tools: f.tools.includes(name) ? f.tools.filter((t) => t !== name) : [...f.tools, name],
    }))
  }

  async function save() {
    if (!form.name.trim()) {
      setMessage({ kind: 'err', text: 'Agent name is required' })
      return
    }
    if (!form.system_prompt.trim()) {
      setMessage({ kind: 'err', text: 'System prompt is required' })
      return
    }
    setSaving(true)
    setMessage(null)
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        system_prompt: form.system_prompt,
        tools: form.tools,
      }
      const res = isEditing(form)
        ? await window.api.updateAgent({ id: form.id, ...payload })
        : await window.api.createAgent(payload)
      if (res.error) {
        setMessage({ kind: 'err', text: res.error })
      } else {
        setMessage({ kind: 'ok', text: isEditing(form) ? 'Agent updated' : 'Agent created' })
        await load()
      }
    } catch (e: any) {
      setMessage({ kind: 'err', text: e.message || 'Save failed' })
    } finally {
      setSaving(false)
    }
  }

  async function remove(id: string) {
    if (!confirm('Delete this agent? This cannot be undone.')) return
    setSaving(true)
    try {
      const res = await window.api.deleteAgent(id)
      if (res.error) setMessage({ kind: 'err', text: res.error })
      else {
        setMessage({ kind: 'ok', text: 'Agent deleted' })
        if (form.id === id) newAgent()
        await load()
      }
    } catch (e: any) {
      setMessage({ kind: 'err', text: e.message || 'Delete failed' })
    } finally {
      setSaving(false)
    }
  }

  async function activate(id: string) {
    setSaving(true)
    try {
      const res = await window.api.setActiveAgent(id)
      if (res.error) setMessage({ kind: 'err', text: res.error })
      else {
        setMessage({ kind: 'ok', text: `Active agent: ${res.name || 'set'}` })
        await load()
      }
    } catch (e: any) {
      setMessage({ kind: 'err', text: e.message || 'Failed to activate' })
    } finally {
      setSaving(false)
    }
  }

  function duplicate() {
    if (!selected) return
    setMessage(null)
    setForm({
      name: `${selected.name} copy`,
      description: selected.description,
      system_prompt: selected.system_prompt,
      tools: selected.tools,
    })
  }

  async function testAgent() {
    if (!form.name.trim() || !form.system_prompt.trim()) {
      setMessage({ kind: 'err', text: 'Add a name and system prompt before testing.' })
      return
    }
    setTesting(true)
    setMessage(null)
    setTestOutput('')
    setTestReasoning('')
    setTestTools([])
    testOutputRef.current = ''
    const unlisteners: (() => void)[] = []
    try {
      // agent_run always executes the ACTIVE agent through the agent harness,
      // so save this exact form and activate it first — otherwise the test
      // would silently run a different agent.
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        system_prompt: form.system_prompt,
        tools: form.tools,
      }
      const res = isEditing(form)
        ? await window.api.updateAgent({ id: form.id, ...payload })
        : await window.api.createAgent(payload)
      if (res.error || !res.agent?.id) throw new Error(res.error || 'Could not save this agent for testing')
      const agentId = res.agent.id as string
      await window.api.setActiveAgent(agentId)
      setForm((f) => ({ ...f, id: agentId }))

      // Live streaming (same events Chat uses).
      unlisteners.push(
        await listen<string>('chat-chunk', (e) => {
          testOutputRef.current += e.payload
          setTestOutput(testOutputRef.current)
        }),
      )
      unlisteners.push(await listen<string>('chat-reasoning', (e) => setTestReasoning((prev) => prev + e.payload)))
      unlisteners.push(
        await listen<any>('chat-tool-activity', (e) => {
          const name = e.payload?.name
          const status = e.payload?.status
          if (name) setTestTools((prev) => [...prev, status ? `${name} · ${status}` : name])
        }),
      )

      const prompt = testPrompt.trim() || 'In one short sentence, say what you are and what you can do.'
      const result = await window.api.runAgent(prompt, 'byok', selectedProviderId || undefined, selectedModel || undefined)
      if (result.error) {
        setMessage({ kind: 'err', text: result.error })
      } else {
        // If streaming produced nothing, fall back to the final content.
        if (!testOutputRef.current.trim() && result.content) {
          testOutputRef.current = result.content
          setTestOutput(result.content)
        }
        setMessage({ kind: 'ok', text: `Tested "${form.name.trim()}" (now the active agent).` })
      }
      await load()
    } catch (e: any) {
      setMessage({ kind: 'err', text: e.message || 'Test failed' })
    } finally {
      unlisteners.forEach((u) => u())
      setTesting(false)
    }
  }


  const filteredAgents = agents.filter((a) => {
    const q = query.trim().toLowerCase()
    return !q || a.name.toLowerCase().includes(q) || (a.description || '').toLowerCase().includes(q)
  })

  return (
    <div className="mx-auto w-full max-w-6xl">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-[26px] leading-tight text-ivory">Agent Creator</h1>
          <p className="mt-1 max-w-[560px] text-[13px] leading-relaxed text-fog font-body">
            Agents power Chat and dashboard commands. Each agent has its own instructions and can be limited to specific tools.
          </p>
        </div>
        <button
          onClick={() => setCurrentPage('market')}
          className="flex items-center gap-1 rounded-[8px] border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-[12px] font-body text-fog transition-colors hover:text-ivory"
        >
          <span className="material-symbols-outlined text-[15px]" aria-hidden="true">chevron_left</span>
          Dashboard
        </button>
      </div>

      <div className="resp-stack-12 grid grid-cols-1 gap-5 lg:grid-cols-[272px_minmax(0,1fr)]">
        {/* Source list */}
        <aside className="overflow-hidden rounded-[12px] border border-white/[0.08] bg-white/[0.02]">
          <div className="border-b border-white/[0.06] p-3">
            <div className="flex items-center gap-2 rounded-[8px] border border-white/[0.08] bg-black/40 px-2.5 py-1.5 transition-colors focus-within:border-accent/60">
              <span className="material-symbols-outlined text-[15px] text-ash" aria-hidden="true">search</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search agents"
                className="naked-input min-w-0 flex-1 bg-transparent text-[13px] text-ivory font-body"
              />
            </div>
          </div>
          <div className="max-h-[520px] overflow-y-auto p-1.5">
            {loading ? (
              <p className="px-2 py-4 text-[13px] text-fog font-body">Loading…</p>
            ) : filteredAgents.length === 0 ? (
              <p className="px-2 py-4 text-[12px] leading-relaxed text-ash font-body">{agents.length === 0 ? 'No agents yet.' : 'No agents match your search.'}</p>
            ) : (
              filteredAgents.map((a) => {
                const activeRow = form.id === a.id
                return (
                  <button
                    key={a.id}
                    onClick={() => selectAgent(a)}
                    className={'flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors ' + (activeRow ? 'bg-white/[0.07]' : 'hover:bg-white/[0.04]')}
                  >
                    <span className={'flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full text-[12px] font-semibold font-body ' + (a.active ? 'bg-accent/20 text-accent' : 'bg-white/[0.06] text-fog')} aria-hidden="true">{(a.name || '?').charAt(0).toUpperCase()}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className={'truncate text-[13px] font-body ' + (activeRow ? 'font-medium text-ivory' : 'text-ivory/85')}>{a.name}</span>
                        {a.active && (
                          <span className="flex shrink-0 items-center gap-1 text-[10px] font-medium text-accent font-body">
                            <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />Active
                          </span>
                        )}
                        {a.is_default && (
                          <span className="shrink-0 rounded-[4px] border border-white/[0.1] px-1 py-px text-[9px] font-medium text-ash font-body">Default</span>
                        )}
                      </span>
                      <span className="block truncate text-[11px] text-ash font-body">{a.description || 'No description'}</span>
                    </span>
                  </button>
                )
              })
            )}
          </div>
          <div className="border-t border-white/[0.06] p-2.5">
            <button
              onClick={newAgent}
              className="flex w-full items-center justify-center gap-1.5 rounded-[8px] border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-[12px] font-medium text-ivory font-body transition-colors hover:bg-white/[0.06]"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">add</span>
              New agent
            </button>
          </div>
        </aside>

        {/* Detail */}
        <section className="min-w-0">
          {message && (
            <div
              className={'mb-4 flex items-start gap-2 rounded-[10px] border px-3.5 py-2.5 text-[13px] leading-relaxed font-body ' + (message.kind === 'ok' ? 'border-accent/30 bg-accent/10 text-accent' : 'border-loss/30 bg-loss/10 text-loss')}
            >
              <span className="material-symbols-outlined mt-px text-[16px] shrink-0" aria-hidden="true">{message.kind === 'ok' ? 'check_circle' : 'error'}</span>
              <span>{message.text}</span>
            </div>
          )}

          <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
            <div className="flex flex-col gap-4">
              <div>
                <label className="mb-1.5 block text-[12px] font-semibold text-ivory font-body">Name</label>
                <input
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="e.g. Value Investor"
                  className="w-full rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2 text-[13px] text-ivory font-body outline-none transition-colors placeholder:text-ash focus:border-accent/70"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-semibold text-ivory font-body">Description</label>
                <input
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="What this agent does"
                  className="w-full rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2 text-[13px] text-ivory font-body outline-none transition-colors placeholder:text-ash focus:border-accent/70"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-semibold text-ivory font-body">
                  System prompt <span className="ml-1 font-normal text-ash">Instructions that define the agent</span>
                </label>
                <textarea
                  value={form.system_prompt}
                  onChange={(e) => setForm((f) => ({ ...f, system_prompt: e.target.value }))}
                  rows={10}
                  placeholder="You are an agent that..."
                  className="w-full resize-y rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2 text-[13px] leading-relaxed text-ivory font-body outline-none transition-colors placeholder:text-ash focus:border-accent/70"
                />
              </div>

              <div className="mt-2 border-t border-white/[0.06] pt-5">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-ivory font-body">Tools</h3>
                  <span className="rounded-full border border-white/[0.08] bg-black/30 px-2 py-0.5 text-[11px] text-fog font-body">
                    {form.tools.length === 0 ? 'All tools allowed' : form.tools.length + ' of ' + TOOL_OPTIONS.length + ' selected'}
                  </span>
                </div>
                <p className="mb-4 text-[11px] leading-relaxed text-ash font-body">
                  Leave every tool unchecked to allow the full toolset. Checking tools limits this agent to only those.
                </p>
                {TOOL_GROUPS.map((g) => (
                  <div key={g} className="mb-4 last:mb-0">
                    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-fog font-body">{g}</div>
                    <div className="overflow-hidden rounded-[10px] border border-white/[0.06] bg-black/30">
                      {TOOL_OPTIONS.filter((t) => TOOL_GROUP_MAP[t.name] === g).map((t, idx, arr) => {
                        const checked = form.tools.includes(t.name)
                        return (
                          <label
                            key={t.name}
                            className={'flex cursor-pointer items-center gap-3 px-3 py-2 transition-colors hover:bg-white/[0.03] ' + (idx < arr.length - 1 ? 'border-b border-white/[0.05]' : '')}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleTool(t.name)}
                              className="h-[15px] w-[15px] shrink-0 accent-[#3CD1C6]"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] text-ivory font-body">{t.label}</span>
                              <span className="block truncate text-[11px] text-ash font-body">{t.desc}</span>
                            </span>
                            {checked && <span className="material-symbols-outlined shrink-0 text-[16px] text-accent" aria-hidden="true">check</span>}
                          </label>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-4">
                <button
                  onClick={save}
                  disabled={saving}
                  className="rounded-[8px] bg-accent px-4 py-1.5 text-[13px] font-semibold text-[#04211E] font-body transition hover:brightness-110 disabled:opacity-50"
                >
                  {saving ? 'Saving…' : isEditing(form) ? 'Save Changes' : 'Create Agent'}
                </button>
                <button
                  onClick={testAgent}
                  disabled={saving || testing}
                  className="rounded-[8px] border border-accent/40 px-4 py-1.5 text-[13px] font-medium text-accent font-body transition-colors hover:bg-accent/10 disabled:opacity-40"
                >
                  {testing ? 'Testing…' : 'Save, Activate & Test'}
                </button>
                {isEditing(form) && selected && (
                  <button
                    onClick={duplicate}
                    disabled={saving}
                    className="rounded-[8px] border border-white/[0.08] px-4 py-1.5 text-[13px] font-body text-fog transition-colors hover:bg-white/[0.04] hover:text-ivory disabled:opacity-40"
                  >
                    Duplicate
                  </button>
                )}
                {isEditing(form) && !selected?.is_default && (
                  <>
                    <button
                      onClick={() => activate(form.id)}
                      disabled={saving || selected?.active}
                      className="rounded-[8px] border border-accent/40 px-4 py-1.5 text-[13px] font-medium text-accent font-body transition-colors hover:bg-accent/10 disabled:opacity-40"
                    >
                      {selected?.active ? 'Active' : 'Set Active'}
                    </button>
                    <button
                      onClick={() => remove(form.id)}
                      disabled={saving}
                      className="rounded-[8px] border border-loss/40 px-4 py-1.5 text-[13px] font-body text-loss transition-colors hover:bg-loss/10 disabled:opacity-40"
                    >
                      Delete
                    </button>
                  </>
                )}
                {!isEditing(form) && (
                  <span className="text-[12px] text-ash font-body">Creating a new agent.</span>
                )}
              </div>

              {form.tools.length > 0 && (
                <p className="text-[11px] leading-relaxed text-ash font-body">
                  Scoped to {form.tools.length} of {TOOL_OPTIONS.length} tools — this agent can only call the selected tools, not the full toolset.
                </p>
              )}
            </div>
          </div>

          {/* Live test panel */}
          <div className="mt-5 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ivory font-body">Test this agent</h3>
              <span className="text-[11px] text-ash font-body">Saves and activates this agent, then streams a live reply.</span>
            </div>
            <textarea
              value={testPrompt}
              onChange={(e) => setTestPrompt(e.target.value)}
              rows={2}
              placeholder="Test prompt — e.g. What is the latest price of RELIANCE and one driver behind it?"
              className="mb-3 mt-3 w-full resize-y rounded-[8px] border border-white/[0.08] bg-black/40 px-3 py-2 text-[13px] text-ivory font-body outline-none transition-colors placeholder:text-ash focus:border-accent/70"
            />
            {testReasoning && (
              <div className="mb-3 rounded-[8px] border border-white/[0.06] bg-black/40 px-3 py-2">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-fog/70 font-body">Thinking</div>
                <p className="whitespace-pre-wrap text-[12px] italic leading-relaxed text-fog font-body">{testReasoning}</p>
              </div>
            )}
            {testTools.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {testTools.map((t, i) => (
                  <span key={i} className="rounded-full border border-accent/30 bg-accent/10 px-2 py-[2px] font-mono text-[11px] text-accent">{t}</span>
                ))}
              </div>
            )}
            <div className="min-h-[64px] rounded-[8px] border border-white/[0.06] bg-black/40 px-3 py-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-fog/70 font-body">Agent reply</div>
              {testOutput ? (
                <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-ivory font-body">{testOutput}</p>
              ) : (
                <p className="text-[12px] text-ash font-body">{testing ? 'Waiting for the agent…' : 'Run a test to see the live streamed reply here.'}</p>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Self-improvement */}
      <div className="mt-5 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5">
        <h3 className="mb-1 text-[13px] font-semibold text-ivory font-body">Self-improvement</h3>
        <p className="mb-3 max-w-[720px] text-[12px] leading-relaxed text-fog font-body">
          Propose → Probe → Compose: the frozen model proposes one guardrail line from recent failure episodes; it is probed against the current prompt on your past prompts (label-free intrinsic scoring); only a clear winner is composed into the active agent prompt, with the previous prompt backed up for revert.
        </p>
        {harnessMsg && (
          <div className="mb-3 rounded-[8px] border border-accent/30 bg-accent/10 px-3 py-2 text-[12px] leading-relaxed text-accent font-body">{harnessMsg}</div>
        )}
        <button
          onClick={runHarness}
          disabled={harnessBusy}
          className="rounded-[8px] bg-accent px-4 py-1.5 text-[12px] font-semibold text-[#04211E] font-body transition hover:brightness-110 disabled:opacity-40"
        >
          {harnessBusy ? 'Probing (runs the model on past prompts)…' : 'Run optimization'}
        </button>
        {harnessRunsList.length > 0 && (
          <div className="mt-4 divide-y divide-white/[0.05] overflow-hidden rounded-[10px] border border-white/[0.06] bg-black/30">
            {harnessRunsList.map((r: any) => (
              <div key={r.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-[12px] leading-snug text-ivory font-body">{r.proposed}</p>
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums text-ash">current {r.current_score} → candidate {r.candidate_score} · {r.probes} probes · {r.composed ? 'composed' : 'discarded/reverted'} · {r.created_at}</p>
                </div>
                {r.composed ? (
                  <button
                    onClick={async () => { await window.api.harnessRevert(r.id); await loadHarnessRuns() }}
                    className="shrink-0 text-[12px] text-loss/80 font-body transition-colors hover:text-loss"
                  >
                    Revert
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
