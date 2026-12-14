import type { AssistantEvent } from '@shared/assistant'
import type {
  DreamStudioApi,
  ProjectState,
  RendererCommand,
  SongSnapshot,
} from '@shared/ipc'
import { createSong, songSchema, type Song } from '@shared/song'
import { isUntouchedDemo, webDemoSong } from '@shared/song/demo'

import { Assistant } from '../main/ai/assistant'
import { songToMidi } from '../main/export/midi'
import { SongStore } from '../main/song/store'
import { executeTool } from '../main/tools/registry'

/**
 * The browser build's stand-in for the Electron main process.
 *
 * The desktop app runs the song store, the tool registry and the assistant in the main
 * process and reaches them over IPC. None of those three touch Node or Electron, so here
 * they run in the page itself and this object exposes them through the same
 * `DreamStudioApi` the preload bridge provides. The renderer cannot tell the difference,
 * apart from `platform`.
 *
 * What changes is everything around the document: files become downloads and an
 * `<input type="file">`, the API key lives in localStorage, the work in progress is
 * autosaved to localStorage, and there is no MCP bridge or window to control.
 */

const SONG_KEY = 'dreamstudio.web.song'
const API_KEY = 'dreamstudio.web.anthropic-key'
const PROJECT_EXTENSION = 'dsong'

/** The menu a title-bar button asked for, picked up by `WebMenus`. */
export interface MenuRequest {
  menu: 'file' | 'edit' | 'track' | 'view'
  x: number
  y: number
}

type Listener<T> = (value: T) => void

function emitter<T>(): { on(listener: Listener<T>): () => void; emit(value: T): void } {
  const listeners = new Set<Listener<T>>()
  return {
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit(value) {
      for (const listener of listeners) listener(value)
    },
  }
}

function readStored<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function writeStored(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage full or blocked (private mode). Autosave is a convenience; the song is
    // still in memory and can be saved as a file.
  }
}

/**
 * The last session's song, or the demo without its bass line for a first visit.
 *
 * Earlier versions opened on the full demo, bass included, and autosaved it, so a
 * returning visitor who never touched it would keep getting the bass back. An
 * untouched copy of that old demo is swapped for the current one.
 */
function initialSong(): Song {
  const stored = readStored<unknown>(SONG_KEY)
  if (stored) {
    const parsed = songSchema.safeParse(stored)
    if (parsed.success && !isUntouchedDemo(parsed.data)) return parsed.data as Song
  }
  return webDemoSong()
}

