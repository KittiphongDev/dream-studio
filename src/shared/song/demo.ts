import { createClip, createMidiTrack, createPattern, createSection, createSong } from './factory'
import type { Note, Song } from './schema'
import { pitchToMidi, ticksPerBar } from './time'

/**
 * An eight-bar lo-fi loop in F minor: i - VI - III - VII, at 88 BPM.
 *
 * This exists so the app has something real to render and play before any of the
 * authoring paths are built. It deliberately exercises the parts of the schema that
 * are easy to get wrong — pattern reuse across several clips, sections, per-track
 * effects, and an arrangement where not every track plays from bar one.
 */

const BAR = ticksPerBar([4, 4]) // 1920
const BEAT = BAR / 4 // 480
const EIGHTH = BEAT / 2 // 240

/** Terse note builder, so the musical content below stays readable as music. */
function n(start: number, pitch: string | number, duration: number, velocity = 0.8): Note {
  return { start, pitch: pitchToMidi(pitch), duration, velocity }
}

// General MIDI drum map, the convention every drum sampler and DAW expects.
const KICK = 36
const SNARE = 38
const HAT = 42

function drumNotes(): Note[] {
  const notes: Note[] = []

  // Eighth-note hats across both bars, alternating accents so the groove breathes
  // instead of sounding like a metronome.
  for (let tick = 0; tick < BAR * 2; tick += EIGHTH) {
    notes.push(n(tick, HAT, 60, tick % BEAT === 0 ? 0.5 : 0.32))
  }

  // Bar 1: straight backbeat.
  notes.push(n(0, KICK, 240, 0.95), n(BEAT * 1.5, KICK, 240, 0.7))
  notes.push(n(BEAT, SNARE, 240, 0.85), n(BEAT * 3, SNARE, 240, 0.85))

  // Bar 2: the kick pushes late for a little forward lean.
  notes.push(n(BAR, KICK, 240, 0.95), n(BAR + BEAT * 2.75, KICK, 240, 0.65))
  notes.push(n(BAR + BEAT, SNARE, 240, 0.85), n(BAR + BEAT * 3, SNARE, 240, 0.88))

  return notes.sort((a, b) => a.start - b.start)
}

function bassNotes(): Note[] {
  const roots = ['F1', 'Db1', 'Ab1', 'Eb1']
  return roots.flatMap((root, bar) => [
    n(bar * BAR, root, BEAT * 2, 0.9),
    // A short push before the bar line keeps the line moving.
    n(bar * BAR + BEAT * 2.5, root, EIGHTH, 0.7),
  ])
}

function chordNotes(): Note[] {
  // Fm7, Dbmaj7, Abmaj7, Eb7 — close voicings around middle C so they sit under the pad.
  const voicings = [
    ['F3', 'Ab3', 'C4', 'Eb4'],
    ['Db3', 'F3', 'Ab3', 'C4'],
    ['Ab3', 'C4', 'Eb4', 'G4'],
    ['Eb3', 'G3', 'Bb3', 'Db4'],
  ]
  return voicings.flatMap((voicing, bar) =>
    voicing.map((pitch) => n(bar * BAR + EIGHTH, pitch, BAR - EIGHTH * 2, 0.55)),
  )
}

function padNotes(): Note[] {
  return ['F4', 'Db4', 'Ab4', 'Eb4'].map((pitch, bar) => n(bar * BAR, pitch, BAR, 0.4))
}

export function demoSong(): Song {
  const drums = createPattern({ name: 'Boom bap', lengthTicks: BAR * 2, notes: drumNotes() })
  const bass = createPattern({ name: 'Root walk', lengthTicks: BAR * 4, notes: bassNotes() })
  const chords = createPattern({ name: 'Fm7 turnaround', lengthTicks: BAR * 4, notes: chordNotes() })
  const pad = createPattern({ name: 'Pad swell', lengthTicks: BAR * 4, notes: padNotes() })

  return createSong({
    title: 'Demo — Late Transmission',
    tempo: 88,
    key: { root: 5, scale: 'minor' }, // F minor
    sections: [
      createSection({ name: 'Intro', startTick: 0, lengthTicks: BAR * 4 }),
      createSection({ name: 'Groove', startTick: BAR * 4, lengthTicks: BAR * 4 }),
    ],
    patterns: [drums, bass, chords, pad],
    tracks: [
      createMidiTrack({
        name: 'Drums',
        role: 'drums',
        volume: -8,
        color: 0,
        // One two-bar pattern placed four times — the arrangement is 8 bars but the
        // document stores the notes once.
        clips: [0, 1, 2, 3].map((i) =>
          createClip({ startTick: i * BAR * 2, lengthTicks: BAR * 2, patternId: drums.id }),
        ),
      }),
      createMidiTrack({
        name: 'Bass',
        role: 'bass',
        volume: -6,
        color: 1,
        clips: [0, 1].map((i) =>
          createClip({ startTick: i * BAR * 4, lengthTicks: BAR * 4, patternId: bass.id }),
        ),
      }),
      createMidiTrack({
        name: 'Rhodes',
        role: 'chords',
        volume: -12,
        color: 2,
        effects: [{ type: 'reverb', wet: 0.25, decay: 2.4, preDelay: 0.02 }],
        clips: [0, 1].map((i) =>
          createClip({ startTick: i * BAR * 4, lengthTicks: BAR * 4, patternId: chords.id }),
        ),
      }),
      createMidiTrack({
        name: 'Pad',
        role: 'pad',
        volume: -18,
        color: 3,
        effects: [{ type: 'reverb', wet: 0.5, decay: 6, preDelay: 0.05 }],
        // Enters at the second section, so the arrangement actually develops.
        clips: [createClip({ startTick: BAR * 4, lengthTicks: BAR * 4, patternId: pad.id })],
      }),
    ],
  })
}

const ID_PATTERN = /^(sng|trk|clp|pat|sec|ast)_[a-z0-9]{8}$/

/**
 * The song with its random ids renamed in order of appearance, its timestamps dropped
 * and its keys sorted, so two copies of the same music compare equal as strings.
 */
function fingerprint(song: unknown): string {
  const ids = new Map<string, string>()
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string' && ID_PATTERN.test(value)) {
      if (!ids.has(value)) ids.set(value, `${value.slice(0, 3)}#${ids.size}`)
      return ids.get(value)
    }
    if (Array.isArray(value)) return value.map(walk)
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(value).sort()) {
        if (key === 'createdAt' || key === 'updatedAt') continue
        out[key] = walk((value as Record<string, unknown>)[key])
      }
      return out
    }
    return value
  }
  return JSON.stringify(walk(song))
}

/**
 * The demo the web build opens on: the same song without its bass line, so a visitor
 * starts from drums, Rhodes and pad and adds the low end themselves.
 */
export function webDemoSong(): Song {
  const song = demoSong()
  const tracks = song.tracks.filter((track) => track.role !== 'bass')
  const used = new Set(
    tracks.flatMap((track) =>
      track.kind === 'midi' ? track.clips.map((clip) => clip.patternId) : [],
    ),
  )
  return { ...song, tracks, patterns: song.patterns.filter((pattern) => used.has(pattern.id)) }
}

/**
 * True when `song` is the full demo exactly as `demoSong()` builds it, bass included,
 * with nothing changed. The web build used to open on that and autosave it, so a
 * visitor's browser can still hold an untouched copy; it is not their work, and the
 * web demo can replace it with `webDemoSong()`.
 */
export function isUntouchedDemo(song: unknown): boolean {
  return fingerprint(song) === fingerprint(demoSong())
}
