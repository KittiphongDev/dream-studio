import type { HistoryEntry } from './history'
import type { Song } from './song'

/** Channel names, in one place so main and preload can never disagree about them. */
export const IPC = {
  songGet: 'song:get',
  songUndo: 'song:undo',
  songRedo: 'song:redo',
  songRevertTo: 'song:revert-to',
  /** main -> renderer, whenever the document changes for any reason. */
  songChanged: 'song:changed',

  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggle-maximize',
  windowClose: 'window:close',
  /** main -> renderer, so the title bar can swap the restore/maximise control. */
  windowMaximizedChanged: 'window:maximized-changed',
} as const

/** The document and its history travel together: the renderer needs both to render
 *  the arrangement and the activity feed from a single consistent state. */
export interface SongSnapshot {
  song: Song
  history: HistoryEntry[]
}

/** The surface the preload bridge exposes on `window.dreamstudio`. */
export interface DreamStudioApi {
  song: {
    get(): Promise<SongSnapshot>
    undo(): Promise<HistoryEntry | null>
    redo(): Promise<HistoryEntry | null>
    /** Rewind to just before this history entry, discarding it and everything after. */
    revertTo(entryId: string): Promise<boolean>
    /** Returns an unsubscribe function. */
    onChange(listener: (snapshot: SongSnapshot) => void): () => void
  }
  /** The window is frameless, so its controls are the renderer's responsibility. */
  window: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    onMaximizedChange(listener: (maximized: boolean) => void): () => void
  }
}
