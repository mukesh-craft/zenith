import { app, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { getDb, closeDb } from './storage/db'
import { registerIpcHandlers } from './ipc/index'
import { storeProviderConfig } from './storage/secrets'
import { NIM_MODEL } from './providers/index'
import { PROVIDER_MODELS, PROVIDER_BASE_URLS, PROVIDER_NAMES } from '../shared/providerModels'
import { startAlertEngine } from './market/alerts'

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 768,
    show: false,
    autoHideMenuBar: true,
    title: 'Zenith Finance',
    backgroundColor: '#0b1326',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          is.dev
            ? "default-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:* ws://localhost:* data: file:; script-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:*; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com http://localhost:*; font-src 'self' data: https://fonts.gstatic.com http://localhost:*; connect-src 'self' http://localhost:* ws://localhost:* https: data:; img-src 'self' data: https: http://localhost:*; object-src 'none'; frame-src 'none'"
            : "default-src 'self' file: data:; script-src 'self' file: 'unsafe-inline'; style-src 'self' file: 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' file: data: https://fonts.gstatic.com; connect-src 'self' file: https:; img-src 'self' file: data: https:; object-src 'none'; frame-src 'none'"
        ]
      }
    })
  })

  mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    console.error(`[Zenith] Renderer failed to load: ${errorCode} ${errorDescription} url=${validatedURL}`)
  })

  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) console.error(`[Renderer] ${message} (${sourceId}:${line})`)
  })

  if (is.dev) mainWindow.webContents.openDevTools({ mode: 'detach' })

  mainWindow.on('ready-to-show', () => { mainWindow.show() })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      const url = new URL(details.url)
      if (['https:', 'http:'].includes(url.protocol)) {
        shell.openExternal(details.url)
      }
    } catch { }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function initializeDatabase(): void {
  getDb()
  console.log('[Zenith] Database initialized')

  const defaultProviders = [
    { id: 'nim', name: PROVIDER_NAMES.nim, baseUrl: PROVIDER_BASE_URLS.nim, models: PROVIDER_MODELS.nim, requiresApiKey: true },
    { id: 'openai', name: PROVIDER_NAMES.openai, baseUrl: PROVIDER_BASE_URLS.openai, models: PROVIDER_MODELS.openai, requiresApiKey: true },
    { id: 'anthropic', name: PROVIDER_NAMES.anthropic, baseUrl: PROVIDER_BASE_URLS.anthropic, models: PROVIDER_MODELS.anthropic, requiresApiKey: true },
    { id: 'google', name: PROVIDER_NAMES.google, baseUrl: PROVIDER_BASE_URLS.google, models: PROVIDER_MODELS.google, requiresApiKey: true },
    { id: 'groq', name: PROVIDER_NAMES.groq, baseUrl: PROVIDER_BASE_URLS.groq, models: PROVIDER_MODELS.groq, requiresApiKey: true },
    { id: 'openrouter', name: PROVIDER_NAMES.openrouter, baseUrl: PROVIDER_BASE_URLS.openrouter, models: PROVIDER_MODELS.openrouter, requiresApiKey: true },
    { id: 'mistral', name: PROVIDER_NAMES.mistral, baseUrl: PROVIDER_BASE_URLS.mistral, models: PROVIDER_MODELS.mistral, requiresApiKey: true },
    { id: 'deepseek', name: PROVIDER_NAMES.deepseek, baseUrl: PROVIDER_BASE_URLS.deepseek, models: PROVIDER_MODELS.deepseek, requiresApiKey: true },
    { id: 'cohere', name: PROVIDER_NAMES.cohere, baseUrl: PROVIDER_BASE_URLS.cohere, models: PROVIDER_MODELS.cohere, requiresApiKey: true },
    { id: 'ollama', name: PROVIDER_NAMES.ollama, baseUrl: PROVIDER_BASE_URLS.ollama, models: PROVIDER_MODELS.ollama, requiresApiKey: false },
    { id: 'lmstudio', name: PROVIDER_NAMES.lmstudio, baseUrl: PROVIDER_BASE_URLS.lmstudio, models: PROVIDER_MODELS.lmstudio, requiresApiKey: false },
    { id: 'custom', name: PROVIDER_NAMES.custom, baseUrl: PROVIDER_BASE_URLS.custom, models: PROVIDER_MODELS.custom, requiresApiKey: true },
  ]

  for (const p of defaultProviders) {
    storeProviderConfig(p.id, p.name, p.baseUrl, p.models, p.requiresApiKey)
  }

  console.log('[Zenith] Provider configs seeded')
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.zenith.finance')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  initializeDatabase()
  registerIpcHandlers()
  console.log('[Zenith] IPC handlers registered')

  try {
    startAlertEngine()
  } catch (e) {
    console.error('[Zenith] alert engine failed to start', e)
  }

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  closeDb()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
