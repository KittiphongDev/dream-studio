import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'

import { IPC, type SongSnapshot } from '../shared/ipc'
import { demoSong } from '../shared/song/demo'
import { runSmokeTest } from './smoke'
import { SongStore } from './song/store'

const store = new SongStore(demoSong())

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
    // Matches the app background so launch doesn't flash white.
    backgroundColor: '#0A0B0D',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  // Avoid showing an unpainted window.
  window.on('ready-to-show', () => window.show())

  // Anything that wants a new window is an external link; hand it to the real browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return window
}

function registerIpc(): void {
  ipcMain.handle(IPC.songGet, () => snapshot())
  ipcMain.handle(IPC.songUndo, () => store.undo())
  ipcMain.handle(IPC.songRedo, () => store.redo())
  ipcMain.handle(IPC.songRevertTo, (_event, entryId: string) => store.revertTo(entryId))

  // The store is the authority; every window mirrors it.
  store.subscribe(() => {
    const current = snapshot()
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IPC.songChanged, current)
    }
  })
}

void app.whenReady().then(() => {
  registerIpc()
  const window = createWindow()

  if (process.env['DREAMSTUDIO_SMOKE']) {
    void runSmokeTest(window)
    return
  }

  // macOS keeps the app alive with no windows; recreate on dock click.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
