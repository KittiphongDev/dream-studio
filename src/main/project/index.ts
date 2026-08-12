import { BrowserWindow, dialog } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'

import { createSong, songSchema, type Song } from '../../shared/song'
import type { SongStore } from '../song/store'

/**
 * Project files.
 *
 * A project is a single `.dsong` file — JSON, human-readable, diffable. The earlier
 * plan called for a project *folder* so recorded audio could live beside the document;
 * that is still where this goes, but a folder is a worse experience for a project that
 * currently contains no audio at all. When recording lands, takes go in a sibling
 * `<name>.assets/` directory, which keeps the format forward-compatible without making
 * today's users manage a folder for a single file.
 */

export const PROJECT_EXTENSION = 'dsong'

const FILTERS = [{ name: 'DreamStudio Project', extensions: [PROJECT_EXTENSION] }]

export interface ProjectState {
  path: string | null
  name: string
  dirty: boolean
}

export class ProjectManager {
  private path: string | null = null
  private savedRevision: number

  constructor(private readonly store: SongStore) {
    this.savedRevision = store.revision
  }

  get state(): ProjectState {
    return {
      path: this.path,
      name: this.path
        ? basename(this.path, extname(this.path))
        : this.store.getSong().title || 'Untitled',
      dirty: this.store.revision !== this.savedRevision,
    }
  }

  /**
   * Start again.
   *
   * Returns false when the user cancels at the unsaved-changes prompt, so the caller
   * knows not to proceed — silently discarding someone's work is the one failure this
   * class exists to prevent.
   */
  async newProject(window: BrowserWindow): Promise<boolean> {
    if (!(await this.confirmDiscard(window))) return false

    this.store.replace('New project', 'user', createSong())
    this.path = null
    this.savedRevision = this.store.revision
    return true
  }

  async open(window: BrowserWindow, path?: string): Promise<{ ok: boolean; error?: string }> {
    if (!(await this.confirmDiscard(window))) return { ok: false }

    let target = path
    if (!target) {
      const result = await dialog.showOpenDialog(window, {
        title: 'Open project',
        filters: FILTERS,
        properties: ['openFile'],
      })
      if (result.canceled || result.filePaths.length === 0) return { ok: false }
      target = result.filePaths[0]
    }

    try {
      const song = songSchema.parse(JSON.parse(await readFile(target, 'utf8'))) as Song
      this.store.replace(`Opened ${basename(target)}`, 'user', song)
      this.path = target
      this.savedRevision = this.store.revision
      return { ok: true }
    } catch (error) {
      // A malformed project is reported, never partially loaded — half a song is
      // harder to recover from than none.
      return {
        ok: false,
        error: `Could not open ${basename(target)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }
    }
  }

  async save(window: BrowserWindow): Promise<{ ok: boolean; error?: string }> {
    if (!this.path) return this.saveAs(window)
    return this.writeTo(this.path)
  }

  async saveAs(window: BrowserWindow): Promise<{ ok: boolean; error?: string }> {
    const suggested = `${this.store.getSong().title || 'Untitled'}.${PROJECT_EXTENSION}`

    const result = await dialog.showSaveDialog(window, {
      title: 'Save project',
      defaultPath: suggested,
      filters: FILTERS,
    })

    if (result.canceled || !result.filePath) return { ok: false }
    return this.writeTo(result.filePath)
  }

  private async writeTo(path: string): Promise<{ ok: boolean; error?: string }> {
    try {
      // Pretty-printed on purpose: a project is a text file people can read, diff and
      // put in version control, which a minified blob would not be.
      await writeFile(path, `${JSON.stringify(this.store.getSong(), null, 2)}\n`, 'utf8')
      this.path = path
      this.savedRevision = this.store.revision
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** True to proceed, false if the user chose to cancel. */
  async confirmDiscard(window: BrowserWindow): Promise<boolean> {
    if (!this.state.dirty) return true

    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      buttons: ['Save', "Don't save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: `Save changes to ${this.state.name}?`,
      detail: 'Your changes will be lost if you don’t save them.',
    })

    if (response === 2) return false
    if (response === 1) return true

    const saved = await this.save(window)
    return saved.ok
  }
}
