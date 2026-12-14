import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { AssistantEvent } from '../shared/assistant'
import { IPC, type SongSnapshot } from '../shared/ipc'
import { demoSong } from '../shared/song/demo'
import { Assistant } from './ai/assistant'
import { clearKey, hasKey, loadKey, saveKey } from './ai/key'
import { AUDIO_FILTERS, writeAudio } from './export/audio'
import { songToMidi } from './export/midi'
import { connectToClaudeDesktop, isConnectedToClaudeDesktop } from './mcp/connect'
import { McpBridge } from './mcp/server'
import { installApplicationMenu, popupMenu, type MenuActions, type MenuName } from './menu'
import { ProjectManager } from './project'
import { runSmokeTest } from './smoke'
import { SongStore } from './song/store'
import { executeTool } from './tools/registry'

const store = new SongStore(demoSong())
const assistant = new Assistant(store, loadKey)
const mcp = new McpBridge(store)
const project = new ProjectManager(store)

/**
 * The scheme the built renderer is served from.
 *
 * Not `file://`, and this is load-bearing rather than tidiness. A `file://` document
 * has an opaque origin, and two things the app depends on refuse to work there:
 *
 *   - **Blob-URL Web Workers fail to construct.** Tone.js drives its note scheduler
 *     from one, and when it cannot start, no scheduled event is ever dispatched — while
 *     `Transport.ticks`, which is derived from the audio clock instead, keeps advancing.
 *     The result is a playhead sweeping across a silent arrangement, with no error.
 *   - **`getUserMedia` requires a secure context**, so microphone recording is
 *     unavailable.
 *
 * Registering a standard, secure scheme fixes both at the root, and costs one handler.
 */
const APP_SCHEME = 'dreamstudio'

/**
 * Stop Chromium slowing this renderer down when it decides nobody is watching.
 *
 * `backgroundThrottling: false` on the window covers one of three separate mechanisms.
 * The process can still be de-prioritised as a whole, and a window judged occluded —
 * merely covered by another app — has its timers clamped regardless of the window
 * setting. Tone's note scheduler is a timer, so any of the three makes playback drag
 * and stutter without a single error anywhere.
 *
 * These must be set before the app is ready, which is why they sit at module scope.
 */
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
])

/** Serve the built renderer, refusing anything that climbs out of its directory. */
function serveRenderer(): void {
  const root = join(__dirname, '../renderer')

  protocol.handle(APP_SCHEME, async (request) => {
    const { pathname } = new URL(request.url)
    const relative = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'
    const target = join(root, relative)

    // `join` collapses `..`, so comparing against the root afterwards is what actually
    // stops a crafted URL reading arbitrary files off disk.
    if (target !== root && !target.startsWith(root + sep)) {
      return new Response('Forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(target).toString())
  })
}

/** The window commands and dialogs belong to. */
function activeWindow(): BrowserWindow | null {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
}

function broadcastProjectState(): void {
  const state = project.state
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(IPC.projectStateChanged, state)
  }
}

const menuActions: MenuActions = {
  newProject: async () => {
    const window = activeWindow()
    if (window) await project.newProject(window)
    broadcastProjectState()
  },
  open: async () => {
    const window = activeWindow()
    if (!window) return
    const result = await project.open(window)
    if (result.error) await dialog.showMessageBox(window, { type: 'error', message: result.error })
    broadcastProjectState()
  },
  save: async () => {
    const window = activeWindow()
    if (!window) return
    const result = await project.save(window)
    if (result.error) await dialog.showMessageBox(window, { type: 'error', message: result.error })
    broadcastProjectState()
  },
  saveAs: async () => {
    const window = activeWindow()
    if (!window) return
    const result = await project.saveAs(window)
    if (result.error) await dialog.showMessageBox(window, { type: 'error', message: result.error })
    broadcastProjectState()
  },
  exportMidi: async () => {
    const window = activeWindow()
    if (!window) return
    await exportMidi(window)
  },
  undo: () => store.undo(),
  redo: () => store.redo(),
  connectClaude: async () => {
    const window = activeWindow()
    if (!mcp.isRunning) await mcp.start()
    const result = await connectToClaudeDesktop(mcp.port ?? undefined)
    if (window) {
      await dialog.showMessageBox(window, {
        type: result.ok ? 'info' : 'error',
        message: result.message,
      })
    }
  },
}

async function exportMidi(
  window: BrowserWindow,
): Promise<{ ok: boolean; error?: string; path?: string }> {
  const result = await dialog.showSaveDialog(window, {
    title: 'Export MIDI',
    defaultPath: `${store.getSong().title || 'Untitled'}.mid`,
    filters: [{ name: 'MIDI', extensions: ['mid'] }],
  })
  if (result.canceled || !result.filePath) return { ok: false }

  try {
    await writeFile(result.filePath, songToMidi(store.getSong()))
    return { ok: true, path: result.filePath }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function snapshot(): SongSnapshot {
  return { song: store.getSong(), history: store.getHistory() }
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    // The app draws its own title bar, so the OS one is removed entirely.
    frame: false,
    // Matches --bg-deep so launch doesn't flash white.
    backgroundColor: '#212428',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      /**
       * Chromium throttles timers in a window it thinks nobody is looking at — once a
       * second, or not at all. Tone schedules every note from a timer on this thread,
       * so with throttling on, the moment the window is unfocused, occluded by another
       * app, or merely judged idle, the scheduler stops handing notes to the audio
       * clock and playback falls silent while the playhead keeps moving.
       *
       * Any app that makes sound has to turn this off. The cost is that a backgrounded
       * DreamStudio keeps its timers running; the alternative is a DAW that stops
       * playing when you look at something else.
       */
      backgroundThrottling: false,
    },
  })

  // Avoid showing an unpainted window.
  window.on('ready-to-show', () => window.show())

  installApplicationMenu(window, menuActions)

  // Closing with unsaved work asks first. The close is cancelled and re-issued once
  // the user has answered, because the prompt is asynchronous and `close` is not.
  let allowClose = false
  window.on('close', (event) => {
    if (allowClose) return
    event.preventDefault()

    void project.confirmDiscard(window).then((proceed) => {
      if (!proceed) return
      allowClose = true
      window.close()
    })
  })

  // The custom title bar has to render the right control, and the OS can maximise a
  // window without the renderer being involved (snapping, double-clicking the bar).
  const sendMaximized = (): void =>
    window.webContents.send(IPC.windowMaximizedChanged, window.isMaximized())
  window.on('maximize', sendMaximized)
  window.on('unmaximize', sendMaximized)

  // Anything that wants a new window is an external link; hand it to the real browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadURL(`${APP_SCHEME}://bundle/index.html`)
  }

  return window
}

