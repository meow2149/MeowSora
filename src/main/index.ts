import {
  app,
  autoUpdater as nativeUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  safeStorage,
  shell,
  Tray,
  utilityProcess,
} from 'electron'
import { join, delimiter } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tr, setLanguage } from '../shared/i18n'
import { validate } from '../shared/ipc'
import type { Event, Request, WorkerRequest, WorkerReply, WorkerMessage } from '../shared/ipc'
import type { Prefs } from '../shared/schema'
import updater from 'electron-updater'
import { DesktopUpdates } from './updates'

app.setName('MeowSora')

if (process.env.MEOWSORA_DATA) {
  app.setPath('userData', process.env.MEOWSORA_DATA)
} else if (!app.isPackaged) {
  app.setPath('userData', join(app.getPath('appData'), 'MeowSora Development'))
}

const base = app.getPath('userData')
const icons = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources', 'icons')
const mac = process.platform === 'darwin'
const userHome = app.getPath('home')

// Apps launched from Finder can inherit a shorter PATH than an interactive shell.
const workerEnv = mac
  ? {
      ...process.env,
      PATH: [
        process.env.PATH,
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(userHome, 'Library/pnpm'),
        join(userHome, '.local/bin'),
        join(userHome, '.volta/bin'),
      ]
        .filter(Boolean)
        .join(delimiter),
    }
  : process.env

const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL

let win: BrowserWindow
let worker: Electron.UtilityProcess
let tray: Tray

let prefs: Prefs | undefined
let systemLanguage = 'en'

let quitting = false
let workerState: 'starting' | 'ready' | 'stopped' = 'starting'

const stableBuild =
  app.isPackaged &&
  existsSync(join(process.resourcesPath, 'app-update.yml')) &&
  JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).releaseChannel === 'stable'

const updates = new DesktopUpdates(stableBuild ? updater.autoUpdater : undefined, (value) =>
  send({ kind: 'update', value }),
)

let installing = false

nativeUpdater.on('before-quit-for-update', () => {
  installing = true
})

const queue: WorkerRequest[] = []
const pending = new Map<string, (reply: WorkerReply) => void>()

const shutdownTimeoutMs = 3500

function send(event: Event) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('event', event)
  }
}

function show() {
  if (win && !win.isDestroyed()) {
    win.show()
    win.focus()
  }
}

async function external(target: string) {
  const url = new URL(target)

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw Error('Unsupported URL')
  }

  return shell.openExternal(url.href)
}

function openInBrowser(target: string, failureMessage = 'Could not open the default browser.') {
  void external(target).catch(() => {
    send({ kind: 'alert', text: failureMessage })
  })
}

function dataKey() {
  if (process.env.MEOWSORA_TEST === '1' && process.env.MEOWSORA_DATA && !app.isPackaged) {
    return Buffer.alloc(32, 4).toString('base64')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw Error('MeowSora needs your system keychain. Unlock it and reopen the app.')
  }

  const path = join(base, 'vault.key')

  if (existsSync(path)) {
    return safeStorage.decryptString(readFileSync(path))
  }

  const key = randomBytes(32).toString('base64')

  writeFileSync(path, safeStorage.encryptString(key), { mode: 0o600, flag: 'wx' })

  return key
}

function applyPreferences(next: Prefs) {
  const old = prefs

  prefs = next

  if (old?.language !== prefs.language) {
    setLanguage(prefs.language, systemLanguage)
    installMenu()
  }

  nativeTheme.themeSource = prefs.theme

  if (app.isPackaged && old && old.launch !== prefs.launch) {
    app.setLoginItemSettings({ openAtLogin: prefs.launch })
  }
  if (prefs.updates && !old?.updates) {
    void updates.check()
  }
}

function handleWorkerMessage(message: WorkerMessage) {
  if ('id' in message) {
    pending.get(message.id)?.(message)
    pending.delete(message.id)

    return
  }

  if ('prefs' in message) {
    applyPreferences(message.prefs)

    if (message.ready) {
      workerState = 'ready'

      // Replay requests in arrival order once the worker has opened the store and unlocked the vault.
      for (const request of queue.splice(0)) {
        worker.postMessage(request)
      }

      send({ kind: 'change' })
    }

    return
  }

  if ('notification' in message) {
    if (!win.isFocused() && Notification.isSupported()) {
      const { title, body } = message.notification

      new Notification({ title, body: tr(body) }).show()
    }

    return
  }

  if ('open' in message) {
    openInBrowser(message.open)

    return
  }

  const { event } = message

  if (event.kind === 'login' && event.value.url && !event.value.ask) {
    openInBrowser(event.value.url, 'Could not open the default browser. Use Open browser to retry.')
  }

  send(event)
}

