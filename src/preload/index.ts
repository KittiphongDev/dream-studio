import { contextBridge, ipcRenderer } from 'electron'

import type { AssistantEvent } from '../shared/assistant'
import {
  IPC,
  type DreamStudioApi,
  type ProjectState,
  type RendererCommand,
  type SongSnapshot,
} from '../shared/ipc'

/**
 * The only channel between renderer and main. Context isolation is on and node
 * integration is off, so the renderer gets exactly this surface and nothing else —
 * no `require`, no filesystem, no ambient Electron.
 */
const api: DreamStudioApi = {
  platform: 'desktop',
  song: {
    get: () => ipcRenderer.invoke(IPC.songGet),
    undo: () => ipcRenderer.invoke(IPC.songUndo),
    redo: () => ipcRenderer.invoke(IPC.songRedo),
    revertTo: (entryId) => ipcRenderer.invoke(IPC.songRevertTo, entryId),
    runTool: (name, input) => ipcRenderer.invoke(IPC.songRunTool, name, input),
    onChange: (listener) => {
      // The IpcRendererEvent is deliberately not forwarded — the renderer has no use
      // for it and passing it on would leak main-process internals across the bridge.
      const handler = (_event: unknown, snapshot: SongSnapshot): void => listener(snapshot)
      ipcRenderer.on(IPC.songChanged, handler)
      return () => ipcRenderer.off(IPC.songChanged, handler)
    },
  },
  assistant: {
    send: (prompt) => ipcRenderer.invoke(IPC.aiSend, prompt),
    reset: () => ipcRenderer.invoke(IPC.aiReset),
    hasKey: () => ipcRenderer.invoke(IPC.aiHasKey),
    setKey: (key) => ipcRenderer.invoke(IPC.aiSetKey, key),
    clearKey: () => ipcRenderer.invoke(IPC.aiClearKey),
    onEvent: (listener) => {
      const handler = (_event: unknown, payload: AssistantEvent): void => listener(payload)
      ipcRenderer.on(IPC.aiEvent, handler)
      return () => ipcRenderer.off(IPC.aiEvent, handler)
    },
  },
  project: {
    state: () => ipcRenderer.invoke(IPC.projectState),
    onStateChange: (listener) => {
      const handler = (_event: unknown, state: ProjectState): void => listener(state)
      ipcRenderer.on(IPC.projectStateChanged, handler)
      return () => ipcRenderer.off(IPC.projectStateChanged, handler)
    },
    newProject: () => ipcRenderer.invoke(IPC.projectNew),
    open: () => ipcRenderer.invoke(IPC.projectOpen),
    save: () => ipcRenderer.invoke(IPC.projectSave),
    saveAs: () => ipcRenderer.invoke(IPC.projectSaveAs),
    exportMidi: () => ipcRenderer.invoke(IPC.exportMidi),
    exportAudio: (wav) => ipcRenderer.invoke(IPC.exportAudio, wav),
  },
  onCommand: (listener) => {
    const handler = (_event: unknown, command: RendererCommand): void => listener(command)
    ipcRenderer.on(IPC.rendererCommand, handler)
    return () => ipcRenderer.off(IPC.rendererCommand, handler)
  },
  popupMenu: (menu, x, y) => ipcRenderer.send(IPC.menuPopup, menu, x, y),
  mcp: {
    status: () => ipcRenderer.invoke(IPC.mcpStatus),
    connect: () => ipcRenderer.invoke(IPC.mcpConnect),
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
