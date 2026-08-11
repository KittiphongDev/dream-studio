/**
 * Musical time and pitch conversion.
 *
 * The song document stores time as integer ticks and pitch as MIDI note numbers.
 * Humans and language models think in bars, beats, note values and note names, so
 * every conversion between the two worlds lives here and nowhere else.
 */

/** Ticks per quarter note. 480 divides cleanly by 2, 3, 4, 5, 6 and 8, so triplets
 *  and quintuplets stay exact integers. */
export const PPQ = 480

/** Note values that can take the beat. Mirrors `timeSignatureSchema`; if the two ever
 *  drift apart the factory stops compiling, which is the point. */
export type NoteValue = 1 | 2 | 4 | 8 | 16 | 32

/** [beats per bar, note value that gets the beat] — e.g. [6, 8] is 6/8. */
export type TimeSignature = [number, NoteValue]

export const DEFAULT_TIME_SIGNATURE: TimeSignature = [4, 4]

export function ticksPerBeat(ts: TimeSignature): number {
  return (PPQ * 4) / ts[1]
}

export function ticksPerBar(ts: TimeSignature): number {
  return ticksPerBeat(ts) * ts[0]
}

// ---------------------------------------------------------------------------
// Bars and positions
// ---------------------------------------------------------------------------

/** Bar numbers are 1-based at the boundary (bar 1 is the start of the song),
 *  because that is how every DAW and every musician counts. */
export function barToTicks(bar: number, ts: TimeSignature): number {
  return Math.round((bar - 1) * ticksPerBar(ts))
}

export function ticksToBar(ticks: number, ts: TimeSignature): number {
  return ticks / ticksPerBar(ts) + 1
}

const POSITION_RE = /^(\d+)(?::(\d+))?(?::(\d+))?$/

/**
 * Parse a `bar:beat:tick` position into absolute ticks. Bar and beat are 1-based,
 * tick is a 0-based offset within the beat. Missing fields default to 1, so `"5"`,
 * `"5:1"` and `"5:1:0"` all mean the downbeat of bar 5.
 */
export function parsePosition(position: string | number, ts: TimeSignature): number {
  if (typeof position === 'number') return Math.round(position)

  const match = POSITION_RE.exec(position.trim())
  if (!match) {
    throw new Error(
      `Invalid position "${position}". Expected "bar", "bar:beat" or "bar:beat:tick" (e.g. "5:2:240").`,
    )
  }

  const bar = Number(match[1])
  const beat = match[2] === undefined ? 1 : Number(match[2])
  const tick = match[3] === undefined ? 0 : Number(match[3])

  if (bar < 1) throw new Error(`Invalid position "${position}": bars are 1-based.`)
  if (beat < 1) throw new Error(`Invalid position "${position}": beats are 1-based.`)

  return barToTicks(bar, ts) + (beat - 1) * ticksPerBeat(ts) + tick
}

/** Inverse of {@link parsePosition}. Always emits the full `bar:beat:tick` form. */
export function formatPosition(ticks: number, ts: TimeSignature): string {
  const perBar = ticksPerBar(ts)
  const perBeat = ticksPerBeat(ts)

  const bar = Math.floor(ticks / perBar)
  const withinBar = ticks - bar * perBar
  const beat = Math.floor(withinBar / perBeat)
  const tick = withinBar - beat * perBeat

  return `${bar + 1}:${beat + 1}:${tick}`
}

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

const DURATION_RE = /^(\d+)([ntm])(\.*)$/

/**
 * Parse a note-value duration into ticks, using the notation musicians and Tone.js
 * share: `4n` quarter, `8n` eighth, `4n.` dotted quarter, `4t` quarter triplet,
 * `2m` two bars. A plain number passes through as raw ticks.
 */
export function parseDuration(duration: string | number, ts: TimeSignature): number {
  if (typeof duration === 'number') return Math.round(duration)

  const match = DURATION_RE.exec(duration.trim())
  if (!match) {
    throw new Error(
      `Invalid duration "${duration}". Expected a note value such as "4n", "8n.", "8t" or "1m".`,
    )
  }

  const value = Number(match[1])
  const kind = match[2]
  const dots = match[3].length

  if (value < 1) throw new Error(`Invalid duration "${duration}": value must be at least 1.`)

  let ticks: number
  if (kind === 'm') {
    ticks = value * ticksPerBar(ts)
  } else {
    ticks = (PPQ * 4) / value
    // A triplet fits three notes in the space of two.
    if (kind === 't') ticks = (ticks * 2) / 3
  }

  // Each dot adds half of what came before: one dot is 1.5x, two dots 1.75x.
  if (dots > 0) ticks *= 2 - Math.pow(2, -dots)

  return Math.round(ticks)
}

// ---------------------------------------------------------------------------
// Pitch
// ---------------------------------------------------------------------------

const PITCH_CLASS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** Sharps rather than flats, matching how Tone.js and most piano rolls label keys. */
const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

const NOTE_RE = /^([A-Ga-g])([#b]*)(-?\d+)$/

/** `"C4"` is middle C at MIDI 60, the convention Tone.js and most DAWs use. */
export function pitchToMidi(pitch: string | number): number {
  if (typeof pitch === 'number') {
    if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127) {
      throw new Error(`Invalid MIDI note ${pitch}. Expected an integer from 0 to 127.`)
    }
    return pitch
  }

  const match = NOTE_RE.exec(pitch.trim())
  if (!match) {
    throw new Error(`Invalid pitch "${pitch}". Expected a note name such as "C4", "F#2" or "Bb3".`)
  }

  const [, letter, accidentals, octave] = match
  let semitone = PITCH_CLASS[letter.toUpperCase()]
  for (const accidental of accidentals) semitone += accidental === '#' ? 1 : -1

  const midi = (Number(octave) + 1) * 12 + semitone
  if (midi < 0 || midi > 127) {
    throw new Error(`Pitch "${pitch}" resolves to MIDI ${midi}, outside the valid range 0-127.`)
  }
  return midi
}

/** Inverse of {@link pitchToMidi}. */
export function midiToPitch(midi: number): string {
  return `${PITCH_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`
}

/** Pitch class 0-11 where 0 is C, accepting either a note name or a MIDI number. */
export function toPitchClass(note: string | number): number {
  if (typeof note === 'number') return ((note % 12) + 12) % 12
  // Octave-less names like "F" are the common case for keys, so tolerate them.
  const bare = /^([A-Ga-g])([#b]*)$/.exec(note.trim())
  if (bare) {
    let semitone = PITCH_CLASS[bare[1].toUpperCase()]
    for (const accidental of bare[2]) semitone += accidental === '#' ? 1 : -1
    return ((semitone % 12) + 12) % 12
  }
  return pitchToMidi(note) % 12
}

export function pitchClassName(pitchClass: number): string {
  return PITCH_NAMES[((pitchClass % 12) + 12) % 12]
}

// ---------------------------------------------------------------------------
// Tempo
// ---------------------------------------------------------------------------

export function ticksToSeconds(ticks: number, tempo: number): number {
  return (ticks / PPQ) * (60 / tempo)
}

export function secondsToTicks(seconds: number, tempo: number): number {
  return Math.round((seconds * tempo * PPQ) / 60)
}
