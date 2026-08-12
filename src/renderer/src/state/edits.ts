import type { Effect, Note, Track, TrackRole } from '@shared/song'
import { midiToPitch } from '@shared/song'

/**
 * Typed wrappers over the tool layer.
 *
 * The renderer edits the song by calling tools, exactly as the assistant does. These
 * are thin — their whole job is to give component code names and argument types
 * instead of stringly-typed calls scattered through the views.
 *
 * Errors are surfaced rather than swallowed: a rejected edit means the user's action
 * did nothing, and silently doing nothing is the worst possible response to a drag.
 */

async function run(name: string, input: unknown): Promise<void> {
  const result = await window.dreamstudio.song.runTool(name, input)
  if (!result.ok) {
    console.error(`${name} failed:`, result.text)
    // eslint-disable-next-line no-alert
    alert(result.text)
  }
}

export const edits = {
  setTempo: (tempo: number) => run('set_song', { tempo }),

  setSong: (input: {
    title?: string
    tempo?: number
    key?: { root: string; scale: string }
    timeSignature?: [number, number]
    lengthBars?: number
  }) => run('set_song', input),

  renameTrack: (trackId: string, name: string) => run('update_track', { trackId, name }),

  addTrack: (name: string, role: TrackRole, preset?: string) =>
    run('add_track', { name, role, ...(preset ? { preset } : {}) }),

  removeTrack: (trackId: string) => run('remove_track', { trackId }),

  duplicateTrack: (trackId: string) => run('duplicate_track', { trackId }),

  pasteTrack: (track: Track) => run('paste_track', { track }),

  updateTrack: (input: {
    trackId: string
    name?: string
    preset?: string
    params?: Record<string, number>
    volume?: number
    pan?: number
    transpose?: number
    mute?: boolean
    solo?: boolean
    color?: number
  }) => run('update_track', input),

  reorderTrack: (trackId: string, toIndex: number) =>
    run('reorder_track', { trackId, toIndex }),

  setTrackEffects: (trackId: string, effects: readonly Effect[]) =>
    run('set_track_effects', { trackId, effects }),

  createClip: (trackId: string, startBar: number, lengthBars: number) =>
    run('create_clip', { trackId, startBar, lengthBars }),

  moveClip: (clipId: string, startBar?: number, trackId?: string) =>
    run('move_clip', { clipId, ...(startBar !== undefined ? { startBar } : {}), ...(trackId ? { trackId } : {}) }),

  resizeClip: (clipId: string, lengthBars: number) => run('resize_clip', { clipId, lengthBars }),

  duplicateClip: (clipId: string, startBar?: number) =>
    run('duplicate_clip', { clipId, ...(startBar !== undefined ? { startBar } : {}) }),

  deleteClip: (clipId: string) => run('delete_clip', { clipId }),

  updateClip: (input: { clipId: string; name?: string; level?: number; transpose?: number }) =>
    run('update_clip', input),

  /**
   * Replace a pattern's notes.
   *
   * Takes the document's internal shape and converts to the tool boundary's, so
   * callers can work in ticks and MIDI numbers like the rest of the renderer does.
   */
  setPatternNotes: (patternId: string, notes: readonly Note[]) =>
    run('set_pattern_notes', {
      patternId,
      notes: notes.map((note) => ({
        time: note.start,
        pitch: midiToPitch(note.pitch),
        duration: note.duration,
        velocity: note.velocity,
      })),
    }),
}
