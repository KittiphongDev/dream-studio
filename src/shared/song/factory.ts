import {
  SCHEMA_VERSION,
  type AudioAsset,
  type AudioClip,
  type AudioTrack,
  type MidiClip,
  type MidiTrack,
  type Note,
  type Pattern,
  type Section,
  type Song,
  type Track,
  type TrackRole,
} from './schema'
import { DEFAULT_TIME_SIGNATURE, type TimeSignature, ticksPerBar } from './time'

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

/**
 * Short prefixed ids — `trk_8f2k1a9c`. The prefix costs a few characters and buys a
 * lot: an id is self-describing in AI context and in error messages, so a pattern id
 * handed where a track id belongs is obvious rather than mysterious.
 */
export function createId(prefix: 'sng' | 'trk' | 'clp' | 'pat' | 'sec' | 'ast'): string {
  let suffix = ''
  for (let i = 0; i < 8; i += 1) {
    suffix += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)]
  }
  return `${prefix}_${suffix}`
}

/** Sensible starting instrument for each role, so a newly added track makes sound
 *  immediately instead of needing a second configuration step. `vocal` is absent on
 *  purpose: it is an audio role, and audio tracks have no instrument. */
const DEFAULT_PRESET: Partial<Record<TrackRole, string>> = {
  drums: 'drum-kit',
  bass: 'analog-bass',
  chords: 'rhodes',
  lead: 'pluck-lead',
  pad: 'warm-pad',
  fx: 'noise-sweep',
}

export function createSong(init: Partial<Song> = {}): Song {
  const now = new Date().toISOString()
  return {
    version: SCHEMA_VERSION,
    id: createId('sng'),
    title: 'Untitled',
    tempo: 120,
    timeSignature: DEFAULT_TIME_SIGNATURE,
    key: { root: 0, scale: 'minor' },
    sections: [],
    patterns: [],
    lengthBars: 64,
    assets: [],
    tracks: [],
    master: { volume: 0, effects: [] },
    createdAt: now,
    updatedAt: now,
    ...init,
  }
}

export function createMidiTrack(
  init: Partial<MidiTrack> & { name: string; role: TrackRole },
): MidiTrack {
  return {
    id: createId('trk'),
    kind: 'midi',
    instrument: { preset: DEFAULT_PRESET[init.role] ?? 'warm-pad', params: {} },
    volume: -6,
    pan: 0,
    transpose: 0,
    mute: false,
    solo: false,
    color: 0,
    effects: [],
    clips: [],
    ...init,
  }
}

export function createAudioTrack(init: Partial<AudioTrack> & { name: string }): AudioTrack {
  return {
    id: createId('trk'),
    kind: 'audio',
    role: 'vocal',
    armed: false,
    tuning: { enabled: false, retuneSpeed: 0.6, strength: 0.85, key: null },
    volume: -6,
    pan: 0,
    transpose: 0,
    mute: false,
    solo: false,
    color: 0,
    effects: [],
    clips: [],
    ...init,
  }
}

export function isMidiTrack(track: Track): track is MidiTrack {
  return track.kind === 'midi'
}

export function isAudioTrack(track: Track): track is AudioTrack {
  return track.kind === 'audio'
}

export function createAudioAsset(
  init: Partial<AudioAsset> & { file: string; name: string; durationSeconds: number },
): AudioAsset {
  return { id: createId('ast'), sampleRate: 48000, channels: 2, ...init }
}

export function createPattern(
  init: Partial<Pattern> & { name: string; lengthTicks: number },
): Pattern {
  return { id: createId('pat'), notes: [], ...init }
}

export function createClip(
  init: Partial<MidiClip> & { startTick: number; lengthTicks: number },
): MidiClip {
  return { id: createId('clp'), transpose: 0, velocityScale: 1, ...init }
}

export function createAudioClip(
  init: Partial<AudioClip> & { assetId: string; startTick: number; lengthTicks: number },
): AudioClip {
  return {
    id: createId('clp'),
    offsetSeconds: 0,
    gain: 0,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    transpose: 0,
    ...init,
  }
}

export function createSection(
  init: Partial<Section> & { name: string; startTick: number; lengthTicks: number },
): Section {
  return { id: createId('sec'), ...init }
}

export function createNote(init: Partial<Note> & { start: number; pitch: number }): Note {
  return { duration: 480, velocity: 0.8, ...init }
}

// ---------------------------------------------------------------------------
// Derived values
// ---------------------------------------------------------------------------

/** Notes a clip actually plays, with its transpose and velocity scaling applied and
 *  its pattern resolved. The single place that understands clip-to-pattern indirection,
 *  used by the audio engine, MIDI export and the piano roll alike. */
export function resolveClipNotes(clip: MidiClip, patterns: readonly Pattern[]): Note[] {
  const source = clip.notes ?? patterns.find((p) => p.id === clip.patternId)?.notes ?? []

  const notes: Note[] = []
  for (const note of source) {
    // A pattern can be longer than the clip placing it; anything past the clip's
    // edge is simply not played, which is what every DAW does on a trimmed clip.
    if (note.start >= clip.lengthTicks) continue

    const pitch = note.pitch + clip.transpose
    if (pitch < 0 || pitch > 127) continue

    notes.push({
      start: note.start,
      duration: Math.min(note.duration, clip.lengthTicks - note.start),
      pitch,
      velocity: Math.max(0, Math.min(1, note.velocity * clip.velocityScale)),
    })
  }
  return notes
}

/** Length of the song in ticks, defined by the last thing that happens in it. */
export function songLengthTicks(song: Song): number {
  let end = 0
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      end = Math.max(end, clip.startTick + clip.lengthTicks)
    }
  }
  for (const section of song.sections) {
    end = Math.max(end, section.startTick + section.lengthTicks)
  }
  return end
}

/** Song length rounded up to a whole bar, which is what rulers and export ranges want. */
export function songLengthBars(song: Song, ts: TimeSignature = song.timeSignature): number {
  return Math.ceil(songLengthTicks(song) / ticksPerBar(ts))
}
