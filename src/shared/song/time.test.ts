import { describe, expect, it } from 'vitest'

import {
  PPQ,
  formatPosition,
  midiToPitch,
  parseDuration,
  parsePosition,
  pitchToMidi,
  ticksPerBar,
  ticksPerBeat,
  toPitchClass,
  type TimeSignature,
} from './time'

const FOUR_FOUR: TimeSignature = [4, 4]
const SIX_EIGHT: TimeSignature = [6, 8]

describe('bar and beat sizing', () => {
  it('measures a 4/4 bar as four quarter notes', () => {
    expect(ticksPerBeat(FOUR_FOUR)).toBe(PPQ)
    expect(ticksPerBar(FOUR_FOUR)).toBe(PPQ * 4)
  })

  it('measures a 6/8 bar as six eighth notes', () => {
    expect(ticksPerBeat(SIX_EIGHT)).toBe(PPQ / 2)
    expect(ticksPerBar(SIX_EIGHT)).toBe(PPQ * 3)
  })
})

describe('parsePosition', () => {
  it('treats bar 1 beat 1 as the origin', () => {
    expect(parsePosition('1:1:0', FOUR_FOUR)).toBe(0)
  })

  it('accepts shorthand for downbeats', () => {
    expect(parsePosition('5', FOUR_FOUR)).toBe(parsePosition('5:1:0', FOUR_FOUR))
    expect(parsePosition('5:1', FOUR_FOUR)).toBe(parsePosition('5:1:0', FOUR_FOUR))
  })

  it('adds bars, beats and ticks together', () => {
    // Bar 3 starts at 3840; beat 2 adds 480; plus 240 ticks.
    expect(parsePosition('3:2:240', FOUR_FOUR)).toBe(3840 + 480 + 240)
  })

  it('passes raw tick numbers through', () => {
    expect(parsePosition(1234, FOUR_FOUR)).toBe(1234)
  })

  it('rejects 0-based bars and beats, which are a common off-by-one', () => {
    expect(() => parsePosition('0:1:0', FOUR_FOUR)).toThrow(/1-based/)
    expect(() => parsePosition('1:0:0', FOUR_FOUR)).toThrow(/1-based/)
  })

  it('rejects malformed input rather than guessing', () => {
    expect(() => parsePosition('bar four', FOUR_FOUR)).toThrow(/Invalid position/)
  })
})

describe('formatPosition', () => {
  it('round-trips with parsePosition', () => {
    for (const position of ['1:1:0', '2:3:120', '17:4:479']) {
      expect(formatPosition(parsePosition(position, FOUR_FOUR), FOUR_FOUR)).toBe(position)
    }
  })

  it('respects the time signature', () => {
    // In 6/8 a bar is six eighths, so tick 1440 is the start of bar 2.
    expect(formatPosition(1440, SIX_EIGHT)).toBe('2:1:0')
  })
})

describe('parseDuration', () => {
  it('reads plain note values', () => {
    expect(parseDuration('4n', FOUR_FOUR)).toBe(PPQ)
    expect(parseDuration('8n', FOUR_FOUR)).toBe(PPQ / 2)
    expect(parseDuration('16n', FOUR_FOUR)).toBe(PPQ / 4)
    expect(parseDuration('1n', FOUR_FOUR)).toBe(PPQ * 4)
  })

  it('adds half again for each dot', () => {
    expect(parseDuration('4n.', FOUR_FOUR)).toBe(PPQ * 1.5)
    expect(parseDuration('4n..', FOUR_FOUR)).toBe(PPQ * 1.75)
  })

  it('fits three triplets in the space of two notes', () => {
    expect(parseDuration('4t', FOUR_FOUR) * 3).toBe(PPQ * 2)
  })

  it('measures bars against the time signature', () => {
    expect(parseDuration('1m', FOUR_FOUR)).toBe(PPQ * 4)
    expect(parseDuration('2m', SIX_EIGHT)).toBe(PPQ * 6)
  })

  it('rejects malformed input', () => {
    expect(() => parseDuration('quarter', FOUR_FOUR)).toThrow(/Invalid duration/)
  })
})

describe('pitch', () => {
  it('puts middle C at MIDI 60, matching Tone.js and most DAWs', () => {
    expect(pitchToMidi('C4')).toBe(60)
    expect(midiToPitch(60)).toBe('C4')
  })

  it('spans the full MIDI range', () => {
    expect(pitchToMidi('C-1')).toBe(0)
    expect(pitchToMidi('G9')).toBe(127)
    expect(pitchToMidi('A0')).toBe(21) // lowest key on an 88-key piano
  })

  it('reads sharps and flats', () => {
    expect(pitchToMidi('F#2')).toBe(42)
    expect(pitchToMidi('Gb2')).toBe(42)
    expect(pitchToMidi('Bb3')).toBe(58)
  })

  it('round-trips every MIDI note', () => {
    for (let midi = 0; midi <= 127; midi += 1) {
      expect(pitchToMidi(midiToPitch(midi))).toBe(midi)
    }
  })

  it('rejects pitches outside the MIDI range', () => {
    expect(() => pitchToMidi('C-2')).toThrow(/0-127/)
    expect(() => pitchToMidi(128)).toThrow(/0 to 127/)
  })

  it('reads octave-less key names', () => {
    expect(toPitchClass('F')).toBe(5)
    expect(toPitchClass('Bb')).toBe(10)
    expect(toPitchClass('C#')).toBe(1)
    expect(toPitchClass(65)).toBe(5) // F4
  })
})
