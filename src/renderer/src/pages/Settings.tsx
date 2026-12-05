import { useState } from 'react'
import { useChatStore } from '@/state/useChatStore'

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

  const handleClearAll = async () => {
    if (confirm('This will delete all conversations, API keys, and memory. Are you sure?')) {
      await window.api.clearAllData()
      window.location.reload()
    }
  }

  return (
    <div className="max-w-4xl mx-auto pb-20 md:pb-0">
      <h2 className="font-display text-[22px] font-semibold text-ivory tracking-tight mb-6">Settings</h2>

      {/* Provider Selection */}
      <div className="bg-slate border border-hairline rounded-lg p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-1">Select Provider</h3>
        <p className="text-[13px] text-fog font-body mb-4">Save your API key, then select a model</p>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
          {customProviders.filter((p) => p.id !== 'nim').map((p) => (
            <button
              key={p.id}
              onClick={() => setSelectedProvider(p.id)}
              className={`p-3 rounded-[6px] border transition-colors text-left ${
                selectedProviderId === p.id
                  ? 'border-brass bg-brass/10'
                  : 'border-hairline hover:bg-slateRaised'
              }`}
            >
              <span className="text-[13px] font-medium text-ivory font-body block">{p.name}</span>
              <span className="text-[11px] text-ash font-body">
                {p.models.length > 0 ? `${p.models.length} models` : p.id === 'custom' ? 'Any model' : 'Enter key'}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Provider Config */}
      {currentProvider && currentProvider.id !== 'nim' && (
        <div className="bg-slate border border-hairline rounded-lg p-5 mb-5">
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
                  className="flex-1 bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass focus:outline-none"
                />
                <button
                  onClick={handleFetchRemoteModels}
                  disabled={fetchingModels || !customBaseUrl.trim()}
                  className="btn-brass px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40"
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
                    className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass focus:outline-none pr-10"
                  />
                  <button type="button" onClick={() => toggleKeyVisibility(currentProvider.id)} className="absolute right-3 top-1/2 -translate-y-1/2 text-fog hover:text-ivory">
                    <span className="material-symbols-outlined text-[18px]">{showKey[currentProvider.id] ? 'visibility_off' : 'visibility'}</span>
                  </button>
                </div>
                <button
                  onClick={() => handleSaveKey(currentProvider.id)}
                  disabled={!keyInputs[currentProvider.id]?.trim() || keyStatus[currentProvider.id] === 'saving'}
                  className="btn-brass px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40"
                >
                  {keyStatus[currentProvider.id] === 'valid' ? 'Saved' : 'Save'}
                </button>
              </div>
              {fetchError && <p className="text-[12px] text-loss mt-1.5 font-body">{fetchError}</p>}
              {fetchSuccess && <p className="text-[12px] text-gain mt-1.5 font-body">{fetchSuccess}</p>}
            </div>
          )}

          {currentProvider.models.length > 0 && (
            <div className="mb-4">
              <label className="block text-[13px] text-fog font-body mb-1.5">Select Model</label>
              <select
                value={currentProvider.models.includes(selectedModel) ? selectedModel : ''}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-body focus:border-brass focus:outline-none"
              >
                {!currentProvider.models.includes(selectedModel) && <option value="" disabled>Select a model...</option>}
                {currentProvider.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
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
                className="flex-1 bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass focus:outline-none"
              />
              <button onClick={handleAddCustomModel} disabled={!customModelInput.trim()} className="btn-brass px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium disabled:opacity-40">
                Add
              </button>
            </div>
          </div>

          {selectedModel && (
            <div className="p-3 bg-ink rounded-[6px] border border-hairline flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-brass text-[18px]">smart_toy</span>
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

      {/* Data Management */}
      <div className="bg-slate border border-hairline rounded-lg p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Data Management</h3>
        <div className="space-y-2">
          <div className="flex items-center justify-between p-3 bg-ink rounded-[6px] border border-hairline">
            <div>
              <p className="text-[13px] text-ivory font-body">Export History</p>
              <p className="text-[11px] text-ash font-body">Download your conversation history</p>
            </div>
            <button className="px-3 py-1.5 rounded-[6px] border border-hairline text-fog hover:text-ivory text-[12px] font-body">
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
      <div className="bg-slate border border-hairline rounded-lg p-5 mb-5">
        <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Account</h3>
        <div className="flex bg-ink rounded-[6px] p-0.5 border border-hairline mb-4">
          <button
            onClick={() => { setAccountTab('profile'); setAccountMessage(''); setAccountError('') }}
            className={`flex-1 py-2 text-[12px] font-medium rounded-[5px] font-body transition-colors ${accountTab === 'profile' ? 'bg-primary text-white' : 'text-fog hover:text-ivory'}`}
          >
            Profile
          </button>
          <button
            onClick={() => { setAccountTab('password'); setAccountMessage(''); setAccountError('') }}
            className={`flex-1 py-2 text-[12px] font-medium rounded-[5px] font-body transition-colors ${accountTab === 'password' ? 'bg-primary text-white' : 'text-fog hover:text-ivory'}`}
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
                <input type="text" value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} className="flex-1 bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-body focus:border-brass focus:outline-none" />
                <button
                  onClick={async () => {
                    setAccountMessage(''); setAccountError('')
                    const result = await updateDisplayNameAction(newDisplayName)
                    if (result.success) setAccountMessage('Display name updated')
                    else setAccountError(result.error || 'Failed to update')
                  }}
                  className="btn-brass px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium"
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
              <input type="password" value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} placeholder="Enter current password" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass focus:outline-none" />
            </div>
            <div>
              <label className="block text-[13px] text-fog font-body mb-1.5">New Password</label>
              <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Enter new password" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass focus:outline-none" />
            </div>
            <div>
              <label className="block text-[13px] text-fog font-body mb-1.5">Confirm New Password</label>
              <input type="password" value={confirmNewPassword} onChange={(e) => setConfirmNewPassword(e.target.value)} placeholder="Confirm new password" className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-mono focus:border-brass focus:outline-none" />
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
              className="btn-brass px-4 py-2.5 rounded-[6px] text-[13px] font-body font-medium w-full"
            >
              Change Password
            </button>
          </div>
        )}
      </div>

      {/* Disclaimer */}
      <div className="bg-slate border border-hairline rounded-lg p-5 mb-5">
        <p className="text-[11px] text-ash font-body leading-relaxed">
          <strong className="text-fog">Disclaimer:</strong> This application provides informational content only and should not be considered licensed financial advice. Always consult with a qualified financial advisor before making investment decisions.
        </p>
      </div>
    </div>
  )
}
