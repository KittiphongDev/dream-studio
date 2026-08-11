import { contextBridge, ipcRenderer } from 'electron'

import { IPC, type DreamStudioApi, type SongSnapshot } from '../shared/ipc'

/**
 * The only channel between renderer and main. Context isolation is on and node
 * integration is off, so the renderer gets exactly this surface and nothing else —
 * no `require`, no filesystem, no ambient Electron.
 */
const api: DreamStudioApi = {
  song: {
    get: () => ipcRenderer.invoke(IPC.songGet),
    undo: () => ipcRenderer.invoke(IPC.songUndo),
    redo: () => ipcRenderer.invoke(IPC.songRedo),
    revertTo: (entryId) => ipcRenderer.invoke(IPC.songRevertTo, entryId),
    onChange: (listener) => {
      // The IpcRendererEvent is deliberately not forwarded — the renderer has no use
      // for it and passing it on would leak main-process internals across the bridge.
      const handler = (_event: unknown, snapshot: SongSnapshot): void => listener(snapshot)
      ipcRenderer.on(IPC.songChanged, handler)
      return () => ipcRenderer.off(IPC.songChanged, handler)
    },
  },
  window: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    onMaximizedChange: (listener) => {
      const handler = (_event: unknown, maximized: boolean): void => listener(maximized)
      ipcRenderer.on(IPC.windowMaximizedChanged, handler)
      return () => ipcRenderer.off(IPC.windowMaximizedChanged, handler)
    },
  },
}

contextBridge.exposeInMainWorld('dreamstudio', api)
