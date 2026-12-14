import type { AssistantEvent } from './assistant'
import type { HistoryEntry } from './history'
import type { Song } from './song'

/** Channel names, in one place so main and preload can never disagree about them. */
export const IPC = {
  songGet: 'song:get',
  songUndo: 'song:undo',
  songRedo: 'song:redo',
  songRevertTo: 'song:revert-to',
  /** Runs any tool as a user edit. One channel rather than one per operation: the
   *  tool layer is already the validated mutation surface, so wrapping each tool in
   *  its own bespoke channel would only add a second thing to keep in sync. */
  songRunTool: 'song:run-tool',
  /** main -> renderer, whenever the document changes for any reason. */
  songChanged: 'song:changed',

  aiSend: 'ai:send',
  aiReset: 'ai:reset',
  aiHasKey: 'ai:has-key',
  aiSetKey: 'ai:set-key',
  aiClearKey: 'ai:clear-key',
  /** main -> renderer, streaming the assistant's reply and its tool calls. */
  aiEvent: 'ai:event',

  projectNew: 'project:new',
  projectOpen: 'project:open',
  projectSave: 'project:save',
  projectSaveAs: 'project:save-as',
  projectState: 'project:state',
  /** main -> renderer, when the file or its dirty flag changes. */
  projectStateChanged: 'project:state-changed',

  exportMidi: 'export:midi',
  exportAudio: 'export:audio',

  menuPopup: 'menu:popup',
  /** main -> renderer, for commands only the renderer can carry out. */
  rendererCommand: 'renderer:command',

  mcpStatus: 'mcp:status',
  mcpConnect: 'mcp:connect',

  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggle-maximize',
  windowClose: 'window:close',
  /** main -> renderer, so the title bar can swap the restore/maximise control. */
  windowMaximizedChanged: 'window:maximized-changed',
} as const

export interface ProjectState {
  path: string | null
  name: string
  dirty: boolean
}

/** Things the native menu asks the renderer to do, because only it can. */
export type RendererCommand = 'export-audio' | 'play' | 'stop' | 'undo' | 'redo'

/** The document and its history travel together: the renderer needs both to render
 *  the arrangement and the activity feed from a single consistent state. */
export interface SongSnapshot {
  song: Song
  history: HistoryEntry[]
}

/** The surface the preload bridge exposes on `window.dreamstudio`. */
export interface DreamStudioApi {
  /** The desktop app, or the browser build where there is no window to control, no
   *  native menu and no MCP bridge. */
  platform: 'desktop' | 'web'
  song: {
    get(): Promise<SongSnapshot>
    undo(): Promise<HistoryEntry | null>
    redo(): Promise<HistoryEntry | null>
    /** Rewind to just before this history entry, discarding it and everything after. */
    revertTo(entryId: string): Promise<boolean>
    /** Edits from the UI go through the same validated tools the AI uses, so they are
     *  undoable and visible to the assistant. */
    runTool(name: string, input: unknown): Promise<{ ok: boolean; text: string }>
    /** Returns an unsubscribe function. */
    onChange(listener: (snapshot: SongSnapshot) => void): () => void
  }
  assistant: {
    /** Resolves when the assistant has finished; progress arrives via onEvent. */
    send(prompt: string): Promise<void>
    /** Forget the conversation. Does not touch the song. */
    reset(): Promise<void>
    hasKey(): Promise<boolean>
    /** Returns an error message, or null on success. */
    setKey(key: string): Promise<string | null>
    clearKey(): Promise<void>
    onEvent(listener: (event: AssistantEvent) => void): () => void
  }
  project: {
    state(): Promise<ProjectState>
    onStateChange(listener: (state: ProjectState) => void): () => void
    newProject(): Promise<void>
    open(): Promise<{ ok: boolean; error?: string }>
    save(): Promise<{ ok: boolean; error?: string }>
    saveAs(): Promise<{ ok: boolean; error?: string }>
    exportMidi(): Promise<{ ok: boolean; error?: string; path?: string }>
    /** Renderer bounces the audio, main writes and converts it. */
    exportAudio(wav: Uint8Array): Promise<{ ok: boolean; error?: string; path?: string }>
  }
  /** Commands only the renderer can carry out, dispatched from the native menu. */
  onCommand(listener: (command: RendererCommand) => void): () => void
  /** Opens a native menu under a title-bar button. */
  popupMenu(menu: 'file' | 'edit' | 'track' | 'view', x: number, y: number): void
  mcp: {
    status(): Promise<{ running: boolean; port: number | null; connected: boolean }>
    /** Registers the app with Claude Desktop. Returns a message to show the user. */
    connect(): Promise<{ ok: boolean; message: string }>
  }
  /** The window is frameless, so its controls are the renderer's responsibility. */
  window: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    onMaximizedChange(listener: (maximized: boolean) => void): () => void
  }
}
