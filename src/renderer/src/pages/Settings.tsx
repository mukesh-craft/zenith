import { useEffect, useState } from 'react'
import { useChatStore } from '@/state/useChatStore'
import { isFreeModel, modelMatches } from '@/utils/modelSearch'

export default function Settings() {
  const {
    selectedProviderId,
    setSelectedProvider,
    selectedModel,
    setSelectedModel,
    customProviders,
    updateCustomProvider,
    saveApiKeyAction,
    validateApiKeyAction,
    loadModelsAction,
    setCurrentPage,
    currentUser,
    changePasswordAction,
    updateDisplayNameAction,
  } = useChatStore()

  const [showKey, setShowKey] = useState<Record<string, boolean>>({})
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})
  const [customModelInput, setCustomModelInput] = useState('')
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchError, setFetchError] = useState('')
  const [fetchSuccess, setFetchSuccess] = useState('')
  const [keyStatus, setKeyStatus] = useState<Record<string, 'valid' | 'invalid' | 'saving'>>({})
  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const [accountTab, setAccountTab] = useState<'profile' | 'password'>('profile')
  const [newDisplayName, setNewDisplayName] = useState(currentUser?.display_name || '')
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')
  const [accountMessage, setAccountMessage] = useState('')
  const [accountError, setAccountError] = useState('')
  const [brokerKey, setBrokerKey] = useState('')
  const [brokerSecret, setBrokerSecret] = useState('')
  const [brokerReqToken, setBrokerReqToken] = useState('')
  const [brokerStatus, setBrokerStatus] = useState<any>(null)
  const [brokerBusy, setBrokerBusy] = useState(false)
  const [brokerMsg, setBrokerMsg] = useState('')
  const [brokerError, setBrokerError] = useState('')
  const [skills, setSkills] = useState<any[]>([])
  const [cronJobs, setCronJobs] = useState<any[]>([])
  const [cronName, setCronName] = useState('')
  const [cronSchedule, setCronSchedule] = useState('0 9 * * *')
  const [cronPrompt, setCronPrompt] = useState('')
  const [cronMsg, setCronMsg] = useState('')
  const loadCron = async () => { try { const r: any = await window.api.cronList(); setCronJobs(Array.isArray(r) ? r : (r?.jobs ?? [])) } catch {} }
  const [modelQueryText, setModelQueryText] = useState('')
  const [showModelList, setShowModelList] = useState(false)
  const [localOnly, setLocalOnly] = useState(false)

  const refreshBrokerStatus = async () => {
    try { setBrokerStatus(await window.api.brokerStatus()) } catch {}
  }
  useEffect(() => { refreshBrokerStatus() }, [])
  useEffect(() => { window.api?.getSetting?.('localOnlyMode').then((v: any) => setLocalOnly(v === 'true' || v === '1')).catch(() => {}) }, [])
  const toggleLocalOnly = async (on: boolean) => {
    setLocalOnly(on)
    try {
      if (on) await window.api.localAutodetect()
      await window.api.setSetting('localOnlyMode', on ? 'true' : 'false')
      if (on) window.location.reload()
    } catch {}
  }
  useEffect(() => { window.api?.memoryListSkills?.().then((s: any) => setSkills(Array.isArray(s) ? s : [])).catch(() => {}) }, [])
  useEffect(() => { loadCron() }, [])
  useEffect(() => { setModelQueryText(currentProvider?.models?.includes(selectedModel) ? selectedModel : '') }, [selectedProviderId])

  const currentProvider = customProviders.find((p) => p.id === selectedProviderId)

  const toggleKeyVisibility = (id: string) => {
    setShowKey((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const handleSaveKey = async (providerId: string) => {
    const key = keyInputs[providerId]
    if (!key?.trim()) return
    setKeyStatus((prev) => ({ ...prev, [providerId]: 'saving' }))
    setFetchError('')
    setFetchSuccess('')
    try {
      const valid = await validateApiKeyAction(providerId, key)
      if (!valid) {
        setKeyStatus((prev) => ({ ...prev, [providerId]: 'invalid' }))
        setFetchError('Invalid API key. Please check and try again.')
        return
      }
      await saveApiKeyAction(providerId, key)
      setKeyStatus((prev) => ({ ...prev, [providerId]: 'valid' }))
      setFetchSuccess('API key validated and saved securely!')
      await handleFetchModels(providerId)
    } catch {
      setKeyStatus((prev) => ({ ...prev, [providerId]: 'invalid' }))
      setFetchError('Failed to save API key.')
    }
  }

  const handleFetchModels = async (providerId: string) => {
    const provider = customProviders.find((p) => p.id === providerId)
    if (!provider) return
    setFetchingModels(true)
    setFetchError('')
    setFetchSuccess('')
    try {
      const result = await window.api.fetchRemoteModels(provider.baseUrl, keyInputs[providerId] || '')
      if (result.error) {
        setFetchError(result.error)
      } else if (result.models.length === 0) {
        setFetchError('No models found.')
      } else {
        updateCustomProvider(providerId, { models: result.models })
        setFetchSuccess(`Loaded ${result.models.length} models`)
      }
    } catch {
      setFetchError('Could not fetch models. Check your URL and API key.')
    } finally {
      setFetchingModels(false)
    }
  }

  const handleFetchRemoteModels = async () => {
    if (!customBaseUrl.trim()) { setFetchError('Please enter a base URL'); return }
    setFetchingModels(true)
    setFetchError('')
    setFetchSuccess('')
    try {
      const result = await window.api.fetchRemoteModels(customBaseUrl, keyInputs['custom'] || '')
      if (result.error) {
        setFetchError(result.error)
      } else {
        updateCustomProvider('custom', { models: result.models, baseUrl: customBaseUrl })
        setFetchSuccess(`Loaded ${result.models.length} models`)
      }
    } catch {
      setFetchError('Failed to fetch models from custom endpoint')
    } finally {
      setFetchingModels(false)
    }
  }

  const handleAddCustomModel = () => {
    if (!customModelInput.trim() || !currentProvider) return
    const model = customModelInput.trim()
    if (!currentProvider.models.includes(model)) {
      updateCustomProvider(currentProvider.id, { models: [...currentProvider.models, model] })
    }
    setSelectedModel(model)
    setCustomModelInput('')
  }

  const [memBusy, setMemBusy] = useState(false)
  const [memMsg, setMemMsg] = useState('')
  const [memBackupId, setMemBackupId] = useState<number | null>(null)
  const [activeSection, setActiveSection] = useState('settings-provider')
  const gotoSection = (id: string) => {
    setActiveSection(id)
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const consolidateMemory = async () => {
    setMemBusy(true); setMemMsg('')
    try {
      const r: any = await window.api.memoryConsolidate()
      setMemBackupId(typeof r?.backupId === 'number' ? r.backupId : null)
      setMemMsg('Summarized ' + (r?.before ?? 0) + ' memories into ' + (r?.after ?? 0) + ' — removed ' + (r?.dropped ?? 0) + ' unwanted or duplicate entries.')
      setSkills(await window.api.memoryListSkills())
    } catch (e: any) {
      setMemMsg(e?.message || 'Summarize failed — memory unchanged.')
    } finally { setMemBusy(false) }
  }
  const restoreMemory = async () => {
    if (memBackupId == null) return
    setMemBusy(true); setMemMsg('')
    try {
      await window.api.memoryRestoreBackup(memBackupId)
      setMemBackupId(null)
      setMemMsg('Previous memory restored.')
      setSkills(await window.api.memoryListSkills())
    } catch (e: any) {
      setMemMsg(e?.message || 'Restore failed')
    } finally { setMemBusy(false) }
  }
  const exportHistory = async () => {
    try {
      const convs: any[] = (await window.api.getConversations()) || []
      const out: any[] = []
      for (const c of convs) {
        const messages = await window.api.getMessages(c.id)
        out.push({ id: c.id, title: c.title, created_at: c.created_at, messages })
      }
      const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = 'zenith-history.json'
      a.click()
      URL.revokeObjectURL(a.href)
    } catch {}
  }

  const handleClearAll = async () => {
    if (confirm('This will delete all conversations, API keys, and memory. Are you sure?')) {
      await window.api.clearAllData()
      window.location.reload()
    }
  }

  const SETTINGS_NAV = [
    { id: 'settings-provider', label: 'AI Provider', icon: 'smart_toy' },
    { id: 'settings-scheduled', label: 'Scheduled Jobs', icon: 'schedule' },
    { id: 'settings-broker', label: 'Broker', icon: 'account_balance' },
    { id: 'settings-memory', label: 'Agent Memory', icon: 'psychology' },
    { id: 'settings-account', label: 'Account', icon: 'person' },
    { id: 'settings-data', label: 'Data', icon: 'database' },
  ]

  return (
    <div className="mx-auto w-full max-w-6xl pb-20 md:pb-0">
      <h2 className="font-display text-[22px] font-semibold text-ivory tracking-tight mb-5">Settings</h2>
      <div className="resp-stack-12 grid grid-cols-1 gap-5 lg:grid-cols-[208px_minmax(0,1fr)]">
        <nav className="self-start lg:sticky lg:top-0" aria-label="Settings sections">
          <div className="mb-3 hidden items-center gap-2 px-2 lg:flex">
            <img src="/logo.png" alt="" className="h-[22px] w-[22px] shrink-0" />
            <span className="truncate text-[14px] font-semibold text-ivory font-body">Zenith Finance</span>
          </div>
          <div className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
            {SETTINGS_NAV.map((item) => (
              <button
                key={item.id}
                onClick={() => gotoSection(item.id)}
                aria-current={activeSection === item.id ? 'true' : undefined}
                className={'flex shrink-0 items-center gap-2 rounded-[8px] px-3 py-2 text-left text-[13px] font-body transition-colors ' + (activeSection === item.id ? 'bg-white/[0.07] font-medium text-ivory' : 'text-fog hover:bg-white/[0.04] hover:text-ivory')}
              >
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">{item.icon}</span>
                {item.label}
              </button>
            ))}
          </div>
          <button onClick={() => setCurrentPage('chat')} className="mt-3 hidden w-full items-center gap-2 rounded-[8px] px-3 py-2 text-left text-[13px] font-body text-fog transition-colors hover:bg-white/[0.04] hover:text-ivory lg:flex">
            <span className="material-symbols-outlined text-[16px]" aria-hidden="true">arrow_back</span>
            Back to app
          </button>
        </nav>
        <div className="min-w-0">

      {/* Provider Selection */}
      <div id="settings-provider" className="scroll-mt-4 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-1">Select Provider</h3>
        <p className="text-[13px] text-fog font-body mb-4">Save your API key, then select a model</p>
        <div className="flex items-center gap-3 mb-4 flex-wrap">
          <button onClick={async () => { try { const r: any = await window.api.localAutodetect(); if (r?.detected) window.location.reload(); else setFetchError('No local Ollama or LM Studio server found on this Mac.') } catch (e: any) { setFetchError(e?.message || 'Local detection failed') } }} className="px-3 py-1.5 rounded-[6px] text-[12px] font-body border border-accent/40 text-accent hover:bg-accent/10 transition-colors">
            Detect local AI (Ollama / LM Studio)
          </button>
          <span className="text-[11px] text-ash font-body">Local models run 100% on-device — no API key needed. Cloud providers are opt-in.</span>
        </div>
        <label className="flex items-center gap-2.5 mb-4 cursor-pointer select-none">
          <input type="checkbox" checked={localOnly} onChange={(e) => toggleLocalOnly(e.target.checked)} className="accent-[#3CD1C6] h-4 w-4" />
          <span>
            <span className="text-[13px] text-ivory font-body font-medium block">Local-Only Mode</span>
            <span className="text-[11px] text-ash font-body block">Only Ollama / LM Studio on this Mac. Cloud providers and Yahoo market data are disabled.</span>
          </span>
        </label>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
          {customProviders.map((p) => (
            <button
              key={p.id}
              onClick={() => setSelectedProvider(p.id)}
              className={`p-3 rounded-[6px] border transition-colors text-left ${
                selectedProviderId === p.id
                  ? 'border-accent/60 bg-accent/10'
                  : 'border-hairline hover:bg-slateRaised'
              }`}
            >
              <span className="text-[13px] font-medium text-ivory font-body block">{p.name}</span>
              <span className="text-[11px] text-ash font-body">
                {p.models.length > 0 ? `${p.models.length} models` : p.hasKey ? 'Key saved — fetch models' : p.requiresApiKey ? 'Enter key' : 'No key needed'}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Provider Config */}
      {currentProvider && (
        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
          <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">{currentProvider.name} Configuration</h3>

          {currentProvider.id === 'custom' && (
            <div className="mb-4">
              <label className="block text-[13px] text-fog font-body mb-1.5">Base URL</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={customBaseUrl}
                  onChange={(e) => setCustomBaseUrl(e.target.value)}
                  placeholder="http://localhost:11434/v1"
                  className="flex-1 bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-accent/70 focus:outline-none"
                />
                <button
                  onClick={handleFetchRemoteModels}
                  disabled={fetchingModels || !customBaseUrl.trim()}
                  className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40"
                >
                  {fetchingModels ? 'Fetching...' : 'Fetch'}
                </button>
              </div>
            </div>
          )}

          {currentProvider.requiresApiKey && (
            <div className="mb-4">
              <label className="block text-[13px] text-fog font-body mb-1.5">API Key</label>
              <div className="flex gap-2">
                <div className="flex-1 relative">
                  <input
                    type={showKey[currentProvider.id] ? 'text' : 'password'}
                    value={keyInputs[currentProvider.id] || ''}
                    onChange={(e) => setKeyInputs((prev) => ({ ...prev, [currentProvider.id]: e.target.value }))}
                    placeholder="Enter your API key"
                    className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-accent/70 focus:outline-none pr-10"
                  />
                  <button type="button" onClick={() => toggleKeyVisibility(currentProvider.id)} className="absolute right-3 top-1/2 -translate-y-1/2 text-fog hover:text-ivory">
                    <span className="material-symbols-outlined text-[18px]">{showKey[currentProvider.id] ? 'visibility_off' : 'visibility'}</span>
                  </button>
                </div>
                <button
                  onClick={() => handleSaveKey(currentProvider.id)}
                  disabled={!keyInputs[currentProvider.id]?.trim() || keyStatus[currentProvider.id] === 'saving'}
                  className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40"
                >
                  {keyStatus[currentProvider.id] === 'valid' ? 'Saved' : 'Save'}
                </button>
              </div>
              {fetchError && <p className="text-[12px] text-loss mt-1.5 font-body">{fetchError}</p>}
              {fetchSuccess && <p className="text-[12px] text-gain mt-1.5 font-body">{fetchSuccess}</p>}
            </div>
          )}

          {currentProvider.models.length > 0 && (
            <div className="mb-4 relative">
              <label className="block text-[13px] text-fog font-body mb-1.5">Select Model</label>
              <input
                value={modelQueryText}
                onChange={(e) => { setModelQueryText(e.target.value); setShowModelList(true) }}
                onFocus={() => setShowModelList(true)}
                onBlur={() => setTimeout(() => setShowModelList(false), 150)}
                placeholder="Search models — try free"
                className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-body focus:border-accent/70 focus:outline-none"
              />
              {showModelList && (
                <div className="mac-menu-popover absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto p-1">
                  {currentProvider.models.filter((m: string) => modelMatches(modelQueryText, m)).map((m: string) => (
                    <button key={m} onMouseDown={(e) => { e.preventDefault(); setSelectedModel(m); setModelQueryText(m); setShowModelList(false) }} className="mac-menu-item">
                      <span className="flex-1 truncate text-left">{m}</span>
                      {isFreeModel(m) && <span className="text-[9px] font-body px-1.5 py-px rounded-full bg-gain/15 text-gain border border-gain/30 shrink-0">FREE</span>}
                    </button>
                  ))}
                  {currentProvider.models.filter((m: string) => modelMatches(modelQueryText, m)).length === 0 && (
                    <p className="px-3 py-2 text-[12px] text-fog font-body">No models match your search.</p>
                  )}
                </div>
              )}
            </div>
          )}


          <div className="mb-4">
            <label className="block text-[13px] text-fog font-body mb-1.5">
              {currentProvider.models.length > 0 ? 'Or type a custom model name' : 'Enter model name'}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={customModelInput}
                onChange={(e) => setCustomModelInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleAddCustomModel() }}
                placeholder="e.g. gpt-5.5, claude-fable-5"
                className="flex-1 bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-accent/70 focus:outline-none"
              />
              <button onClick={handleAddCustomModel} disabled={!customModelInput.trim()} className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40">
                Add
              </button>
            </div>
          </div>

          {selectedModel && (
            <div className="p-3 bg-ink rounded-[6px] border border-hairline flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-accent text-[18px]">smart_toy</span>
                <span className="text-[12px] text-ash font-body">Active:</span>
                <span className="text-[13px] text-ivory font-mono font-medium">{selectedModel}</span>
              </div>
              <button onClick={() => setSelectedModel('')} className="text-fog hover:text-loss">
                <span className="material-symbols-outlined text-[16px]">close</span>
              </button>
            </div>
          )}

          {(currentProvider.id === 'ollama' || currentProvider.id === 'lmstudio') && (
            <div className="p-3 bg-ink rounded-[6px] border border-hairline mt-4">
              <p className="text-[12px] text-fog font-body">
                {currentProvider.id === 'ollama'
                  ? 'Make sure Ollama is running on port 11434. Click "Fetch" to load available models.'
                  : 'Make sure LM Studio is running on port 1234 with a model loaded.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Scheduled Jobs */}
      <div id="settings-scheduled" className="scroll-mt-4 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-1">Scheduled Jobs</h3>
        <p className="text-[12px] text-ash font-body mb-4 leading-relaxed">Scheduled jobs run prompts on a schedule while Zenith is open (e.g. <span className="font-mono">0 9 * * *</span> daily 9:00, <span className="font-mono">every 2h</span>, <span className="font-mono">30m</span>). Outputs land in your chat history.</p>
        <div className="space-y-2 mb-4">
          {cronJobs.length === 0 && <p className="text-[12px] text-ash font-body">No scheduled jobs yet.</p>}
          {cronJobs.map((j: any) => (
            <div key={j.id} className="flex items-center justify-between gap-3 p-3 bg-ink rounded-[6px] border border-hairline">
              <div className="min-w-0">
                <p className="text-[13px] text-ivory font-body truncate">{j.name || j.id}</p>
                <p className="text-[11px] text-ash font-body truncate">{j.schedule || j.cron || ''}{j.enabled === false || j.paused ? ' · paused' : ''}{j.next_run_at || j.nextRun ? ' · next ' + (j.next_run_at || j.nextRun) : ''}</p>
              </div>
              <div className="flex gap-2 shrink-0">
                <button onClick={async () => { try { await window.api.cronRunNow(j.id); setCronMsg('Queued for the next tick…') } catch (e: any) { setCronMsg(e?.message || 'Run failed') } }} className="px-3 py-1.5 rounded-[6px] text-[12px] font-body border border-[#3CD1C6]/40 text-[#3CD1C6] hover:bg-[#3CD1C6]/10">Run now</button>
                <button onClick={async () => { try { await window.api.cronRemove(j.id); loadCron() } catch (e: any) { setCronMsg(e?.message || 'Delete failed') } }} className="px-3 py-1.5 rounded-[6px] text-loss/80 hover:text-loss text-[12px] font-body">Delete</button>
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mb-2">
          <input value={cronName} onChange={(e) => setCronName(e.target.value)} placeholder="Job name (optional)" className="bg-ink border border-hairline rounded-[6px] px-3 py-2 text-[13px] text-ivory placeholder:text-ash font-body focus:border-[#3CD1C6] focus:outline-none" />
          <input value={cronSchedule} onChange={(e) => setCronSchedule(e.target.value)} placeholder="Schedule: 0 9 * * * · every 2h · 30m" className="bg-ink border border-hairline rounded-[6px] px-3 py-2 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-[#3CD1C6] focus:outline-none" />
        </div>
        <textarea value={cronPrompt} onChange={(e) => setCronPrompt(e.target.value)} placeholder="Prompt for the scheduled run…" rows={2} className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2 text-[13px] text-ivory placeholder:text-ash font-body focus:border-[#3CD1C6] focus:outline-none mb-2" />
        <button onClick={async () => { setCronMsg(''); try { await window.api.cronCreate({ name: cronName, schedule: cronSchedule, prompt: cronPrompt }); setCronPrompt(''); loadCron(); setCronMsg('Scheduled ✓') } catch (e: any) { setCronMsg(e?.message || 'Failed to schedule') } }} className="px-3 py-1.5 rounded-[6px] text-[12px] font-body border border-[#3CD1C6]/40 text-[#3CD1C6] hover:bg-[#3CD1C6]/10">Add scheduled job</button>
        {cronMsg && <p className="text-[11px] text-ash font-body mt-2">{cronMsg}</p>}
      </div>

      {/* Data Management */}
      <div id="settings-data" className="scroll-mt-4 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Data Management</h3>
        <div className="space-y-2">
          <div className="flex items-center justify-between p-3 bg-ink rounded-[6px] border border-hairline">
            <div>
              <p className="text-[13px] text-ivory font-body">Export History</p>
              <p className="text-[11px] text-ash font-body">Download your conversation history</p>
            </div>
            <button onClick={exportHistory} className="px-3 py-1.5 rounded-[6px] border border-hairline text-fog hover:text-ivory text-[12px] font-body">
              Export
            </button>
          </div>
          <div className="flex items-center justify-between p-3 bg-ink rounded-[6px] border border-loss/20">
            <div>
              <p className="text-[13px] text-loss font-body">Clear All Data</p>
              <p className="text-[11px] text-ash font-body">Delete all conversations, memory, and stored API keys</p>
            </div>
            <button onClick={handleClearAll} className="px-3 py-1.5 rounded-[6px] bg-loss/10 border border-loss/30 text-loss text-[12px] font-body hover:bg-loss/20">
              Clear
            </button>
          </div>
        </div>
      </div>

      {/* Account */}
      <div id="settings-account" className="scroll-mt-4 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Account</h3>
        <div className="mac-segmented mb-4 flex w-full" role="tablist" aria-label="Account">
          <button
            onClick={() => { setAccountTab('profile'); setAccountMessage(''); setAccountError('') }}
            aria-pressed={accountTab === 'profile'}
            className="flex-1 py-[3px] text-[12px]"
          >
            Profile
          </button>
          <button
            onClick={() => { setAccountTab('password'); setAccountMessage(''); setAccountError('') }}
            aria-pressed={accountTab === 'password'}
            className="flex-1 py-[3px] text-[12px]"
          >
            Change Password
          </button>
        </div>
        {accountMessage && <div className="mb-3 p-2.5 rounded-[6px] bg-gain/10 border border-gain/20 text-gain text-[12px] font-body">{accountMessage}</div>}
        {accountError && <div className="mb-3 p-2.5 rounded-[6px] bg-loss/10 border border-loss/20 text-loss text-[12px] font-body">{accountError}</div>}

        {accountTab === 'profile' && (
          <div className="space-y-3">
            <div>
              <label className="block text-[13px] text-fog font-body mb-1.5">Display Name</label>
              <div className="flex gap-2">
                <input type="text" value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} className="flex-1 bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-body focus:border-accent/70 focus:outline-none" />
                <button
                  onClick={async () => {
                    setAccountMessage(''); setAccountError('')
                    const result = await updateDisplayNameAction(newDisplayName)
                    if (result.success) setAccountMessage('Display name updated')
                    else setAccountError(result.error || 'Failed to update')
                  }}
                  className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium"
                >
                  Save
                </button>
              </div>
            </div>
            <div className="p-3 bg-ink rounded-[6px] border border-hairline">
              <p className="text-[11px] text-ash font-body">Username: <span className="text-ivory font-medium">{currentUser?.username}</span></p>
              <p className="text-[11px] text-ash font-body mt-1">Member since: <span className="text-ivory">{currentUser?.created_at ? new Date(currentUser.created_at).toLocaleDateString() : '—'}</span></p>
            </div>
          </div>
        )}

        {accountTab === 'password' && (
          <div className="space-y-3">
            <div>
              <label className="block text-[13px] text-fog font-body mb-1.5">Current Password</label>
              <input type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} placeholder="Enter current password" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-accent/70 focus:outline-none" />
            </div>
            <div>
              <label className="block text-[13px] text-fog font-body mb-1.5">New Password</label>
              <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Enter new password" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-accent/70 focus:outline-none" />
            </div>
            <div>
              <label className="block text-[13px] text-fog font-body mb-1.5">Confirm New Password</label>
              <input type="password" value={confirmNewPassword} onChange={(e) => setConfirmNewPassword(e.target.value)} placeholder="Confirm new password" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-accent/70 focus:outline-none" />
            </div>
            <button
              onClick={async () => {
                setAccountMessage(''); setAccountError('')
                if (newPassword !== confirmNewPassword) { setAccountError('Passwords do not match'); return }
                const result = await changePasswordAction(oldPassword, newPassword)
                if (result.success) {
                  setAccountMessage('Password changed successfully')
                  setOldPassword(''); setNewPassword(''); setConfirmNewPassword('')
                } else {
                  setAccountError(result.error || 'Failed to change password')
                }
              }}
              className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium w-full"
            >
              Change Password
            </button>
          </div>
        )}
      </div>

      {/* Agent Memory */}
      <div id="settings-memory" className="scroll-mt-4 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[14px] font-semibold text-ivory font-body">Agent Memory</h3>
          {skills.length > 0 && (
            <div className="flex items-center gap-2">
              {memBackupId != null && (
                <button onClick={restoreMemory} disabled={memBusy} className="rounded-[8px] px-2.5 py-1.5 text-[12px] font-body text-fog transition-colors hover:bg-white/[0.04] hover:text-ivory disabled:opacity-40">Undo</button>
              )}
              <button onClick={consolidateMemory} disabled={memBusy} className="rounded-[8px] border border-accent/40 px-3 py-1.5 text-[12px] font-medium text-accent font-body transition-colors hover:bg-accent/10 disabled:opacity-40">
                {memBusy ? 'Summarizing…' : 'Summarize & clean'}
              </button>
            </div>
          )}
        </div>
        <p className="text-[12px] text-ash font-body mb-1 leading-relaxed">Durable finance facts learned from past chats — tickers, dated figures, valuations and conclusions — recalled into future answers. Summarize & clean merges duplicates and deletes tool-flow noise and stale undated prices.</p>
        <p className="text-[11px] text-fog font-body mb-3">{skills.length} memorized {skills.length === 1 ? 'skill' : 'skills'} · figures are re-verified live before reuse · everything stays on this Mac.</p>
        {memMsg && <p className="mb-3 rounded-[8px] border border-accent/30 bg-accent/10 px-3 py-2 text-[12px] text-accent font-body">{memMsg}</p>}
        {skills.length === 0 ? (
          <p className="text-[12px] text-fog/60 font-body">No learned finance knowledge yet. Ask research questions (valuations, SIP/returns, results) and the key findings will be remembered here for future chats.</p>
        ) : (
          <div>
            <div className="space-y-2">
              {skills.map((s: any) => (
                <div key={s.id} className="flex items-start justify-between gap-3 bg-ink rounded-[6px] border border-hairline px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-[12px] text-ivory font-body font-medium truncate">{s.name}</p>
                    <p className="text-[11px] text-ash font-body leading-snug">{s.procedure}</p>
                    <p className="text-[10px] text-fog font-mono mt-0.5 tabular-nums">{s.success_count} success · {s.failure_count} failure</p>
                  </div>
                  <button onClick={async () => { await window.api.memoryDeleteSkill(s.id); setSkills(await window.api.memoryListSkills()) }} className="text-loss/80 hover:text-loss text-[12px] font-body shrink-0">Delete</button>
                </div>
              ))}
            </div>
            <button onClick={async () => { await window.api.memoryClearSkills(); setSkills([]) }} className="mt-3 text-[12px] text-loss hover:underline font-body">Clear all learned skills</button>
          </div>
        )}
      </div>
      {/* Broker Connection (Zerodha Kite, read-only) */}
      <div id="settings-broker" className="scroll-mt-4 rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-1">Broker Connection — Zerodha Kite (read-only)</h3>
        <p className="text-[12px] text-ash font-body mb-4 leading-relaxed">
          Connect your Kite account to sync holdings into the Portfolio for on-device analysis. Credentials and tokens live only in your macOS Keychain — never in the app database — and the connection is read-only: Zenith cannot place orders. Kite access tokens expire daily, so reconnect each morning before syncing.
        </p>
        {brokerMsg && <div className="mb-3 p-2.5 rounded-[6px] bg-gain/10 border border-gain/20 text-gain text-[12px] font-body">{brokerMsg}</div>}
        {brokerError && <div className="mb-3 p-2.5 rounded-[6px] bg-loss/10 border border-loss/20 text-loss text-[12px] font-body">{brokerError}</div>}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
          <div>
            <label className="block text-[13px] text-fog font-body mb-1.5">Kite API Key</label>
            <input value={brokerKey} onChange={(e) => setBrokerKey(e.target.value)} placeholder="Stored in Keychain" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-mono focus:border-accent/70 focus:outline-none" />
          </div>
          <div>
            <label className="block text-[13px] text-fog font-body mb-1.5">Kite API Secret</label>
            <input type="password" value={brokerSecret} onChange={(e) => setBrokerSecret(e.target.value)} placeholder="Stored in Keychain" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-mono focus:border-accent/70 focus:outline-none" />
          </div>
        </div>
        <div className="flex flex-wrap gap-2 mb-4">
          <button disabled={brokerBusy} onClick={async () => { setBrokerBusy(true); setBrokerMsg(''); setBrokerError(''); try { await window.api.brokerSetCredentials(brokerKey.trim(), brokerSecret); setBrokerSecret(''); setBrokerMsg('Credentials saved to Keychain'); await refreshBrokerStatus() } catch (e: any) { setBrokerError(e?.message || 'Could not save credentials') } finally { setBrokerBusy(false) } }} className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40">Save to Keychain</button>
          <button disabled={brokerBusy || !brokerStatus?.configured} onClick={async () => { setBrokerBusy(true); setBrokerError(''); try { const url = await window.api.brokerLoginUrl(); await window.api.openBrowser(url) } catch (e: any) { setBrokerError(e?.message || 'Could not open Kite login') } finally { setBrokerBusy(false) } }} className="border border-hairline text-fog font-body text-[13px] rounded-md px-4 py-2 hover:bg-white/[0.04] disabled:opacity-40">Open Kite login</button>
          <button disabled={brokerBusy || !brokerStatus?.connected} onClick={async () => { setBrokerBusy(true); setBrokerMsg(''); setBrokerError(''); try { const r: any = await window.api.brokerSync(); setBrokerMsg('Synced ' + (r?.holdings ?? 0) + ' holdings, ' + (r?.trades ?? 0) + ' trades and ' + (r?.positions ?? 0) + ' open positions into your Portfolio') } catch (e: any) { setBrokerError(e?.message || 'Sync failed') } finally { setBrokerBusy(false) } }} className="border border-accent/50 text-accent font-body text-[13px] rounded-md px-4 py-2 hover:bg-accent/10 disabled:opacity-40">Sync holdings now</button>
          {(brokerStatus?.configured || brokerStatus?.connected) && <button disabled={brokerBusy} onClick={async () => { setBrokerBusy(true); setBrokerMsg(''); setBrokerError(''); try { await window.api.brokerDisconnect(); setBrokerMsg('Broker disconnected — credentials removed from Keychain'); await refreshBrokerStatus() } catch (e: any) { setBrokerError(e?.message || 'Disconnect failed') } finally { setBrokerBusy(false) } }} className="border border-loss/50 text-loss font-body text-[13px] rounded-md px-4 py-2 hover:bg-loss/10 disabled:opacity-40">Disconnect</button>}
        </div>
        <div>
          <label className="block text-[13px] text-fog font-body mb-1.5">Request token — paste it (or the full redirect URL) after login</label>
          <div className="flex gap-2">
            <input value={brokerReqToken} onChange={(e) => setBrokerReqToken(e.target.value)} placeholder="request_token from the redirect URL" className="flex-1 bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-mono focus:border-accent/70 focus:outline-none" />
            <button disabled={brokerBusy || !brokerReqToken.trim()} onClick={async () => { setBrokerBusy(true); setBrokerMsg(''); setBrokerError(''); try { await window.api.brokerExchangeToken(brokerReqToken.trim()); setBrokerReqToken(''); setBrokerMsg('Connected. You can sync holdings now.'); await refreshBrokerStatus() } catch (e: any) { setBrokerError(e?.message || 'Connection failed') } finally { setBrokerBusy(false) } }} className="rounded-[8px] bg-accent font-semibold text-[#04211E] transition hover:brightness-110 px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40">Connect</button>
          </div>
          <p className="text-[11px] text-ash font-body mt-2">Status: {brokerStatus?.connected ? 'Connected — sync enabled' : brokerStatus?.configured ? 'Credentials saved — complete the login to connect' : 'Not set up'}</p>
        </div>
      </div>
      {/* Disclaimer */}
      <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.02] p-5 mb-5">
        <p className="text-[11px] text-ash font-body leading-relaxed">
          <strong className="text-fog">Disclaimer:</strong> This application provides informational content only and should not be considered licensed financial advice. Always consult with a qualified financial advisor before making investment decisions.
        </p>
      </div>
        </div>
      </div>
    </div>
  )
}