function start(key: string) {
  worker = utilityProcess.fork(join(import.meta.dirname, 'worker.js'), [base], {
    serviceName: 'MeowSora Agents',
    env: {
      ...workerEnv,
      PI_CODING_AGENT_DIR: join(base, 'Pi'),
    },
  })

  worker.on('message', handleWorkerMessage)

  worker.on('exit', (code) => {
    workerState = 'stopped'

    for (const resolve of pending.values()) {
      resolve({ error: 'Agent service stopped. Please restart the app.' })
    }

    pending.clear()
    queue.length = 0

    if (!quitting) {
      send({
        kind: 'alert',
        text: 'Agent service interrupted. Reopen MeowSora to reconnect.',
      })
      console.error('Agent process exited', code)
    }
  })

  worker.postMessage({ init: key })
}

async function request(req: Request) {
  const { method, data } = req

  if (method === 'pick') {
    const properties: Record<typeof data, Electron.OpenDialogOptions['properties']> = {
      files: ['openFile', 'multiSelections'],
      photo: ['openFile'],
      folder: ['openDirectory'],
      skill: ['openDirectory'],
    }

    const selection = await dialog.showOpenDialog(win, {
      properties: properties[data],
      filters:
        data === 'photo'
          ? [
              {
                name: 'Image',
                extensions: ['png', 'jpg', 'jpeg', 'webp'],
              },
            ]
          : undefined,
    })

    if (data === 'photo' && selection.filePaths.length) {
      return [
        nativeImage.createFromPath(selection.filePaths[0]).resize({ width: 240, height: 240 }).toDataURL(),
      ]
    }

    return selection.filePaths
  }

  if (method === 'open') {
    const { target, action } = data

    if (action === 'url') {
      return external(target)
    }
    if (action === 'reveal') {
      return shell.showItemInFolder(target)
    }

    const error = await shell.openPath(target)

    if (error) {
      throw Error(error)
    }

    return
  }

  if (method === 'update') {
    if (data === 'check') {
      void updates.check()
    }
    if (data === 'install') {
      updates.install()
    }

    return updates.state
  }

  let path: string | undefined

  if (method === 'export') {
    path = (await dialog.showSaveDialog(win, { defaultPath: 'MeowSora.json' })).filePath
  }

  if (method === 'import') {
    path = (
      await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [
          {
            name: tr('MeowSora archive'),
            extensions: ['json'],
          },
        ],
      })
    ).filePaths[0]
  }

  const id = randomUUID()

  const result = await new Promise<WorkerReply>((resolve, reject) => {
    if (workerState === 'stopped' || quitting) {
      reject(Error('Agent service unavailable'))

      return
    }

    pending.set(id, resolve)

    const request = {
      ...req,
      id,
      path,
    }

    if (workerState === 'ready') {
      worker.postMessage(request)
    } else {
      queue.push(request)
    }
  })

  if ('error' in result) {
    throw Error(result.error)
  }

  return result.value
}

function shortcut(key: string) {
  show()
  send({ kind: 'shortcut', key })
}

function installMenu() {
  const settings = {
    label: tr('Settings…'),
    accelerator: 'CmdOrCtrl+,',
    click: () => shortcut('settings'),
  }

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: tr('Open MeowSora'), click: show },
      {
        label: tr('New Chat'),
        click: () => shortcut('chat'),
      },
      { type: 'separator' },
      { label: tr('Quit MeowSora'), role: 'quit' },
    ]),
  )

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(mac
        ? [
            {
              label: 'MeowSora',
              submenu: [
                {
                  label: tr('About MeowSora'),
                  role: 'about' as const,
                },
                settings,
                {
                  label: tr('Hide MeowSora'),
                  role: 'hide' as const,
                },
                {
                  label: tr('Quit MeowSora'),
                  role: 'quit' as const,
                },
              ],
            },
          ]
        : []),
      {
        label: tr('File'),
        submenu: [
          {
            label: tr('New Chat'),
            accelerator: 'CmdOrCtrl+N',
            click: () => shortcut('chat'),
          },
          {
            label: tr('New Bot'),
            accelerator: 'CmdOrCtrl+Shift+B',
            click: () => shortcut('bot'),
          },
          {
            label: tr('New Group'),
            accelerator: 'CmdOrCtrl+Shift+N',
            click: () => shortcut('group'),
          },
          ...(mac ? [] : [settings]),
          { label: tr('Close'), role: 'close' },
        ],
      },
      {
        label: tr('Edit'),
        submenu: [
          { role: 'undo', label: tr('Undo') },
          { role: 'redo', label: tr('Redo') },
          { type: 'separator' },
          { role: 'cut', label: tr('Cut') },
          { role: 'copy', label: tr('Copy') },
          { role: 'paste', label: tr('Paste') },
          { role: 'selectAll', label: tr('Select All') },
        ],
      },
      {
        label: tr('View'),
        submenu: [
          {
            label: tr('Back'),
            accelerator: mac ? 'Cmd+[' : 'Alt+Left',
            click: () => shortcut('back'),
          },
          {
            label: tr('Forward'),
            accelerator: mac ? 'Cmd+]' : 'Alt+Right',
            click: () => shortcut('forward'),
          },
          {
            label: tr('Search'),
            accelerator: 'CmdOrCtrl+K',
            click: () => shortcut('search'),
          },
          {
            label: tr('Toggle Sidebar'),
            accelerator: 'CmdOrCtrl+\\',
            click: () => shortcut('sidebar'),
          },
          { label: tr('Zoom In'), role: 'zoomIn' },
          { label: tr('Zoom Out'), role: 'zoomOut' },
          { label: tr('Actual Size'), role: 'resetZoom' },
          {
            label: tr('Toggle Full Screen'),
            role: 'togglefullscreen',
          },
        ],
      },
      {
        label: tr('Window'),
        submenu: [
          { role: 'minimize', label: tr('Minimize') },
          { role: 'zoom', label: tr('Zoom') },
          ...(mac
            ? [
                {
                  role: 'front' as const,
                  label: tr('Bring All to Front'),
                },
              ]
            : []),
        ],
      },
    ]),
  )
}

