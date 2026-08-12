import type { CommitSource, HistoryEntry } from '../../shared/history'
import { createSong, songSchema, type Song } from '../../shared/song'

interface HistoryRecord extends HistoryEntry {
  /** The document as it stood immediately before this commit. */
  before: Song
  /** Identifies a continuous gesture, so its steps fold into one entry. See
   *  {@link SongStore.commit}. */
  coalesceKey?: string
  /** When the entry was written, as a monotonic clock reading. `at` is an ISO string
   *  for display and is the wrong thing to measure elapsed time with. */
  writtenAt: number
}

/**
 * How long a gesture may pause before its next step counts as a separate edit.
 *
 * Long enough to survive a stutter mid-drag, short enough that letting go of a fader
 * and grabbing it again reads as two changes — which is what an undo should step over.
 */
const COALESCE_WINDOW_MS = 700

/** Bounded so a long session can't grow memory without limit. Each snapshot is a few
 *  tens of KB, so this is a handful of megabytes at worst. */
const MAX_HISTORY = 200

export type SongListener = (song: Song, history: HistoryEntry[]) => void

/**
 * The authoritative song document.
 *
 * Every mutation — from the UI, the in-app AI, or an MCP client — goes through
 * {@link commit}. That gives one validation point, one undo stack, and one place that
 * notifies the renderer, so the AI and the human can never end up editing divergent
 * copies of the song.
 */
export class SongStore {
  private song: Song
  private undoStack: HistoryRecord[] = []
  private redoStack: HistoryRecord[] = []
  private listeners = new Set<SongListener>()
  private nextEntryId = 1
  private revisionCount = 0

  /** Bumped on every change. The project manager compares it against the revision it
   *  last wrote to know whether there are unsaved edits — cheaper and more reliable
   *  than diffing the document. */
  get revision(): number {
    return this.revisionCount
  }

  constructor(initial: Song = createSong()) {
    this.song = songSchema.parse(initial)
  }

  getSong(): Song {
    return this.song
  }

  /** Newest first — the order the activity feed reads in. */
  getHistory(): HistoryEntry[] {
    return this.undoStack.map(({ before: _before, ...entry }) => entry).reverse()
  }

  subscribe(listener: SongListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Apply a labelled change. The mutator receives a private copy it may edit freely;
   * the result is validated before it becomes the current song, so a malformed AI
   * edit is rejected at the door rather than reaching the audio engine.
   *
   * The label is user-facing: it appears in the activity feed and names the undo step.
   *
   * `coalesceKey` marks a commit as one step of a continuous gesture — dragging a
   * fader, turning a knob. Consecutive commits sharing a key fold into the *first*
   * entry rather than pushing new ones, so a drag is a single undo step instead of
   * fifty, and the history holds one snapshot of the document instead of fifty. Only
   * pass it for gestures whose intermediate values nobody would want to undo to.
   */
  commit(
    label: string,
    source: CommitSource,
    mutate: (draft: Song) => void,
    coalesceKey?: string,
  ): Song {
    const before = this.song
    const draft = structuredClone(before) as Song

    mutate(draft)
    draft.updatedAt = new Date().toISOString()

    // Throws on invalid input, leaving the store untouched.
    const next = songSchema.parse(draft)

    const now = Date.now()
    const previous = this.undoStack[this.undoStack.length - 1]
    const continues =
      coalesceKey !== undefined &&
      previous !== undefined &&
      previous.coalesceKey === coalesceKey &&
      previous.source === source &&
      now - previous.writtenAt < COALESCE_WINDOW_MS

    if (continues) {
      // Keep `before` — it is the state from the start of the gesture, which is where
      // undo should land — and only move the entry's clock forward.
      previous.at = next.updatedAt
      previous.writtenAt = now
    } else {
      this.undoStack.push({
        id: `h${this.nextEntryId++}`,
        label,
        source,
        at: next.updatedAt,
        before,
        coalesceKey,
        writtenAt: now,
      })
    }
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift()

    // Any new edit invalidates the redo branch, as in every editor.
    this.redoStack = []

    this.song = next
    this.emit()
    return next
  }

  /** Replace the document wholesale — opening a project, or `new_song`. */
  replace(label: string, source: CommitSource, song: Song): Song {
    return this.commit(label, source, (draft) => {
      Object.assign(draft, songSchema.parse(song))
    })
  }

  undo(): HistoryEntry | null {
    const record = this.undoStack.pop()
    if (!record) return null

    this.redoStack.push({ ...record, before: this.song })
    this.song = record.before
    this.emit()

    const { before: _before, ...entry } = record
    return entry
  }

  redo(): HistoryEntry | null {
    const record = this.redoStack.pop()
    if (!record) return null

    this.undoStack.push({ ...record, before: this.song })
    this.song = record.before
    this.emit()

    const { before: _before, ...entry } = record
    return entry
  }

  /**
   * Rewind to the state just before a given history entry, discarding it and
   * everything after it.
   *
   * This is what the activity feed's per-entry undo does. Genuinely surgical undo of
   * one edit buried under later ones would need every operation to have an inverse
   * that commutes with its successors — a large amount of machinery for a case where
   * "take me back to before the AI did that" is what people actually mean.
   */
  revertTo(entryId: string): boolean {
    const index = this.undoStack.findIndex((record) => record.id === entryId)
    if (index === -1) return false

    const target = this.undoStack[index]
    const discarded = this.undoStack.splice(index)

    // Reversed, so a subsequent redo replays them in the order they happened.
    for (const record of discarded.reverse()) {
      this.redoStack.push({ ...record, before: this.song })
    }

    this.song = target.before
    this.emit()
    return true
  }

  private emit(): void {
    this.revisionCount += 1
    const history = this.getHistory()
    for (const listener of this.listeners) listener(this.song, history)
  }
}
