import React, { useState, useEffect } from 'react'
import { useChatStore } from '@/state/useChatStore'

export default function Login() {
  const { registerAction, loginAction, checkSessionAction } = useChatStore()
  const [isLogin, setIsLogin] = useState(true)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [rememberMe, setRememberMe] = useState(true)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [checkingSession, setCheckingSession] = useState(true)

  useEffect(() => {
    checkSessionAction()
      .catch(() => {})
      .finally(() => setCheckingSession(false))
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      if (isLogin) {
        const result = await loginAction(username, password, rememberMe)
        if (!result.success) setError(result.error || 'Login failed')
      } else {
        if (password !== confirmPassword) { setError('Passwords do not match'); setLoading(false); return }
        if (displayName.length < 1) { setError('Display name is required'); setLoading(false); return }
        const result = await registerAction(username, password, displayName)
        if (!result.success) setError(result.error || 'Registration failed')
      }
    } catch (err: any) {
      setError(err.message || 'An error occurred')
    } finally {
      setLoading(false)
    }
  }

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-ink flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-2 border-brass/30 border-t-brass rounded-full animate-spin" />
          <span className="text-[13px] text-fog font-body">Loading...</span>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-ink flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {/* Logo */}
        <div className="text-center mb-8">
          <img src="/logo.png" alt="Zenith Finance" className="mx-auto mb-4 h-14 w-14 aspect-square drop-shadow-[0_10px_24px_rgba(0,0,0,0.45)]" />
          <h1 className="font-display text-[28px] font-semibold text-ivory">Zenith AI</h1>
          <p className="text-[13px] text-fog font-body mt-1">Finance Research Agent</p>
        </div>

        {/* Card */}
        <div className="bg-slate border border-hairline rounded-lg p-6">
          {/* Toggle */}
          <div className="mac-segmented mb-6 flex w-full" role="tablist" aria-label="Authentication mode">
            <button
              type="button"
              onClick={() => { setIsLogin(true); setError('') }}
              aria-pressed={isLogin}
              className="flex-1 py-[3px] text-[13px]"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setIsLogin(false); setError('') }}
              aria-pressed={!isLogin}
              className="flex-1 py-[3px] text-[13px]"
            >
              Create Account
            </button>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-[6px] bg-loss/10 border border-loss/20 text-loss text-[12px] font-body">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {!isLogin && (
              <div>
                <label className="block text-[12px] text-fog font-body mb-1.5">Display Name</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3 py-2.5 bg-ink border border-hairline rounded-[6px] text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass"
                  placeholder="How should we call you?"
                  required
                />
              </div>
            )}

            <div>
              <label className="block text-[12px] text-fog font-body mb-1.5">Username</label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full px-3 py-2.5 bg-ink border border-hairline rounded-[6px] text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass"
                placeholder="Enter username"
                required
                minLength={3}
                autoComplete="username"
              />
            </div>

            <div>
              <label className="block text-[12px] text-fog font-body mb-1.5">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2.5 pr-10 bg-ink border border-hairline rounded-[6px] text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass"
                  placeholder="Enter password"
                  required
                  minLength={4}
                  autoComplete={isLogin ? 'current-password' : 'new-password'}
                />
                <button type="button" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'} className="absolute right-3 top-1/2 -translate-y-1/2 text-fog hover:text-ivory">
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">{showPassword ? 'visibility_off' : 'visibility'}</span>
                </button>
              </div>
            </div>

            {!isLogin && (
              <div>
                <label className="block text-[12px] text-fog font-body mb-1.5">Confirm Password</label>
                <div className="relative">
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full px-3 py-2.5 pr-10 bg-ink border border-hairline rounded-[6px] text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass"
                    placeholder="Confirm password"
                    required
                    minLength={4}
                    autoComplete="new-password"
                  />
                  <button type="button" onClick={() => setShowConfirmPassword(!showConfirmPassword)} aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'} className="absolute right-3 top-1/2 -translate-y-1/2 text-fog hover:text-ivory">
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">{showConfirmPassword ? 'visibility_off' : 'visibility'}</span>
                  </button>
                </div>
              </div>
            )}

            {isLogin && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-4 h-4 rounded border-hairline bg-ink accent-brass"
                />
                <span className="text-[12px] text-fog font-body">Remember me</span>
              </label>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 btn-brass rounded-[6px] text-[14px] font-body font-medium disabled:opacity-40"
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2">
                  <span className="w-4 h-4 border-2 border-ink/30 border-t-ink rounded-full animate-spin" />
                  {isLogin ? 'Signing in...' : 'Creating account...'}
                </span>
              ) : (
                isLogin ? 'Sign In' : 'Create Account'
              )}
            </button>
          </form>
        </div>

        <p className="text-center text-[11px] text-ash mt-6 font-body">
          Local authentication · Data stored on your device
        </p>
      </div>
    </div>
  )
}
