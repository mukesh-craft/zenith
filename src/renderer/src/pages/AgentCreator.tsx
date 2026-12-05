import { useEffect, useMemo, useState } from 'react'
import { useChatStore } from '@/state/useChatStore'

const TOOL_OPTIONS: { name: string; label: string; desc: string }[] = [
  { name: 'get_portfolio', label: 'Portfolio', desc: 'Analyze holdings, value, P&L, allocations' },
  { name: 'manage_holding', label: 'Edit Holdings', desc: 'Add or remove portfolio positions' },
  { name: 'run_benchmark', label: 'Benchmark', desc: 'Run the AI benchmark on the active model' },
  { name: 'run_backtest', label: 'Backtester', desc: 'Run a trading strategy backtest' },
  { name: 'market_quote', label: 'Market Data', desc: 'Live price / change / news for a ticker' },
  { name: 'get_settings', label: 'Read Settings', desc: 'See active provider / model / AI mode' },
  { name: 'update_settings', label: 'Change Settings', desc: 'Switch provider or model (on request)' },
  { name: 'history_summarize_first', label: 'Summarize Chats', desc: 'Summarize past conversations' },
  { name: 'history_search', label: 'Search History', desc: 'Find past messages' },
  { name: 'history_list', label: 'List Chats', desc: 'List recent conversations' },
  { name: 'manage_agent', label: 'Manage Agents', desc: 'Create / update / activate agents' },
  { name: 'web_search', label: 'Web Search', desc: 'Search the web for live info' },
  { name: 'fetch_page', label: 'Fetch Page', desc: 'Read a web page URL' },
]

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
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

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
      tools: a.tools,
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
    setSaving(true)
    setMessage({ kind: 'ok', text: 'Testing agent…' })
    try {
      const res = await window.api.runAgent('In one short sentence, say what you are and what you can do.', 'byok')
      if (res.error) setMessage({ kind: 'err', text: res.error })
      else setMessage({ kind: 'ok', text: `Test reply: ${res.content?.slice(0, 240) || '(empty)'}` })
    } catch (e: any) {
      setMessage({ kind: 'err', text: e.message || 'Test failed' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-6 flex-wrap gap-2">
        <div className="min-w-0">
          <h1 className="font-display text-[26px] leading-tight text-ivory">Agent Creator</h1>
          <p className="text-[13px] text-fog font-body mt-1">
            Build and edit the AI agents that power the dashboard. The active agent runs your dashboard commands.
          </p>
        </div>
        <button
          onClick={() => setCurrentPage('market')}
          className="text-[12px] font-body text-fog hover:text-brass transition-colors"
        >
          ← Back to Dashboard
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-6">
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
                        className="mt-1 accent-brass"
                      />
                      <span className="font-body">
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
                disabled={saving}
                className="border border-hairline text-fog font-body text-[13px] rounded-md px-4 py-2 hover:bg-white/[0.04] disabled:opacity-40"
              >
                Test Agent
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
                Scoped to {form.tools.length} tool{form.tools.length === 1 ? '' : 's'} — this agent can only use the selected tools, not the full toolset.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