function download(name: string, data: string | Uint8Array, type: string): void {
  // Copied so the Blob gets a plain ArrayBuffer-backed view, whatever backs `data`.
  const part = typeof data === 'string' ? data : new Uint8Array(data)
  const url = URL.createObjectURL(new Blob([part], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  // Revoked on the next turn so the browser has started the download first.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** Resolves with the chosen file, or null if the picker was dismissed. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

function fileTitle(song: Song): string {
  return (song.title || 'Untitled').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Untitled'
}

export function createWebApi(): {
  api: DreamStudioApi
  onMenu: (listener: Listener<MenuRequest>) => () => void
  runCommand: (command: RendererCommand) => void
} {
  const store = new SongStore(initialSong())
  const assistant = new Assistant(store, async () => readStored<string>(API_KEY))

  const songChanged = emitter<SongSnapshot>()
  const projectChanged = emitter<ProjectState>()
  const assistantEvents = emitter<AssistantEvent>()
  const commands = emitter<RendererCommand>()
  const menus = emitter<MenuRequest>()

  let fileName: string | null = null
  let savedRevision = store.revision

  const snapshot = (): SongSnapshot => ({ song: store.getSong(), history: store.getHistory() })

  const projectState = (): ProjectState => ({
    path: fileName,
    name: fileName ? fileName.replace(/\.[^.]+$/, '') : store.getSong().title || 'Untitled',
    dirty: store.revision !== savedRevision,
  })

  // Every change is pushed to the page, reflected in the title, and autosaved. The
  // autosave waits for a quiet moment so dragging a fader doesn't serialise the song
  // on every pointer move.
  let autosave: ReturnType<typeof setTimeout> | undefined
  store.subscribe(() => {
    songChanged.emit(snapshot())
    projectChanged.emit(projectState())
    clearTimeout(autosave)
    autosave = setTimeout(() => writeStored(SONG_KEY, store.getSong()), 400)
  })

  function confirmDiscard(): boolean {
    if (!projectState().dirty) return true
    // eslint-disable-next-line no-alert
    return confirm(`Discard unsaved changes to ${projectState().name}?`)
  }

  function markSaved(name: string): void {
    fileName = name
    savedRevision = store.revision
    projectChanged.emit(projectState())
  }

  async function saveAs(): Promise<{ ok: boolean; error?: string }> {
    const name = `${fileTitle(store.getSong())}.${PROJECT_EXTENSION}`
    download(name, `${JSON.stringify(store.getSong(), null, 2)}\n`, 'application/json')
    markSaved(name)
    return { ok: true }
  }

  const api: DreamStudioApi = {
    platform: 'web',

    song: {
      get: async () => snapshot(),
      undo: async () => store.undo(),
      redo: async () => store.redo(),
      revertTo: async (entryId) => store.revertTo(entryId),
      runTool: async (name, input) => executeTool(name, input, { store, source: 'user' }),
      onChange: songChanged.on,
    },

    assistant: {
      send: (prompt) => assistant.send(prompt, assistantEvents.emit),
      reset: async () => assistant.reset(),
      hasKey: async () => Boolean(readStored<string>(API_KEY)),
      setKey: async (key) => {
        const trimmed = key.trim()
        if (!trimmed.startsWith('sk-ant-')) return 'That does not look like an Anthropic API key.'
        writeStored(API_KEY, trimmed)
        return null
      },
      clearKey: async () => writeStored(API_KEY, null),
      onEvent: assistantEvents.on,
    },

    project: {
      state: async () => projectState(),
      onStateChange: projectChanged.on,
      newProject: async () => {
        if (!confirmDiscard()) return
        store.replace('New project', 'user', createSong())
        fileName = null
        savedRevision = store.revision
        projectChanged.emit(projectState())
      },
      open: async () => {
        if (!confirmDiscard()) return { ok: false }
        const file = await pickFile(`.${PROJECT_EXTENSION},application/json`)
        if (!file) return { ok: false }
        try {
          const song = songSchema.parse(JSON.parse(await file.text())) as Song
          store.replace(`Opened ${file.name}`, 'user', song)
          markSaved(file.name)
          return { ok: true }
        } catch (error) {
          return {
            ok: false,
            error: `Could not open ${file.name}: ${error instanceof Error ? error.message : String(error)}`,
          }
        }
      },
      // A browser cannot write back to a file it was given, so every save downloads.
      save: saveAs,
      saveAs,
      exportMidi: async () => {
        const name = `${fileTitle(store.getSong())}.mid`
        download(name, songToMidi(store.getSong()), 'audio/midi')
        return { ok: true, path: name }
      },
      exportAudio: async (wav) => {
        const name = `${fileTitle(store.getSong())}.wav`
        download(name, wav, 'audio/wav')
        return { ok: true, path: name }
      },
    },

    onCommand: commands.on,

    popupMenu: (menu, x, y) => menus.emit({ menu, x, y }),

    mcp: {
      status: async () => ({ running: false, port: null, connected: false }),
      connect: async () => ({
        ok: false,
        message: 'Connecting Claude Desktop over MCP needs the desktop app.',
      }),
    },

    window: {
      minimize: () => {},
      toggleMaximize: () => {},
      close: () => {},
      onMaximizedChange: () => () => {},
    },
  }

  return {
    api,
    onMenu: menus.on,
    // Menu items that need Web Audio are handed to the renderer, as the desktop menu does.
    runCommand: commands.emit,
  }
}

export type WebHost = ReturnType<typeof createWebApi>
