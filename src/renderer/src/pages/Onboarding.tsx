import { useState } from 'react'
import { useChatStore } from '@/state/useChatStore'
import { PROVIDER_NAMES } from '@shared/providerModels'

export default function Onboarding() {
  const { setHasCompletedOnboarding, initializeApp } = useChatStore()
  const [provider, setProvider] = useState('openai')
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchError, setFetchError] = useState('')

  const [customBaseUrl, setCustomBaseUrl] = useState('')
  const providers: Record<string, { name: string; needsKey: boolean }> = Object.fromEntries(
    Object.entries(PROVIDER_NAMES).filter(([id]) => id !== 'nim').map(([id, name]) => [
      id,
      { name, needsKey: id !== 'ollama' && id !== 'lmstudio' },
    ])
  )

  const fetchModels = async () => {
    if (!window.api) return
    setFetchingModels(true)
    setFetchError('')
    try {
      if (providers[provider].needsKey && apiKey.trim()) {
        const saved = await window.api.saveApiKey(provider, apiKey.trim())
        if (!saved) {
          setFetchError('Could not save the API key.')
          return
        }
      }
      const ms = await window.api.getModels(provider)
      const ids = (ms || []).map((m: any) => (typeof m === 'string' ? m : m.id)).filter(Boolean)
      setFetchedModels(ids)
      if (ids.length > 0) setModel(ids[0])
      else setFetchError('No models returned — check the API key (and base URL for custom endpoints).')
    } catch {
      setFetchError('Could not fetch models. Check your connection and API key.')
    } finally {
      setFetchingModels(false)
    }
  }

  const handleComplete = () => {
    if (window.api) {
      window.api.setSetting('selectedProvider', provider).catch(() => {})
      if (provider === 'custom' && customBaseUrl.trim()) {
        window.api.setSetting('customBaseUrl', customBaseUrl.trim()).catch(() => {})
      }
      window.api.setSetting('selectedModel', model).catch(() => {})
      window.api.setSetting('onboardingCompleted', 'true').catch(() => {})
      if (providers[provider].needsKey && apiKey.trim()) {
        window.api.saveApiKey(provider, apiKey).catch(() => {})
      }
    }
    setHasCompletedOnboarding(true)
    initializeApp()
  }

  return (
    <div className="min-h-screen bg-ink flex items-center justify-center p-4">
      <div className="w-full max-w-lg">
        {/* Logo */}
        <div className="flex justify-center mb-8">
          <img src="/logo.png" alt="Zenith Finance" className="h-16 w-16 aspect-square drop-shadow-[0_12px_28px_rgba(0,0,0,0.5)]" />
        </div>

        <div className="text-center mb-8">
          <h1 className="font-display text-[32px] font-semibold text-ivory mb-2">Zenith</h1>
          <p className="text-fog text-[14px] font-body">AI-Powered Finance Research Agent</p>
        </div>

        {/* Card */}
        <div className="bg-slate border border-hairline rounded-lg p-6">
          <h2 className="font-display text-[18px] font-semibold text-ivory mb-1">Setup Provider</h2>
          <p className="text-fog text-[13px] font-body mb-6">Select a provider and enter your API key</p>

          <div className="mb-4">
            <label className="block text-[12px] text-fog font-body mb-1.5">Provider</label>
            <select
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value)
                setFetchedModels([])
                setModel('')
                setFetchError('')
                setApiKey('')
              }}
              className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-body focus:border-brass"
            >
              {Object.entries(providers).map(([id, p]) => (
                <option key={id} value={id}>{p.name}</option>
              ))}
            </select>
          </div>

          {providers[provider].needsKey && (
            <div className="mb-4">
              <label className="block text-[12px] text-fog font-body mb-1.5">API Key</label>
              <div className="relative">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Enter your API key"
                  className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass pr-10"
                />
                <button type="button" onClick={() => setShowKey(!showKey)} className="absolute right-3 top-1/2 -translate-y-1/2 text-fog hover:text-ivory">
                  <span className="material-symbols-outlined text-[18px]">{showKey ? 'visibility_off' : 'visibility'}</span>
                </button>
              </div>
              {provider === 'openrouter' && (
                <p className="text-[11px] text-ash mt-1.5 font-body">Get a key at <span className="text-brass">openrouter.ai</span> — access 400+ models</p>
              )}
              {provider === 'custom' && (
                <div className="mt-3">
                  <label className="block text-[11px] text-ash font-body mb-1">Base URL</label>
                  <input type="text" value={customBaseUrl} onChange={(e) => setCustomBaseUrl(e.target.value)} placeholder="http://localhost:11434/v1" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2 text-[12px] text-ivory placeholder:text-ash font-mono focus:border-brass" />
                </div>
              )}
            </div>
          )}

          <div className="mb-6">
            <div className="mb-1.5 flex items-center justify-between">
              <label className="block text-[12px] text-fog font-body">Model</label>
              <button type="button" onClick={fetchModels} disabled={fetchingModels} className="text-[12px] text-brass font-body disabled:opacity-50">
                {fetchingModels ? 'Fetching…' : 'Fetch models'}
              </button>
            </div>
            {fetchedModels.length > 0 ? (
              <select value={model} onChange={(e) => setModel(e.target.value)} className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-body focus:border-brass">
                {fetchedModels.map((m) => (<option key={m} value={m}>{m}</option>))}
              </select>
            ) : (
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Fetch models after entering your key, or type a model name"
                className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass"
              />
            )}
            {fetchError && <p className="mt-1.5 text-[11px] text-loss font-body">{fetchError}</p>}
          </div>

          <button onClick={handleComplete} className="btn-brass w-full py-2.5 rounded-[6px] text-[14px] font-body font-medium">
            Launch Zenith
          </button>
        </div>
      </div>
    </div>
  )
}
