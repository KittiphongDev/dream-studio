import { describe, expect, it } from 'vitest'

import type { Key } from './schema'
import {
  SCALE_INTERVALS,
  chordMidiNotes,
  isInScale,
  parseDegree,
  scalePitchClasses,
  snapMidiToScale,
} from './theory'
import { midiToPitch, pitchToMidi } from './time'

const F_MINOR: Key = { root: 5, scale: 'minor' }
const C_MAJOR: Key = { root: 0, scale: 'major' }

/** Reads assertions as music rather than as numbers. */
const names = (midi: number[]): string[] => midi.map(midiToPitch)

describe('scales', () => {
  it('starts every scale on the tonic', () => {
    for (const intervals of Object.values(SCALE_INTERVALS)) {
      expect(intervals[0]).toBe(0)
    }
  })

  it('keeps every interval inside one octave and ascending', () => {
    for (const [name, intervals] of Object.entries(SCALE_INTERVALS)) {
      for (let i = 1; i < intervals.length; i += 1) {
        expect(intervals[i], name).toBeGreaterThan(intervals[i - 1])
      }
      expect(intervals.at(-1), name).toBeLessThan(12)
    }
  })

  it('spells F natural minor', () => {
    // F G Ab Bb C Db Eb
    expect(scalePitchClasses(F_MINOR)).toEqual([5, 7, 8, 10, 0, 1, 3])
  })

  it('knows what is in the key', () => {
    expect(isInScale(pitchToMidi('Ab3'), F_MINOR)).toBe(true)
    expect(isInScale(pitchToMidi('A3'), F_MINOR)).toBe(false)
    expect(isInScale(pitchToMidi('D4'), F_MINOR)).toBe(false)
    expect(isInScale(pitchToMidi('Db4'), F_MINOR)).toBe(true)
  })
})

describe('snapMidiToScale', () => {
  it('resolves an exact tie upward', () => {
    // In a seven-note scale every out-of-key note sits exactly one semitone from two
    // scale degrees, so the tie rule decides all of them. Ties go up, on the grounds
    // that a singer scooping into a note is heard as aiming above where they started.
    expect(midiToPitch(snapMidiToScale(pitchToMidi('D4'), F_MINOR))).toBe('D#4') // Eb4
    expect(midiToPitch(snapMidiToScale(pitchToMidi('A3'), F_MINOR))).toBe('A#3') // Bb3
    expect(midiToPitch(snapMidiToScale(pitchToMidi('B3'), F_MINOR))).toBe('C4')
  })

  it('leaves a note that is already in the key alone', () => {
    for (const name of ['F3', 'G3', 'Ab3', 'Bb3', 'C4', 'Db4', 'Eb4']) {
      const midi = pitchToMidi(name)
      expect(snapMidiToScale(midi, F_MINOR)).toBe(midi)
    }
  })

  it('rounds a fractional pitch to the nearer degree', () => {
    // 40 cents flat of C4 still belongs to C4.
    expect(snapMidiToScale(59.6, F_MINOR)).toBe(60)
    // Just above Db4 stays on Db4 rather than jumping to Eb4.
    expect(snapMidiToScale(61.3, F_MINOR)).toBe(61)
  })

  it('finds a degree even in a pentatonic scale, where gaps are three semitones', () => {
    const key: Key = { root: 0, scale: 'minorPentatonic' } // C Eb F G Bb
    expect(midiToPitch(snapMidiToScale(pitchToMidi('D4'), key))).toBe('D#4')
    expect(midiToPitch(snapMidiToScale(pitchToMidi('A4'), key))).toBe('A#4')
  })

  it('never leaves the MIDI range', () => {
    expect(snapMidiToScale(0, F_MINOR)).toBeGreaterThanOrEqual(0)
    expect(snapMidiToScale(127, F_MINOR)).toBeLessThanOrEqual(127)
  })
})

describe('parseDegree', () => {
  it('reads roman numerals in either case', () => {
    expect(parseDegree('i')).toEqual({ degree: 0, seventh: false })
    expect(parseDegree('VI')).toEqual({ degree: 5, seventh: false })
    expect(parseDegree('iv')).toEqual({ degree: 3, seventh: false })
  })

  it('reads seventh chords', () => {
    expect(parseDegree('V7')).toEqual({ degree: 4, seventh: true })
  })

  it('rejects nonsense rather than guessing', () => {
    expect(() => parseDegree('viii')).toThrow(/Expected one of/)
    expect(() => parseDegree('H')).toThrow(/Invalid degree/)
  })
})

describe('chordMidiNotes', () => {
  it('builds a diatonic triad by stacking thirds within the scale', () => {
    // The scale decides quality: i in a minor key comes out minor without being told.
    expect(names(chordMidiNotes(parseDegree('i'), F_MINOR))).toEqual(['F3', 'G#3', 'C4'])
    expect(names(chordMidiNotes(parseDegree('I'), C_MAJOR))).toEqual(['C3', 'E3', 'G3'])
  })

  it('wraps past the top of the scale into the next octave', () => {
    // VI in F minor is Db major, whose upper notes sit above the tonic.
    expect(names(chordMidiNotes(parseDegree('VI'), F_MINOR))).toEqual(['C#4', 'F4', 'G#4'])
  })

  it('builds sevenths', () => {
    // v7 in natural minor is minor — again decided by the scale, not by the numeral.
    expect(names(chordMidiNotes(parseDegree('v7'), F_MINOR))).toEqual(['C4', 'D#4', 'G4', 'A#4'])
  })

  it('places the chord in the requested octave', () => {
    const low = chordMidiNotes(parseDegree('i'), F_MINOR, 2)
    const high = chordMidiNotes(parseDegree('i'), F_MINOR, 4)
    expect(high.map((n, i) => n - low[i])).toEqual([24, 24, 24])
  })
})