async function launch() {
  systemLanguage =
    (process.env.MEOWSORA_TEST === '1' && process.env.MEOWSORA_TEST_LOCALE) ||
    app.getPreferredSystemLanguages()[0] ||
    app.getLocale()
  setLanguage('system', systemLanguage)
  mkdirSync(base, { recursive: true })

  const key = dataKey()
  const icon = join(icons, mac ? 'trayTemplate.png' : 'windows.ico')

  // Packaged macOS apps use the icon catalog in Contents/Resources.
  if (mac && !app.isPackaged) {
    app.dock?.setIcon(join(icons, 'app-icon.png'))
  }

  win = new BrowserWindow({
    width: 1210,
    height: 806,
    minWidth: 780,
    minHeight: 560,
    show: false,
    title: 'MeowSora',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#e9e9e9',
    autoHideMenuBar: true,
    ...(mac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 12, y: 13 },
        }
      : { icon }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: ['--app-version=' + app.getVersion(), '--system-language=' + systemLanguage],
    },
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) {
      openInBrowser(url)
    }

    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (e) => e.preventDefault())

  // The session is shared. Only the app's main frame may write to the clipboard.
  function allowPermission(sender: Electron.WebContents | null, permission: string, isMainFrame: boolean) {
    return sender === win.webContents && isMainFrame && permission === 'clipboard-sanitized-write'
  }

  const { session } = win.webContents

  session.setPermissionCheckHandler((sender, permission, _origin, details) =>
    allowPermission(sender, permission, details.isMainFrame),
  )
  session.setPermissionRequestHandler((sender, permission, respond, details) => {
    respond(allowPermission(sender, permission, details.isMainFrame))
  })

  win.webContents.on('context-menu', (_e, params) => {
    if (params.isEditable || params.selectionText) {
      Menu.buildFromTemplate([
        { label: tr('Cut'), role: 'cut' },
        { label: tr('Copy'), role: 'copy' },
        { label: tr('Paste'), role: 'paste' },
        { label: tr('Select All'), role: 'selectAll' },
      ]).popup({ window: win })
    }
  })

  ipcMain.handle('request', async (event, method, value) => {
    try {
      if (event.senderFrame !== win.webContents.mainFrame || event.sender !== win.webContents) {
        throw Error('Invalid sender')
      }

      return { value: await request(validate(method, value)) }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })

  win.once('ready-to-show', show)

  win.on('close', (ev) => {
    if (!quitting && !installing && prefs?.background) {
      ev.preventDefault()
      win.hide()
    }
  })

  win.on('closed', () => {
    if (!quitting) {
      app.quit()
    }
  })
  // Electron recognizes the Template suffix and loads the adjacent @2x image on macOS.
  tray = new Tray(icon)
  tray.setToolTip('MeowSora')
  tray.on('click', show)
  installMenu()
  start(key)

  if (dev) {
    await win.loadURL(dev)
  } else {
    await win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', show)
  app.on('activate', show)

  app.on('before-quit', (event) => {
    if (quitting || workerState !== 'ready') {
      quitting = true

      return
    }

    // Let the worker save interrupted tasks before quitting. The second quit event can proceed.
    event.preventDefault()
    quitting = true

    const timeout = setTimeout(() => {
      worker.kill()
      app.quit()
    }, shutdownTimeoutMs)

    worker.once('exit', () => {
      clearTimeout(timeout)
      app.quit()
    })
    worker.postMessage({ shutdown: true })
  })

  void app
    .whenReady()
    .then(launch)
    .catch((e) => {
      console.error(e)
      dialog.showErrorBox('MeowSora', e.message)
      app.quit()
    })
}
