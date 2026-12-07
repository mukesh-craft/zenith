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
      // agent_run always executes the ACTIVE agent through the Rig harness,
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

      // Live streaming from the Rig harness (same events Chat uses).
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
        setMessage({ kind: 'ok', text: `Tested "${form.name.trim()}" through Rig (now the active agent).` })
      }
      await load()
    } catch (e: any) {
      setMessage({ kind: 'err', text: e.message || 'Test failed' })
    } finally {
      unlisteners.forEach((u) => u())
      setTesting(false)
    }
  }

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-2">
        <div className="min-w-0">
          <h1 className="font-display text-[26px] leading-tight text-ivory">Agent Creator</h1>
          <p className="text-[13px] text-fog font-body mt-1">
            Build and edit the AI agents that power the dashboard. Agents run on the Rig agentic harness — the active agent executes Chat and dashboard commands with its own prompt and toolset.
          </p>
        </div>
        <button
          onClick={() => setCurrentPage('market')}
          className="text-[12px] font-body text-fog hover:text-brass transition-colors"
        >
          ← Back to Dashboard
        </button>
      </div>

      <div className="bg-slateRaised border border-hairline rounded-lg p-5 mb-6">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-1">Harness² Self-Optimization</h3>
        <p className="text-[12px] text-fog font-body mb-3 leading-relaxed">Propose → Probe → Compose: the frozen model proposes one guardrail line from recent failure episodes; it is probed against the current prompt on your past prompts (label-free intrinsic scoring); only a clear winner is composed into the active agent prompt, with the previous prompt backed up for revert.</p>
        {harnessMsg && <div className="mb-3 p-2.5 rounded-[6px] bg-brass/10 border border-brass/30 text-brass text-[12px] font-body leading-relaxed">{harnessMsg}</div>}
        <button onClick={runHarness} disabled={harnessBusy} className="btn-brass px-4 py-2 text-[12px] font-body disabled:opacity-40">{harnessBusy ? 'Probing (runs the model on past prompts)…' : 'Run Harness² optimization'}</button>
        {harnessRunsList.length > 0 && (
          <div className="mt-4 space-y-2">
            {harnessRunsList.map((r: any) => (
              <div key={r.id} className="flex items-start justify-between gap-3 bg-ink rounded-[6px] border border-hairline px-3 py-2">
                <div className="min-w-0">
                  <p className="text-[12px] text-ivory font-body leading-snug">{r.proposed}</p>
                  <p className="text-[10px] text-fog font-mono mt-0.5 tabular-nums">current {r.current_score} → candidate {r.candidate_score} · {r.probes} probes · {r.composed ? 'composed' : 'discarded/reverted'} · {r.created_at}</p>
                </div>
                {r.composed ? <button onClick={async () => { await window.api.harnessRevert(r.id); await loadHarnessRuns() }} className="text-loss/80 hover:text-loss text-[12px] font-body shrink-0">Revert</button> : null}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="resp-stack-12 grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-6">
        {/* Agent list */}
        <div className="bg-slateRaised border border-hairline rounded-lg p-3">
          <div className="flex items-center justify-between mb-3">
            <span className="text-[12px] uppercase tracking-wide text-fog font-body">Agents</span>
            <button
              onClick={newAgent}
              className="text-[12px] font-body text-brass hover:underline"
            >
              + New
            </button>
          </div>
          {loading ? (
            <div className="text-[13px] text-fog font-body py-4">Loading…</div>
          ) : (
            <div className="flex flex-col gap-1">
              {agents.map((a) => (
                <button
                  key={a.id}
                  onClick={() => selectAgent(a)}
                  className={`text-left rounded-[6px] px-3 py-2 transition-colors ${
                    form.id === a.id ? 'bg-brass/15 border border-brass/40' : 'hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-body text-[13px] text-ivory truncate">{a.name}</span>
                    {a.active && (
                      <span className="text-[9px] uppercase bg-accent text-white rounded px-1 py-[1px] font-semibold">
                        active
                      </span>
                    )}
                    {a.is_default && (
                      <span className="text-[9px] uppercase text-fog border border-hairline rounded px-1 py-[1px]">
                        default
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-fog font-body truncate">{a.description || 'No description'}</div>
                  </button>
                ))}
                {agents.length === 0 && (
                  <p className="text-[12px] text-ash font-body py-2">No agents yet. Click + New to create one.</p>
                )}
              </div>
            )}
        </div>

        {/* Editor */}
        <div className="bg-slateRaised border border-hairline rounded-lg p-5">
          {message && (
            <div
              className={`mb-4 text-[13px] font-body rounded-md px-3 py-2 ${
                message.kind === 'ok' ? 'bg-gain/10 text-gain border border-gain/30' : 'bg-loss/10 text-loss border border-loss/30'
              }`}
            >
              {message.text}
            </div>
          )}

          <div className="flex flex-col gap-4">
            <div>
              <label className="block text-[12px] text-fog font-body mb-1">Name</label>
              <input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. ValueInvestor"
                className="w-full bg-ink border border-hairline rounded-md px-3 py-2 text-[13px] text-ivory font-body outline-none focus:border-brass"
              />
            </div>

            <div>
              <label className="block text-[12px] text-fog font-body mb-1">Description</label>
              <input
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="What this agent does"
                className="w-full bg-ink border border-hairline rounded-md px-3 py-2 text-[13px] text-ivory font-body outline-none focus:border-brass"
              />
            </div>

            <div>
              <label className="block text-[12px] text-fog font-body mb-1">
                System Prompt <span className="text-fog/60">(instructions that define the agent)</span>
              </label>
              <textarea
                value={form.system_prompt}
                onChange={(e) => setForm((f) => ({ ...f, system_prompt: e.target.value }))}
                rows={10}
                placeholder="You are an agent that..."
                className="w-full bg-ink border border-hairline rounded-md px-3 py-2 text-[13px] text-ivory font-body outline-none focus:border-brass resize-y"
              />
            </div>

            <div>
              <label className="block text-[12px] text-fog font-body mb-2">
                Tools <span className="text-fog/60">(leave all unchecked to allow every tool)</span>
              </label>
              <div className="resp-stack-2 resp-text-safe grid grid-cols-1 sm:grid-cols-2 gap-2">
                {TOOL_OPTIONS.map((t) => {
                  const checked = form.tools.includes(t.name)
                  return (
                    <label
                      key={t.name}
                      className={`flex items-start gap-2 rounded-md border px-3 py-2 cursor-pointer transition-colors ${
                        checked ? 'border-brass/50 bg-brass/10' : 'border-hairline hover:bg-white/[0.03]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTool(t.name)}
                        className="mt-1 accent-brass shrink-0"
                      />
                      <span className="font-body min-w-0">
                        <span className="block text-[12px] text-ivory">{t.label}</span>
                        <span className="block text-[10px] text-fog">{t.desc}</span>
                      </span>
                    </label>
                  )
                })}
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2 flex-wrap">
              <button
                onClick={save}
                disabled={saving}
                className="bg-accent text-white font-body text-[13px] font-semibold rounded-md px-5 py-2 hover:brightness-110 disabled:opacity-50"
              >
                {saving ? 'Saving…' : isEditing(form) ? 'Save Changes' : 'Create Agent'}
              </button>
              <button
                onClick={testAgent}
                disabled={saving || testing}
                className="border border-brass/50 text-brass font-body text-[13px] rounded-md px-4 py-2 hover:bg-brass/10 disabled:opacity-40"
              >
                {testing ? 'Testing…' : 'Save, Activate & Test'}
              </button>
              {isEditing(form) && selected && (
                <button
                  onClick={duplicate}
                  disabled={saving}
                  className="border border-hairline text-fog font-body text-[13px] rounded-md px-4 py-2 hover:bg-white/[0.04] disabled:opacity-40"
                >
                  Duplicate
                </button>
              )}
              {isEditing(form) && !selected?.is_default && (
                <>
                  <button
                    onClick={() => activate(form.id)}
                    disabled={saving || selected?.active}
                    className="border border-brass/50 text-brass font-body text-[13px] rounded-md px-4 py-2 hover:bg-brass/10 disabled:opacity-40"
                  >
                    {selected?.active ? 'Active' : 'Set Active'}
                  </button>
                  <button
                    onClick={() => remove(form.id)}
                    disabled={saving}
                    className="border border-loss/50 text-loss font-body text-[13px] rounded-md px-4 py-2 hover:bg-loss/10 disabled:opacity-40"
                  >
                    Delete
                  </button>
                </>
              )}
              {!isEditing(form) && (
                <span className="text-[12px] text-fog font-body">Creating a new agent.</span>
              )}
            </div>

            {form.tools.length > 0 && (
              <p className="text-[11px] text-fog/80 font-body pt-1">
                Scoped to {form.tools.length} of 27 Rig tools — this agent can only call the selected tools, not the full toolset.
              </p>
            )}

            {/* Live Rig test panel */}
            <div className="border border-hairline rounded-md p-4 mt-2">
              <div className="text-[12px] uppercase tracking-wide text-fog font-body mb-2">
                Test through Rig <span className="text-fog/60 normal-case">(saves + activates this agent, then streams live)</span>
              </div>
              <textarea
                value={testPrompt}
                onChange={(e) => setTestPrompt(e.target.value)}
                rows={2}
                placeholder="Test prompt — e.g. What is the latest price of RELIANCE and one driver behind it?"
                className="w-full bg-ink border border-hairline rounded-md px-3 py-2 text-[13px] text-ivory font-body outline-none focus:border-brass resize-y mb-3"
              />
              {testReasoning && (
                <div className="mb-3 rounded-md bg-ink/60 border border-hairline px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wide text-fog/70 font-body mb-1">Thinking</div>
                  <p className="text-[12px] text-fog italic font-body whitespace-pre-wrap">{testReasoning}</p>
                </div>
              )}
              {testTools.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {testTools.map((t, i) => (
                    <span key={i} className="text-[11px] font-mono bg-brass/10 text-brass border border-brass/30 rounded-full px-2 py-[2px]">{t}</span>
                  ))}
                </div>
              )}
              <div className="rounded-md bg-ink/60 border border-hairline px-3 py-2 min-h-[64px]">
                <div className="text-[10px] uppercase tracking-wide text-fog/70 font-body mb-1">Agent reply</div>
                {testOutput ? (
                  <p className="text-[13px] text-ivory font-body whitespace-pre-wrap">{testOutput}</p>
                ) : (
                  <p className="text-[12px] text-fog/60 font-body">{testing ? 'Waiting for the agent…' : 'Run a test to see the live streamed reply here.'}</p>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
