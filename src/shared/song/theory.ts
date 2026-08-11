import type { Key, ScaleName } from './schema'
import { toPitchClass } from './time'

/**
 * Scale and chord knowledge.
 *
 * Two very different consumers need this and must agree: pitch correction snaps a
 * sung note to the scale, and the AI's `chord_progression` and `scale_notes` tools
 * generate notes from it. Keeping one table means a vocal can never be tuned to a
 * different scale than the one the chords are playing.
 */

/** Semitone offsets from the tonic. */
export const SCALE_INTERVALS: Record<ScaleName, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  melodicMinor: [0, 2, 3, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  majorPentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
}

/** The pitch classes a key contains, 0-11. */
export function scalePitchClasses(key: Key): number[] {
  return SCALE_INTERVALS[key.scale].map((interval) => (key.root + interval) % 12)
}

export function isInScale(midi: number, key: Key): boolean {
  return scalePitchClasses(key).includes(toPitchClass(Math.round(midi)))
}

/**
 * The nearest pitch in the key to a (possibly fractional) MIDI note.
 *
 * Ties go upward, matching how a singer sliding into a note from below is heard as
 * aiming at the note above rather than the one they left.
 */
export function snapMidiToScale(midi: number, key: Key): number {
  const classes = new Set(scalePitchClasses(key))
  const centre = Math.round(midi)

  let best = centre
  let bestDistance = Number.POSITIVE_INFINITY

  // Six semitones either way always reaches a scale degree, even in pentatonic.
  for (let candidate = centre - 6; candidate <= centre + 6; candidate += 1) {
    if (candidate < 0 || candidate > 127) continue
    if (!classes.has(toPitchClass(candidate))) continue

    const distance = Math.abs(candidate - midi)
    const closer = distance < bestDistance - 1e-9
    // An exact tie is real — D sits one semitone from both Db and Eb — so the rule
    // has to be stated rather than left to iteration order.
    const tied = Math.abs(distance - bestDistance) <= 1e-9

    if (closer || (tied && candidate > best)) {
      bestDistance = distance
      best = candidate
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// Chords
// ---------------------------------------------------------------------------

/** Roman-numeral degrees, upper or lower case, with optional quality suffixes. */
const DEGREE_NUMERALS: Record<string, number> = {
  i: 0,
  ii: 1,
  iii: 2,
  iv: 3,
  v: 4,
  vi: 5,
  vii: 6,
}

export interface ChordSpec {
  /** Scale degree index, 0-based. */
  degree: number
  /** Extra notes stacked above the triad. */
  seventh: boolean
}

/**
 * Parse a degree such as `"i"`, `"VI"`, `"V7"` or `"iv7"`.
 *
 * Case is ignored for quality: the scale already determines whether a degree is major
 * or minor, so writing `VI` in a minor key gives the same chord as `vi`. Letting the
 * scale decide is what stops the AI from having to reason about chord quality at all.
 */
export function parseDegree(input: string): ChordSpec {
  const match = /^([ivIV]+)(7)?$/.exec(input.trim())
  if (!match) {
    throw new Error(`Invalid degree "${input}". Expected a roman numeral such as "i", "VI" or "V7".`)
  }

  const degree = DEGREE_NUMERALS[match[1].toLowerCase()]
  if (degree === undefined) {
    throw new Error(`Invalid degree "${input}". Expected one of i, ii, iii, iv, v, vi, vii.`)
  }

  return { degree, seventh: match[2] !== undefined }
}

/**
 * Build a chord by stacking thirds within the scale, which is what makes the result
 * diatonic automatically — a `iv` in a minor key comes out minor without being told.
 */
export function chordMidiNotes(spec: ChordSpec, key: Key, octave = 3): number[] {
  const intervals = SCALE_INTERVALS[key.scale]
  const size = intervals.length
  const steps = spec.seventh ? [0, 2, 4, 6] : [0, 2, 4]

  const tonic = (octave + 1) * 12 + key.root

  return steps.map((step) => {
    const index = spec.degree + step
    // Wrap past the top of the scale and add an octave for each wrap.
    const octaveShift = Math.floor(index / size) * 12
    return tonic + intervals[index % size] + octaveShift
  })
}