function registerIpc(): void {
  ipcMain.handle(IPC.songGet, () => snapshot())
  ipcMain.handle(IPC.songUndo, () => store.undo())
  ipcMain.handle(IPC.songRedo, () => store.redo())
  ipcMain.handle(IPC.songRevertTo, (_event, entryId: string) => store.revertTo(entryId))

  // UI edits run through the same tools the assistant and MCP use, so there is one
  // validated mutation path rather than several that can drift.
  ipcMain.handle(IPC.songRunTool, (_event, name: string, input: unknown) =>
    executeTool(name, input, { store, source: 'user' }),
  )

  // The assistant streams progress back to whichever window asked, so a reply never
  // lands in a different window's panel.
  ipcMain.handle(IPC.aiSend, async (event, prompt: string) => {
    await assistant.send(prompt, (payload: AssistantEvent) => {
      if (!event.sender.isDestroyed()) event.sender.send(IPC.aiEvent, payload)
    })
  })

  ipcMain.handle(IPC.aiReset, () => assistant.reset())
  ipcMain.handle(IPC.aiHasKey, () => hasKey())
  ipcMain.handle(IPC.aiClearKey, () => clearKey())

  // Returns the failure as a string rather than throwing, so the renderer can show it
  // in the settings panel instead of catching an opaque IPC rejection.
  ipcMain.handle(IPC.aiSetKey, async (_event, key: string) => {
    try {
      await saveKey(key)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  })

  ipcMain.handle(IPC.projectState, () => project.state)
  ipcMain.handle(IPC.projectNew, () => menuActions.newProject())
  ipcMain.handle(IPC.projectOpen, () => menuActions.open())
  ipcMain.handle(IPC.projectSave, () => menuActions.save())
  ipcMain.handle(IPC.projectSaveAs, () => menuActions.saveAs())

  ipcMain.handle(IPC.exportMidi, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    return window ? exportMidi(window) : { ok: false }
  })

  // The renderer bounces the audio because Web Audio lives there; main only picks the
  // destination and writes it.
  ipcMain.handle(IPC.exportAudio, async (event, wav: Uint8Array) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return { ok: false }

    const result = await dialog.showSaveDialog(window, {
      title: 'Export audio',
      defaultPath: `${store.getSong().title || 'Untitled'}.wav`,
      filters: AUDIO_FILTERS,
    })
    if (result.canceled || !result.filePath) return { ok: false }

    const written = await writeAudio(result.filePath, Buffer.from(wav))
    return { ...written, path: result.filePath }
  })

  ipcMain.on(IPC.menuPopup, (event, name: MenuName, x: number, y: number) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window) popupMenu(window, menuActions, name, x, y)
  })

  // Any change to the document may make the project dirty.
  store.subscribe(() => broadcastProjectState())

  ipcMain.handle(IPC.mcpStatus, async () => ({
    running: mcp.isRunning,
    port: mcp.port,
    connected: await isConnectedToClaudeDesktop(),
  }))

  ipcMain.handle(IPC.mcpConnect, async () => {
    // Start the bridge before writing the config, so a user who restarts Claude
    // Desktop immediately finds something listening.
    if (!mcp.isRunning) await mcp.start()
    return connectToClaudeDesktop(mcp.port ?? undefined)
  })

  // Window controls are addressed to the sender's own window rather than a captured
  // reference, so they keep working once there is more than one window open.
  const senderWindow = (event: Electron.IpcMainEvent): BrowserWindow | null =>
    BrowserWindow.fromWebContents(event.sender)

  ipcMain.on(IPC.windowMinimize, (event) => senderWindow(event)?.minimize())
  ipcMain.on(IPC.windowClose, (event) => senderWindow(event)?.close())
  ipcMain.on(IPC.windowToggleMaximize, (event) => {
    const window = senderWindow(event)
    if (!window) return
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })

  // The store is the authority; every window mirrors it.
  store.subscribe(() => {
    const current = snapshot()
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IPC.songChanged, current)
    }
  })
}

void app.whenReady().then(() => {
  serveRenderer()
  registerIpc()
  const window = createWindow()

  if (process.env['DREAMSTUDIO_SMOKE']) {
    void runSmokeTest(window)
    return
  }

  // The MCP bridge listens for as long as the app is open. A failure here is not
  // fatal — the app is fully usable without Claude Desktop attached.
  void mcp.start().catch((error: unknown) => {
    console.error('MCP bridge failed to start:', error)
  })

  // macOS keeps the app alive with no windows; recreate on dock click.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
